---
title: "1C:Enterprise 8.3 and 8.5 on one AlmaLinux host: parallel clusters and a controlled pilot"
description: "A case study on running 8.3.27 and 8.5.4 side by side with separate systemd instances, ports, state, administration, licensing checks and RDS client validation."
category: "Applications & Services"
tags: ["1c","almalinux","systemd","postgres-pro","rds","licensing","migration","operations"]
published: 2026-12-19
updated: 2026-12-21
status: current
testedOn: ["AlmaLinux 9","1C:Enterprise 8.3.27.2325","1C:Enterprise 8.5.4.2072","Postgres Pro 1C 17","Windows Server 2022 RDS"]
featured: false
lang: en
translationKey: "applications/1c83-1c85-parallel-clusters-almalinux"
---

## Context and objective

An existing client-server 1C:Enterprise 8.3 deployment was running on a Linux host. Its baseline is documented in the [1C, Postgres Pro and Apache deployment note](/notes/applications/1c8-postgres-apache-almalinux/).

In December 2026, I needed to prepare a separate 1C 8.5 instance beside it for platform validation, without interrupting the existing cluster, replacing its server and client components, or reinitializing the database service.

The task was to make two platform versions coexist on one OS with distinct processes, ports, working directories and client connections. It was not a bulk migration of production infobases to 8.5.

Host and infobase names, addresses, license identifiers, secrets and internal access policies are not disclosed.

## 1. Baseline and target architecture

The validated AlmaLinux 9 environment had the following arrangement:

| Parameter | Existing 8.3 | New 8.5 pilot |
| --- | --- | --- |
| Platform build | 8.3.27.2325 | 8.5.4.2072 |
| systemd instance | default | pilot |
| Server agent | TCP/1540 | TCP/2540 |
| Cluster manager | TCP/1541 | TCP/2541 |
| Working-process range | TCP/1560–1591 | TCP/2560–2591 |
| Cluster working directory | Existing, unchanged | Separate directory |
| Client environment | Windows Server 2022 RDS | Same RDS, separate client |

Postgres Pro 1C 17 remained an independent service. Adding 8.5 did not require database service reinitialization.

The port values are case-specific, not universal defaults for every deployment. A working-process range does not imply that all 32 ports must have listeners at any given time.

~~~text
Windows Server / RDS
  |
  +-- client 8.3 --> app.example.net:1541 --> 1C 8.3 cluster
  |                                          own registry
  |
  +-- client 8.5 --> app.example.net:2541 --> 1C 8.5 cluster
                                             own registry
                    |
                    +-- Postgres Pro 1C 17
                        distinct infobase/database mappings
~~~

app.example.net is an illustrative name. Both clusters share one OS host; process separation is not high availability or protection from a host failure. CPU, memory, storage, network and database service remain shared resources.

## 2. Installed packages are not running clusters

Multiple builds may exist under /opt/1cv8/x86_64, but the newest directory is not necessarily the runtime serving an infobase.

Start with read-only inventory:

~~~bash
rpm -qa | grep -Ei '1c-enterprise|1cv8'

systemctl list-unit-files 'srv1cv8*' --no-pager
systemctl list-units 'srv1cv8*' --all --no-pager

find /opt/1cv8/x86_64 -maxdepth 2 -type f \
  \( -name ragent -o -name rmngr -o -name rphost \) -print
~~~

The two service instances used in this case were:

~~~text
srv1cv8-8.3.27.2325@default.service
srv1cv8-8.5.4.2072@pilot.service
~~~

Record unit identity, build and instance purpose. Use service templates and parameters supplied or documented for the installed build.

Before installing new RPMs, check vendor support for the OS, database, client, application configuration and licensing, as well as dependency changes. Do not automatically replace the established server runtime during a pilot.

## 3. Separate effective configuration and state

For each instance, validate:

