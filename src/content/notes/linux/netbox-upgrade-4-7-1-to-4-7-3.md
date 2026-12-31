---
title: "Upgrading NetBox 4.7.1 to 4.7.3: backups, upgrade.sh and HTTPS checks"
description: "An AlmaLinux 9.8 maintenance window with a PostgreSQL dump, Git release change, worker checks and validation of the existing AD CS certificate."
category: "Linux"
tags: ["netbox", "upgrade", "almalinux", "postgresql", "pg_dump", "bash", "git", "gunicorn", "nginx", "security", "adcs"]
published: 2026-10-19
updated: 2026-10-19
status: current
testedOn: ["AlmaLinux 9.8", "NetBox 4.7.1 → 4.7.3", "Python 3.12.15", "PostgreSQL 16.15", "Gunicorn 26.2.0", "SELinux Enforcing"]
featured: false
lang: "en"
translationKey: "linux/netbox-upgrade-4-7-1-to-4-7-3"
---

## Scope
On 19 October 2026 we upgraded the application on a Proxmox VM without replacing PostgreSQL, Redis, Nginx or the certificate. In versions 4.7.0 and 4.7.1, background bulk requests could expose newly created API token values in job results. Treat such tokens as exposed and rotate them. The fix shipped in 4.7.2, followed by fixes and optimizations in 4.7.3.

Commands are adapted from an anonymized session. We ran the official NetBox upgrade manually. The separate maintenance wrapper below has not been validated in production.

## 01 / Baseline

| Component | Observed state |
| --- | --- |
| NetBox | Git checkout v4.7.1 in `/opt/netbox` |
| OS | AlmaLinux 9.8 |
| Python | 3.12.15 |
| PostgreSQL | 16.15 |
| Services | netbox, netbox-rq, Nginx |
| Security | SELinux enforcing, corporate AD CS |
| Disk | 3.2 GiB used out of 20 GiB |

```bash
cd /opt/netbox
git describe --tags --always
git status --short
systemctl is-active netbox netbox-rq nginx
python3.12 --version
runuser -u postgres -- psql -d netbox -Atc 'SELECT version();'
df -h / /opt/netbox
```

All three units were active. The only Git changes were three untracked .bak files. Review and move such copies outside the checkout.

## 02 / Back up before migration
Before stopping the application, we took a custom-format dump and archived configuration, TLS files and media. Restrict the key archive to root and keep an encrypted copy off the VM.

```bash
umask 077
BACKUP="/root/netbox-pre-upgrade-$(date -u +%Y%m%d-%H%M%S)"
install -d -m 700 "$BACKUP"
runuser -u postgres -- pg_dump -Fc -d netbox > "$BACKUP/netbox.dump"
test -s "$BACKUP/netbox.dump"
pg_restore --list "$BACKUP/netbox.dump" > "$BACKUP/database-contents.txt"

tar -C / -czf "$BACKUP/configuration.tar.gz" \
  opt/netbox/netbox/netbox/configuration.py \
  etc/nginx \
  etc/systemd/system/netbox.service \
  etc/systemd/system/netbox-rq.service \
  etc/pki/tls/certs/netbox.lab.shandrov.ru.crt \
  etc/pki/tls/private/netbox.lab.shandrov.ru.key

tar -C /opt/netbox/netbox -czf "$BACKUP/media.tar.gz" media
sha256sum "$BACKUP"/*.gz "$BACKUP/netbox.dump" > "$BACKUP/SHA256SUMS"
```

Substitute certificate paths from `nginx -T`. The dump was about 2.4 MiB, configuration 17 KiB and media 150 B (only .gitkeep). We checked the archive listings. A successful `pg_restore --list` does not prove recovery. Test restoration separately.

## 03 / Official Git upgrade
Check plugin compatibility and `local_requirements.txt` first. This host had no local requirements file. The script rebuilds the virtual environment, installs dependencies, applies migrations and rebuilds assets, documentation and indexes.

