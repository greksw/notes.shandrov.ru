---
title: "Secure off-site backups for a Debian server: Restic, TrueNAS SCALE, HTTPS, append-only and ZFS"
description: "A tested approach to backing up a public Debian server to TrueNAS SCALE using Restic REST Server, verified TLS, Nginx IP restrictions, Docker firewall rules, ZFS snapshots and restore checks."
category: "Storage & Backup"
tags: ["restic", "backup", "truenas", "truenas-scale", "zfs", "docker", "nginx", "tls", "debian", "systemd", "disaster-recovery"]
published: 2026-12-16
updated: 2026-12-16
status: current
testedOn: ["Debian 13", "Restic 0.18.0", "TrueNAS SCALE 25.10.8", "Restic REST Server 0.15.0", "Nginx 1.20.1", "systemd", "OpenZFS"]
featured: false
lang: en
translationKey: "storage-backup/restic-truenas-scale-append-only-zfs-nginx"
---

## Goal and verification status

A small public Debian 13 server runs Caddy and hosts two static sites, deployed independently through GitHub Actions. The backup must preserve website files, system and SSH configuration, and everything necessary to reconstruct the services if the virtual machine is lost. The backup destination is a separate physical system: a TrueNAS SCALE NAS on a private network behind a router.

The chosen design is **Restic → HTTPS reverse proxy → Restic REST Server → ZFS**. Restic encrypts the backup on the client before transmission. The storage endpoint operates in append-only mode, while the repository's ZFS dataset is also protected by snapshots.

**Verified on December 16, 2026:** encrypted repository initialization; two Restic snapshots; website and configuration backup; an isolated test-file restore with content comparison; both `restic check` and `restic check --read-data`; HTTP authentication; TLS; positive and negative network-access tests. The systemd backup service completed a manual run successfully. Daily backup and ZFS snapshot schedules are enabled.

**Not yet verified as of this article:** the first overnight scheduled execution; a full restore on an independent host; and reapplication of the Docker firewall rules after a NAS reboot. The rules are reconciled every minute, but that mechanism is **not fail-closed** during Docker rule recreation.

Every host name and IP address below is an illustrative placeholder. None of the production infrastructure identifiers or secrets are published.

## 1. Architecture

~~~text
Public Debian server
  Caddy + two static websites
           |
           | Restic: client-side encryption + HTTPS
           v
 backup.example.com :443
           |
           | Router DNAT
           v
 Nginx (reverse proxy)
  - public CA certificate
  - source IP allowlist
  - upstream TLS verification
           |
           | verified HTTPS using an internal CA
           v
 TrueNAS SCALE / Docker
  Restic REST Server :18080
  - HTTP Basic authentication
  - private repositories
  - append-only mode
           |
           v
 Dedicated ZFS dataset
  - space quota
  - manual baseline snapshot
  - daily and weekly snapshots
~~~

The router forwards **only TCP/443 to Nginx** from the Internet. TCP/18080 is not forwarded from the Internet. The TrueNAS administration UI, SMB, NFS, and unrelated applications remain untouched.

However, publishing the Docker port on the NAS can make it directly reachable from other LAN clients. It therefore needs its own network-level access restriction; the Nginx allowlist alone does not protect that path.

## 2. ZFS dataset and REST Server on TrueNAS

The repository lives in a dedicated ZFS dataset with a maximum referenced-space quota (`refquota`). This limits the impact of repository growth on the rest of the NAS but does not eliminate the need for capacity checks and a retention policy.

Restic REST Server is deployed as an independent TrueNAS App.

| Setting | Configuration |
|---|---|
| Service | Restic REST Server |
| Internal published port | TCP/18080 on the private network |
| Storage | dedicated ZFS dataset mounted into the container |
| Authentication | HTTP Basic Auth with a separate user |
| Private repositories | enabled |
| Append-only | enabled |
| Backend TLS | internal certificate with SAN and a trusted CA |
| Internet access | exclusively through Nginx |

**Private repositories are not a substitute for authentication.** Likewise, **append-only is not immutable storage** from the perspective of a privileged NAS administrator. ZFS snapshots, isolated privileges, and off-host secrets provide additional layers of protection.

### What append-only protects against

An attacker who compromises the public backup client should not be able to use the REST API to delete old repository data through the normal client workflow. That is why `restic forget --prune` must not be run carelessly from the public web server.

Repository maintenance and pruning require a **separate trusted administrative context**, not additional privileges granted to the untrusted backup client.

## 3. HTTPS ingress: verifying both TLS connections

The external hostname terminates TLS at Nginx using a public CA certificate. An IP allowlist accepts backup requests from the intended public client address only.

