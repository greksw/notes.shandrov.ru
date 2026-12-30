---
title: "VPN-CA edge server with Caddy, NaiveProxy and Hysteria2"
description: "Run Caddy and NaiveProxy on TCP port 443 alongside Hysteria2 on UDP port 443. Check TLS, firewall rules and UDP forwarding independently."
category: "Networking"
tags: ["caddy", "naiveproxy", "hysteria2", "almalinux", "tls", "proxy"]
published: 2026-09-29
updated: 2026-09-29
status: current
testedOn: ["AlmaLinux 10.2", "Caddy 2.11.4", "Hysteria2 2.12.3"]
featured: false
lang: "en"
translationKey: "networking/vpn-ca-edge-naive-hysteria2"
---

## What the edge server does
Both transports terminate on one VPS and share its public egress IP.

    Internet clients
          |
          | TCP/443
          v
       Caddy
    forward_proxy
          |
          +--> Internet

    local gateway
          |
          | UDP/443
          v
      Hysteria2
          |
          +--> Internet

The examples use these placeholders. Keep real addresses, credentials and secrets private.

    edge.example.net
    203.0.113.10

## VPS requirements
For our selected traffic, 1–2 vCPUs and 1–2 GB of RAM were enough. The VPS needs a public IPv4 address, AlmaLinux 10 or another recent Linux distribution, inbound TCP and UDP on port 443 and a DNS A record pointing to the server for TLS.

Check IPv4 routing before starting either proxy.

    ip -4 addr
    ip route
    curl -4 https://api.ipify.org

## Caddy and NaiveProxy
Use a Caddy build that includes the Naive-compatible `forward_proxy` module. The HTTPS site and proxy share TCP port 443. Disable HTTP/3 so Hysteria2 can bind UDP port 443.

Simplified global options:

    {
        order forward_proxy before file_server

        servers {
            protocols h1 h2
        }
    }

Site block:

    edge.example.net {
        forward_proxy {
            basic_auth USER PASSWORD
            hide_ip
            hide_via
            probe_resistance
        }

        root * /var/www/edge
        file_server
    }

The ordinary website lets you test TLS, SNI and HTTP/2 in a browser independently of CONNECT.

## Check the HTTPS endpoint
After starting Caddy, check for an HTTP response without certificate errors.

    curl -sSI --http2 https://edge.example.net/

Verify that Caddy owns the TCP socket.

    ss -lntp | grep ':443'

## Hysteria2 on UDP port 443
Hysteria2 uses the same hostname and TLS identity. This is a configuration excerpt.

    listen: :443

    tls:
      cert: /path/to/fullchain.pem
      key: /path/to/privkey.pem
      sniGuard: strict

    obfs:
      type: salamander
      salamander:
        password: CHANGE_ME

    auth:
      type: password
      password: CHANGE_ME

    udpIdleTimeout: 60s

Keep secrets out of shell history. If Caddy issues the certificate, grant Hysteria2 only the read access it needs. Keep certificate directories private.

## Service management
Configure automatic startup and restart on failure. Substitute the unit name used by your installation.

    systemctl is-enabled hysteria-server
    systemctl is-active hysteria-server
    journalctl -u hysteria-server -n 50 --no-pager

## Firewall
The HTTPS service typically covers TCP only. Allow UDP explicitly and check the active rules.

    firewall-cmd --permanent --add-service=https
    firewall-cmd --permanent --add-port=443/udp
    firewall-cmd --reload

Check both protocols.

    firewall-cmd --list-all

## Test UDP before adding the tunnel
A successful TCP connection over Hysteria2 leaves UDP forwarding untested. Send a DNS query through the relay and capture the exchange on the edge.

    tcpdump -lni eth0 -nn       '((udp port 443) or (host 8.8.8.8 and udp port 53))'

Look for all four legs.

    client -> edge UDP/443
    edge -> 8.8.8.8:53
    8.8.8.8:53 -> edge
    edge UDP/443 -> client

## Acceptance checks
TCP and UDP have separate sockets. Sharing an address and port number simplifies DNS and firewall rules.

    TCP/443 -> Naive
    UDP/443 -> Hysteria2

Verify the A record, certificate and HTTP/2 response. Confirm that Caddy has HTTP/3 disabled, each service owns its expected socket and both protocols pass the firewall. A Naive CONNECT test should show the VPS address. The UDP test should return a real DNS response.

Continue with the local sing-box gateway and MikroTik routing rules.

## References
- [VPN-CA selective routing with MikroTik, sing-box, NaiveProxy and Hysteria2](/notes/networking/vpn-ca-project-overview/)
- [VPN-CA local gateway with sing-box TUN and MikroTik policy routing](/notes/networking/vpn-ca-local-gateway-sing-box-mikrotik/)
- [NaiveProxy](https://github.com/klzgrad/naiveproxy)
- [Caddy forwardproxy](https://github.com/caddyserver/forwardproxy)
- [Hysteria2 documentation](https://v2.hysteria.network/)
