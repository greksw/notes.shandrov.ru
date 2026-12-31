---
title: "HTTPS for NetBox on AlmaLinux with Microsoft AD CS"
description: "Issue a WebServer certificate from an enterprise CA, install it in Nginx and resolve a trust warning in Chrome on Ubuntu."
category: "Monitoring & Security"
tags: ["netbox", "https", "tls", "pki", "adcs", "active-directory", "openssl", "nginx", "certreq", "ubuntu", "nss"]
published: 2026-10-19
updated: 2026-10-19
status: current
testedOn: ["AlmaLinux 9.8", "NetBox 4.7.3", "Nginx", "Microsoft Active Directory Certificate Services", "Ubuntu Linux", "Google Chrome"]
featured: false
lang: "en"
translationKey: "security/netbox-microsoft-adcs-https"
---

## Background
After installing NetBox behind Nginx and Gunicorn, we still had an unencrypted HTTP session. For this internal service we used our Microsoft Active Directory Certificate Services enterprise root CA and its WebServer template. The server passed the TLS checks, but one Ubuntu workstation needed an additional trust store update.

The hostnames, CA name and addresses below are fictional. The examples reconstruct the procedure.

## 01 / How trust works

```text
Microsoft AD CS (Enterprise Root CA)
          │ signs the CSR
          ▼
NetBox / AlmaLinux / Nginx
  netbox.lab.shandrov.ru:443
          │ serves the certificate
          ▼
Ubuntu / Chrome
  └── trusts the enterprise root certificate
```

Nginx needs the certificate and matching private key to serve HTTPS. The client also needs a trusted chain, valid dates and a DNS name matching the subject alternative name (SAN). An unmanaged Linux client may lack the enterprise root.

## 02 / DNS and certificate requirements
Create an A record and confirm it resolves from the client.

```bash
getent ahostsv4 netbox.lab.shandrov.ru
```

| Field | Value |
| --- | --- |
| Subject CN | `netbox.lab.shandrov.ru` |
| SAN | `DNS:netbox.lab.shandrov.ru` |
| Key and digest | RSA 3072, SHA-256 |
| Extended key usage | TLS Web Server Authentication (`serverAuth`) |
| Template | `WebServer` |
| Issuer | Internal Microsoft AD CS |

Include the DNS SAN even when the CN matches. This procedure uses a template with Server Authentication and "Supply in the request". Restrict enrollment to authorized administrators or services.

## 03 / Generate the key and CSR on AlmaLinux
Create the private key on the NetBox host. Keep it there with restricted permissions.

```bash
sudo install -d -m 700 /etc/pki/tls/private/netbox
sudo sh -c 'umask 077; cat > /etc/pki/tls/private/netbox/req.cnf' <<'EOF'
[req]
default_md = sha256
prompt = no
distinguished_name = dn
req_extensions = req_ext

[dn]
CN = netbox.lab.shandrov.ru

[req_ext]
subjectAltName = DNS:netbox.lab.shandrov.ru
extendedKeyUsage = serverAuth
keyUsage = critical,digitalSignature,keyEncipherment
EOF

sudo openssl req -new -newkey rsa:3072 -noenc \
  -keyout /etc/pki/tls/private/netbox.lab.shandrov.ru.key \
  -out /tmp/netbox.lab.shandrov.ru.csr \
  -config /etc/pki/tls/private/netbox/req.cnf

sudo chmod 600 /etc/pki/tls/private/netbox.lab.shandrov.ru.key
```

Inspect the request before transferring the CSR.

```bash
openssl req -in /tmp/netbox.lab.shandrov.ru.csr \
  -noout -subject -text | grep -A 8 -E 'Subject:|Subject Alternative Name'
```

The example uses OpenSSL 3.x on AlmaLinux 9. Check `-noenc` support on older versions. Never grant world-readable access to the private key or commit it.

