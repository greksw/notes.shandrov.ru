---
title: "Deploying a self-hosted Forgejo Git server on AlmaLinux 10: Ansible, PostgreSQL and Caddy"
description: "A practical Forgejo 15 deployment with PostgreSQL, HTTPS through Caddy, signed binary verification, separate Ansible roles and controlled acceptance."
category: "Automation & Configuration"
tags: ["forgejo","git","almalinux","ansible","postgresql","caddy","tls","security","prometheus"]
published: 2026-12-18
updated: 2026-12-18
status: current
testedOn: ["AlmaLinux 10.3","Proxmox VE / KVM","Ceph","Forgejo 15.0.13","PostgreSQL 18.7","Caddy","Ansible Core 2.22.1"]
featured: false
lang: en
translationKey: "automation/forgejo-almalinux-ansible-postgresql-caddy"
---

## Objective and scope

The infrastructure needed a self-hosted Git service for Ansible roles, operational scripts, configuration templates and documentation, with change history and a path towards reviewable infrastructure code.

Forgejo was selected as a self-hosted Git platform with a web interface and pull requests. A complex CI/CD platform was not required for the first node. The service was deployed on a dedicated Linux VM with PostgreSQL and Caddy, using the modernized Ansible controller.

**Verified on 17 December 2026:** preparation and deployment of PostgreSQL 18.7, creation of the application database, installation of Forgejo 15.0.13 after binary signature verification, HTTPS configuration through Caddy, SSH/firewall checks, HTTPS health from the controller and deployment of baseline observability components. A VM backup to Proxmox Backup Server was also completed.

**Scope limitations:** this is a validated pilot, not a load-tested production service. The available results do not establish a complete Git clone/push cycle over HTTPS and SSH, a recovery test or complete monitoring acceptance. Real hostnames, addresses, certificate SANs, ACLs, credentials and operational configuration files are omitted.

## 1. Architecture

~~~text
Approved clients
        |
        | HTTPS / TLS
        v
  Caddy reverse proxy
        |
        | local HTTP backend
        v
  Forgejo
    |          |
    |          +--> Git repositories / application files
    |
    +--> PostgreSQL (loopback)

Ansible controller --> SSH --> dedicated VM
Prometheus         --> Node Exporter (restricted access)
PBS                <-- VM backup
~~~

Provisioned VM specifications:

| Component | Value |
|---|---|
| Virtualization | Proxmox VE / KVM |
| OS | AlmaLinux 10.3, x86-64-v3 |
| CPU | 4 vCPU |
| RAM | 4 GiB |
| Virtual disk | 64 GiB, Ceph |
| Filesystem | LVM/XFS |
| Volumes | 24 GiB for /, 24 GiB for /var/lib |
| Free VG extents | Approximately 9.5 GiB |

A separate `/var/lib` volume separates service data growth from the OS volume. Free extents are available for later expansion. This is initial sizing for the observed pilot, not a performance guarantee; repository size, LFS, packages, request load and future runners require their own capacity planning.

A single virtualized node is not application-level HA even if the VM can be restarted on another hypervisor.

## 2. Automation sequence

The OS baseline and access to the new VM were validated first. The roles were then applied in controlled stages:

| Stage | Responsibility |
|---|---|
| Core / access / PKI | OS requirements, SSH, firewall, trust |
| Observability | Monitoring components and security visibility |
| PostgreSQL | Local database service and effective configuration |
| Application database | Dedicated database and application role |
| Forgejo | Approved binary, configuration and systemd |
| Caddy | HTTPS reverse proxy, TLS and access policy |

Pilot playbooks verified a single target host, explicit change authorization, completion of dependent stages and the established access policy. Staging and integrity verification were used for the new artifacts.

[Read about the Ansible environment modernization](/notes/automation/ansible-control-node-parallel-modernization/).

## 3. PostgreSQL: dedicated database and restricted authentication

The PostgreSQL role deployed version 18.7. TCP connections are accepted locally, and the application has a dedicated database and login role. Local Unix socket administration uses peer authentication; administrative TCP connections are rejected.

This abbreviated illustrative `pg_hba.conf` shows the selected policy. Do not apply it blindly to an existing cluster: rule order matters, and other applications might need different entries.

~~~text
local   all       postgres                   peer
local   all       all                        reject
host    forgejo   forgejo   127.0.0.1/32      scram-sha-256
host    all       all       127.0.0.1/32      reject
host    all       all       ::1/128          reject
~~~

PostgreSQL on this node should not be a network service for other clients. Inspect its `listen_addresses` and effective HBA rules separately. The Forgejo login does not need superuser privileges. Do not place its password in command-line arguments or plaintext inventory.

Illustrative local diagnostic commands:

~~~bash
sudo -u postgres psql -X -d postgres -c "SHOW listen_addresses;"
sudo -u postgres psql -X -d postgres -c "SHOW hba_file;"
sudo -u postgres psql -X -d postgres -c "SELECT version();"
~~~

Acceptance recorded:

- `POSTGRESQL_LOCAL_LISTENER=PASS`
- `POSTGRESQL_PEER_AUTH=PASS`
- `POSTGRESQL_TCP_ADMIN_REJECT=PASS`
- `POSTGRESQL_EFFECTIVE_CONFIG=PASS`

After setup of the application database, repeat PostgreSQL and database-stage runs reported `changed=0`.

## 4. Forgejo installation: trusted software delivery

The pilot used the Forgejo 15.0.13 binary release for Linux amd64. Instead of downloading an unverified latest release during remote installation:

