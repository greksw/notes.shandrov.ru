---
title: "VPN-CA local gateway with sing-box TUN and MikroTik policy routing"
description: "Forward selected destinations to a Linux VM, split TCP and UDP between NaiveProxy and Hysteria2, and verify the return path after a restart."
category: "Networking"
tags: ["sing-box", "mikrotik", "routeros", "tun", "policy-routing", "naiveproxy", "hysteria2"]
published: 2026-09-29
updated: 2026-09-29
status: current
testedOn: ["RouterOS 7.23.5", "AlmaLinux 10.2", "sing-box 1.14.2"]
featured: false
lang: "en"
translationKey: "networking/vpn-ca-local-gateway-sing-box-mikrotik"
---

## Gateway responsibilities
The Linux VM shares a subnet with MikroTik.

    MikroTik        192.168.50.1
    Linux gateway   192.168.50.61

MikroTik selects destinations. Linux receives the selected traffic and chooses a transport by protocol.

    TCP -> NaiveProxy
    UDP -> Hysteria2

## Enable IPv4 forwarding

    cat > /etc/sysctl.d/90-vpngw-forwarding.conf <<'EOF'
    net.ipv4.ip_forward = 1
    EOF

    sysctl --system

Check the effective value.

    sysctl net.ipv4.ip_forward

## Reverse path filtering
Strict reverse path filtering on `tun0` discarded asymmetric replies in this topology. We used the following settings.

    net.ipv4.conf.all.rp_filter = 0
    net.ipv4.conf.default.rp_filter = 0
    net.ipv4.conf.ens18.rp_filter = 1
    net.ipv4.conf.tun0.rp_filter = 0

Persist them in a sysctl file.

    cat > /etc/sysctl.d/99-vpngw-routing.conf <<'EOF'
    net.ipv4.conf.all.rp_filter = 0
    net.ipv4.conf.default.rp_filter = 0
    net.ipv4.conf.ens18.rp_filter = 1
    net.ipv4.conf.tun0.rp_filter = 0
    EOF

    sysctl --system

On restart, sing-box creates a new tunnel. The default value applies to newly created interfaces, so review its effect on other interfaces too. Here `ens18` retains strict filtering.

## TUN inbound
Replace the UID placeholder with the numeric ID of the sing-box process before validating this excerpt.

    {
      "type": "tun",
      "tag": "tun-in",
      "interface_name": "tun0",
      "address": ["172.31.255.1/30"],
      "mtu": 1500,
      "auto_route": true,
      "auto_redirect": true,
      "strict_route": false,
      "dns_mode": "disabled",
      "include_interface": ["ens18"],
      "exclude_uid": [<SING_BOX_UID>],
      "route_exclude_address": [
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "169.254.0.0/16",
        "224.0.0.0/4",
        "203.0.113.10/32"
      ]
    }

With `strict_route=true` the gateway intercepted its own traffic and timed out. We used `strict_route=false` and excluded the process UID. Exclude the edge address as well to keep outbound connections from looping through the tunnel.

## TCP via NaiveProxy

    {
      "type": "naive",
      "tag": "naive-out",
      "server": "203.0.113.10",
      "server_port": 443,
      "username": "<USER>",
      "password": "<PASSWORD>",
      "insecure_concurrency": 0,
      "tls": {
        "enabled": true,
        "server_name": "edge.example.net"
      }
    }

A literal IPv4 address prevents the gateway from selecting an unreachable IPv6 endpoint. The separate TLS server name identifies the certificate.

## UDP via Hysteria2

    {
      "type": "hysteria2",
      "tag": "hy2-out",
      "server": "203.0.113.10",
      "server_port": 443,
      "obfs": {
        "type": "salamander",
        "password": "<OBFS_PASSWORD>"
      },
      "password": "<HY2_PASSWORD>",
      "network": "udp",
      "tls": {
        "enabled": true,
        "server_name": "edge.example.net"
      }
    }

