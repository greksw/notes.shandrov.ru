---
title: "Selective VPN routing with MikroTik, IPsec, GRE, sing-box and encrypted DNS"
description: "How a single Windows client used a remote Linux gateway while the rest of the site retained its existing WAN, VPN and AD DNS configuration."
category: "Networking"
tags: ["mikrotik", "routeros", "ipsec", "gre", "sing-box", "hysteria2", "naiveproxy", "dns", "policy-routing", "troubleshooting"]
published: 2026-11-06
updated: 2026-11-06
status: lab
testedOn: ["RouterOS 7.x", "AlmaLinux", "sing-box"]
featured: false
lang: "en"
translationKey: "networking/mikrotik-ipsec-gre-sing-box-selective-vpn"
---

**6 November 2026.** Single-client pilot. No site-wide deployment.

## Objective
Send selected destinations through a second site's Linux gateway. Keep the original VPN and ordinary Internet access, preserve AD DNS, encrypt upstream queries for selected zones and avoid broad access to the second LAN. Verify the client, routers and Linux separately.

All names, addresses, VLANs, accounts and rules are illustrative. Adapt the examples before use.

## Architecture

| Component | Function | Example |
| --- | --- | --- |
| site-a-gw, RouterOS 7 | Policy routing and DNS forwarding | VLAN 10, 10.10.10.1 |
| site-b-gw, RouterOS 7 | Handoff to Linux | VLAN 20, 10.20.20.1 |
| vpn-gw, AlmaLinux | sing-box gateway | 10.20.20.61 |

The client 10.10.10.192 uses AD DNS, which forwards external queries to the local router.

```text
                          SITE A

 Windows 10.10.10.192
          |
     VLAN 10
          |
   site-a-gw (RouterOS)
      |             \
      |              \  DNS for selected domains
      |               \  AD DNS -> site-a-gw FWD
      |                \
      |   IPsec S2S     \ IPsec S2S: queries to 10.20.20.61:53
      | + GRE overlay    \
      v                    v
   site-b-gw -------------+---------------- SITE B
      |
      | route selected destinations
      v
 vpn-gw (10.20.20.61)
      |  sing-box TUN: client traffic
      |  separate sing-box DNS:53
      |
      +-- TCP  -> NaiveProxy -> external VPN server
      +-- UDP  -> Hysteria2  -> external VPN server
      +-- DNS  -> DoH 1.1.1.1:443 via Hysteria2
```

DNS goes to 10.20.20.61:53 over existing IPsec connectivity. Selected public traffic traverses GRE over the protected link.

| GRE | A | B |
| --- | --- | --- |
| Inner address | 172.20.250.1/30 | 172.20.250.2/30 |
| Outer address | 10.10.10.1 | 10.20.20.1 |
| Interface | gre-site-a-b | Peer GRE |
| MTU | 1300 | 1300 |

Before PBR, both directions returned 5/5 replies at about 7 ms. We did not complete a full PMTU study.

## 1. RouterOS policy
The to-REMOTE-VPN table forwards marked traffic to 172.20.250.2. A backup blackhole is configured but has not been tested by dropping GRE.

VPN-PILOT-SRC contained only the test client. VPN-TARGETS combined static BGP-derived prefixes with addresses learned from DNS.

```routeros
/ip firewall mangle
add chain=prerouting in-interface-list=LAN \
    src-address-list=VPN-PILOT-SRC \
    dst-address-list=VPN-TARGETS \
    dst-address-type=!local \
    action=mark-routing new-routing-mark=to-REMOTE-VPN \
    passthrough=no \
    comment="SITE-A-B | USERS VLAN10 selective routing"
```

Translate traffic entering GRE to 172.20.250.1:

```routeros
/ip firewall nat
add chain=srcnat \
    src-address-list=VPN-PILOT-SRC \
    dst-address-list=VPN-TARGETS \
    out-interface=gre-site-a-b \
    action=src-nat to-addresses=172.20.250.1 \
    comment="SITE-A-B | USERS VLAN10 SNAT"
```

These fragments illustrate existing rules. Avoid duplicates and review order against other mangle rules, NAT, IPsec exemptions and the original VPN. Inspect without changes:

```routeros
/ip firewall mangle print detail where comment="SITE-A-B | USERS VLAN10 selective routing"
/ip firewall nat print detail where comment="SITE-A-B | USERS VLAN10 SNAT"
/ip firewall mangle print stats where comment="SITE-A-B | USERS VLAN10 selective routing"
/ip firewall nat print stats where comment="SITE-A-B | USERS VLAN10 SNAT"
/ip firewall address-list print where list="VPN-PILOT-SRC"
```

## 2. DNS and client traffic

### Incomplete answers
Some queries returned only a CNAME or no answer. A main page could load while CDN assets failed. We retained the corporate resolver path:

```text
Windows -> AD DNS -> site-a-gw MikroTik DNS FWD -> site-b-gw -> sing-box DNS -> DoH/Hysteria2
```

No workstation DNS changes or new conditional forwarders on DCs were required.

### Dedicated Linux resolver
We added vpn-dns-proxy.service alongside sing-box.service. It uses Cloudflare DoH on 1.1.1.1:443 at /dns-query with detour hy2-out. UDP and TCP listeners use 10.20.20.61:53 and 127.0.0.1:1055. The rule is hijack-dns.

