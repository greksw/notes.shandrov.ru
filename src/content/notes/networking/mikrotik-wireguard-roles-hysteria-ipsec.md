---
title: "MikroTik WireGuard roles: administrative access, VPN-only peers and IPsec routing"
description: "One RouterOS 7 interface serves two access levels, with selected Internet destinations forwarded through Hysteria."
category: "Networking"
tags: ["mikrotik","routeros","wireguard","ipsec","firewall","nat","hysteria","policy-routing"]
published: 2026-11-08
updated: 2026-11-08
status: lab
testedOn: ["RouterOS 7.24.6"]
featured: false
lang: "en"
translationKey: "networking/mikrotik-wireguard-roles-hysteria-ipsec"
---

**8 November 2026.** The RouterOS 7.24.6 import succeeded and the user confirmed administrative access. Treat other acceptance checks separately. These are anonymized fragments with dependencies on existing rules and lists.

## Architecture
SITE-A runs wg1 at 10.250.50.1/24 on example UDP port 51820. Management uses 10.50.10.0/24 and servers 10.50.20.0/24. IPsec connects SITE-B through SITE-F. Table to-EGRESS-VPN points to vpn-egress-01 at 10.50.10.61. Only destinations matching static or DNS-derived VPN-DESTINATIONS use that gateway.

```text
                      wg1 / 10.250.50.1/24
                                |
             +------------------+------------------+
             |                                     |
      ADMIN: .2-.50                         VPN-ONLY: .51-.100
             |                                     |
    VLAN + S2S IPsec                       no VLAN/S2S access
             |                                     |
             +------------------+------------------+
                                |
                  dst in VPN-DESTINATIONS ?
                    /             \
                  yes              no
                  |                 |
         to-EGRESS-VPN / Hysteria    regular WAN
              10.50.10.61
```

## Permissions

| Capability | ADMIN (.2–.50) | VPN-ONLY (.51–.100) |
| --- | --- | --- |
| Router management | Existing ACLs | DNS and NTP only at 10.250.50.1 |
| Local VLANs | Yes | No |
| SITE-B, C, D | Existing IPsec selectors | No |
| SITE-E, F | Source translation | No |
| Ordinary IPv4 Internet | WAN | WAN |
| Selected destinations | Hysteria | Hysteria |

Enforce roles at the gateway and bind each peer to its own address and key.

## 1. Address groups
Define the two ranges and a combined list of assigned addresses. RouterOS may display equivalent prefixes.

```routeros
/ip firewall address-list
add list=WG-ADMIN address=10.250.50.2-10.250.50.50 comment="WG-ROLE | admins"
add list=WG-VPN-ONLY address=10.250.50.51-10.250.50.100 comment="WG-ROLE | Internet only"
add list=WG-ASSIGNED address=10.250.50.2-10.250.50.100 comment="WG-ROLE | role-assigned clients"
```

Remove broad subnet-wide management grants that would defeat the separation:

```routeros
/ip firewall address-list remove [find where list="MGMT_ALLOWED" and address="10.250.50.0/24"]
/ip firewall address-list remove [find where list="ICMP_ALLOWED" and address="10.250.50.0/24"]
/ip firewall address-list add list=MGMT_ALLOWED address=10.250.50.2-10.250.50.50
/ip firewall address-list add list=ICMP_ALLOWED address=10.250.50.2-10.250.50.50
```

Review other address lists, service restrictions, FastTrack and interface lists as well.

## 2. Router input
VPN-only peers need TCP and UDP DNS and optionally UDP NTP on the tunnel gateway. Deny other router access including WinBox.

```routeros
/ip firewall filter
add chain=input action=accept in-interface=wg1 \
    src-address-list=WG-VPN-ONLY dst-address=10.250.50.1 \
    protocol=udp dst-port=53,123 comment="WG-ROLE | VPN-ONLY DNS NTP UDP"
add chain=input action=accept in-interface=wg1 \
    src-address-list=WG-VPN-ONLY dst-address=10.250.50.1 \
    protocol=tcp dst-port=53 comment="WG-ROLE | VPN-ONLY DNS TCP"
add chain=input action=drop in-interface=wg1 \
    src-address-list=WG-VPN-ONLY comment="WG-ROLE | VPN-ONLY DROP INPUT"
add chain=input action=drop in-interface=wg1 \
    src-address-list=!WG-ASSIGNED comment="WG-ROLE | UNASSIGNED DROP INPUT"
```

