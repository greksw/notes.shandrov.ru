---
title: "VPN-CA selective routing with MikroTik, sing-box, NaiveProxy and Hysteria2"
description: "Route selected services through a Linux gateway and a shared edge IP while keeping ordinary traffic on the existing Multi-WAN setup."
category: "Networking"
tags: ["mikrotik", "routeros", "sing-box", "naiveproxy", "hysteria2", "policy-routing", "anti-dpi"]
published: 2026-09-29
updated: 2026-09-29
status: current
testedOn: ["RouterOS 7.23.5", "AlmaLinux 10.2", "sing-box 1.14.2", "Hysteria2 2.12.3", "Caddy 2.11.4"]
featured: false
lang: "en"
translationKey: "networking/vpn-ca-project-overview"
---

## Project scope
We needed a separate route for destinations that were blocked or difficult to reach. Keeping ordinary traffic on the primary WAN reduces latency and reliance on the VPS. All public IPs, domains, logins and credentials in the series are examples.

## Architecture

    LAN / Wi-Fi clients
            |
            v
        MikroTik
            |
            +-- destination in SELECTED-DST --------------------+
            |                                                    |
            |                                              Linux gateway
            |                                              192.168.50.61
            |                                                 /      \
            |                                            TCP /        \ UDP
            |                                               v          v
            |                                         NaiveProxy   Hysteria2
            |                                          TCP/443      UDP/443
            |                                               \          /
            |                                                v        v
            |                                             CA edge VPS
            |                                           203.0.113.10
            |
            +-- everything else --> main routing --> normal WAN

MikroTik classifies traffic and applies policy routing. The Linux gateway receives selected flows through TUN. NaiveProxy handles TCP over HTTPS using HTTP/2 on TCP port 443. Hysteria2 handles UDP on UDP port 443. Both leave the VPS through the same public IP.

## Why route only selected destinations?
A full tunnel makes every service depend on the VPS. It adds round trips even to nearby services, loads the edge and complicates Multi-WAN failover. An edge outage could affect the entire network. Here only SELECTED-DST follows the new route. The main routing table handles everything else.

## Why two transports?
NaiveProxy carries TCP streams over HTTPS. Hysteria2 preserves UDP for QUIC, HTTP/3 and other datagram applications.

    TCP/443 -> Caddy + Naive forward proxy
    UDP/443 -> Hysteria2

Disable HTTP/3 on the Caddy listener so it leaves UDP port 443 available to Hysteria2.

## RouterOS policy
The production routing table and route:

    /routing/table
    add name=to-VPN-EDGE fib

    /ip/route
    add dst-address=0.0.0.0/0         routing-table=to-VPN-EDGE         gateway=192.168.50.61@main         distance=1

Separate rules mark UDP and TCP for the selected destinations.

    /ip/firewall/mangle
    add chain=prerouting action=mark-routing         new-routing-mark=to-VPN-EDGE passthrough=no         protocol=udp         src-address-list=CLIENTS         dst-address-list=SELECTED-DST         connection-mark=no-mark         comment="VPN-EDGE | SELECTED DST | UDP"

    add chain=prerouting action=mark-routing         new-routing-mark=to-VPN-EDGE passthrough=no         protocol=tcp         src-address-list=CLIENTS         dst-address-list=SELECTED-DST         connection-mark=no-mark         comment="VPN-EDGE | SELECTED DST | TCP"

Other traffic receives no routing mark from these rules.

## Three integration problems
**1. DNS.** A MikroTik DNS redirect can intercept a UDP test to 8.8.8.8:53 after mangle processing. The Linux gateway never sees that packet.

**2. Reverse path filtering.** Strict reverse path filtering on the dynamically created tun0 discarded replies that Hysteria2 had already delivered. These settings worked here.

    all     = 0
    default = 0
    ens18   = 1
    tun0    = 0

**3. Connection tracking.** Existing connections can retain the previous VPN policy until they expire or are selectively removed.

## Standby VPN
Leave the previous VPN configured with classification disabled. To roll back, disable the VPN-EDGE SELECTED DST rules, enable the original destination marking rule and clear stale connections only for affected clients if necessary.

## Result

    selected destinations
        -> MikroTik
        -> local sing-box gateway
        -> TCP: NaiveProxy
        -> UDP: Hysteria2
        -> external edge

    all other traffic
        -> main routing
        -> normal ISP uplink

The alternate route operates alongside Multi-WAN. Only one classification policy needs to be active at a time. The three guides below cover the edge, local gateway and ongoing operations.

## References
- [VPN-CA edge server with Caddy, NaiveProxy and Hysteria2](/notes/networking/vpn-ca-edge-naive-hysteria2/)
- [VPN-CA local gateway with sing-box TUN and MikroTik policy routing](/notes/networking/vpn-ca-local-gateway-sing-box-mikrotik/)
- [VPN-CA operations and troubleshooting for a selective gateway](/notes/networking/vpn-ca-operations-troubleshooting/)
