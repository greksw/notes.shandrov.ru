---
title: "Wazuh 4.14 admin recovery: HTTP 429, JVM heap pressure and a failed Indexer restart"
description: "How to distinguish a failed security backup from a password problem and restore Dashboard access on an all-in-one AlmaLinux 9 host."
category: "Monitoring & Security"
tags: ["wazuh", "opensearch", "wazuh-indexer", "almalinux", "security", "jvm", "troubleshooting", "runbook"]
published: 2026-10-17
updated: 2026-10-17
status: current
testedOn: ["Wazuh 4.14.9", "OpenSearch 2.19.6", "AlmaLinux 9", "All-in-one deployment"]
featured: false
lang: "en"
translationKey: "monitoring/wazuh-admin-password-recovery"
---

## Context
Dashboard rejected the saved password. The supported recovery tool stopped at the backup stage:

~~~text
INFO: Updating the internal users.
ERROR: The backup could not be created
~~~

We found two unrelated problems. Indexer had almost exhausted its JVM heap and OpenSearch could not traverse a temporary backup directory. We restored Indexer before changing credentials.

This anonymized case covers Wazuh 4.14.9 and OpenSearch 2.19.6 on AlmaLinux 9 with Manager, Indexer, Dashboard and Filebeat together. Distributed installations need additional credential updates on dependent nodes.

## 01 / Identify the account
The Dashboard `admin` account belongs to Indexer and OpenSearch Security. Linux root and the Wazuh Server API accounts wazuh and wazuh-wui are separate. Target admin only. Do not use `--change-all` for a single account.

## 02 / Read-only baseline
As root:

~~~bash
rpm -q wazuh-manager wazuh-indexer wazuh-dashboard

systemctl is-active \
  wazuh-manager wazuh-indexer wazuh-dashboard filebeat

free -h
swapon --show
df -h /etc/wazuh-indexer
df -i /etc/wazuh-indexer

grep -nE '^[[:space:]]*-Xm[sx]' \
  /etc/wazuh-indexer/jvm.options

curl -ksS --connect-timeout 5 -o /dev/null \
  -w 'HTTP %{http_code}\n' \
  https://127.0.0.1:9200/
~~~

Check whether the listener is loopback-only:

~~~bash
grep -n '^network.host:' /etc/wazuh-indexer/opensearch.yml
ss -lntp | grep ':9200'
~~~

| Unauthenticated result | Meaning |
| --- | --- |
| 401 | API requires authentication. The password has not been tested. |
| 429 | Request rejected, possibly by a circuit breaker. |
| 503 | Components may still be starting. |
| 000 | No valid HTTP response. Inspect curl diagnostics and logs. |

A brief 503 during startup does not justify repeated restarts.

## 03 / Isolate the backup failure
The tool calls securityadmin.sh to export OpenSearch Security settings. Run just the export into a protected directory outside /etc/wazuh-indexer:

~~~bash
BACKUP_DIR=$(mktemp -d /root/wazuh-security-backup.XXXXXX)

JAVA_HOME=/usr/share/wazuh-indexer/jdk \
OPENSEARCH_CONF_DIR=/etc/wazuh-indexer \
/usr/share/wazuh-indexer/plugins/opensearch-security/tools/securityadmin.sh \
  -backup "$BACKUP_DIR" \
  -icl -p 9200 -nhnv \
  -cacert /etc/wazuh-indexer/certs/root-ca.pem \
  -cert /etc/wazuh-indexer/certs/admin.pem \
  -key /etc/wazuh-indexer/certs/admin-key.pem \
  -h 127.0.0.1

RC=$?
echo "SECURITYADMIN EXIT CODE: $RC"
test "$RC" -eq 0 && test -s "$BACKUP_DIR/internal_users.yml" \
  && echo "SECURITY BACKUP: OK"
~~~

Use 127.0.0.1 only with a local listener. Verify certificate paths and protect internal_users.yml and backups. Here the command exited 255:

~~~text
HTTP/1.1 429 Too Many Requests
circuit_breaking_exception
[parent] Data too large
memory required: 976.6 MiB
memory limit:    972.7 MiB
~~~

Indexer rejected `/_plugins/_security/whoami` because of JVM pressure. Disk space and password parsing were unrelated.

## 04 / Size the heap
Initial jvm.options:

~~~text
-Xms1024m
-Xmx1024m
~~~

Recurring wazuh-cluster.log entries:

~~~text
attempting to trigger G1GC due to high heap usage
GC did not bring memory usage down
~~~

After garbage collection, 965–985 MiB of 1024 MiB remained occupied. This VM had about 11 GiB RAM and enough headroom for a 2 GiB heap alongside Manager, Dashboard, Filebeat and the OS. Size each installation separately.

Before changing anything:

~~~bash
cp -a /etc/wazuh-indexer/jvm.options \
  "/etc/wazuh-indexer/jvm.options.bak.$(date +%Y%m%d-%H%M%S)"
~~~

For the original 1024m settings only:

~~~bash
sed -i \
  -e 's/^-Xms1024m$/-Xms2048m/' \
  -e 's/^-Xmx1024m$/-Xmx2048m/' \
  /etc/wazuh-indexer/jvm.options

