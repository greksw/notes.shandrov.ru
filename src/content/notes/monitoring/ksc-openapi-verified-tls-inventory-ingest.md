---
title: "KSC Open API: validating TLS and delivering JSON to an inventory API"
description: "Verify the Kaspersky gateway certificate through an SSH tunnel and ingest reports without storing API credentials on the controller."
category: "Monitoring & Security"
tags: ["kaspersky", "ksc", "tls", "openssl", "python", "ssh", "fastapi", "sqlite", "security"]
published: 2026-10-22
updated: 2026-10-23
status: current
testedOn: ["Kaspersky Security Center 15.1", "Python 3.12", "OpenSSL", "AlmaLinux 9", "FastAPI", "OpenSSH"]
featured: false
lang: "en"
translationKey: "monitoring/ksc-openapi-verified-tls-inventory-ingest"
---

## Verify the peer
The pilot initially used `verify=False` over a local SSH tunnel. We needed certificate validation without replacing KSC certificates or disturbing trust between the Administration Server and Network Agents. Report delivery also had to avoid root SSH and controller-side API tokens.

## Tunnel and SAN
The certificate covered `ksc.example.test` rather than the loopback IP. Test the name without editing DNS:

~~~bash
curl --noproxy '*' \
  --cacert ./trusted-ksc-ca.pem \
  --resolve 'ksc.example.test:13299:127.0.0.1' \
  -o /dev/null -sS \
  -w 'HTTP=%{http_code} TLS=%{ssl_verify_result}\n' \
  'https://ksc.example.test:13299/'
~~~

Look for `ssl_verify_result=0`. An unauthenticated 401 can coexist with valid TLS. If the SDK needs a temporary local mapping to 127.0.0.1, remember that all connections to that name on the controller will use the tunnel address.

## Why curl worked but requests failed
KSC presented two certificates. The leaf had matching subject and issuer names, yet its Authority Key Identifier matched the second certificate's Subject Key Identifier. Trusting the first alone produced:

~~~text
unable to get local issuer certificate
CERTIFICATE_VERIFY_FAILED: self-signed certificate in certificate chain
~~~

Inspect the full chain:

~~~bash
openssl s_client -connect 127.0.0.1:13299 \
  -servername ksc.example.test -showcerts </dev/null
~~~

We verified the leaf fingerprint through an independent administrative channel before trusting the issuer. Never establish trust solely from an unverified connection. Saving the second certificate as trusted-ksc-ca.pem was sufficient here:

~~~bash
openssl verify \
  -CAfile trusted-ksc-ca.pem \
  -verify_hostname ksc.example.test \
  ksc-leaf.pem
~~~

OpenSSL returned OK and Python requests succeeded with `verify="trusted-ksc-ca.pem"` and hostname verification enabled.

## KlAkOAPI
Example placeholders for a separately licensed SDK:

~~~python
from KlAkOAPI.AdmServer import KlAkAdmServer

url = "https://ksc.example.test:13299"
ca_file = "/opt/inventory/certs/trusted-ksc-ca.pem"

server = KlAkAdmServer.Create(
    url,
    user_account,
    password,
    internal_user=False,
    verify=ca_file,
)

# After obtaining a short-lived gateway token:
agent = KlAkAdmServer.CreateGateway(url, gateway_token, ca_file)
~~~

Pass the verification setting to KlAkAdmServer.CreateGateway too. NagRdu.GetCurrentHostState returned HTTP 200 without InsecureRequestWarning. We left the KSC certificates unchanged. Monitor primary and backup certificate expiry and revalidate trust after rotation.

## Local API
Nginx served FastAPI at 127.0.0.1:443 with a corporate certificate. The local receiver reads X-Inventory-Key from root-only configuration.

~~~text
Python / KSC (management host)
  -> ZIP containing JSON
  -> dedicated SSH key
  -> inventory-ingest@inventory.example.test
  -> forced command
  -> root-owned import_ram_stdin.py
  -> HTTPS 127.0.0.1 + SNI + CA verification
  -> FastAPI
  -> SQLite
~~~

Receive JSON on SSH stdin, validate and forward locally. No external HTTPS listener is needed.

## Restrict SSH to one command
Example authorized_keys entry for the unprivileged inventory-ingest user:

~~~text
restrict,command="/usr/bin/sudo -n /usr/local/sbin/inventory-import-ram-stdin" ssh-ed25519 AAAA... example-inventory-ingest
~~~

Replace the placeholder key. The restrict option disables forwarding and PTY allocation. Combine a forced command with narrow sudoers rules:

~~~text
inventory-ingest ALL=(root) NOPASSWD: /usr/local/sbin/inventory-import-ram-stdin ""
~~~

The root-owned importer and module used mode 700, token configuration 600 and sudoers 0440. The SSH user could neither alter the importer nor read the token directly.

~~~bash
ssh -T -i ~/.ssh/inventory_ingest_ed25519 \
  -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes \
  inventory-ingest@inventory.example.test \
  < ram-PC-DEMO-01.json
~~~

Before expanding, restrict source addresses, protect private keys, audit imports, review environment handling and limit receiver and token privileges.

## Result
One host completed collector upload, agent execution, ZIP download, JSON validation, restricted SSH delivery, HTTP 201 stored and SQLite insertion without TLS warnings. Add queueing, concurrency limits, logs, SQLite backups, certificate monitoring and a KSC privilege review before rollout.

## Public implementation
KSC Hardware Inventory v0.2.1 includes verified gateway connections, validation, import, threat analysis and a pilot record. It excludes tokens, private keys, infrastructure certificates and actual inventory.

## References
- [Physical RAM inventory with Kaspersky Security Center 15.1 Open API](/notes/monitoring/ksc-openapi-ram-module-inventory/)
- [KSC Open API error 1184 in NagRdu and ExecuteFileAsync](/notes/monitoring/ksc-openapi-nagrdu-1184-rbac/)
- [KSC Hardware Inventory v0.2.1](https://github.com/greksw/ksc-hardware-inventory)
- [ksc_runner.py](https://github.com/greksw/ksc-hardware-inventory/blob/main/ksc_inventory/ksc_runner.py)
- [import_result.py](https://github.com/greksw/ksc-hardware-inventory/blob/main/ksc_inventory/import_result.py)
- [SECURITY.md](https://github.com/greksw/ksc-hardware-inventory/blob/main/SECURITY.md)
- [VALIDATION.ru.md](https://github.com/greksw/ksc-hardware-inventory/blob/main/VALIDATION.ru.md)
- [Kaspersky Security Center 15.1](https://support.kaspersky.com/help/KSC/15.1/en-US/)
- [OpenSSH authorized_keys](https://man.openbsd.org/sshd.8)
- [Python requests: SSL certificates](https://requests.readthedocs.io/en/latest/user/advanced/#ssl-cert-verification)