- the exact ragent executable path and corresponding platform binaries;
- non-overlapping agent, cluster manager and worker port ranges;
- a unique cluster registry/working directory accessible to the service account.

In the case described, the 8.5 pilot used independent state:

~~~text
/opt/1cv8/x86_64/8.3.27.2325/  — existing binaries
/opt/1cv8/x86_64/8.5.4.2072/   — new binaries

existing 8.3 registry          — unchanged
/var/lib/1c/cluster85/          — separate pilot state
~~~

Do not copy the registry of an active cluster as a shortcut to creating another instance. It is not a disposable cache. Deleting or concurrently sharing it can compromise cluster configuration and availability.

Inspect the effective configuration locally with systemctl cat and systemctl show. Publish selected safe properties rather than full command lines or environments:

~~~bash
for unit in \
  'srv1cv8-8.3.27.2325@default.service' \
  'srv1cv8-8.5.4.2072@pilot.service'
do
  systemctl show "$unit" \
    -p LoadState -p ActiveState -p SubState \
    -p UnitFileState -p MainPID -p FragmentPath
done
~~~

Before changing a vendor unit, save the effective settings and a backup. Prefer supported instance-specific overrides or documented environment mechanisms over editing RPM-owned files in place.

Variable names and startup parameters may differ between 8.3 and 8.5. This article deliberately does not offer a universal 8.5 unit file.

## 4. Verify actual processes and listeners

Two active units alone do not establish separation: their process names are identical across builds.

A local administrator can map PIDs to actual executables without printing entire command lines:

~~~bash
for name in ragent rmngr rphost; do
  for pid in $(pgrep -x "$name" || true); do
    printf '%s %s ' "$name" "$pid"
    sudo readlink "/proc/$pid/exe" || true
  done
done
~~~

A process may exit between discovery and inspection; repeat a bounded check rather than infer its state from a stale PID.

The real validation identified ragent, rmngr and rphost processes from both installation trees:

~~~text
/opt/1cv8/x86_64/8.3.27.2325/ragent
/opt/1cv8/x86_64/8.3.27.2325/rmngr
/opt/1cv8/x86_64/8.3.27.2325/rphost

/opt/1cv8/x86_64/8.5.4.2072/ragent
/opt/1cv8/x86_64/8.5.4.2072/rmngr
/opt/1cv8/x86_64/8.5.4.2072/rphost
~~~

Inspect the socket layer separately:

~~~bash
sudo ss -lntp | grep -E \
  ':(1540|1541|2540|2541|2545|15[6-8][0-9]|159[01]|25[6-8][0-9]|259[01])([[:space:]]|$)'
~~~

For mandatory listeners, verify port number, owning PID, executable version and service instance. A process binding a port reserved for the other instance is a stop condition until the effective configuration is reconciled.

## 5. Administrative and network access

A separate RAS instance was used for the 8.5 cluster:

~~~text
ras-8.5.4.2072.service
administrative listener: TCP/2545
~~~

RAS is a remote administration service, not a normal user connection port. Use a compatible rac from the relevant platform directory and consult that build's rac help.

Scope network access by purpose:

| Flow | Requirement |
| --- | --- |
| RDS → 8.5 application server | Only approved 2540/2541 and 2560–2591 access according to the design |
| Administrative host → RAS | Trusted administration source only (2545 here) |
| 1C → Postgres Pro | Only required database access paths |
| Ordinary client networks → RAS / PostgreSQL | No access without a specific requirement |

Local listeners must be distinguished from actual client reachability. From Windows PowerShell:

~~~powershell
Test-NetConnection app.example.net -Port 1541
Test-NetConnection app.example.net -Port 2541
~~~

These only test TCP. Check observed working-process ports on the approved route as appropriate. Do not broaden firewall access to an entire network or the Internet.

## 6. Licensing is a separate acceptance layer

Clients connected from a dedicated Windows/RDS server. The original requirement was to retain the existing licensing arrangement, not to migrate license keys into the new Linux instance.