The vpn-dns account has CAP_NET_BIND_SERVICE with NoNewPrivileges, PrivateTmp and ProtectHome. Firewalld restricts port 53 to the intersite source.

```bash
systemctl is-active sing-box vpn-dns-proxy
systemctl is-enabled vpn-dns-proxy
firewall-cmd --check-config
ss -lntup | grep ':53'

dig @10.20.20.61 -p 53 chatgpt.com A +short
journalctl -u vpn-dns-proxy -n 30 --no-pager
```

Logs confirmed the upstream used outbound/hysteria2[hy2-out].

### Router-originated queries
SITE-A chose 10.10.99.2 as the source, outside the IPsec selectors. Two targeted SNAT rules rewrote just UDP and TCP DNS traffic from that source to 10.10.10.1 for destination 10.20.20.61. General NAT stayed unchanged. Linux confirmed the corrected source. Working subnet connectivity alone cannot validate a router's source selection.

## 3. Named forwarder and dynamic addresses

```routeros
/ip dns forwarders print detail where name="DNS-VIA-HY2"
```

Point the forwarder at 10.20.20.61. Selected zones use:

```text
forward-to=DNS-VIA-HY2
match-subdomain=yes
address-list=VPN-TARGETS
```

Only two web services and their CDNs moved to this upstream. Public examples omit their actual names.

```routeros
/ip dns forwarders print detail where name="DNS-VIA-HY2"
/ip dns static print detail where type=FWD
/ip dns cache print detail
```

RouterOS populates VPN-TARGETS for the DNS TTL plus address-list-extra-time. Static prefixes remain independent. Some CDN addresses were already covered. Exact address matches can miss an enclosing CIDR prefix.

## 4. Windows and router checks
HTTP 200 alone cannot prove which path was used. Confirm the client, compare counters and check the external IP at the destination.

```powershell
Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -like '10.10.10.*' } |
    Select-Object InterfaceAlias, IPAddress, PrefixLength
```

The sole pilot address was 10.10.10.192/24. Replace the service and CDN placeholders below with actual FQDNs and compare router and AD DNS answers.

```powershell
Resolve-DnsName -Name '<service-domain>' -Type A -Server 10.10.10.1
Resolve-DnsName -Name '<CDN-domain>' -Type A -Server 10.10.20.11
```

Test HTTPS without the system proxy:

```powershell
curl.exe -4 -sS -L --http1.1 `
    --noproxy "*" `
    --connect-timeout 10 --max-time 30 `
    -o NUL `
    -w "HTTP=%{http_code} IP=%{remote_ip} SIZE=%{size_download} TIME=%{time_total}s`n" `
    https://chatgpt.com/
```

| Test | Result |
| --- | --- |
| Service A | 200, about 369 KB in 2.15 s, browser loaded |
| Service B | 200, about 381 KB in 2.15 s, browser loaded |
| CDN B | CNAME and A through both resolvers |
| chatgpt.com | 200 in 2.11 s |
| auth.openai.com HEAD | 403 with Cf-Mitigated challenge |

Service B counters changed during the browser test:

```text
mangle:   5 061 -> 6 147  (+1 086 packets)
GRE SNAT:    21 ->    27  (+6 NAT matches)
```

NAT typically matches the first packet of a connection. Aggregate counters support the routing diagnosis without proving the path of every request.

### Confirming public egress
Unexpected DNS answers alone did not establish tampering. We tested HTTPS and egress without pinning addresses:

```powershell
curl.exe -4 -sS --noproxy "*" `
    --connect-timeout 10 --max-time 20 `
    https://chatgpt.com/cdn-cgi/trace |
    Select-String -Pattern '^(ip|colo)='
```

The request to chatgpt.com used the expected public VPN address. We omit IP and location. The authentication and challenge domains appeared dynamically in VPN-TARGETS. A challenged HEAD request did not establish whether interactive login worked. Full login remained unverified.

## 5. Isolation and remaining risks
Keep the pilot limited to one client. Permit only the selected IPsec source to reach Linux DNS on TCP and UDP 53. Keep Linux filtering and separate services. The blackhole and vpn-egress-guard.service were present, but no GRE, Linux or upstream outage was simulated. Keep the old path until failure tests pass.

Monitor TTLs, dynamic entry expiry, resolver logs, DNS exposure, path MTU and FastTrack treatment of policy-routed flows.

## Outcome
Verified client path:

```text
site A client -> MikroTik PBR -> IPsec/GRE -> site-b-gw -> Linux sing-box -> VPN server
```

Separate DNS path:

```text
AD DNS -> MikroTik FWD -> IPsec -> sing-box DNS -> DoH/Hysteria2
```

Two sites and their CDNs resolved and loaded. GRE counters increased and the ChatGPT HTTPS request used the intended egress. Test authenticated use, other services, failures and a wider client group before withdrawing the previous VPN.

## References
- [DNS](https://help.mikrotik.com/docs/spaces/ROS/pages/37748767/DNS)
- [MikroTik RouterOS — Policy Routing](https://help.mikrotik.com/docs/spaces/ROS/pages/59965508/Policy%20Routing)
- [MikroTik RouterOS — Mangle](https://help.mikrotik.com/docs/spaces/ROS/pages/48660587/Mangle)
