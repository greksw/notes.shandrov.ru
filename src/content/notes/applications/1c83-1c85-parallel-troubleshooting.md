---
title: "Operating 1C 8.3 and 8.5 side by side: hangs, CPU, licensing, COM and RAS"
description: "A production-backed troubleshooting case: a stalled HASP runtime, x86-64-v3, license checks after a cold boot, overlapping COM interfaces and controlled RAS administration."
category: "Applications & Services"
tags: ["1c","almalinux","systemd","proxmox","rds","hasp","licensing","com","ras","troubleshooting"]
published: 2026-12-21
updated: 2026-12-21
status: current
testedOn: ["AlmaLinux 9","1C:Enterprise 8.3.27.2325","1C:Enterprise 8.5.4.2072","Postgres Pro 1C 17","Windows Server 2022 RDS","Proxmox VE"]
featured: false
lang: en
translationKey: "applications/1c83-1c85-parallel-troubleshooting"
---

## Context and scope

After [deploying parallel 1C 8.3 and 8.5 clusters on AlmaLinux](/notes/applications/1c83-1c85-parallel-clusters-almalinux/), the next and much less predictable stage was to operate both versions on the shared server using the established licenses and Windows Server 2022 RDS clients.

The economic objective was to avoid purchasing another server license unnecessarily while preserving the existing deployment and evaluating a separate pilot infobase. Technical operation does not replace verification of the applicable licensing terms with the vendor. Two clusters on one OS also share a failure domain.

The environment used AlmaLinux 9.9, 1C 8.3.27.2325 (production), 8.5.4.2072 (pilot), Postgres Pro 1C 17.11, Proxmox VE and Windows Server 2022 RDS. The established arrangement included software client licenses and hardware keys. Host, user, infobase and organization names, license identifiers and internal addresses are withheld; app.example.net is illustrative. The port numbers correspond to the previously documented arrangement.

## 1. Symptoms and outcomes

| Symptom | Evidence | Action and outcome |
| --- | --- | --- |
| 8.3 hangs during login | Busy aksusbd, 6/5 UNIX listener queue, no target DB connection | Controlled HASP restart with 8.3 stopped; login restored |
| Disabling THP does not resolve the hang | 8.3 restart with THP set to never still hangs | THP not established as the cause; boot settings unchanged |
| 8.5 on Windows hits an illegal instruction | AVX/AVX2 not available to the guest | Host CPU checks, cold backups, x86-64-v2-AES to x86-64-v3; client works |
| 10061 after a cold boot | Required listeners reachable later, application login succeeds | Check listener and application readiness separately from unit status |
| 8.3 branding appears on 8.5 splash screen | File versions and About dialog identify 8.5.4.2072 | Explicit executable and pilot port |
| Task Manager shows Not Responding despite usable UI | Later process and individual window checks do not indicate a hang | Do not terminate an operational client based on a single status |
| COM authentication and TypeLib errors | Different type libraries, 30 shared interface IDs | Avoid global COM re-registration; use RAS for administrator setup |
| RAS unreachable from RDS | Two independent controls: systemd IP filtering and firewalld | Ten-minute exception, administrators created, rollback PASS |

These observations belong to this case, not a universal diagnosis for every 1C installation.

## 2. HASP hang: active does not mean a license is available

Initially an ordinary 8.3 connection stalled for a long time. Windows reported a network I/O wait. PostgreSQL, ragent, rmngr and rphost were active, but no connection to the target database appeared in pg_stat_activity.

Useful read-only host checks:

~~~bash
ps -C aksusbd,hasplmd,rmlic \
  -o pid,user,stat,%cpu,time,etime,comm

ss -H -xapn | grep -F '/tmp/.aksusb' || true

ss -H -lntup |
  grep -E ':(1544|1947)[[:space:]]' || true
~~~

The runtime differed markedly from its normal state:

| Indicator | During the incident | After recovery |
| --- | --- | --- |
| aksusbd process state | Rl | Sl |
| LISTEN Recv-Q / Send-Q | 6/5 | 0/5 |
| Client connection to the target DB | Not observed | Present |
| 8.3 application login | Stalled | Successful |

For a listening UNIX socket this is a pending-connection queue observation relative to the backlog; ESTAB rows have different queue semantics. Do not apply one queue threshold to every line of ss output.

Transparent Huge Pages were also investigated:

~~~bash
cat /sys/kernel/mm/transparent_hugepage/enabled
cat /sys/kernel/mm/transparent_hugepage/defrag
~~~