Route UDP arriving through the tunnel to Hysteria2. TCP uses the default Naive outbound.

    {
      "rules": [
        {
          "network": "udp",
          "action": "route",
          "outbound": "hy2-out"
        }
      ],
      "final": "naive-out",
      "default_interface": "ens18"
    }

## Validate and restart
Check the configuration first.

    sing-box check -c /etc/sing-box/config.json

Restart the service and inspect the interface.

    systemctl restart sing-box
    systemctl is-active sing-box
    ip -br addr show tun0

Read the filtering settings again after the tunnel has been recreated.

    sysctl       net.ipv4.conf.default.rp_filter       net.ipv4.conf.ens18.rp_filter       net.ipv4.conf.tun0.rp_filter

## firewalld
We placed the tunnel in its own zone and allowed forwarding between zones with policies.

    ens18 -> public
    tun0  -> vpngw-tun

    public -> vpngw-tun  ACCEPT
    vpngw-tun -> public  ACCEPT

The gateway needs no additional NAT rule for this tunnel because sing-box terminates the proxy connections.

## MikroTik routing table
Create a separate FIB table.

    /routing/table
    add name=to-VPN-EDGE fib

Add its default route, leaving the main table unchanged.

    /ip/route
    add dst-address=0.0.0.0/0         routing-table=to-VPN-EDGE         gateway=192.168.50.61@main         distance=1         comment="VPN-EDGE | default via Linux gateway"

## Select destinations
The rules use two address lists.

    CLIENTS      -> clients allowed to use this gateway
    SELECTED-DST -> service addresses requiring the alternate route

Apply separate rules to each protocol.

    /ip/firewall/mangle
    add chain=prerouting action=mark-routing         new-routing-mark=to-VPN-EDGE passthrough=no         protocol=udp         src-address-list=CLIENTS         dst-address-list=SELECTED-DST         connection-mark=no-mark         comment="VPN-EDGE | SELECTED DST | UDP"

    add chain=prerouting action=mark-routing         new-routing-mark=to-VPN-EDGE passthrough=no         protocol=tcp         src-address-list=CLIENTS         dst-address-list=SELECTED-DST         connection-mark=no-mark         comment="VPN-EDGE | SELECTED DST | TCP"

Other destinations continue to use the main table.

## Full-tunnel test client
To test both transports independently of the destination list, temporarily put one lab client in a separate source list. Use two mangle rules with `dst-address-list=!LOCAL_NETS` for its external TCP and UDP traffic. Disable these test rules after validation.

## DNS redirection
Check for a rule like this on MikroTik.

    chain=dstnat action=redirect protocol=udp         in-interface-list=LAN_VLANS dst-port=53

A redirected request to an external resolver may terminate on the router. For this test only, exempt the lab source list before the redirect. In production we can keep the redirect so MikroTik resolves domains and populates the destination list.

## Standby VPN
Retain the old VPN and disable its destination marking rule to avoid competing policies. This makes it possible to switch back quickly.

## Verify egress
On the full-tunnel test client, check TCP and UDP respectively.

    curl -4 -sS --max-time 15 https://api.ipify.org

Check the address reported by OpenDNS.

    dig +time=10 +tries=1 +short       @208.67.222.222 myip.opendns.com A

Both should return the edge IP. Under the normal selective policy, an ordinary site outside the destination list should see the primary WAN IP.

The operations guide covers diagnostics and rollback.

## References
- [VPN-CA selective routing with MikroTik, sing-box, NaiveProxy and Hysteria2](/notes/networking/vpn-ca-project-overview/)
- [VPN-CA operations and troubleshooting for a selective gateway](/notes/networking/vpn-ca-operations-troubleshooting/)
- [sing-box TUN](https://sing-box.sagernet.org/configuration/inbound/tun/)
- [sing-box Naive outbound](https://sing-box.sagernet.org/configuration/outbound/naive/)
- [sing-box Hysteria2 outbound](https://sing-box.sagernet.org/configuration/outbound/hysteria2/)