In this configuration the restrictions precede the general established/related rule so existing sessions cannot retain the old role through that rule.

## 3. Forwarding
Prevent VPN-only clients from reaching internal networks and restrict inbound access from those networks:

```routeros
/ip firewall filter
add chain=forward action=drop in-interface=wg1 \
    src-address-list=WG-VPN-ONLY \
    dst-address-list=NON_PUBLIC_IPV4 \
    comment="WG-ROLE | VPN-ONLY DROP PRIVATE EGRESS"
add chain=forward action=drop \
    src-address-list=NON_PUBLIC_IPV4 \
    dst-address-list=WG-VPN-ONLY \
    comment="WG-ROLE | VPN-ONLY DROP PRIVATE INGRESS"
add chain=forward action=drop in-interface=wg1 \
    src-address-list=!WG-ASSIGNED \
    comment="WG-ROLE | UNASSIGNED DROP FORWARD"
```

Place restrictions before broad LAN, site-to-site and established traffic allowances. Review NON_PUBLIC_IPV4 for every internal range in use.

## 4. Administrative access over IPsec
SITE-B, C and D already accept the WireGuard subnet. Avoid SNAT there to preserve attribution. SITE-E and F expect a source in 10.50.10.0/24. Use targeted translation for the example SITE-E ranges 10.63.10.0/24 and 10.63.77.0/24, and SITE-F ranges 10.64.122.0/24 through 10.64.125.0/24.

```routeros
/ip firewall address-list
add list=WG-S2S-SNAT address=10.63.10.0/24
add list=WG-S2S-SNAT address=10.63.77.0/24
add list=WG-S2S-SNAT address=10.64.122.0/24
add list=WG-S2S-SNAT address=10.64.123.0/24
add list=WG-S2S-SNAT address=10.64.124.0/24
add list=WG-S2S-SNAT address=10.64.125.0/24

/ip firewall nat add chain=srcnat action=src-nat \
    in-interface=wg1 src-address-list=WG-ADMIN \
    dst-address-list=WG-S2S-SNAT \
    to-addresses=10.50.10.1 \
    comment="WG-ROLE | ADMIN SNAT TO SITE-E SITE-F"
```

Place the forwarding allowance before general IPsec rules and translation before broad WAN masquerade. Verify Child SAs, remote ACLs and return paths at both ends. IKE established alone is insufficient.

## 5. Hysteria policy
VPN-DESTINATIONS combines static networks and DNS FWD entries. New matching TCP and UDP flows from VPN-SOURCES, including WireGuard, use to-EGRESS-VPN.

```routeros
/ip firewall mangle print stats where comment~"VPN-CA"
/ip route print detail where routing-table=to-EGRESS-VPN
/ip firewall address-list print where list=VPN-DESTINATIONS
```

An earlier mangle accept excludes NON_PUBLIC_IPV4 so VLAN and site traffic remain local or use IPsec. Forward filtering prevents direct WAN fallback for selected WireGuard destinations.

## 6. Client profile
Assign a unique key and 10.250.50.51/32 to the new VPN-only peer:

```ini
[Interface]
Address = 10.250.50.51/32
DNS = 10.250.50.1
PrivateKey = <CLIENT_PRIVATE_KEY>

[Peer]
PublicKey = <ROUTER_PUBLIC_KEY>
Endpoint = <VPN_ENDPOINT>:51820
AllowedIPs = 0.0.0.0/0
PersistentKeepalive = 25
```

The client sends all IPv4 through WireGuard. MikroTik then selects Hysteria or the central WAN. Restrict the router peer to `allowed-address=10.250.50.51/32`. IPv6 needs a separate policy.

## 7. Operational checks
PRECHECK OK and IMPORT COMPLETE appeared. The lists and input, forward, mangle and srcnat rules were installed. Five IPsec peers were established.

```routeros
/interface wireguard peers print detail
/ip firewall address-list print where list~"WG-ROLE"
/ip firewall filter print stats where comment~"WG-ROLE"
/ip firewall nat print stats where comment~"WG-ROLE"
/ip firewall mangle print stats where comment~"VPN-CA"
/ip ipsec active-peers print
/ip ipsec installed-sa print
```

Test actual clients from both roles. Confirm administrative access to local and remote infrastructure, negative tests for VPN-only peers, DNS, ordinary Internet and selected egress.

## Conclusion
One interface can support distinct roles when peer addresses, firewall ordering, IPsec selectors and routing policy agree.