Both sysfs controls were temporarily set to never. Restarting the 8.3 cluster alone did not resolve the hang. THP was therefore not accepted as a licensing fix. This does not rule out an impact on performance. After the cold boot, enabled was again always and defrag was madvise; persistent kernel boot configuration had not been modified.

The effective recovery sequence was:

1. During an approved window, verify the absence of external sessions and active transactions, and stop pilot license consumers.
2. Check that the hardware keys are present and accessible through supported Sentinel tools without publishing IDs.
3. Stop the 8.3 production cluster before restarting the HASP runtime (aksusbd and hasplmd).
4. Verify that the keys remain visible, the LISTEN queue returns to zero and the services are stable.
5. Start 8.3 and verify a genuine application login.

An initial attempt was stopped by preflight because four external TCP connections remained. After those connections cleared, the check was repeated. PostgreSQL was not restarted during HASP recovery.

Application login then worked. This is strong evidence of a problem along the HASP path, but without traces or a reproducible defect the exact cause of the queue saturation remains unknown (for example, a driver fault, key fault or concurrent access). Package inventory identified Etersoft HASP 8.23; the runtime processes were restarted, not the installed package downgraded. A service restart should not be described as reverting to an 8.3 license manager.

## 3. Isolating coexistence of HASP and the new RMLIC

There was no need to disable production protection or replace the existing driver for the pilot. After recovery, one change at a time was evaluated inside maintenance windows.

| Stage | Conditions | Outcome |
| --- | --- | --- |
| Baseline | 8.3 + HASP | Working login, queue 0/5 |
| RMLIC only (180 s) | 8.3 + HASP + rmlic 8.5; pilot stopped | 36 queue samples at 0/5; a fresh 8.3 login succeeded |
| Two clusters (240 s) | After preflight and controlled 8.3 stop: start RMLIC, pilot, then 8.3 | 48 samples at 0/5; 8.3 login succeeded |
| Cold boot | Both VMs shut down properly and backed up | Both clusters, DBMS and license components started; both clients subsequently checked |

For the short experiments, rollback timers were armed in advance. The initial service configuration was restored after each test and production availability confirmed. The startup order demonstrates a working scenario in this environment but does not establish that startup order caused the original hang.

Licensing checks were divided into runtime health, actual client acquisition, hardware-key availability and observation over time. Linux RMLIC listened on 1544 and HASP on 1947. An interactive rmlic process on RDS does not by itself mean the corresponding Windows service is running or serving network licenses.

## 4. VM CPU features: instruction sets matter more than the physical CPU name

The 8.5 RDS client hit an illegal instruction (0xc000001d, speecheng1.dll). The physical CPUs supported AVX/AVX2, but the virtual CPU was x86-64-v2-AES and did not expose these instructions. Host support and guest availability are separate checks.

Read-only Proxmox preflight (substitute the actual VM ID):

~~~bash
VMID=123  # example; substitute the real VM ID
qm config "$VMID" --current
lscpu
for flag in avx avx2 bmi1 bmi2 f16c fma movbe; do
  grep -qw "$flag" /proc/cpuinfo &&
    printf '%s=YES\n' "$flag" ||
    printf '%s=NO\n' "$flag"
done
~~~

The checks covered CPU instruction support on the current physical host, the effective and configured VM CPU profile, HA and active sessions. Before migration, validate compatibility on other eligible hosts separately. Instead of host passthrough or x86-64-v4, x86-64-v3 was selected as a controlled profile with AVX/AVX2. In this case the change was made after an approved shutdown and powered-off VM backups. Migration compatibility still needs validation on other hosts; even matching CPU names do not guarantee live migration.

Verify inside Windows without installing additional components:

~~~powershell
if (-not ('CpuFeatures' -as [type])) {
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class CpuFeatures {
    [DllImport("kernel32.dll")]
    public static extern bool IsProcessorFeaturePresent(uint feature);
}
'@
}

$Features = [ordered]@{ SSE4_1=37; SSE4_2=38; AVX=39; AVX2=40; AVX512F=41 }
foreach ($Feature in $Features.GetEnumerator()) {
    [pscustomobject]@{
        Feature = $Feature.Key
        Available = [CpuFeatures]::IsProcessorFeaturePresent([uint32]$Feature.Value)
    }
}
~~~

After the change, SSE4.1/SSE4.2/AVX/AVX2 were available (AVX512F was not) and the pilot client started. This resolved the issue in the observed environment; it is not a claim about the minimum CPU requirements of all 1C 8.5 builds. Identifying the exact failing instruction would require dump analysis.