The second connection, **Nginx → TrueNAS REST Server**, also uses HTTPS. The NAS backend presents an internal certificate with an appropriate DNS name and its own CA, trusted by Nginx.

A representative, sanitized configuration is:

~~~nginx
server {
    listen 10.20.30.50:443 ssl;
    server_name backup.example.com;

    ssl_certificate     /etc/nginx/tls/backup/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/backup/privkey.pem;

    allow 203.0.113.10/32;
    deny all;

    location / {
        client_max_body_size 256m;
        proxy_request_buffering off;

        proxy_pass https://10.20.30.25:18080;
        proxy_ssl_server_name on;
        proxy_ssl_name restic-backend.internal;
        proxy_ssl_verify on;
        proxy_ssl_verify_depth 2;
        proxy_ssl_trusted_certificate /etc/nginx/tls/backup/backend-ca.crt;
        proxy_set_header Authorization $http_authorization;
    }
}
~~~

The public address `203.0.113.10` is from a documentation-only range; `10.20.30.0/24` is an example private subnet. This snippet is not a drop-in production configuration. Certificate paths, other virtual hosts, request size limits, and operational rollback procedures must be adapted to the actual environment.

Validate with `nginx -t` before `systemctl reload nginx`. Keep a known-good configuration available for rollback. Never set `proxy_ssl_verify off` simply to bypass a certificate problem.

**Expected response codes:** `204` from `/healthz`, `401` when accessing a protected repository without Basic Auth, and `403` when a request is rejected by the Nginx IP allowlist. For a meaningful TLS test, use the appropriate trusted CA rather than disabling verification with `-k`.

## 4. Configuring the Restic client on Debian

The public server runs Restic with **two different credentials**:

1. The HTTP password authenticates to the REST storage service.
2. The repository password decrypts the encrypted backup data.

The credential directory is accessible only to root (`0700`), and each password file has mode `0600`. The **repository encryption password must also be preserved off the backup client**. Losing it makes disaster recovery impossible, even if the repository remains intact.

Never place these passwords in system logs, shell history, source control, published documentation, or routine snapshots.

A sanitized root-only wrapper looks like this:

~~~bash
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

DIR=/etc/restic/site-a
export RESTIC_REPOSITORY='rest:https://backup.example.com/site-a/production'
export RESTIC_PASSWORD_FILE="$DIR/repository-password"
export RESTIC_REST_USERNAME='site-a'
export RESTIC_REST_PASSWORD="$(cat "$DIR/http-password")"

exec /usr/bin/restic "$@"
~~~

The wrapper and password directory are root-owned. Passing the HTTP password through `RESTIC_REST_PASSWORD` keeps it out of command-line arguments but still exposes it to sufficiently privileged processes that can read the environment; root access must remain restricted.

### Backup scope

The tested backup includes `/etc`, websites under `/srv/www`, Caddy data, dpkg state, administrator and deployment-user home directories, and the custom Restic helper scripts. The backup runs with `--one-file-system`.

The Restic credential directory and irrelevant temporary data are **explicitly excluded**.

An illustrative command (adapt the exact paths to the actual host):

~~~bash
restic backup --one-file-system \
  --tag site-a-daily \
  --exclude /etc/restic/site-a \
  --exclude /root/.cache \
  /etc /var/lib/caddy /var/lib/dpkg /srv/www /home /root
~~~

This is a **selected filesystem backup, not a whole-disk image or bare-metal backup**. Separate mounts, data outside the selected paths, and the excluded Restic secrets must be restored separately. Inspect the real deployment paths and the symbolic links used by atomic releases, such as `current → releases/...`.

## 5. Scheduling backups with systemd

Rather than a cron job on the public web host, the deployment uses a **systemd oneshot service plus timer**. A dedicated backup runner checks that all required source paths exist and uses `flock` to prevent overlapping runs.

~~~ini
# /etc/systemd/system/site-a-restic-backup.service
[Unit]
Description=Encrypted off-site backup
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=root
Group=root
UMask=0077
ExecStart=/usr/local/sbin/site-a-restic-backup-run
TimeoutStartSec=4h
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
~~~

~~~ini
# /etc/systemd/system/site-a-restic-backup.timer
[Unit]
Description=Daily off-site backup

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
AccuracySec=1min
Unit=site-a-restic-backup.service

[Install]
WantedBy=timers.target
~~~

The timer follows the **server's local timezone**. Check `timedatectl` and `systemd-analyze calendar` first. Run the service manually, inspect its exit status and journal, and only then enable the timer.

The manual service test returned exit code `0`, saved a snapshot, and verified that it was readable. The first actual timer-triggered run had not taken place when this article was written.

## 6. ZFS snapshots of the repository dataset

