---
title: "Physical RAM inventory with Kaspersky Security Center 15.1 Open API"
description: "Use Windows CIM to fill gaps in KSC hardware inventory and deliver per-slot memory details to SQLite through a restricted importer."
category: "Monitoring & Security"
tags: ["kaspersky", "ksc", "openapi", "ram", "hardware-inventory", "powershell", "python", "sqlite", "network-agent"]
published: 2026-10-22
updated: 2026-10-23
status: current
testedOn: ["Kaspersky Security Center 15.1", "KlAkOAPI 1.0.0.0", "Windows PowerShell 5.1", "Python 3.12", "AlmaLinux 9"]
featured: false
lang: "en"
translationKey: "monitoring/ksc-openapi-ram-module-inventory"
---

## Where built-in inventory fell short
For upgrade planning we needed slot, vendor, part number, capacity, DDR generation and rated and configured speeds. Filtering HWInvPCSrvViewName by `dev_type=2` returned modules with speed and capacity in dev_xpar2 and dev_xpar3. RamPartNum, RamType and manufacturer were blank in this installation. We kept KSC for device selection and transport and used CIM for module data.

## Single-device architecture

~~~text
Linux: Python 3.12 + KlAkOAPI
  -> HTTPS:13299 / KSC Administration Server
  -> GetNagentLocation + PrepareGatewayConnection
  -> CreateGateway -> Network Agent on the target Windows host
  -> NagRdu: upload ZIP -> run CMD/PowerShell
  -> CheckActionState -> download results ZIP
  -> extract and validate JSON
  -> SSH restricted ingest -> local HTTPS Inventory API
  -> SQLite, UNIQUE(computer_name, collected_at)
~~~

No new intersegment rules or direct workstation SSH or WinRM access were required. The orchestrator required exactly one match and the expected GUID. Fleet execution was outside the pilot.

## Win32_PhysicalMemory
The Network Agent diagnostic job read DeviceLocator, BankLabel, Manufacturer, PartNumber, Capacity, SMBIOSMemoryType, Speed and ConfiguredClockSpeed. Simplified excerpt:

~~~powershell
$modules = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction Stop)

$items = @(
    foreach ($m in $modules) {
        [ordered]@{
            Slot          = [string]$m.DeviceLocator
            Bank          = [string]$m.BankLabel
            Manufacturer  = ([string]$m.Manufacturer).Trim()
            PartNumber    = ([string]$m.PartNumber).Trim()
            CapacityGiB   = [math]::Round([double]$m.Capacity / 1GB, 2)
            SpeedMTs      = [int]$m.Speed
            ConfiguredMTs = [int]$m.ConfiguredClockSpeed
        }
    }
)
~~~

SMBIOS values 24, 26 and 34 indicate DDR3, DDR4 and DDR5 respectively. Keep unknown values unknown. SpeedMTs and ConfiguredMTs reflect Windows reporting, not independent measurements.

Example report with fictional identifiers, UTC CollectedAt, TotalRAMGiB and Modules:

~~~json
{
  "ComputerName": "PC-DEMO-01",
  "CollectedAt": "2026-10-22T07:00:00Z",
  "TotalRAMGiB": 16,
  "Modules": [
    {
      "Slot": "DIMM0",
      "Bank": "BANK0",
      "Manufacturer": "Example Memory",
      "PartNumber": "EXAMPLE-DDR4-8G",
      "CapacityGiB": 8,
      "MemoryType": "DDR4",
      "SpeedMTs": 2666,
      "ConfiguredMTs": 2666
    },
    {
      "Slot": "DIMM1",
      "Bank": "BANK1",
      "Manufacturer": "Example Memory",
      "PartNumber": "EXAMPLE-DDR4-8G",
      "CapacityGiB": 8,
      "MemoryType": "DDR4",
      "SpeedMTs": 2666,
      "ConfiguredMTs": 2666
    }
  ]
}
~~~

## Transfer and execution
Put the CMD launcher and PowerShell collector at the archive root:

~~~text
ram-collector.zip
└── utility/
    ├── Run-RamInventory.cmd
    └── Collect-RamInventory.ps1
~~~

1. Obtain the upload URL with NagRdu.GetUrlToUploadFileToHost and transfer via KlAkAdmServer.UploadFile.
2. Call `NagRdu.ExecuteFileAsync(upload_url, "Run-RamInventory.cmd", "")`.
3. Poll `KlAkAsyncActionStateChecker.CheckActionState(action_id)`.
4. Read LastActionResult and retrieve the archive via GetUrlToDownloadFileFromHost and DownloadFile.

The archive included JSON, status and stdout.txt. The collector wrote locally and, where available, to the KLACDT_SAVE_SETTINGS or KLACDT_SAVE_SETTING directory. It also delimited a JSON copy in stdout.

Require `bFinalized=True` and `bSuccededFinalized=True` and validate JSON. An Action ID proves only submission.

## Idempotent ingestion
A separate Linux host runs FastAPI and SQLite with loopback-only HTTPS. A restricted SSH identity delivers the report. Only the receiver holds the API token. Store the full JSON and aggregates using this key:

~~~sql
UNIQUE(computer_name, collected_at)
~~~

A replay returns `already_exists`. A new CollectedAt produces a historical record. Check body size, computer name and module array. The single-device pilot verified execution, download, module validation, HTTP 201 and a new SQLite record.

## Before expanding
- Select verified physical machines and exclude offline or unrelated hosts.
- Limit service account scope and verify TLS. Remove `verify=False`.
- Start with 3–5 machines, bounded concurrency, timeouts and logging.
- Missing observations may reflect Windows, SMBIOS or agent availability.
- Keep real identifiers, tokens and exports private.

## Source
KSC Hardware Inventory v0.2.1 includes the orchestrator, collector, validation code, Russian instructions and a test record covering one machine.

## References
- [Inventorying KOMPAS-3D, SOLIDWORKS and Siemens NX with KSC 15.1 Open API](/notes/monitoring/ksc-openapi-cad-inventory/)
- [KSC Open API error 1184 in NagRdu and ExecuteFileAsync](/notes/monitoring/ksc-openapi-nagrdu-1184-rbac/)
- [KSC Open API: validating TLS and delivering JSON to an inventory API](/notes/monitoring/ksc-openapi-verified-tls-inventory-ingest/)
- [KSC Hardware Inventory v0.2.1](https://github.com/greksw/ksc-hardware-inventory)
- [ksc_runner.py](https://github.com/greksw/ksc-hardware-inventory/blob/main/ksc_inventory/ksc_runner.py)
- [Collect-RamInventory.ps1](https://github.com/greksw/ksc-hardware-inventory/blob/main/collectors/ksc/utility/Collect-RamInventory.ps1)
- [result.py](https://github.com/greksw/ksc-hardware-inventory/blob/main/ksc_inventory/result.py)
- [README.ru.md](https://github.com/greksw/ksc-hardware-inventory/blob/main/README.ru.md)
- [VALIDATION.ru.md](https://github.com/greksw/ksc-hardware-inventory/blob/main/VALIDATION.ru.md)
- [KSC 15.1 Open API: NagRdu::ExecuteFileAsync](https://support.kaspersky.com/help/KSC/15.1/KSCAPI/a00563_ae9345b487ba2088dea591ddfe511e790.html)
- [KSC Open API: AsyncActionStateChecker::CheckActionState](https://support.kaspersky.com/help/KSC/15/KSCAPI/a00494_a2b34b13591edd83987e08009017e5813.html)