## 04 / Submit the request
Transfer only the CSR to a trusted Windows host with CA access. Run this command from PowerShell or cmd.exe.

```powershell
certreq -submit `
  -config 'ca01.ad.lab.shandrov.ru\Lab-Enterprise-Root-CA' `
  -attrib 'CertificateTemplate:WebServer' `
  'C:\Temp\netbox.lab.shandrov.ru.csr' `
  'C:\Temp\netbox.lab.shandrov.ru.cer'
```

If approval is required, have the CA administrator review the request and retrieve the issued certificate by request ID. Verify Enroll permission and DNS policy without relaxing the template.

Return the public certificate to Linux. Convert DER to PEM if needed.

```bash
openssl x509 -inform DER \
  -in netbox.lab.shandrov.ru.cer \
  -out netbox.lab.shandrov.ru.crt
```

If the file starts with `-----BEGIN CERTIFICATE-----`, save it directly as a .crt file.

## 05 / Verify before deployment

```bash
openssl x509 -in netbox.lab.shandrov.ru.crt \
  -noout -subject -issuer -dates

openssl x509 -in netbox.lab.shandrov.ru.crt \
  -noout -ext subjectAltName,extendedKeyUsage
```

Compare the public key digests. They must match.

```bash
openssl x509 -in netbox.lab.shandrov.ru.crt -pubkey -noout \
  | openssl pkey -pubin -outform DER | sha256sum

sudo openssl pkey \
  -in /etc/pki/tls/private/netbox.lab.shandrov.ru.key \
  -pubout -outform DER | sha256sum
```

For a certificate signed directly by the root:

```bash
openssl verify -CAfile Lab-Enterprise-Root-CA.crt \
  netbox.lab.shandrov.ru.crt
```

For a subordinate CA, include the necessary intermediates in verification and in the chain served by Nginx.

## 06 / Files and Nginx

```bash
sudo install -o root -g root -m 0644 \
  netbox.lab.shandrov.ru.crt \
  /etc/pki/tls/certs/netbox.lab.shandrov.ru.crt

sudo chown root:root /etc/pki/tls/private/netbox.lab.shandrov.ru.key
sudo chmod 600 /etc/pki/tls/private/netbox.lab.shandrov.ru.key
sudo restorecon -v \
  /etc/pki/tls/certs/netbox.lab.shandrov.ru.crt \
  /etc/pki/tls/private/netbox.lab.shandrov.ru.key
```

Update `/etc/nginx/conf.d/netbox.conf`.

```nginx
server {
    listen 80;
    server_name netbox.lab.shandrov.ru;
    return 301 https://netbox.lab.shandrov.ru$request_uri;
}

server {
    listen 443 ssl;
    server_name netbox.lab.shandrov.ru;

    ssl_certificate     /etc/pki/tls/certs/netbox.lab.shandrov.ru.crt;
    ssl_certificate_key /etc/pki/tls/private/netbox.lab.shandrov.ru.key;
    ssl_protocols TLSv1.2 TLSv1.3;

    client_max_body_size 20m;

    location /static/ {
        alias /opt/netbox/netbox/static/;
    }

    location / {
        proxy_pass http://127.0.0.1:8001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

In production we bound the TLS listener to a specific interface address. Validate the configuration before reloading.

```bash
sudo nginx -t
sudo systemctl reload nginx
sudo ss -lntp | grep ':443'
sudo journalctl -u nginx -n 60 --no-pager
```

Allow HTTPS only from the intended trusted networks. Review existing firewall rules as well.

```bash
sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="10.20.30.0/24" service name="https" accept'
sudo firewall-cmd --reload
```

Include the FQDN in `ALLOWED_HOSTS`. For redirect issues check `X-Forwarded-Proto` and trusted proxy settings.

## 07 / Verify HTTPS
On a client without the root installed, supply a verified CA file.

```bash
curl --cacert ./Lab-Enterprise-Root-CA.crt \
  -I https://netbox.lab.shandrov.ru/

