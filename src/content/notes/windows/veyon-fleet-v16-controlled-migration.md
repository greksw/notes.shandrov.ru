---
title: "Veyon Fleet v1.6: controlled GPO migration of 82 Windows endpoints to 4.11.6"
description: "Production case study: Veyon 4.11.3/4.11.4 to 4.11.6, Interception removal, reboot-aware state machine, integrity checks, read-only auditing and 82/82 historically verified endpoints."
category: "Windows"
tags: ["veyon", "active-directory", "gpo", "powershell", "windows", "interception", "upperfilters", "fleet", "automation", "deployment", "audit", "rdp"]
published: 2026-12-16
updated: 2026-12-16
status: current
testedOn: ["Windows 10 Pro", "Veyon 4.11.3–4.11.6", "Active Directory GPO", "Windows PowerShell 5.1", "WMI/DCOM", "SYSVOL/NETLOGON"]
featured: false
lang: en
translationKey: "windows/veyon-fleet-v16-controlled-migration"
---

In December 2026, we completed a controlled migration of **82 domain-joined Windows workstations** from Veyon 4.11.3/4.11.4 to the pinned release **4.11.6**. The work included safely removing the Interception input driver, managing maintenance reboots, preventing unnecessary reinstallations and independently verifying each endpoint.

**Result as of 16 December:** 82/82 in-scope machines have a **historically confirmed** Fleet `Success / Verified` status. This is a cumulative count from successive audits, **not** a claim that all machines were reachable in one scan.

> Real organizations, computer and user names, domains, GPOs, internal IP addresses, production package hashes and infrastructure paths are anonymized. The public script is an adapted example, not the original production rollout package.

## Why a stateful migration was necessary

