---
title: "Private Matrix on AlmaLinux 9 with Synapse, Element X and LiveKit"
description: "How a private Matrix deployment replaced Jabber, including split DNS, OpenID discovery and debugging MatrixRTC calls behind MikroTik."
category: "Applications & Services"
tags: ["matrix", "synapse", "livekit", "webrtc", "almalinux", "nginx", "postgresql"]
published: 2026-09-23
updated: 2026-09-23
status: current
testedOn: ["AlmaLinux 9.8", "Synapse 1.161.0", "LiveKit 1.13.7", "lk-jwt-service 0.7.0", "Element X 26.09.2"]
featured: false
lang: "en"
translationKey: "applications/self-hosted-matrix-almalinux-livekit"
---

We wanted to replace Jabber without depending on Telegram. The challenge was getting identity, discovery, OpenID, NAT and WebRTC to work across several hosts.

## 01 / Requirements
Use local `@user:shandrov.ru` accounts, admin-only registration, encrypted rooms, files, push notifications and voice and video calls in Element X on Android. We needed backups and existing TLS ingress behind MikroTik. Federation was unnecessary. Keep the number of exposed services small.

## 02 / Architecture
Components on the AlmaLinux 9 VM:

```text
Matrix VM
├── Synapse
├── PostgreSQL
├── nginx
├── LiveKit
└── lk-jwt-service
```

Shared TLS ingress:

```text
Internet
   |
   | TCP/443
   v
public IP
   |
   v
srv-prom / nginx
   |
   +--> matrix.shandrov.ru
   |       |
   |       v
   |   srv-matrix-01 nginx
   |       |
   |       v
   |   Synapse :8008
   |
   +--> rtc.shandrov.ru
           |
           v
       srv-matrix-01 nginx
           |
           +--> /livekit/sfu --> LiveKit :7880
           |
           +--> /livekit/jwt --> lk-jwt-service :8080
```

WebRTC media goes directly to LiveKit:

```text
Internet
   |
   +--> TCP/7881
   |
   +--> UDP/7882
           |
           v
      LiveKit SFU
```

This leaves Grafana and other HTTPS services on the existing ingress.

## 03 / Matrix identity

```yaml
server_name: "shandrov.ru"
public_baseurl: "https://matrix.shandrov.ru/"
```

`server_name` determines the user ID:

```text
@admin:shandrov.ru
@user1:shandrov.ru
@user2:shandrov.ru
```

`public_baseurl` locates the homeserver. Synapse listens on loopback only:

```yaml
listeners:
  - port: 8008
    type: http
    tls: false
    bind_addresses:
      - "127.0.0.1"
```

We used PostgreSQL 16 and mounted a separate media disk at `/srv/matrix-media`. Disable self-registration:

```yaml
enable_registration: false
allow_guest_access: false
```

Create users with `register_new_matrix_user`.

## 04 / Local directory

```yaml
user_directory:
  enabled: true
  search_all_users: true
  prefer_local_users: true
  exclude_remote_users: true
```

Enabling the directory let Element X users find one another without entering full Matrix IDs.

## 05 / TLS and split DNS
Grafana already used public TCP 443. Instead of forwarding it to the VM, nginx selects the service using SNI:

```text
grafana.shandrov.ru -> Grafana
matrix.shandrov.ru  -> Synapse frontend
rtc.shandrov.ru     -> MatrixRTC / LiveKit
```

Inside the LAN, MikroTik resolves these names to the ingress LAN address:

```text
grafana.shandrov.ru -> 10.20.30.10
matrix.shandrov.ru  -> 10.20.30.10
rtc.shandrov.ru     -> 10.20.30.10
```

One missing record caused browser timeouts via the public IP even though a local curl test passed. Adding the record and clearing DNS caches fixed it.

## 06 / Client discovery
Since identities use shandrov.ru and Synapse runs at matrix.shandrov.ru, publish this endpoint on the main domain:

```text
https://shandrov.ru/.well-known/matrix/client
```

Contents:

```json
{
  "m.homeserver": {
    "base_url": "https://matrix.shandrov.ru"
  },
  "org.matrix.msc4143.rtc_foci": [
    {
      "type": "livekit",
      "livekit_service_url": "https://rtc.shandrov.ru/livekit/jwt"
    }
  ]
}
```

Caddy on the separate website VPS advertises the homeserver and RTC authorization service. It does not proxy Matrix traffic.

## 07 / LiveKit
Element X used MatrixRTC. A standalone coturn installation could not provide the entire calling stack.

```text
Synapse
   |
   +--> MatrixRTC transport discovery
   |
lk-jwt-service
   |
   +--> Matrix/OpenID verification
   +--> LiveKit JWT issuance
   |
LiveKit SFU
```

Versions at deployment:

```text
Synapse          1.161.0
LiveKit          1.13.7
lk-jwt-service   0.7.0
```

LiveKit settings:

```yaml
port: 7880

rtc:
  tcp_port: 7881
  udp_port: 7882
  use_external_ip: true
  advertise_internal_ip: true
  skip_external_ip_validation: true
```

