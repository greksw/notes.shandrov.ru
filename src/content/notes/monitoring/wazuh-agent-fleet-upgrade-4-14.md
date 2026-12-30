---
title: "Upgrading 23 Wazuh agents to 4.14.9 on Linux, Proxmox and Windows"
description: "A staged WPK rollout with domain controller checks and a local MSI fallback for a Windows Server 2008 R2 host running PowerShell 2.0."
category: "Monitoring & Security"
tags: ["wazuh", "agent-upgrade", "wpk", "bash", "powershell", "proxmox", "windows-server", "active-directory", "security"]
published: 2026-10-17
updated: 2026-10-17
status: current
testedOn: ["Wazuh Manager 4.14.9", "AlmaLinux 9", "Proxmox VE", "Windows Server 2022", "Windows Server 2008 R2 SP1"]
featured: false
lang: "en"
translationKey: "monitoring/wazuh-agent-fleet-upgrade-4-14"
---

## Context
After updating Manager, 23 active agents still ran 4.14.7 or 4.14.8. We upgraded all 23 without re-enrollment. Most used WPK. One legacy host needed a local MSI. Identifiers are anonymized.

## 01 / Inventory
On Manager:

```bash
rpm -q wazuh-manager
systemctl is-active wazuh-manager wazuh-indexer wazuh-dashboard filebeat
/var/ossec/bin/agent_control -l
/var/ossec/bin/agent_upgrade -l
/var/ossec/bin/agent_control -i 101
```

Single-agent upgrade:

```bash
/var/ossec/bin/agent_upgrade -a 101 -v 4.14.9
```

Specify the exact version. Avoid latest and unnecessary force options. Confirm Active status and version after each critical host.

## 02 / Batches

| Group | Count | Check |
| --- | ---: | --- |
| Enterprise Linux and Proxmox pilot | 2 | Reconnection and version |
| Monitoring and remaining Proxmox nodes | 10 | Node health, Ceph and HA |
| Linux mail, telephony and applications | 5 | Application checks |
| Windows Server 2022 and RDS | 3 | WazuhSvc and OS state |
| AD domain controllers | 2 | repadmin, dcdiag, AD DS and DNS |
| Windows Server 2008 R2 | 1 | Local MSI |
| Total | 23 | |

Adjust the order and maintenance windows for your environment.

## 03 / Bash automation
Keep the real inventory outside Git. The example TSV contains ID, name, linux or windows, and upgrade or skip.

```bash
install -d -m 700 /root/wazuh-upgrade
install -m 700 upgrade-agents.sh /root/wazuh-upgrade/upgrade-agents.sh
install -m 600 inventory.example.tsv /root/wazuh-upgrade/inventory.tsv

# Edit inventory.tsv and run the preflight check first:
/root/wazuh-upgrade/upgrade-agents.sh --check \
  --inventory /root/wazuh-upgrade/inventory.tsv --version 4.14.9

# During the agreed window after a successful preflight:
/root/wazuh-upgrade/upgrade-agents.sh --apply --yes \
  --inventory /root/wazuh-upgrade/inventory.tsv --version 4.14.9
```

The wrapper checks identity, platform, connection and Manager compatibility. It skips current agents, serializes work, waits for reconnection, logs outcomes and stops on failure. A CLI timeout does not cancel an outstanding WPK job. Check state before retrying.

## 04 / RDS hosts

```powershell
$CBS = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
$WU = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
$Rename = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue).PendingFileRenameOperations
[pscustomobject]@{CBS=$CBS; WU=$WU; PendingRename=[bool]$Rename}
```

CBS and Windows Update showed False. Pending file renames mostly involved browser updates. We left registry values intact. All three systems reconnected after WPK. Assess pending reboots individually.

## 05 / Domain controllers
Before and after each change:

```powershell
repadmin /replsummary
repadmin /showrepl dc02 /errorsonly
dcdiag /s:dc02 /test:Advertising /test:Replications /test:Services /q
Invoke-Command -ComputerName dc01,dc02 -ScriptBlock {
    Get-Service NTDS,DNS,KDC,Netlogon,WazuhSvc | Select-Object Name,Status
}
```

With healthy services and replication, we updated the second DC first, checked AD and Wazuh, then updated the first. Repadmin showed zero failures and the selected dcdiag checks returned no issues.

## 06 / WPK on PowerShell 2.0
The 4.14.7 agent stayed Active but the 4.14.9 job stalled at Upgrading. The bundled script used:

```powershell
$VERSION_JSON = Get-Content $JsonFile -Raw
```

The endpoint lacked `-Raw`. The log reported `Failed to extract version from JSON file VERSION.json` before launching MSI. We did not repeat or force WPK.

## 07 / Local MSI and identity preservation
Securely back up ossec.conf, client.keys, local_internal_options.conf and VERSION.json. Protect the registration secret in client.keys. Verify checksums and the Wazuh, Inc. signature. Use a separate `$MsiArguments` variable rather than PowerShell's automatic `$args`:

```powershell
$MSI = 'C:\Wazuh-Upgrade\wazuh-agent-4.14.9-1.msi'
$Log = 'C:\Wazuh-Upgrade\install-4.14.9.log'
$MsiArguments = '/i "' + $MSI + '" /qn /norestart /L*v "' + $Log + '"'
$Process = Start-Process -FilePath "$env:windir\system32\msiexec.exe" -ArgumentList $MsiArguments -Wait -PassThru
Write-Host "MSI EXIT CODE: $($Process.ExitCode)"
```

MSI returned 0 and installed 4.14.9 but left WazuhSvc stopped. After `Start-Service WazuhSvc` the original ID reconnected and FIM started. Only then did we archive the stale upgrade_in_progress marker. The unsupported OS still needs replacement.

## 08 / Final checks

```bash
/var/ossec/bin/agent_control -l
/var/ossec/bin/agent_upgrade -l
systemctl is-active wazuh-manager wazuh-indexer wazuh-dashboard filebeat
```

 

```text
All agents are updated.
23/23 remote agents: 4.14.9
Manager / Indexer / Dashboard / Filebeat: active
```

Verify event quality, application health, Ceph, HA and AD DS separately from Active status.

## References
- [upgrade-agents.sh](https://github.com/greksw/notes.shandrov.ru/blob/main/scripts/wazuh-agent-upgrade/upgrade-agents.sh)
- [inventory.example.tsv](https://github.com/greksw/notes.shandrov.ru/blob/main/scripts/wazuh-agent-upgrade/inventory.example.tsv)
- [README.md](https://github.com/greksw/notes.shandrov.ru/blob/main/scripts/wazuh-agent-upgrade/README.md)
- [scripts/wazuh-agent-upgrade](https://github.com/greksw/notes.shandrov.ru/tree/main/scripts/wazuh-agent-upgrade)
- [upgrading agent.html](https://documentation.wazuh.com/current/user-manual/agent/agent-management/remote-upgrading/upgrading-agent.html)
- [Wazuh: Windows agent](https://documentation.wazuh.com/current/installation-guide/wazuh-agent/wazuh-agent-package-windows.html)