openssl s_client \
  -connect netbox.lab.shandrov.ru:443 \
  -servername netbox.lab.shandrov.ru \
  -CAfile ./Lab-Enterprise-Root-CA.crt \
  -verify_return_error < /dev/null
```

Expect HTTP 200 or the intended redirect, the correct DNS SAN and `Verify return code: 0 (ok)`. Using `curl -k` skips certificate verification.

## 08 / Resolve the Chrome warning on Ubuntu
Obtain the root over a trusted channel. Compare its SHA-256 fingerprint with the value supplied by the PKI administrator.

```bash
openssl x509 -in Lab-Enterprise-Root-CA.crt \
  -noout -subject -issuer -fingerprint -sha256
```

Import it into Ubuntu's system store.

```bash
sudo install -o root -g root -m 0644 \
  Lab-Enterprise-Root-CA.crt \
  /usr/local/share/ca-certificates/lab-enterprise-root-ca.crt
sudo update-ca-certificates

curl -I https://netbox.lab.shandrov.ru/
```

Our Chrome installation also required the root in the user's NSS database with trust flags `C,,`.

```bash
sudo apt install -y libnss3-tools
mkdir -p "$HOME/.pki/nssdb"

if [ ! -f "$HOME/.pki/nssdb/cert9.db" ]; then
  certutil -N -d "sql:$HOME/.pki/nssdb" --empty-password
fi

certutil -A \
  -d "sql:$HOME/.pki/nssdb" \
  -n "Lab-Enterprise-Root-CA" \
  -t "C,," \
  -i ./Lab-Enterprise-Root-CA.crt

certutil -L -d "sql:$HOME/.pki/nssdb"
```

Run certutil as the browser user. Inspect any existing entry with the same name before importing. Check the actual store used by your browser build. The warning disappeared after import and both curl and OpenSSL verified the chain.

## 09 / Troubleshooting

| Symptom | Checks |
| --- | --- |
| Untrusted issuer | Check the root fingerprint, system store and NSS. |
| ERR_CERT_COMMON_NAME_INVALID | Inspect DNS and `openssl x509 -ext subjectAltName`. |
| curl error 60 | Test with `--cacert` and inspect intermediates with `openssl s_client`. |
| Nginx fails to start | Check key access, PEM format, `nginx -t`, the journal and SELinux AVC events. |
| 502 Bad Gateway | Check Gunicorn, `systemctl status netbox` and `ss -lntp`. |
| Unexpected redirects | Check forwarded headers, proxy settings and allowed hosts. |

## 10 / After upgrading NetBox to 4.7.3
On 19 October 2026 curl returned HTTP 302 with SSL verify result 0. OpenSSL confirmed the DNS SAN, signature by the enterprise root and validity from 19 October 2026 to 18 October 2028. The patch upgrade did not require reissuance.

## 11 / Renewal
Monitor expiry. After renewal check the SAN, key match and certificate chain, then run `nginx -t && systemctl reload nginx`. The private key stays on Linux throughout. Distribute the public root only after verifying its authenticity.

## References
- [Deploying NetBox 4.7 on AlmaLinux 9 with PostgreSQL, Redis, Gunicorn and Nginx](/notes/linux/netbox-almalinux9-deployment/)
- [Upgrading NetBox 4.7.1 to 4.7.3: backups, upgrade.sh and HTTPS checks](/notes/linux/netbox-upgrade-4-7-1-to-4-7-3/)
- [NetBox — HTTP Server Setup](https://netbox.readthedocs.io/en/stable/installation/5-http-server/)
- [OpenSSL — TLS Certificate Requests](https://docs.openssl.org/3.0/man1/openssl-req/)
- [Microsoft Learn — certreq](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/certreq_1)
- [NSS certutil manual](https://manpages.ubuntu.com/manpages/noble/man1/certutil.1.html)
