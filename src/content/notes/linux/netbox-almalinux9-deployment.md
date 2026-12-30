---
title: "Deploying NetBox 4.7 on AlmaLinux 9 with PostgreSQL, Redis, Gunicorn and Nginx"
description: "A Proxmox VM case study covering the initial installation, background workers, SELinux, static file permissions and production checks."
category: "Linux"
tags: ["netbox", "almalinux", "postgresql", "redis", "gunicorn", "nginx", "selinux", "proxmox", "ipam", "dcim"]
published: 2026-10-19
updated: 2026-10-19
status: current
testedOn: ["AlmaLinux 9.8", "NetBox 4.7.1 → 4.7.3", "Python 3.12.15", "PostgreSQL 16.15", "Redis 6.2.24", "Proxmox VE"]
featured: false
lang: "en"
translationKey: "linux/netbox-almalinux9-deployment"
---

## Context
NetBox records intended infrastructure state across sites, devices, addresses, VLANs, interfaces and VMs. Monitoring measures actual state. These reconstructed steps describe the September 2026 deployment on a dedicated VM. Names and addresses are examples.

> **19 October 2026:** We upgraded from 4.7.1 to 4.7.3. In 4.7.0–4.7.1 tokens created by background bulk requests could appear in job results. The fix shipped in 4.7.2. Plan an upgrade and rotate affected tokens. For a new installation choose a supported patched release and follow its documentation.

## 01 / Deployment

| Component | Configuration |
| --- | --- |
| Proxmox VE | Dedicated VM, approximately 8 GiB RAM and 20 GiB system disk |
| OS | AlmaLinux 9.8 |
| NetBox | 4.7.1 initially, then 4.7.3 |
| Runtime | Python 3.12.15 verified during upgrade |
| Data and queues | PostgreSQL 16.15 and Redis 6.2.24 |
| Web | Nginx and Gunicorn on `127.0.0.1:8001` |
| Units | `netbox`, `netbox-rq`, `postgresql-16`, `redis`, `nginx` |

Request path:

```text
Browser → Nginx :80 / :443 → Gunicorn 127.0.0.1:8001 → NetBox
                                             ├── PostgreSQL :5432
                                             └── Redis :6379
Background jobs → netbox-rq → Redis → PostgreSQL
```

Keep PostgreSQL and Redis local. Nginx terminates TLS and Gunicorn listens only on loopback.

## 02 / Prepare AlmaLinux

```bash
sudo dnf update -y
sudo dnf install -y \
  git curl wget nginx redis openssl \
  python3.12 python3.12-devel python3.12-pip \
  gcc gcc-c++ make libxml2-devel libxslt-devel \
  libffi-devel openssl-devel zlib-devel \
  policycoreutils-python-utils

python3.12 --version
getenforce
```

Use the official PGDG repository for PostgreSQL 16 on EL9/x86_64:

```bash
sudo dnf install -y \
  https://download.postgresql.org/pub/repos/yum/reporpms/EL-9-x86_64/pgdg-redhat-repo-latest.noarch.rpm
sudo dnf -qy module disable postgresql
sudo dnf install -y postgresql16 postgresql16-server postgresql16-devel
sudo /usr/pgsql-16/bin/postgresql-16-setup initdb
sudo systemctl enable --now postgresql-16 redis nginx

/usr/pgsql-16/bin/psql --version
redis-server --version
```

**Never rerun initdb on an existing cluster containing data.** Review the cluster and migration plan first.

## 03 / PostgreSQL and Redis
Create the role and database. Enter the password interactively to avoid shell history.

```bash
sudo -u postgres psql
```

 

```sql
CREATE ROLE netbox LOGIN;
\password netbox
CREATE DATABASE netbox OWNER netbox ENCODING 'UTF8';
\connect netbox
CREATE EXTENSION IF NOT EXISTS ltree;
\dx
\q
```