Keep TCP 7880 behind the reverse proxy. Expose only these media ports directly:

```text
7881/tcp
7882/udp
```

A single UDP multiplexing port, 7882, suits this small installation. Increasing the receive buffer cleared the LiveKit warning:

```text
net.core.rmem_max = 5000000
```

## 08 / Synapse
Experimental features used for this deployment:

```yaml
experimental_features:
  msc3266_enabled: true
  msc4143_enabled: true
  msc4222_enabled: true
  msc4502_enabled: true
  msc4512_enabled: true
```

Transport:

```yaml
matrix_rtc:
  transports:
    - type: livekit
      url: "wss://rtc.shandrov.ru/livekit/sfu"
      livekit_service_url: "https://rtc.shandrov.ru/livekit/jwt"
```

Add the OpenID resource to the listener without enabling full federation:

```yaml
resources:
  - names:
      - client
      - openid
```

## 09 / Registering lk-jwt-service
The Application Service registration needs the exact MSC4502/MSC4512 field names:

```yaml
io.element.msc4502.scopes:
  - "urn:matrix:client:io.element.msc4502:rooms:is_joined"

io.element.msc4512.proxy_prefix: "rtc/livekit"
io.element.msc4512.proxy_url: "http://127.0.0.1:8080"
```

Synapse loaded the service even with incorrect fields. The log showed:

```text
proxy_url: None
proxy_prefix: None
scopes: set()
```

After correction:

```text
proxy_url: http://127.0.0.1:8080
proxy_prefix: rtc/livekit
scopes: urn:matrix:client:io.element.msc4502:rooms:is_joined
```

An active systemd unit alone would have missed this integration failure.

## 10 / Two failures during setup

### MISSING_MATRIX_RTC_TRANSPORT

```text
MISSING_MATRIX_RTC_TRANSPORT
```

The homeserver was not advertising a transport. Configuring `matrix_rtc` produced:

```json
{
  "rtc_transports": [
    {
      "type": "livekit",
      "url": "wss://rtc.shandrov.ru/livekit/sfu",
      "livekit_service_url": "https://rtc.shandrov.ru/livekit/jwt"
    }
  ]
}
```

### OPEN_ID_ERROR

```text
OPEN_ID_ERROR
```

Element X obtained a token, but the authorization service needed the Matrix OpenID userinfo endpoint to verify it. Starting from shandrov.ru, it looked for:

```text
https://shandrov.ru/.well-known/matrix/server
```

That endpoint was absent, so federation fallback led to the wrong destination. We added:

```text
https://shandrov.ru/.well-known/matrix/server
```

 

```json
{
  "m.server": "matrix.shandrov.ru:443"
}
```

The userinfo response then contained:

```json
{
  "sub": "@admin:shandrov.ru"
}
```

Server discovery here supports OpenID without opening the full federation API.

## 11 / Test RTC independently
Before testing the phone, we requested a token:

```text
HTTP 200
jwt_received = true
```

The authorization service created a LiveKit room and issued an SFU token. LiveKit logged room creation and a successful webhook. A real call produced:

```text
starting RTC session
```

We could now verify each step independently:

```text
Synapse
  -> Application Service
  -> lk-jwt-service
  -> LiveKit Room API
  -> JWT
  -> WebSocket signaling
  -> WebRTC session
```

Then we tested end to end in Element X.

## 12 / Redis
This single-node authorization service uses in-memory state. With this setting it can recover operational state after a restart:

```text
LIVEKIT_REDIS_URL
```

Losing in-memory authorization state does not erase Matrix rooms, messages, media or call history. Consider Redis for delegated delayed leave jobs, restart resilience, multiple authorization instances or high availability.

## 13 / Exposure
Synapse and lk-jwt-service bind to `127.0.0.1:8008` and `127.0.0.1:8080` respectively. Keep signaling behind ingress, secrets in root-only configuration and SELinux enforcing. Restrict backend nginx access to the TLS ingress. Publish only public endpoints in discovery.

## 14 / Backups
Verify that recovery covers at least:

```text
PostgreSQL database
/srv/matrix-media
/etc/synapse/homeserver.yaml
Synapse signing key
Synapse secrets
/etc/matrix-rtc
/etc/livekit
nginx configuration
systemd units
TLS/ACME configuration
.well-known configuration
```

Preserve the Synapse signing key. Recreating ordinary configuration is much easier than recovering from its loss. We took a full backup after validating messaging and calls.

## 15 / Outcome

```text
Matrix ID:        @user:shandrov.ru
Homeserver:       matrix.shandrov.ru
RTC:              rtc.shandrov.ru
Client:           Element X
Database:         PostgreSQL
SFU:              LiveKit
Authorization:    lk-jwt-service
TLS ingress:      nginx
Root discovery:   Caddy
```

Local search, encrypted rooms, files, push for registered pushers and Android audio and video calls worked over LAN and the Internet. A missing discovery endpoint looked like a client, firewall or WebRTC fault. Testing each service separately isolated the cause.