1. A specific release and its detached GPG signature were staged on the controller.
2. The signature was checked against pinned key material and fingerprint. A successful GPG verification alone does not establish the identity of an unknown key.
3. The role archive and artifact checksums were validated.
4. The binary, non-secret configuration and systemd unit were staged in a protected directory on the target VM.
5. Checksums were compared again before installation.
6. The established SSH/firewall policy was validated after deployment.

Installation required successful completion of PostgreSQL preparation. Passwords and other secrets were not printed in the installation log.

The playbook finished with `FORGEJO_DEPLOYMENT=PASS`. Version 15.0.13 records the observed installation; before repeating this procedure, review the supported and patched release appropriate to that date.

## 5. HTTPS through Caddy

Caddy separates the TLS endpoint from the Forgejo application. The external Forgejo URL needs to match the client-facing address, while direct backend access should not bypass the reverse proxy.

The following is a **synthetic** configuration example, not the deployed `app.ini`:

~~~ini
[server]
PROTOCOL = http
HTTP_ADDR = 127.0.0.1
HTTP_PORT = 3000
ROOT_URL = https://git.example.com/

[database]
DB_TYPE = postgres
HOST = 127.0.0.1:5432
NAME = forgejo
USER = forgejo

[service]
DISABLE_REGISTRATION = true
~~~

The database password and other required secrets must be injected securely during deployment. This fragment is not a complete application configuration. Disabling self-registration is a recommended private-service setting here, not a separately verified acceptance result.

Illustrative Caddyfile with an existing certificate and key issued by an organizational CA:

~~~caddyfile
git.example.com {
    tls /etc/caddy/tls/git.crt /etc/caddy/tls/git.key
    reverse_proxy 127.0.0.1:3000
}
~~~

The domain, internal port and file paths are fictitious. Clients need a trusted certificate chain and a correct SAN for the selected hostname. Protect the private key and restrict HTTPS access independently of SSH and monitoring rules.

Caddy acceptance included a pre-change backup, configuration validation, local HTTPS health, permitted-access configuration and revalidation of existing services. The observed output included `LOCAL_HTTPS=PASS`, `EXISTING_SERVICES_UNCHANGED=PASS` and `CADDY_CONTROLLER_HTTPS=PASS`.

A portable client-side check could look like this:

~~~bash
curl --fail --show-error --silent \
  --cacert /path/to/trusted-ca.crt \
  https://git.example.com/api/healthz
~~~

This demonstrates a check with explicit CA trust; it does not replace Git transport, authentication and authorization tests. Do not disable TLS verification to pass a health check.

## 6. Observability and backup

Node Exporter was deployed from an approved artifact, with a dedicated service account, restricted permissions, systemd unit validation, a Prometheus access rule and a local metrics test. Monitoring preparation and local metrics do not prove that central systems receive metrics and events. Wazuh requires a separate manager-side enrollment and Active-state check.

The completed PBS VM backup is a useful recovery layer, but does not establish application consistency or successful recovery of the Git service.

Application-level recovery planning should cover:

- PostgreSQL with the required roles and configuration;
- repositories, LFS, attachments and other file data;
- application configuration and secret keys, TLS and SSH identity in protected storage;
- retention of the Forgejo version and dependencies;
- coordinated database and file backup, preferably with Forgejo shut down in an approved maintenance window;
- isolated restoration with login, Git transport, access controls and data integrity validation.

Set achievable RPO/RTO from an actual recovery exercise, not merely from a successful VM backup.

## 7. Observed results and open checks

Initial pilot runs:

| Stage | ok | changed | failed | unreachable |
|---|---:|---:|---:|---:|
| Observability | 60 | 14 | 0 | 0 |
| PostgreSQL | 23 | 1 | 0 | 0 |
| Forgejo | 30 | 3 | 0 | 0 |
| Caddy | 31 | 3 | 0 | 0 |

The changed values count Ansible tasks, not individually modified files. Zero failed/unreachable counts establish successful completion of those runs, not full platform functionality. An API token scope test produced the expected 200/403 responses; final external verification of token revocation remains unconfirmed.

Before widening service adoption:

- [ ] Verify login and disabled self-registration.
- [ ] Clone, commit, push and pull a test repository over approved Git transports.
- [ ] Validate protected branches, user permissions and final test-token revocation.
- [ ] Confirm the Prometheus scrape and Wazuh agent state on central systems.
- [ ] Perform a coordinated application backup and independent restore.
- [ ] Verify repeat runs of all service roles, not just PostgreSQL.

CI/CD runners, automatic deployment from Git and a fleet-wide rollout are outside the confirmed scope.

## Conclusion

The result is a self-hosted Git service deployed in stages through Ansible, with a dedicated database, verified software artifact and HTTPS. The important outcome is not only Forgejo installation, but a reproducible process: establish the baseline and access, deploy dependencies, authorize changes, verify security policy and perform explicit acceptance.

This provides a foundation for moving from standalone administration scripts to versioned infrastructure code.

## References

- [Forgejo binary installation](https://forgejo.org/docs/latest/admin/installation/binary/)
- [Forgejo configuration reference](https://forgejo.org/docs/latest/admin/config-cheat-sheet/)
- [Forgejo backups and restoration](https://forgejo.org/docs/latest/admin/setup/backup/)
- [PostgreSQL 18: client authentication](https://www.postgresql.org/docs/18/auth-pg-hba-conf.html)
- [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