NetBox 4.7 needs PostgreSQL `ltree` and sufficient rights to create the extension and schema objects. Verify access:

```bash
psql -h 127.0.0.1 -U netbox -d netbox -c 'SELECT current_database();'
redis-cli -h 127.0.0.1 ping
# Expected: PONG
```

Bind Redis to loopback. Keep port 6379 private because the queue accepts background tasks.

## 04 / Install from Git
Historical version only:

```bash
sudo git clone \
  --branch v4.7.1 --depth 1 \
  https://github.com/netbox-community/netbox.git \
  /opt/netbox

cd /opt/netbox
git describe --tags --exact-match
```

Create a service user and local configuration:

```bash
sudo useradd --system --home-dir /opt/netbox \
  --shell /sbin/nologin netbox

sudo cp /opt/netbox/netbox/netbox/configuration_example.py \
  /opt/netbox/netbox/netbox/configuration.py

python3.12 /opt/netbox/netbox/generate_secret_key.py
```

Generate a **separate random secret** for `API_TOKEN_PEPPERS`. Keep both required secrets out of Git. Minimum settings for `/opt/netbox/netbox/netbox/configuration.py`:

```python
ALLOWED_HOSTS = ['netbox.lab.shandrov.ru']

DATABASES = {
    'default': {
        'NAME': 'netbox',
        'USER': 'netbox',
        'PASSWORD': 'REPLACE_WITH_DB_PASSWORD',
        'HOST': '127.0.0.1',
        'PORT': '5432',
        'CONN_MAX_AGE': 300,
    }
}

REDIS = {
    'tasks': {
        'HOST': '127.0.0.1', 'PORT': 6379,
        'PASSWORD': '', 'DATABASE': 0, 'SSL': False,
    },
    'caching': {
        'HOST': '127.0.0.1', 'PORT': 6379,
        'PASSWORD': '', 'DATABASE': 1, 'SSL': False,
    },
}

SECRET_KEY = 'REPLACE_WITH_INDEPENDENT_RANDOM_SECRET'
API_TOKEN_PEPPERS = {
    1: 'REPLACE_WITH_INDEPENDENT_RANDOM_PEPPER',
}
```

Replace the example hostname with your own. Avoid wildcard `ALLOWED_HOSTS`. Set permissions on configuration and user data:

```bash
sudo chown root:netbox /opt/netbox/netbox/netbox/configuration.py
sudo chmod 640 /opt/netbox/netbox/netbox/configuration.py
sudo chown -R netbox:netbox \
  /opt/netbox/netbox/media \
  /opt/netbox/netbox/reports \
  /opt/netbox/netbox/scripts
```

## 05 / Python, migrations and administrator
The supplied upgrade script prepares the virtual environment, dependencies, migrations and static files:

```bash
sudo PYTHON=/usr/bin/python3.12 /opt/netbox/upgrade.sh

cd /opt/netbox/netbox
sudo -u netbox /opt/netbox/venv/bin/python manage.py check
sudo -u netbox /opt/netbox/venv/bin/python manage.py showmigrations | tail -n 20
```

Create the first administrator interactively:

```bash
cd /opt/netbox/netbox
sudo -u netbox /opt/netbox/venv/bin/python manage.py createsuperuser
```

`manage.py --version` reports Django (6.1.1 here). Check the NetBox Git tag separately:

```bash
cd /opt/netbox
git describe --tags --exact-match
```

We obtained `v4.7.1`.

## 06 / Gunicorn and systemd
Keep local settings outside contrib:

```bash
sudo cp /opt/netbox/contrib/gunicorn.py /opt/netbox/gunicorn.py
sudoedit /opt/netbox/gunicorn.py
```

Check the bind address:

```python
bind = '127.0.0.1:8001'
```

Install the supplied units:

```bash
sudo cp /opt/netbox/contrib/netbox.service \
  /opt/netbox/contrib/netbox-rq.service \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now netbox netbox-rq

systemctl is-active netbox netbox-rq
ss -lntp | grep ':8001'
```