Changing a virtual CPU may affect hardware-bound software licenses. A verified backup and a recovery plan are necessary before the change; after it, check actual license acquisition rather than simply counting .lic files. Powered-off VM backups help preserve consistency across the VM's disks, but a restore test was not performed in this case.

## 5. Cold boot and apparent client hangs

Immediately after boot, RDS received error 10061 (WSAECONNREFUSED) on the 8.3 cluster manager port. This is a TCP refusal, not a license error. A few minutes later the expected listeners were reachable, and a normal database login succeeded. Startup readiness delay is plausible, but the exact listener availability timeline was not captured.

~~~bash
systemctl show 'srv1cv8-8.3.27.2325@default.service' \
  -p ActiveState -p SubState -p MainPID -p NRestarts
ss -H -lntp | grep -E ':(1540|1541|1560|2540|2541|2560)[[:space:]]'
~~~

~~~powershell
foreach ($Port in @(1540,1541,1560,2540,2541,2560)) {
    [pscustomobject]@{
        Port=$Port
        Available=(Test-NetConnection app.example.net -Port $Port -InformationLevel Quiet)
    }
}
~~~

Check the actual worker ports in use rather than assuming one static process port. Active in systemd, a reachable TCP socket and a successful application operation are distinct readiness levels.

Another nuance: Windows Task Manager displayed Not Responding for some time even with a usable application UI. Later checks of Get-Process.Responding and individual windows through IsHungAppWindow returned True for Responding and False for Hung in visible windows. This snapshot does not establish that Task Manager was incorrect at every earlier moment. Check actual UI response, PID, individual window and pending work. Do not mass-terminate live user processes merely because Responding=False.

The splash screen of the client launched from the 8.5 directory also contained 8.3 branding. File version and the About dialog resolved the ambiguity:

~~~powershell
$Bin = 'C:\Program Files\1cv8\8.5.4.2072\bin'
(Get-Item "$Bin\1cv8c.exe").VersionInfo |
    Select-Object FileVersion,ProductVersion

& "$Bin\1cv8c.exe" ENTERPRISE /S "app.example.net:2541\pilot_db" /AppAutoCheckVersion- /WA-
~~~

The About dialog identified build 8.5.4.2072, port 2541 and the separate pilot infobase. Established 8.3 shortcuts were not replaced.

## 6. What license validation actually confirmed

During the pilot, actual software client license acquisition was observed in the About dialog of both versions, along with local license manager health and client launches from two distinct RDS sessions.

In 8.5, the built-in license management interface can be launched as follows:

~~~powershell
& 'C:\Program Files\1cv8\8.5.4.2072\bin\1cv8.exe' /ManageLicenses
~~~

It is useful for checking the visible manager and product. An active client pool of 50 was visible, but the occupied count belongs to the selected manager and cannot be equated with the total number of 1C processes. Licenses, processes, RDS sessions and PostgreSQL connections are not interchangeable units.

A restricted 8.3 technological log captured aggregate LIC events. In one observation interval, there were two seize events and two other events, and zero warnings in the selected filter. The logs were protected by ACLs, with license identifiers excluded from published material. This covers only the configured events, version and observation interval and cannot guarantee the absence of future licensing errors.

At 10 hours and 26 minutes after the cold boot the following were recorded:

- 54 8.3 and 3 8.5 thin-client processes on the shared RDS;
- 22 RDS sessions, of which 19 were active and three disconnected;
- both server platforms, HASP and RMLIC active; NRestarts=0 for the checked units, and license daemon PIDs unchanged;
- the /tmp/.aksusb LISTEN queue held at 0/5.

This confirms operation under the observed real workload, not exhaustion of the 50-license pool, maximum supported load, server license entitlements or immunity to delayed license invalidation. Long-term observation and license-term validation remain necessary.

## 7. COM: different type libraries, overlapping interfaces

The next task was to automate termination of test sessions through Obnovlyator (Обновлятор-1С). The ordinary client and Designer worked with the pilot infobase. Obnovlyator located the cluster manager on 2541 through the agent but reported that the cluster administrator had not authenticated. A separate COM diagnostic from PowerShell failed with 0x8002801D (TYPE_E_LIBNOTREGISTERED) before cluster discovery was confirmed.

These are distinct errors: the first concerns cluster authentication; the second concerns local type library registration or availability. Neither proves the cause of the other.

Inspect in x64 PowerShell without registering DLLs:

~~~powershell
[Environment]::Is64BitProcess
$Key = 'Registry::HKEY_CLASSES_ROOT\V85.COMConnector\CLSID'
if (Test-Path $Key) {
    $Clsid = (Get-Item $Key).GetValue('')
    $Class = "Registry::HKEY_CLASSES_ROOT\CLSID\$Clsid"

    (Get-Item "$Class\InprocServer32").GetValue('')
    if (Test-Path "$Class\TypeLib") {
        $TypeLib = (Get-Item "$Class\TypeLib").GetValue('')
        Test-Path "Registry::HKEY_CLASSES_ROOT\TypeLib\$TypeLib"
    }
}
~~~

V85.COMConnector pointed at the 8.5 comcntr.dll but the corresponding TypeLib registry entry was missing. V83.COMConnector was absent from the merged HKCR view of the inspected user; this is not a conclusion about other users or bitness views.

Next, the embedded type libraries were loaded directly from both DLLs using the Windows API LoadTypeLibEx with REGKIND_NONE (2), reading TYPELIBATTR and the GUID set through ITypeInfo/GetTypeAttr. When implementing this diagnostic with PowerShell 5.1/C#, explicitly qualify System.Runtime.InteropServices.ComTypes structures; duplicate names in .NET Framework can otherwise cause an Add-Type compilation error.

| Parameter | 8.3.27.2325 | 8.5.4.2072 |
| --- | --- | --- |
| TypeLib GUID | Different | Different |
| TypeLib version | 1.0 | 1.0 |
| Architecture | SYS_WIN64 | SYS_WIN64 |
| Interface count | 30 | 35 |
| Intersection of interface GUIDs | 30 | 30 |

Matching GUIDs do not prove binary incompatibility. Microsoft documents, however, that RegisterTypeLib also registers interfaces. RegisterTypeLibForUser scopes the registration to the calling user but does not remove the overlap risk within that user's context. On the shared RDS host, neither regsvr32 for comcntr.dll or radmin.dll nor targeted type library registration in the operational account was performed.

Obnovlyator's December 7, 2026 release notes describe a RAS workaround for the 8.5.4.2072 COM issue; its December 18 notes report restored COM administration in a newer Obnovlyator release. This is a developer report, not validation of the particular installed copy. The final tool acceptance test remains separate.

## 8. RAS: administer without changing COM or permanently exposing a port

The built-in 8.5 server administration interface was used:

~~~powershell
& 'C:\Program Files\1cv8\8.5.4.2072\bin\1cv8.exe' /ManageServers
~~~

It connects to the remote administration server (RAS). In this example the agent is TCP/2540, the cluster manager TCP/2541, and the dedicated RAS TCP/2545. These are three different connection endpoints.

RAS was initially active and listening on all IPv4 addresses at TCP/2545, but RDS could not reach it. The inspection identified two independent controls.

~~~bash
RAS='ras-8.5.4.2072.service'
systemctl show "$RAS" \
  -p MainPID -p ActiveState -p IPAddressAllow -p IPAddressDeny
ss -H -lntp '( sport = :2545 )'

firewall-cmd --get-active-zones
# Inspect the relevant zone's rules locally.
~~~

The original IPAddressAllow contained only loopback, IPAddressDeny blocked other addresses, and a dedicated firewalld allow rule was absent. This was the intended network policy, not a RAS failure.

During the approved maintenance window:

1. Check that there are no unrelated user sessions. Before the first cluster administrator is created, cluster administration may be possible without a password; an IP exception for a shared RDS host is not per-user isolation.
2. Record the effective restrictions, verify the absence of the proposed rule, and capture the RAS and production PIDs. Prepare and validate a local rollback script.
3. Before changing any allow rules, arm a ten-minute transient systemd timer (systemd-run --on-active=10min) to restore the baseline IPAddressAllow and remove only the new rule; verify that the timer is active.
4. Use systemctl set-property --runtime to add a single approved /32 while retaining loopback. Do not change IPAddressDeny.
5. Add a narrow runtime firewalld rich rule with --timeout=600, TCP/2545 and the same source. Verify both controls and unchanged PIDs. Roll back immediately on error.
6. Connect using /ManageServers from the administrative client, complete the operation, close access early and verify the baseline. Firewall expiry provides an independent limit but does not replace the systemd rollback.

This is the verified operational sequence, not a generic access-opening script: use the actual zone and parameters, a tested rollback and an approved source. Do not disable firewalld, SELinux or the entire IPAddressDeny policy. A dedicated administration host is preferable. A runtime systemd drop-in can remain until reboot with the original allowed address set; persistent settings were not changed.