A manual baseline snapshot was created on the NAS. Two additional periodic snapshot tasks were configured through TrueNAS Middleware, each restricted to the repository dataset and **not recursive**.

| Task | Schedule | Retention |
|---|---|---|
| Daily | every day at 04:00 | 14 days |
| Weekly | Sunday at 04:30 | 8 weeks |

The schedule leaves a gap between the Restic job and the subsequent ZFS snapshot. However, a slow backup could still be running at 04:00. A ZFS snapshot taken during a repository write is **not evidence that the backup completed successfully**. For a guaranteed post-backup checkpoint, trigger it after successful completion or verify the backup journal separately.

The baseline snapshot is preserved independently of the automated rotation.

ZFS snapshots provide recovery points **on the same NAS**. They cannot protect against total NAS loss or compromise of the NAS administrator. A complete 3-2-1 strategy would need another independent copy.

## 7. Docker firewall: restricting direct access to TCP/18080

The REST Server port was published through Docker's DNAT rules, while the `DOCKER-USER` chain initially contained no dedicated access restrictions. A LAN client could therefore reach the backend without passing through the Nginx allowlist.

The effective packet path was:

~~~text
LAN client → NAS:18080
         ↓ Docker DNAT
container:18080
         ↓
DOCKER-USER → dedicated access-control chain
~~~

The access policy allows the reverse proxy and a trusted administrative workstation, while rejecting other new TCP connections addressed to the **original NAS IP and port 18080**.

The rule matches conntrack's original destination after DNAT, using options such as `--ctorigdst` and `--ctorigdstport`. It is scoped to one inbound interface and one service, leaving unrelated Immich and other Docker traffic untouched.

Deployment included an `iptables-save` checkpoint, an armed automatic rollback, positive tests from allowed sources, and a negative connection test from a third client. The firewall's `REJECT` counter increased as expected, and both REST Server and Immich remained `healthy`.

An idempotent reconciliation script was then scheduled through the native TrueNAS Cron interface to run every minute. Execution through TrueNAS Middleware was verified.

**Security limitation:** following Docker rule recreation, the restriction may be temporarily absent until the next Cron invocation — a window of up to one minute. This is **eventually consistent, not fail-closed**. Avoid restoring an entire host firewall ruleset over Docker's managed chains.

## 8. Integrity checks and restoration

Useful commands executed with the properly configured Restic wrapper:

~~~bash
# List all repository snapshots
restic snapshots

# Inspect a specific backed-up directory
restic ls latest /etc/caddy

# Recursively list published website files
restic ls --recursive latest /srv/www

# Verify repository metadata and structure
restic check

# Read and verify stored repository data (extra I/O)
restic check --read-data
~~~

A test file was restored to an isolated temporary directory and compared with the original. This verifies recovery of **that particular file**, not the ability to rebuild and start the entire server on new infrastructure.

Do not run `restic forget --prune` from the append-only backup client. Repository retention and maintenance must use a separate trusted workflow consistent with the ZFS snapshot policy.

### Why the browser shows no backup dashboard

Restic REST Server exposes a **REST API, not a graphical web interface**.

Unauthenticated `/healthz` can return `204`. An authenticated `GET /site-a/production/config` returns a repository configuration object that the browser may download or display as binary data. That is not a file-management dashboard. A successful `200` response proves API access, not the availability of a web UI.

If an internal workstation cannot reach the public hostname `backup.example.com` but can contact the proxy directly, consider hairpin NAT or split DNS. Neither is required simply to make the off-site backup work; the public web server only needs a functioning outbound route to the HTTPS endpoint.

## 9. Results and remaining work

| Component | Verified status |
|---|---|
| Separate encrypted Restic repository | created |
| HTTPS: client → Nginx → NAS | functional with certificate verification |
| Basic Auth and private repositories | verified |
| Append-only mode | enabled |
| Test backup and single-file restore | completed |
| `restic check --read-data` | completed without errors |
| systemd timer | enabled |
| Daily and weekly ZFS tasks | created |
| Docker firewall allow and deny cases | verified |
| Middleware invocation of firewall reconciliation | verified |
| First overnight scheduled cycle | **pending verification** |
| Independent restore on another machine | **not yet tested** |
| Docker/NAS reboot and firewall persistence | **not yet tested** |

One deliberate trade-off was **not keeping a monitoring stack on the public host for a single small backup job**. A local node exporter was tested and then removed, closing the metrics port. For now, operational review relies on `journalctl`, `restic snapshots` and `zfs list -t snapshot`, without automated failure notifications.

The outcome is a client-encrypted off-site backup delivered over verified TLS, isolated from the production web server, and supplemented by ZFS recovery points. **Disaster recovery readiness remains only partially demonstrated** until an independent restore and the first scheduled run have been verified.
