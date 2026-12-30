---
title: "VPN-CA operations and troubleshooting for a selective gateway"
description: "Trace a request from MikroTik through sing-box to the edge, diagnose DNS redirects and dropped replies, and switch back to the standby VPN."
category: "Networking"
tags: ["operations", "troubleshooting", "mikrotik", "sing-box", "hysteria2", "naiveproxy"]
published: 2026-09-29
updated: 2026-09-29
status: current
testedOn: ["RouterOS 7.23.5", "AlmaLinux 10.2", "sing-box 1.14.2", "Hysteria2 2.12.3"]
featured: false
lang: "en"
translationKey: "networking/vpn-ca-operations-troubleshooting"
---

## Routine checks
On MikroTik, look for an active route and increasing SELECTED DST counters when clients access the selected services.

    /ip route print detail where routing-table=to-VPN-EDGE

    /ip firewall mangle print stats     where comment~"VPN-EDGE"

On Linux, check the service, interface and reverse path filtering.

    systemctl is-active sing-box
    ip -br addr show tun0

    sysctl       net.ipv4.conf.default.rp_filter       net.ipv4.conf.ens18.rp_filter       net.ipv4.conf.tun0.rp_filter

Expected values:

    default = 0
    ens18   = 1
    tun0    = 0

On the edge, Caddy should own TCP port 443 and Hysteria2 should own UDP port 443.

    systemctl is-active caddy
    systemctl is-active hysteria-server

    ss -lntp | grep ':443'
    ss -lunp | grep ':443'

## Prove which route is in use
Loading a page tells you little about the route. Check TCP egress first.

    curl -4 -sS https://api.ipify.org

Then query OpenDNS over UDP.

    dig +short @208.67.222.222 myip.opendns.com A

Both should return the edge IP on a full-tunnel test machine. Under selective routing, an ordinary site should see the main WAN IP. Check selected destinations using mangle counters and the sing-box journal.

## Identify the outbound
Follow the journal.

    journalctl -u sing-box -f

Look for this sequence for TCP:

    inbound/tun[tun-in]: inbound redirect connection from 192.168.50.x
    outbound/naive[naive-out]: outbound connection to ...

For UDP:

    inbound/tun[tun-in]: inbound packet connection from 192.168.50.x
    outbound/hysteria2[hy2-out]: outbound packet connection to ...

## MikroTik marks a packet but Linux never sees it
Check NAT redirects and firewall rules.

    /ip firewall mangle print stats
    /ip firewall nat print detail without-paging
    /ip firewall filter print stats

A DNS redirect can turn a packet marked in prerouting into a query to the router itself. Capture on Linux as well.

    tcpdump -eni ens18 -nn       'host 192.168.50.100'

If the packet leaves MikroTik but never reaches ens18, check the VLAN and layer 2 path. If it stays on MikroTik, inspect RouterOS policy.

## A reply reaches tun0 but the client times out
Capture both directions.

    tcpdump -lni any -nn       '((host 8.8.8.8 and udp port 53) or (host 203.0.113.10 and udp port 443))'

In this failure the trace ends at `tun0 In`.

    ens18 In  client -> 8.8.8.8:53
    tun0 Out  client -> 8.8.8.8:53
    ens18 Out gateway -> edge:443
    ens18 In  edge:443 -> gateway
    tun0 In   8.8.8.8:53 -> client

Check reverse path filtering.

    sysctl net.ipv4.conf.tun0.rp_filter

In this topology a value of 1 drops asymmetric replies. Verify the fix survives tunnel recreation.

    systemctl restart sing-box

## Why the default matters
This one-off change disappears when sing-box recreates the interface.

    sysctl -w net.ipv4.conf.tun0.rp_filter=0

Set the default for new interfaces as appropriate for this dedicated gateway.

    net.ipv4.conf.default.rp_filter = 0

Keep strict filtering on the physical interface.

    net.ipv4.conf.ens18.rp_filter = 1

## Isolate the UDP transport
Use a minimal sing-box configuration to relay a DNS query via Hysteria2 without TUN. A reply confirms that the client, TLS, SNI, authentication, obfuscation and edge relay worked for this test. Investigate TUN, NFQUEUE, forwarding and the return route before changing either proxy.

## Capture at both ends
Local gateway:

    tcpdump -lni any -nn       '((host 8.8.8.8 and udp port 53) or (host 203.0.113.10 and udp port 443))'

Edge:

    tcpdump -lni eth0 -nn       '((udp port 443) or (host 8.8.8.8 and udp port 53))'

Compare the traces against this sequence.

    client -> tun0
    gateway -> edge UDP/443
    edge -> DNS UDP/53
    DNS -> edge
    edge -> gateway UDP/443
    tun0 -> client

## Stale connections
RouterOS can retain the old VPN mark. Inspect the affected client first. This example matches IPv4 entries displayed as `address:port`. Check the format on your router.

    /ip firewall connection print detail     where src-address~"^192[.]168[.]50[.]141:"     and connection-mark=old-vpn-mark

Confirm that every matching session belongs to the client and can be interrupted. Remove only its stale sessions.

    /ip firewall connection remove     [find where src-address~"^192[.]168[.]50[.]141:"     and connection-mark=old-vpn-mark]

Avoid flushing the router's entire connection table.

## Rollback
Keep the previous VPN configured with its classification rule disabled.

1. Disable both VPN-EDGE SELECTED DST rules.
2. Re-enable the previous destination marking rule.
3. If necessary, identify and remove stale VPN-EDGE connections for affected clients only. The earlier example matches the old VPN mark, so review the filter first.
4. Verify the external route.

This avoids rebuilding the standby IPsec tunnel during an incident.

## Update one component at a time
1. Save configurations and check free space and systemd status.
2. Update Hysteria2 on the edge and test UDP in isolation.
3. Update Caddy and NaiveProxy and test TCP.
4. Update sing-box, run `sing-box check` and restart after validation.
5. Check tun0 and rp_filter, then test TCP and UDP end to end.

## Backups
Local gateway:

    /etc/sing-box/
    /etc/sysctl.d/99-vpngw-routing.conf
    firewalld configuration

Edge:

    Caddyfile
    Hysteria2 config
    systemd unit overrides
    secrets kept separate from public documentation

MikroTik:

    /export show-sensitive=no

Keep a protected RouterOS backup in addition to the sanitized documentation export.

## Incident checklist
Check the route to-VPN-EDGE, gateway reachability, sing-box status and the presence of tun0 with rp_filter set to 0. Confirm the SELECTED DST counters increase and the journal shows naive-out or hy2-out. Check both directions on port 443 for the relevant protocol. Roll back if needed.

Trace MikroTik, ens18, tun0, the outbound, the edge and the destination in order, then follow the reply. Change the component where the packet actually disappears.

## References
- [VPN-CA selective routing with MikroTik, sing-box, NaiveProxy and Hysteria2](/notes/networking/vpn-ca-project-overview/)
- [VPN-CA edge server with Caddy, NaiveProxy and Hysteria2](/notes/networking/vpn-ca-edge-naive-hysteria2/)
- [VPN-CA local gateway with sing-box TUN and MikroTik policy routing](/notes/networking/vpn-ca-local-gateway-sing-box-mikrotik/)