During the exception Test-NetConnection returned True and the interface opened the separate pilot cluster. Afterwards ROLLBACK_STATUS=PASS was recorded with IPAddressAllow limited to loopback. All checked services remained active. There was no need to restart RAS, PostgreSQL, HASP, RMLIC or either platform for this administrative operation.

## 9. Cluster administrator is not an infobase user

The new console contains two administration levels:

~~~text
Central server
  Administrators               (server agent)
  Clusters
    Pilot cluster (2541)
      Cluster administrators   <-- for terminating sessions
      Infobases
        pilot_db
      Sessions
~~~

The pilot had no cluster administrator at the time of connection. Expanding the cluster prompted the creation of one. Two personal password-authenticated accounts were created, for infrastructure administration and the 1C specialist. Separate central-server administrator entries were also created. The need for the second account at this broader level should be reviewed and excessive rights removed after verifying access.

Passwords were entered in the GUI, not on the rac command line, where command-execution auditing and other security telemetry may expose them. A full cluster administrator has rights across all infobases registered in that cluster, not just one. For scheduled unattended jobs, prefer a dedicated service identity and approved secret storage.

Configure Obnovlyator with build 8.5.4.2072, the target app.example.net:2541\pilot_db, agent port 2540 and the pilot cluster administrator credentials. PostgreSQL credentials or an infobase user's password do not replace these. If using RAS instead of COM, approved network access to 2545 is required; that access was closed after the administrative operation and must not be assumed to remain available.

The remaining test is to authenticate Obnovlyator with the designated user and terminate one deliberately created test session with no pending transactions. Production sessions and an actual application update are outside this test.

## 10. Monitoring and outcome

During troubleshooting, a short-window cache-hit decline and an XID age of about 93% of autovacuum_freeze_max_age (200 million) for the oldest databases were also observed. These are separate PostgreSQL health signals, not proof of a licensing fault. Inspect relation ages, confirm backups and plan maintenance; approaching the anti-wraparound autovacuum trigger is not equivalent to immediately reaching the wraparound boundary. No completed VACUUM maintenance is claimed for this case. See [separate cluster monitoring](/notes/monitoring/1c-multi-cluster-prometheus-monitoring/).

| Acceptance item | Status on 2026-12-21 |
| --- | --- |
| Controlled HASP recovery | Passed, queue normalized |
| Guest AVX/AVX2 and 8.5 client launch | Passed |
| Cold boot and 8.3/8.5 logins | Passed |
| Observed real workload | Passed within the described interval |
| RAS and pilot administrator creation | Passed |
| Network restriction restoration | PASS |
| Obnovlyator COM authentication and test session termination | Pending |
| Long-term licensing acceptance and backup restore | Require separate tests |

The engineering outcome was not a wholesale reinstall. Independent problems were isolated, existing licenses preserved from unnecessary changes, shared COM registration left alone, and the original network security model restored. Production infobases were not migrated to 8.5.

## References

- [Previous case: parallel 8.3/8.5 clusters](/notes/applications/1c83-1c85-parallel-clusters-almalinux/)
- [1C: cluster administration](https://v8.1c.ru/platforma/administrirovanie-klastera-serverov/)
- [Obnovlyator: release notes and testing](https://helpme1s.ru/testirovanie-novyx-versij-obnovlyatora)
- [QEMU: CPU models and migration](https://www.qemu.org/docs/master/system/i386/cpu.html)
- [Microsoft: IsProcessorFeaturePresent](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-isprocessorfeaturepresent)
- [Microsoft: WSAECONNREFUSED and other socket errors](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--9000-11999-)
- [Microsoft: IsHungAppWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-ishungappwindow)
- [Microsoft: LoadTypeLibEx](https://learn.microsoft.com/en-us/windows/win32/api/oleauto/nf-oleauto-loadtypelibex)
- [Microsoft: RegisterTypeLib](https://learn.microsoft.com/en-us/windows/win32/api/oleauto/nf-oleauto-registertypelib)
- [Microsoft: RegisterTypeLibForUser](https://learn.microsoft.com/en-us/windows/win32/api/oleauto/nf-oleauto-registertypelibforuser)
- [Linux kernel: Transparent Hugepage Support](https://docs.kernel.org/admin-guide/mm/transhuge.html)
- [systemd: resource control](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html)
- [systemd: systemctl](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)
- [firewalld: firewall-cmd](https://firewalld.org/documentation/man-pages/firewall-cmd)
