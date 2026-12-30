---
title: "DFSR and SYSVOL: repadmin succeeds but dcdiag reports RPC 0x6ba"
description: "A Windows Server 2025 case where remote event log access caused DFSREvent, KccEvent and SystemLog failures despite healthy AD replication."
category: "Windows"
tags: ["windows-server-2025", "active-directory", "dfsr", "sysvol", "repadmin", "dcdiag", "rpc"]
published: 2026-10-06
updated: 2026-10-06
status: current
testedOn: ["Windows Server 2025 Standard", "Active Directory Domain Services", "DFS Replication"]
featured: false
lang: "en"
translationKey: "windows/ad-dfsr-sysvol-rpc-0x6ba"
---

## Context
After deploying two Windows Server 2025 domain controllers in `ad.example.com`, AD DS replication looked healthy but the full `dcdiag` run failed. Hostnames and addresses are anonymized.

## Symptoms
`repadmin /replsummary` returned:

```text
Fails: 0 / 5
Error: 0%
```

All naming contexts replicated successfully. Yet `dcdiag /e /c /v` flagged:

```text
DFSREvent
KccEvent
SystemLog
RPC 0x6ba
```

These tests passed:

```text
Connectivity
Advertising
SysVolCheck
NetLogons
Replications
Topology
DNS
```

A failed DFSREvent test alone does not establish a SYSVOL replication failure.

## Separate the checks
Test AD DS replication, DFSR/SYSVOL and remote RPC access to event logs independently.

```cmd
repadmin /replsummary
repadmin /showrepl *
repadmin /queue
```

On both DCs:

```powershell
Get-SmbShare -Name SYSVOL,NETLOGON
Get-Service DFSR,Netlogon
```

 

```cmd
dcdiag /test:sysvolcheck
dcdiag /test:netlogons
```

Both SYSVOL and NETLOGON were shared and the checks passed.

## Remote event logs over RPC
This test reproduced the RPC error:

```powershell
Get-WinEvent -ComputerName dc02 -LogName "DFS Replication" -MaxEvents 20
```

Enabling the built-in **Remote Event Log Management** firewall group on the destination DC restored remote `Get-WinEvent` access. Some failures came from the diagnostic tool being unable to read the logs.

## Retest
After restoring access:

```powershell
Get-WinEvent -ComputerName dc02 -LogName "DFS Replication" -MaxEvents 50 |
  Select TimeCreated,Id,LevelDisplayName,Message
```

Then run:

```cmd
dcdiag /e /c /v
repadmin /replsummary
repadmin /showrepl *
```

DFSREvent checks recent history. Earlier warnings or errors may keep the test red after recovery.

## Avoid premature recovery
When these conditions hold:

```text
repadmin = OK
SysVolCheck = PASS
NetLogons = PASS
SYSVOL/NETLOGON shares = present
```

Do not automatically rebuild the DFSR database, restore SYSVOL, demote and promote the DC, change DNS speculatively or revert a DC snapshot. First establish whether replication itself or diagnostic access failed.

## Diagnostic sequence

```text
1. repadmin /replsummary
2. repadmin /showrepl *
3. SYSVOL + NETLOGON
4. dcdiag /test:sysvolcheck
5. dcdiag /test:netlogons
6. DNS / DC Locator
7. RPC/SMB connectivity
8. remote Get-WinEvent
9. DFS Replication events
10. repeat dcdiag
```

## Conclusion
Healthy `repadmin` output can coexist with RPC 0x6ba in DFSREvent, KccEvent and SystemLog. Check remote event log access before attempting SYSVOL recovery.