Check the `netbox-rq` worker independently of the web interface.

## 07 / Nginx, SELinux and firewalld
Create `/etc/nginx/conf.d/netbox.conf`. Use plain HTTP only on a trusted network during initial setup, then switch to TLS.

```nginx
server {
    listen 80;
    server_name netbox.lab.shandrov.ru;

    client_max_body_size 20m;

    location /static/ {
        alias /opt/netbox/netbox/static/;
    }

    location / {
        proxy_pass http://127.0.0.1:8001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Allow proxy operation under SELinux:

```bash
sudo setsebool -P httpd_can_network_connect 1
sudo semanage fcontext -a -t httpd_sys_content_t \
  '/opt/netbox/netbox/static(/.*)?'
sudo restorecon -Rv /opt/netbox/netbox/static
sudo nginx -t
sudo systemctl reload nginx
```

Use `semanage fcontext -a` once. For an existing rule, inspect `semanage fcontext -l` and modify with `-m`. Restrict access to your actual administration subnet:

```bash
sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="10.20.30.0/24" service name="http" accept'
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

Avoid an unrestricted `--add-service=http`. Restrict HTTPS similarly and retain HTTP only for controlled redirects.

## 08 / Static assets after umask 077
NetBox responded, but CSS or JavaScript returned 403 after setup under a restrictive umask.

```bash
namei -l /opt/netbox/netbox/static
sudo nginx -t
sudo journalctl -u nginx -n 80 --no-pager
sudo ausearch -m AVC -ts recent
```

Check traversal rights on every parent directory. Correct only public assets and protect private keys and configuration:

```bash
sudo find /opt/netbox/netbox/static -type d -exec chmod 755 {} +
sudo find /opt/netbox/netbox/static -type f -exec chmod 644 {} +
sudo restorecon -Rv /opt/netbox/netbox/static
```

Do not disable SELinux in the absence of AVC evidence or grant recursive 777 permissions.

## 09 / Acceptance checks

```bash
systemctl is-active postgresql-16 redis netbox netbox-rq nginx
redis-cli ping
cd /opt/netbox && git describe --tags --exact-match
sudo -u netbox /opt/netbox/venv/bin/python \
  /opt/netbox/netbox/manage.py check
ss -lntp | grep -E ':(80|8001|5432|6379)\b'
curl -I -H 'Host: netbox.lab.shandrov.ru' http://127.0.0.1/
```

Expect active units, Redis PONG, a clean Django check and a working UI without 502 responses.

### Before production
Test restoring regular PostgreSQL dumps with media, configuration and unchanged secrets. VM snapshots alone are insufficient. Monitor both NetBox units, PostgreSQL, Redis, Nginx, disk space and certificate expiry. Review permissions, management networks and corporate authentication separately.

## Result
The VM runs NetBox under systemd with local storage and queues behind Nginx. The companion articles cover Microsoft AD CS and the October upgrade.

## References
- [Upgrading NetBox 4.7.1 to 4.7.3: backups, upgrade.sh and HTTPS checks](/notes/linux/netbox-upgrade-4-7-1-to-4-7-3/)
- [HTTPS for NetBox on AlmaLinux with Microsoft AD CS](/notes/security/netbox-microsoft-adcs-https/)
- [NetBox installation](https://netbox.readthedocs.io/en/stable/installation/)
- [NetBox — Release Archive or Git](https://netbox.readthedocs.io/en/stable/installation/3-netbox/)
- [NetBox — Gunicorn](https://netbox.readthedocs.io/en/stable/installation/4a-gunicorn/)
- [NetBox HTTP server setup](https://netbox.readthedocs.io/en/stable/installation/5-http-server/)
- [NetBox 4.7 — Release Notes](https://netbox.readthedocs.io/en/stable/release-notes/version-4.7/)