Previous Veyon versions used **Interception**, a keyboard/mouse filter driver. Some machines experienced intermittent RDP failures. [Veyon's documentation](https://docs.veyon.io/en/latest/admin/platform-notes.html) warns that Interception may interfere with RDP and recommends disabling and uninstalling it for remote desktop environments.

Setting `Windows/UseInterceptionDriver=false` was not sufficient on its own: the filters and services might still be active. Simply distributing a newer EXE would skip the risky driver-removal lifecycle. The deployment had to preserve the system's `kbdclass` / `mouclass` filters and security product filters, never auto-reboot active users, safely resume interrupted work and distinguish an unreachable computer from an upgrade failure.

The rollout follows an earlier [Interception/RDP investigation](/notes/windows/veyon-interception-rdp-troubleshooting/) and [AD/GPO deployment work](/notes/windows/veyon-workgroup-ad-authentication-gpo-diagnostics/).

## Architecture

~~~text
Active Directory pilot computer group
         |
GPO -> Computer Startup Script (LOCAL SYSTEM)
         |
Fleet startup: OS guards, mutex, state machine
         |
NETLOGON: pinned PowerShell + manifest + EXE + JSON
         |
SHA256 / Authenticode / service / config / firewall checks
         |
Per-host state.json and rollout.log
         |
Fleet Control -> CSV -> Morning Audit
~~~

The Computer Startup script runs at Windows boot, **not** during an ordinary `gpupdate`. A GPO may therefore show as applied in `gpresult` while Fleet remains `NotStarted` until the next reboot.

The pilot excluded Windows Server/domain controllers and unsupported 32-bit endpoints. The published Startup Script's SHA256 matched between both domain controllers, ruling out divergent SYSVOL copies. Legacy deployment targeting was excluded from the pilot to avoid restoring older settings.

## Reboot-aware state machine

| State | Meaning |
| --- | --- |
| `New` / `NotStarted` | No state file; validate OS, legacy task, class filters and take registry backup |
| `AwaitingReboot1` | Veyon no longer uses Interception, but old filters/drivers are still active; approved reboot required |
| `AwaitingReboot2` | Official uninstaller run; `UpperFilters` checked; another approved reboot required |
| `ReadyToUpgrade` | Input stack validated; run the pinned v1.6 deployment |
| `Success` | Target version, service, configuration and input safety checks passed |

`ReadyToUpgrade` is normally a **transient checkpoint during the same boot**, not a separate reboot. An endpoint already free of Interception can traverse `New → ReadyToUpgrade → Success` in one startup.

Fleet never reboots the workstation automatically. Failures are logged as `FAILED` in `rollout.log`, leaving the most recent stored state available for investigation.

## Sessions and maintenance reboots

Before **each** reboot, the operator checked active **and disconnected** user sessions:

~~~powershell
$PC = 'PC-LAB-01'
quser /server:$PC
"QUSER_EXITCODE=$LASTEXITCODE"
qwinsta /server:$PC
"QWINSTA_EXITCODE=$LASTEXITCODE"
~~~

A disconnected session may still contain unsaved work. `quser` exit code 1 alone does not prove that no users are logged on; inspect the response and `qwinsta`. Any RPC failure is a hard stop. Reboot without `/f` only after a maintenance window is approved, work is saved, and sessions have ended. Examine `state.json` and `rollout.log` after each boot.

## Validating Interception and class filters

A read-only check of keyboard and mouse filter registrations:

~~~powershell
$Classes = @{
  Keyboard = '{4D36E96B-E325-11CE-BFC1-08002BE10318}'
  Mouse    = '{4D36E96F-E325-11CE-BFC1-08002BE10318}'
}
foreach ($Item in $Classes.GetEnumerator()) {
  $Path = "HKLM:\SYSTEM\CurrentControlSet\Control\Class\$($Item.Value)"
  $Key = Get-Item -LiteralPath $Path -ErrorAction Stop
  [pscustomobject]@{
    Class = $Item.Key
    Filters = (@($Key.GetValue('UpperFilters')) -join ', ')
  }
}
~~~

Expected: preserve `kbdclass` / `mouclass` and security filters, remove the Interception `keyboard` / `mouse` entries, and ensure neither Interception driver is running.

**Never clear UpperFilters wholesale or blindly delete driver files.** In one case, the official uninstaller returned exit code `1`, but subsequent targeted filter checks and a controlled reboot confirmed removal. Exit code `1` is **not** universal proof of success.

## Audit nuance: Stopped versus NotInstalled

A removed driver may still have a registered but `Stopped` service, or be completely absent (Windows `sc query` error **1060**). The initial controller incorrectly marked a healthy endpoint `NeedsReview` because the missing services were represented as empty strings.

The controller was patched so that **successful** CIM driver enumeration with no matching service yields `NotInstalled`. Failed CIM/RPC access must remain `UnreachableOrError`, not `NotInstalled` or `Verified`.

~~~powershell
# Illustration only: after establishing a valid CIM session
$drivers = @(Get-CimInstance -CimSession $session -ClassName Win32_SystemDriver -Filter "Name='keyboard' OR Name='mouse'" -ErrorAction Stop)
$keyboard = 'NotInstalled'
$mouse = 'NotInstalled'
foreach ($d in $drivers) {
  if ($d.Name -eq 'keyboard') { $keyboard = [string]$d.State }
  if ($d.Name -eq 'mouse')    { $mouse = [string]$d.State }
}
$driversSafe = $keyboard -in @('Stopped','NotInstalled') -and $mouse -in @('Stopped','NotInstalled')
~~~

This condition is only one predicate. `Verified` additionally requires Fleet `Success`, Veyon 4.11.6, `VeyonService=Running` and safe class filters.

## Idempotence and existing installations

The v1.6 workflow pinned PowerShell/EXE/config SHA256 values, validated Authenticode, accepted only approved installed versions (`4.11.3.0`, `4.11.4.0`, `4.11.6.0`), and checked TCP/11100 firewall constraints, service and configuration. New installs passed `/S /NoMaster /NoInterception`.

When 4.11.6 was already installed, the EXE was not relaunched. The script could still **repair configuration or firewall settings** if required: rerunning the workflow is not necessarily read-only. One pre-upgraded workstation with no Fleet state completed `New → ReadyToUpgrade → Success` during a single approved boot.

## Current audit versus historical verification

The Morning Audit processed batches and produced `fleet-all.csv`, `fleet-pending.csv`, `fleet-attention.csv`, `fleet-changes.csv` and `summary.txt`. One late scan found **57 currently reachable Verified**, **23 unreachable**, and **two reachable exceptions**. Previously verified offline endpoints were not treated as regressions.

| Status | Meaning |
| --- | --- |
| `Verified` | Every current verification predicate passed |
| `NeedsReview` | Reachable, but one or more conditions failed |
| `UnreachableOrError` | No reliable current state |

Historical success records **do not** prove current reachability or absence of later changes.

## Outcome and boundaries

On 16 December 2026, the final workstation completed `AwaitingReboot1 → AwaitingReboot2 → ReadyToUpgrade → Success`, followed by an independent `Verified` audit. Cumulative scope: **82/82**. A known unsupported x86 machine was excluded beforehand and was not included in the 82.

Evidence establishes the completed Fleet state machine, version 4.11.6, running VeyonService and checked Interception state. It does **not** establish zero downtime, no user incidents, or permanent resolution of RDP instability without longer observation.

**4.11.6 was the pinned target, not the latest upstream release:** Veyon 4.11.7 was released in December 2026. Any subsequent upgrade should be separately piloted.

## References and public examples

- [Anonymized Fleet documentation and read-only audit example](https://github.com/greksw/veyon-gpo-deployment/tree/main/fleet-v1.6)
- [Interception/RDP troubleshooting](/notes/windows/veyon-interception-rdp-troubleshooting/)
- [Veyon with Active Directory and GPO](/notes/windows/veyon-workgroup-ad-authentication-gpo-diagnostics/)
- [Veyon platform-specific notes](https://docs.veyon.io/en/latest/admin/platform-notes.html)
- [Veyon silent installation](https://docs.veyon.io/en/latest/admin/installation.html)
- [Veyon release notes](https://docs.veyon.io/en/latest/admin/release-notes.html)
