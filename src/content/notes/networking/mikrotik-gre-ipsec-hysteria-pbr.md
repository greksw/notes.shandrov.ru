---
title: "GRE over IPsec on MikroTik: routing selected branch traffic through a remote Hysteria gateway"
description: "A RouterOS 7.24.6 pilot with two stages of source NAT, policy routing and a test plan for fail-closed behavior."
category: "Networking"
tags: ["mikrotik","routeros","gre","ipsec","hysteria","nat","pbr","multi-wan"]
published: 2026-11-08
updated: 2026-11-08
status: lab
testedOn: ["RouterOS 7.24.6"]
featured: false
lang: "en"
translationKey: "networking/mikrotik-gre-ipsec-hysteria-pbr"
---

The office already used two ISPs and multiple site-to-site tunnels. The goal was to send selected destinations through SITE-A without changing the office default route.

**8 November 2026:** Both GRE interfaces were running. ICMP passed in both directions, but all pilot mangle and NAT counters were zero. Application traffic through Hysteria remains unverified.

> These anonymized fragments depend on existing interface lists, address lists, NAT exceptions and rule order. Do not import them unchanged.

## 1. Topology and constraints

```text
              SITE-B (office, Multi-WAN)
              MikroTik router-site-b
              IPsec endpoint: 10.60.10.1
              GRE: 10.255.250.1/30
                         |
           GRE, protected by existing IPsec
                         |
              MikroTik router-site-a
              IPsec endpoint: 10.50.10.1
              GRE: 10.255.250.2/30
                         |
                  table: to-EGRESS-VPN
                         |
              Hysteria gateway: 10.50.10.61
                         |
                   Internet
```

The existing IPsec policies protect traffic between 10.60.10.0/24 and 10.50.10.0/24. GRE provides encapsulation. SITE-B already had multi-WAN rules, a VPN gateway and OFFICE-VPN-DESTINATIONS. SITE-A had a Hysteria gateway, to-EGRESS-VPN and a different GRE tunnel to SITE-C. Keep those paths intact.

## 2. GRE interfaces
SITE-B:

```routeros
/interface gre add name=gre-site-b-to-a \
    local-address=10.60.10.1 remote-address=10.50.10.1 \
    mtu=1300 keepalive=10s,3 allow-fast-path=no
/ip address add address=10.255.250.1/30 interface=gre-site-b-to-a
```

SITE-A:

```routeros
/interface gre add name=gre-site-b-to-a \
    local-address=10.50.10.1 remote-address=10.60.10.1 \
    mtu=1300 keepalive=10s,3 allow-fast-path=no
/ip address add address=10.255.250.2/30 interface=gre-site-b-to-a
```

We used MTU 1300 and TCP MSS clamping. Verify path MTU on your own links. Accept only IPsec-protected GRE on SITE-A and mirror the rule on SITE-B:

```routeros
/ip firewall filter add chain=input action=accept \
    src-address=10.60.10.1 dst-address=10.50.10.1 \
    protocol=gre ipsec-policy=in,ipsec \
    comment="SITE-B-TO-A | encrypted GRE inbound"
```

Place it before the final input drop. Limit transit ICMP to 10.255.250.1 and 10.255.250.2.

## 3. Policy routing at SITE-B
The separate to-SITE-A FIB uses GRE with a fallback blackhole to prevent direct WAN fallback.

```routeros
/routing table add fib name=to-SITE-A
/ip route add dst-address=0.0.0.0/0 \
    gateway=10.255.250.2@main routing-table=to-SITE-A \
    check-gateway=ping distance=1 \
    comment="SITE-B-TO-A | GRE selected default"
/ip route add blackhole dst-address=0.0.0.0/0 \
    routing-table=to-SITE-A distance=250 \
    comment="SITE-B-TO-A | GRE fail-closed blackhole"
```

Pilot sources:

```routeros
/ip firewall address-list add list=SITE-B-PILOT-SRC \
    address=10.60.10.3 comment="SITE-B-TO-A | test office host"
/ip firewall address-list add list=SITE-B-PILOT-SRC \
    address=10.60.99.2-10.60.99.3 \
    comment="SITE-B-TO-A | test admin hosts"
```

RouterOS represents the last pair as 10.60.99.2/31, exactly .2 and .3. Mark new connections from these sources to OFFICE-VPN-DESTINATIONS, then apply the routing mark:

```routeros
/ip firewall mangle add chain=prerouting action=mark-connection \
    in-interface-list=LAN src-address-list=SITE-B-PILOT-SRC \
    dst-address-list=OFFICE-VPN-DESTINATIONS dst-address-type=!local \
    connection-state=new connection-mark=no-mark \
    new-connection-mark=cm-site-b-to-a passthrough=yes \
    comment="SITE-B-TO-A | PILOT mark selected connections"

/ip firewall mangle add chain=prerouting action=mark-routing \
    in-interface-list=LAN src-address-list=SITE-B-PILOT-SRC \
    dst-address-list=OFFICE-VPN-DESTINATIONS dst-address-type=!local \
    connection-mark=cm-site-b-to-a new-routing-mark=to-SITE-A \
    passthrough=no \
    comment="SITE-B-TO-A | PILOT route selected via GRE"
```

Both rules must precede the older VPN destination rule. Check the order before testing.

## 4. Two stages of SNAT
SITE-B presents selected traffic to SITE-A as 10.255.250.1, avoiding a requirement to route every branch network back:

```routeros
/ip firewall nat add chain=srcnat action=src-nat \
    connection-mark=cm-site-b-to-a \
    src-address-list=SITE-B-PILOT-SRC \
    dst-address-list=OFFICE-VPN-DESTINATIONS out-interface=gre-site-b-to-a \
    to-addresses=10.255.250.1 \
    comment="SITE-B-TO-A | PILOT SNAT to GRE"
```

SITE-A translates the source to 10.50.10.1 toward the local Hysteria gateway:

```routeros
/ip firewall nat add chain=srcnat action=src-nat \
    in-interface=gre-site-b-to-a out-interface=vlan-mgmt \
    src-address=10.255.250.1 dst-address-list=!NON_PUBLIC_IPV4 \
    to-addresses=10.50.10.1 \
    comment="SITE-B-TO-A | SNAT to Hysteria gateway"
```

Review IPsec exceptions and masquerade rules. The deployment used specific comment anchors instead of appending rules.

## 5. Prevent direct fallback
SITE-B drops marked connections heading to the ordinary WAN and permits the intended pilot sources on GRE. SITE-A must block access from GRE to private networks and the direct WAN. Its mangle fragment:

```routeros
/ip firewall mangle add chain=prerouting action=mark-routing \
    in-interface=gre-site-b-to-a src-address=10.255.250.1 \
    dst-address-list=!NON_PUBLIC_IPV4 dst-address-type=!local \
    new-routing-mark=to-EGRESS-VPN passthrough=no \
    comment="SITE-B-TO-A | route GRE via Hysteria"
```

Each site enforces its own boundary. A route alone does not demonstrate isolation under failure.

## 6. Measurements
Both imports reported PRECHECK OK.

| Check | Observation |
| --- | --- |
| SITE-B to 10.255.250.2 | 5/5, zero loss, mean 5.720 ms |
| SITE-A to 10.255.250.1 | 5/5, zero loss, mean 6.809 ms |
| GRE | RUNNING at both ends |
| to-SITE-A | Active default and blackhole at distance 250 |
| cm-site-b-to-a | 0 connections |
| Pilot mangle and NAT | 0 packets at both ends |

Only transport was confirmed.

## 7. Client test plan
Open a new connection from 10.60.10.3, 10.60.99.2 or .3 to a listed destination. Inspect SITE-B:

```routeros
/ip firewall address-list print where list=SITE-B-PILOT-SRC
/ip firewall mangle print stats where comment~"SITE-B-TO-A"
/ip firewall filter print stats where comment~"SITE-B-TO-A"
/ip firewall nat print stats where comment~"SITE-B-TO-A"
/ip firewall connection print count-only where connection-mark=cm-site-b-to-a
/ip route print detail where routing-table=to-SITE-A
```

Then SITE-A:

```routeros
/ip firewall mangle print stats where comment~"SITE-B-TO-A"
/ip firewall filter print stats where comment~"SITE-B-TO-A"
/ip firewall nat print stats where comment~"SITE-B-TO-A"
/ip route print detail where routing-table=to-EGRESS-VPN
/ip ipsec installed-sa print
```

If counters stay flat, verify the actual source, DNS result, address-list membership, rule order and existing connection state. During a maintenance window separately simulate loss of GRE and Hysteria. Check for unwanted direct egress and verify unrelated traffic.

## 8. Expanding the pilot
The broader source scope was prepared but not applied. Require matching lists, increasing counters at both sites, verified public egress and tested isolation before expansion. To disable pilot routing without dismantling IPsec or GRE:

```routeros
/ip firewall mangle disable [find where comment="SITE-B-TO-A | PILOT mark selected connections"]
/ip firewall mangle disable [find where comment="SITE-B-TO-A | PILOT route selected via GRE"]
/ip firewall filter disable [find where comment="SITE-B-TO-A | PILOT allow LAN to GRE"]
/ip firewall nat disable [find where comment="SITE-B-TO-A | PILOT SNAT to GRE"]
```

This restores previous route selection for new connections. Existing connection tracking entries may persist.

## Conclusion
A healthy overlay is the first checkpoint. Validate the client path and failure behavior before widening access.