grep -nE '^[[:space:]]*-Xm[sx]' \
  /etc/wazuh-indexer/jvm.options
~~~

Expected:

~~~text
-Xms2048m
-Xmx2048m
~~~

Match initial and maximum sizes. Schedule a maintenance window because search and Dashboard may be unavailable.

~~~bash
systemctl restart wazuh-indexer
systemctl status wazuh-indexer --no-pager -l
~~~

## 05 / AccessDeniedException during startup
The first restart failed:

~~~text
org.opensearch.bootstrap.BootstrapException:
java.nio.file.AccessDeniedException: /etc/wazuh-indexer/backup
~~~

A root-owned backup remained inside the configuration tree. Mode 0600 lacked directory traversal permission. Mode 0700 still excluded the wazuh-indexer user. OpenSearch traverses this tree on startup.

Do not grant recursive 777 or indiscriminately change ownership. Preserve the backup outside the tree:

~~~bash
install -d -m 700 /root/wazuh-indexer-backups

if [ -d /etc/wazuh-indexer/backup ]; then
  mv -v /etc/wazuh-indexer/backup \
    "/root/wazuh-indexer-backups/backup-$(date +%Y%m%d-%H%M%S)"
fi

systemctl reset-failed wazuh-indexer
systemctl start wazuh-indexer
~~~

Inspect the first error if startup fails:

~~~bash
journalctl -u wazuh-indexer -n 100 --no-pager -l
tail -n 100 /var/log/wazuh-indexer/wazuh-cluster.log
~~~

The service started after the move and restarted successfully with the larger heap. The failure came from backup permissions.

## 06 / Verify Indexer before resetting credentials

~~~bash
systemctl is-active \
  wazuh-manager wazuh-indexer wazuh-dashboard filebeat

curl -ksS --connect-timeout 5 -o /dev/null \
  -w 'HTTP %{http_code}\n' \
  https://127.0.0.1:9200/

grep -nE '^[[:space:]]*-Xm[sx]' \
  /etc/wazuh-indexer/jvm.options
~~~

Security export now succeeded:

~~~text
Connected as "CN=admin,OU=Wazuh,O=Wazuh,L=California,C=US"
OpenSearch Version: 2.19.6
Clusterstate: GREEN
SUCC: Configuration for 'internalusers' stored ...
SECURITYADMIN EXIT CODE: 0
SECURITY BACKUP: OK
~~~

CN=admin identifies the certificate subject. It does not validate the Dashboard password.

## 07 / Reset admin only
After confirming the backup:

~~~bash
bash /usr/share/wazuh-indexer/plugins/opensearch-security/tools/wazuh-passwords-tool.sh \
  -u admin
~~~

The tool returned:

~~~text
INFO: Updating the internal users.
INFO: A backup of the internal users has been saved ...
INFO: The filebeat.yml file has been updated to use the Filebeat Keystore username and password.
WARNING: Password changed. Remember to update the password in the Wazuh dashboard, Wazuh server, and Filebeat nodes if necessary, and restart the services.
~~~

Keep the password in a secrets manager. Never publish it, private keys or internal_users.yml. Command-line passwords can leak through history or process listings. Check options for your installed version.

Recheck /etc/wazuh-indexer/backup after the tool runs. Move any inaccessible temporary backup out of the configuration tree. Leave internalusers-backup alone unless necessary.

## 08 / Verify authentication and delivery
Curl prompts for the password interactively:

~~~bash
curl -ksS -u admin \
  'https://127.0.0.1:9200/_plugins/_security/authinfo?pretty'

curl -ksS -u admin \
  'https://127.0.0.1:9200/_cluster/health?pretty'
~~~

We also confirmed a browser login. Check the other components:

~~~bash
systemctl is-active \
  wazuh-manager wazuh-indexer wazuh-dashboard filebeat

filebeat test output -c /etc/filebeat/filebeat.yml
journalctl -u filebeat -n 60 --no-pager
~~~

If ingestion fails, compare the Filebeat keystore with the active configuration and restart only the affected service. Follow the distributed procedure on every relevant node where applicable.

## 09 / Checklist
- [ ] All services active and Indexer answering over HTTPS.
- [ ] Appropriate heap and no persistent 429 responses.
- [ ] Verified, protected Security backup outside the configuration tree.
- [ ] New password stored securely and Dashboard login verified.
- [ ] Filebeat delivering events and Manager receiving agents.
- [ ] No secrets or internal identifiers in shared diagnostics.

## Conclusion
The circuit breaker prevented the export. Directory permissions separately prevented startup. Stabilize Indexer, back up Security, reset the intended account and verify both login and delivery.

## References
- [Wazuh: Password management](https://documentation.wazuh.com/current/user-manual/user-administration/password-management.html)
- [Wazuh: Wazuh indexer tuning](https://documentation.wazuh.com/current/user-manual/wazuh-indexer/wazuh-indexer-tuning.html)
- [Wazuh: Remote upgrading of agents](https://documentation.wazuh.com/current/user-manual/agent/agent-management/remote-upgrading/upgrading-agent.html)
