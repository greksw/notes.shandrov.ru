---
title: "KSC Open API error 1184 in NagRdu and ExecuteFileAsync"
description: "Diagnose access denied with PxgError and CheckActionState, distinguish two ACL scopes and avoid duplicate execution."
category: "Monitoring & Security"
tags: ["kaspersky", "ksc", "openapi", "rbac", "nag-rdu", "troubleshooting", "automation"]
published: 2026-10-22
updated: 2026-10-23
status: current
testedOn: ["Kaspersky Security Center 15.1", "KlAkOAPI 1.0.0.0", "Python 3.12"]
featured: false
lang: "en"
translationKey: "monitoring/ksc-openapi-nagrdu-1184-rbac"
---

## Gateway connected, diagnostics denied
Our RAM inventory pilot authenticated, identified one computer and obtained a gateway token. Yet `NagRdu.GetCurrentHostState()` returned 1184.

~~~text
KSC connected: True
Matches: 1
Gateway prepared: YES
Gateway connected: True
NagRdu.GetCurrentHostState(): Error code 1184
~~~

Gateway connectivity does not confer operation-specific rights. We used a dedicated KSC service account and reviewed the Administration Server and device group ACLs in MMC. Windows domain administration does not imply KSC administration. We kept two-factor authentication enabled.

## Initial checks
We verified the role, inheritance and exact Host ID, then compared the sequence against the SDK:

~~~python
location = KlAkCgwHelper(server).GetNagentLocation(host_id).RetVal()
token = KlAkGatewayConnection(server).PrepareGatewayConnection(
    [paramParams(location)]
).OutPar("wstrAuthKey")
agent = KlAkAdmServer.CreateGateway(ksc_url, token, ca_file)
~~~

Adding `server.Disconnect()` before `CreateGateway()` did not fix the authorization failure.

## Read PxgError
HTTP 200 carried a JSON application error. Log only code, module, file, line and message. Never print authorization headers or gateway tokens.

~~~text
Access is denied. Account "<service-user>" doesn't have enough rights
{Read, Write, Execute, CreateTunnel}
from area {...|FUNC_AREA_CONNECTIVITIES}
~~~

The state check passed after the permitted device scope received the requested Connectivity rights. KSC 15.1 checked CreateTunnel even though the client used PrepareGatewayConnection instead of a separate TCP tunnel.

## ExecuteFileAsync has a second permission check
Upload succeeded and execution returned an Action ID, but polling reported:

~~~text
ASYNC FINALIZED: True
ASYNC SUCCEEDED: False
ASYNC STATE CODE: 0
ERROR DESCRIPTION: Доступ запрещен.
ERROR CODE: 1184
~~~

Inspect `pStateData` and nested `KLBLAG_ERROR_INFO`. The value `lStateCode=0` alone is inconclusive.

~~~text
KLBLAG_ERROR_MODULE: KLSTD
KLBLAG_ERROR_FNAME: .../transport/avt/access_check_impl.cpp
KLBLAG_ERROR_MSG: Access is denied. Account "<service-user>"
doesn't have enough rights {Read, Write, Execute}
from area {...|FUNC_AREA_COMMON}
~~~

This referred to basic functionality under Common. We confirmed effective ACLs and repeated the test successfully.

| Operation | Functional area | Rights requested in this pilot |
| --- | --- | --- |
| NagRdu access | FUNC_AREA_CONNECTIVITIES | Read, Write, Execute, CreateTunnel |
| Asynchronous execution | FUNC_AREA_COMMON | Read, Write, Execute |

Check server and device group scope, inheritance and explicit denies. Avoid blanket grants or a full administrator role.

## Track asynchronous work
Save the Action ID and poll CheckActionState until finalization. Never retry automatically when the first invocation may already have run.

~~~python
state = checker.CheckActionState(action_id)
finalized = bool(state.OutPar("bFinalized"))
succeeded = bool(state.OutPar("bSuccededFinalized"))

if finalized and not succeeded:
    details = state.OutPar("pStateData")
    # Inspect KLBLAG_ERROR_INFO.
    # Request acceptance alone does not prove success.
~~~

In this SDK lNextCheckDelay is in milliseconds. Set a total timeout and log state transitions.

## Operational limits
Restrict sensitive Write, Execute and CreateTunnel privileges to a dedicated account and the smallest device scope. Assess any global grant separately. Our pilot enforced one Windows host GUID and verified upload, PowerShell execution, report download and SQLite persistence. Fleet deployment remains untested.

## Reproducing the pilot
The hardware inventory repository contains the Python orchestrator, GUID checks, gateway handling, execution tracking and security notes. Confirm the required rights against your own KSC response.

## References
- [Physical RAM inventory with Kaspersky Security Center 15.1 Open API](/notes/monitoring/ksc-openapi-ram-module-inventory/)
- [KSC Open API: validating TLS and delivering JSON to an inventory API](/notes/monitoring/ksc-openapi-verified-tls-inventory-ingest/)
- [ksc hardware inventory](https://github.com/greksw/ksc-hardware-inventory)
- [ksc_runner.py](https://github.com/greksw/ksc-hardware-inventory/blob/main/ksc_inventory/ksc_runner.py)
- [README.ru.md](https://github.com/greksw/ksc-hardware-inventory/blob/main/README.ru.md)
- [SECURITY.md](https://github.com/greksw/ksc-hardware-inventory/blob/main/SECURITY.md)
- [Kaspersky Security Center: Online Help](https://support.kaspersky.com/help/KSC/15.1/en-US/)
- [KSCAPI](https://support.kaspersky.com/help/KSC/15.1/KSCAPI/)
