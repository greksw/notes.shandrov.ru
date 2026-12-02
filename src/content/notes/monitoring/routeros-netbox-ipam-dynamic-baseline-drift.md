---
title: "RouterOS and NetBox IPAM: investigating drift after a DHCP client is disabled"
description: "Production case: diagnosing approved_dynamic_missing, verifying WAN addressing, safely updating the baseline and resolving the Prometheus alert."
category: "Monitoring & Security"
tags: ["mikrotik", "routeros", "netbox", "ipam", "dhcp", "prometheus", "alertmanager", "systemd"]
published: 2026-12-02
updated: 2026-12-02
status: current
testedOn: ["RouterOS 7", "NetBox", "Python 3.11", "systemd", "Node Exporter", "Prometheus", "Alertmanager"]
featured: false
lang: en
translationKey: "monitoring/routeros-netbox-ipam-dynamic-baseline-drift"
---

## Context

A daily read-only RouterOS–NetBox IPAM audit detected drift and triggered RouterOSIPAMDrift at warning severity. Repeated Alertmanager notifications indicated an ongoing condition, not necessarily new configuration changes.

Unlike the earlier [read-only audit deployment](/notes/monitoring/routeros-netbox-ipam-drift-ssh-readonly/) and [monitoring setup](/notes/monitoring/routeros-netbox-ipam-prometheus-alerting/), this case covers operational investigation after a DHCP client was disabled.

Production hostnames, interface names, deployment identifiers, addresses and domains are anonymized. The 192.0.2.0/24 range is used for documentation only. Audit counts are retained.

## 1. Identify the discrepancy

On the audit host:

~~~bash
systemctl list-timers --all netbox-routeros-ipam.timer
systemctl status netbox-routeros-ipam.service --no-pager -l
journalctl -u netbox-routeros-ipam.service -n 40 --no-pager
cat /var/lib/node_exporter/textfile_collector/netbox-routeros-ipam.prom
~~~

The oneshot service invokes a Python exporter. Exit code 1 represents DRIFT; with SuccessExitStatus=1, systemd treats the audit as completed while the metric remains nonzero. Exit code 2 represents an execution error. An inactive (dead) oneshot after completion is normal.

From the reviewed audit installation directory:

~~~bash
/usr/bin/python3.11 -m routeros.run_local_audit
~~~

Observed result:

~~~text
ROUTEROS IPAM AUDIT: DRIFT
Differences: 1
Categories: {"approved_dynamic_missing": 1}
~~~

| Object | RouterOS | NetBox / baseline |
| --- | ---: | ---: |
| VLANs | 24 | 24 |
| Static IPv4 addresses | 38 | 38 |
| Dynamic IPv4 addresses | 0 | 1 |

Matching counts alone do not prove identical records; the audit identified no other discrepancy in this case.

## 2. Inspect the WAN without modifying it

Do not enable DHCP or clear the baseline before identifying the cause. Read-only RouterOS commands:

~~~text
/interface print detail where name="WAN-EXAMPLE"
/interface ethernet monitor WAN-EXAMPLE once
/ip dhcp-client print detail where interface="WAN-EXAMPLE"
/ip address print detail where interface="WAN-EXAMPLE"
/ip route print detail where dst-address=0.0.0.0/0
~~~

The link was up at 100 Mbps full duplex, the DHCP client was disabled/stopped, static addresses remained configured and a route through the static gateway was active.

The expected dynamic address no longer matched the operating configuration. Link and route state alone do not establish end-to-end internet connectivity, application availability or failover readiness. Validate these independently.

If DHCP remains required by design, a missing lease should be investigated and recovered rather than removed from the baseline. The following change is appropriate only after confirming the intended static addressing policy.

## 3. Update the baseline safely

There was a single approved_dynamic entry. Removing the verified obsolete pair left an empty expected dynamic-address list. In this implementation, that does not disable detection of unexpected dynamic addresses.

Illustrative configuration fragment:

~~~json
{
  "approved_dynamic": [
    {"address": "192.0.2.20/24", "interface": "WAN-EXAMPLE"}
  ]
}
~~~

This is not a complete configuration file. Preserve all other fields. Adapt the paths and expected address/interface pair to the reviewed installation. This example assumes one obsolete entry, a regular root-owned file and an auditor exposing validate_config.