```bash
cd /opt/netbox

git diff --quiet && git diff --cached --quiet || exit 1
git fetch origin --tags
git rev-parse --verify refs/tags/v4.7.3

systemctl stop netbox netbox-rq
git checkout --detach v4.7.3

# Avoid umask 077 when generating public assets
umask 022
PYTHON=/usr/bin/python3.12 ./upgrade.sh
```

The log reported no pending migrations, complete cable paths, documentation built, 453 static files copied and `Upgrade complete!`.

> Schedule downtime. Once migrations start, reverting just the Git tag is unsafe. Recovery may require a consistent database, configuration and media backup.

## 04 / Start and check

```bash
systemctl start netbox netbox-rq
systemctl is-active netbox netbox-rq nginx
nginx -t
git -C /opt/netbox describe --tags --exact-match

runuser -u netbox -- /opt/netbox/venv/bin/python \
  /opt/netbox/netbox/manage.py check
runuser -u netbox -- /opt/netbox/venv/bin/python \
  /opt/netbox/netbox/manage.py migrate --check

journalctl -u netbox -u netbox-rq -p err \
  --since '15 minutes ago' --no-pager
getenforce
```

All three units were active. Nginx syntax passed, Git reported v4.7.3, Django reported no issues, no migrations were outstanding and logs were clean. SELinux remained enforcing. Gunicorn used five workers on loopback port 8001. RQ consumed high, default and low queues.

## 05 / Memory and HTTPS
Of 7.5 GiB RAM, 5.4 GiB was available. Swap usage was 0 of 4 GiB and disk usage 3.3 GiB of 20 GiB (17%). The application used about 1.06 GiB and RQ 220 MiB. These are point-in-time observations.

Nginx retained the internal CA certificate with the hostname in SAN, valid 19 October 2026 through 18 October 2028.

```bash
curl -sS -o /dev/null \
  -w 'HTTP: %{http_code}\nTLS verification: %{ssl_verify_result}\n' \
  --max-time 10 \
  https://netbox.lab.shandrov.ru/

openssl x509 -in /etc/pki/tls/certs/netbox.lab.shandrov.ru.crt \
  -noout -subject -issuer -dates -ext subjectAltName
```

HTTP 302 was the expected redirect. TLS verification code 0 confirms trust and hostname validation on the machine running curl. Test browser login and other clients separately. Do not use `curl -k` for this check.

## 06 / Maintenance wrapper
The separate GitHub script requires a target release and explicit confirmation. It supports preflight checks, backups, controlled shutdown, the official upgrade and startup checks. It deliberately avoids automatic downgrade or restore.

```bash
# Download and review before running. Use your own trusted repository.
bash -n netbox-upgrade.sh
sudo ./netbox-upgrade.sh --check --target v4.7.3
sudo ./netbox-upgrade.sh --apply --target v4.7.3 --confirm \
  --tls-cert /etc/pki/tls/certs/netbox.lab.shandrov.ru.crt \
  --tls-key /etc/pki/tls/private/netbox.lab.shandrov.ru.key \
  --url https://netbox.lab.shandrov.ru/
```

Use apply mode only when upgrading from an earlier version. Do not repeat this procedure on 4.7.3. Test the wrapper in staging and retain an external backup.

## Outcome
The underlying platform remained unchanged. Follow up with automated backups, restore tests, certificate monitoring and RQ queue checks.

## References
- [Deploying NetBox 4.7 on AlmaLinux 9 with PostgreSQL, Redis, Gunicorn and Nginx](/notes/linux/netbox-almalinux9-deployment/)
- [HTTPS for NetBox on AlmaLinux with Microsoft AD CS](/notes/security/netbox-microsoft-adcs-https/)
- [version 4.7](https://netboxlabs.com/docs/netbox/release-notes/version-4.7)
- [netbox upgrade.sh](https://github.com/greksw/notes.shandrov.ru/blob/main/scripts/netbox-upgrade.sh)
- [upgrading](https://netboxlabs.com/docs/netbox/installation/upgrading/)
- [upgrade.sh](https://github.com/netbox-community/netbox/blob/main/upgrade.sh)