Checks confirmed the active HASP service and the 8.5 RMLIC component on Linux. RAS and RMLIC processes and listeners were inspected, and RMLIC ran as a version-specific service.

However, a reachable TCP/1947 endpoint, an rmlic process or a local listener does not establish the source, type or available count of client and server licenses. A successful login confirms the tested connection, not licensing capacity under maximum simultaneous load.

A separate licensing acceptance should verify:

- the client license acquisition component and location;
- server licensing for the selected platform and permitted concurrent deployment;
- evidence from supported administration tools without exposing PINs, registration numbers or key content;
- real logins from both versioned clients and an agreed concurrency test.

The active components and working client connections were confirmed here. The exact license allocation mechanism is not claimed as proven.

## 7. Windows/RDS clients

Separate the client-build selection as well as the infobase connection target.

Both client connections were checked, and a dedicated 8.3 shortcut was restored for the established environment. This avoids accidentally initiating the 8.5 runtime through a shared launcher.

Illustrative targets:

~~~text
8.3 client -> app.example.net:1541 -> approved legacy infobase
8.5 client -> app.example.net:2541 -> separate pilot infobase
~~~

Before registering a pilot infobase, establish the DBMS and exact database mapping. Do not register a live database in two different-version clusters to obtain a quick test. Configuration-upgrade experiments should use a separate restored database with restricted integrations and scheduled jobs.

Both client checks succeeded in this case. That does not establish that every business operation or application migration is complete.

## 8. Acceptance and rollback

After configuration, both instances were active and enabled. Their expected executables and listeners were identified. The existing Postgres Pro service was not restarted during the deployment phase described here. In a subsequent restart check, the user confirmed that both versions started.

For repeatable acceptance, inspect:

~~~bash
systemctl is-enabled 'srv1cv8-8.3.27.2325@default.service'
systemctl is-enabled 'srv1cv8-8.5.4.2072@pilot.service'
systemctl is-active 'srv1cv8-8.3.27.2325@default.service'
systemctl is-active 'srv1cv8-8.5.4.2072@pilot.service'
systemctl is-active postgrespro-1c-17.service
~~~

After a controlled restart of one instance, recheck its processes, listeners, administration endpoint, client login and monitoring. A full OS boot test is a separate scheduled operation; a successful service restart alone is not a cold boot test.

If the pilot is not accepted, restrict rollback to that new instance. Coordinate its sessions and jobs first, then restore only changed 8.5 settings and dedicated access rules. Keep the 8.3 state, established database, existing RDS clients and licenses intact. Removing a new infobase or database requires its own approval and recovery plan.

## Outcome

The working parallel environment was established:

- two exact platform builds active concurrently;
- separated ports and state directories;
- actual binaries mapped to their instances;
- Windows/RDS client connections verified;
- subsequent restart behavior confirmed;
- existing Postgres Pro preserved without a restart during deployment.

The next stage is [separate cluster and component monitoring with Prometheus](/notes/monitoring/1c-multi-cluster-prometheus-monitoring/).

Full infobase migration, load testing, comprehensive licensing acceptance and testing of application integrations remain separate work.


Follow-up case (2026-12-21): [troubleshooting hangs, CPU, licensing, COM and RAS after the parallel deployment](/notes/applications/1c83-1c85-parallel-troubleshooting/).

## References

- [1C:Enterprise 8 + Postgres Pro 1C + Apache on AlmaLinux](/notes/applications/1c8-postgres-apache-almalinux/)
- [1Ci: server port configuration](https://kb.1ci.com/1C_Enterprise_Platform/FAQ/Administration/Server/Ports_setup_for_1C_Enterprise_server/?language=en)
- [1Ci Support: platform documentation and support](https://support.1ci.com/en/)
- [Postgres Pro: configuration for 1C](https://postgrespro.ru/docs/enterprise/17/config-one-c)