~~~bash
bash <<'BASH'
set -euo pipefail
umask 077

CFG=/etc/netbox-inventory/routeros-ipam.json
DIR=/opt/netbox-inventory-toolkit-REVIEWED_SHA
BACKUP="$CFG.bak.$(date +%Y%m%d-%H%M%S)"

cd "$DIR"
test -f "$CFG" && test ! -L "$CFG"
jq -e '.approved_dynamic == [
  {"address":"192.0.2.20/24","interface":"WAN-EXAMPLE"}
]' "$CFG" >/dev/null

cp -a -- "$CFG" "$BACKUP"
TMP=$(mktemp "$CFG.XXXXXX")
trap 'rm -f -- "$TMP"' EXIT
cp -a -- "$CFG" "$TMP"
jq '.approved_dynamic = []' "$BACKUP" > "$TMP"

/usr/bin/python3.11 - "$TMP" <<'PY'
import json
import sys
from routeros.run_local_audit import validate_config
with open(sys.argv[1]) as f:
    validate_config(json.load(f))
print("CONFIG_VALIDATION=OK")
PY

cmp -s "$CFG" "$BACKUP"
mv -f -- "$TMP" "$CFG"
BASH
~~~

Preserve permissions and SELinux context where applicable. Prevent concurrent configuration writers. Never publish the live configuration, SSH private keys or API tokens. If other approved_dynamic entries exist, the example intentionally stops; edit only the specifically approved record.

The metadata copy can restore the baseline if necessary, but restoring an obsolete expectation will recreate drift. Neither RouterOS nor NetBox was modified during this remediation.

## 4. Validate the audit and metric freshness

From the audit installation directory:

~~~bash
/usr/bin/python3.11 -m routeros.run_local_audit
systemctl start netbox-routeros-ipam.service
journalctl -u netbox-routeros-ipam.service -n 10 --no-pager
grep -v '^#' /var/lib/node_exporter/textfile_collector/netbox-routeros-ipam.prom
~~~

Observed result:

~~~text
ROUTEROS IPAM AUDIT: CLEAN
Differences: 0
Categories: {}

netbox_routeros_ipam_audit_status 0
netbox_routeros_ipam_audit_differences 0
netbox_routeros_ipam_audit_routeros_dynamic_ipv4 0
~~~

VLAN and static address counts were unchanged. Check audit timestamps and successful collection as well as zero discrepancy counts.

Verify Prometheus and Alertmanager using the actual configured endpoints:

~~~bash
PROM=http://192.0.2.10:9090
AM=http://127.0.0.1:9093
curl -fsS "$PROM/-/healthy"
curl -fsS "$PROM/api/v1/alerts" |
    jq '[.data.alerts[] | select(.labels.alertname | test("IPAM"; "i"))]'
curl -fsS "$AM/api/v2/alerts" |
    jq '[.[] | select(.labels.alertname | test("IPAM"; "i"))]'
~~~

Prometheus in this case listened on a management address only; localhost:9090 returned Connection refused despite a running service. Inspect ss -lntp and systemctl show prometheus -p ExecStart rather than changing the listening address solely for diagnostics.

The final checks found no IPAM alert in either API. Delivery of a separate RESOLVED message to the recipient was not independently verified.

## 5. Operational lessons

- Separate expected address configuration and DHCP lease state from WAN reachability monitoring.
- Keep the audit read-only and baseline changes subject to manual approval.
- Include discrepancy categories and safe diagnostic context in notifications without exposing secrets or introducing unbounded metric cardinality.
- Monitor freshness and collection errors independently from drift.
- Verify both the audit log and the Prometheus/Alertmanager state after remediation.

The audit ran daily. A 15-minute interval and more detailed notifications were proposed, but neither was implemented during this incident.

## Documentation and related material

- [RouterOS DHCP](https://help.mikrotik.com/docs/spaces/ROS/pages/24805500/DHCP)
- [NetBox IPAM](https://netbox.readthedocs.io/en/stable/features/ipam/)
- [Safe production rollout of the IPAM auditor](/notes/monitoring/routeros-netbox-ipam-safe-production-rollout/)
- [netbox-inventory-toolkit](https://github.com/greksw/netbox-inventory-toolkit)
