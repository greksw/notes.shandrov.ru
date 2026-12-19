---
title: "MikroTik RouterOS 7: restoring UniFi update access with DNS forwarding and policy routing"
description: "A production case study on diagnosing CloudFront HTTP 403, steering selected traffic through an existing tunnel and validating real Ubiquiti firmware updates."
category: "Networking"
tags: ["mikrotik","routeros","unifi","ubiquiti","dns","policy-routing","ipsec","troubleshooting"]
published: 2026-12-19
updated: 2026-12-19
status: current
testedOn: ["RouterOS 7.x","UniFi update workflow","Linux curl"]
featured: false
lang: en
translationKey: "networking/unifi-firmware-access-routeros-policy-routing"
---

## Context

While maintaining several network sites, I encountered an access problem with official Ubiquiti resources. Requests to the UniFi download page via the normal Internet egress returned HTTP 403 from CloudFront, making device firmware maintenance difficult.

DNS resolution could succeed even when HTTPS access failed. Resetting devices or replacing DNS globally was not an appropriate first response. The task was to restore access to official vendor updates while preserving the normal path for unrelated traffic.

In December 2026, I resolved the issue using an existing inter-site tunnel and a separate VPN egress. Actual site names, addresses, interfaces, access lists, tunnel settings and providers are omitted.

## 1. HTTP 403 is not necessarily a DNS problem

Identify the layer at which the failure occurs.

| Symptom | Check |
| --- | --- |
| NXDOMAIN / SERVFAIL | DNS resolver and forwarding |
| Connection timeout | Routing, firewall, destination reachability |
| TLS verification error | Time, trusted chain, SNI |
| HTTP 403 | HTTP server/CDN response, access rules, request properties and egress |
| Page opens but firmware fails | Additional endpoints, redirects, transfer size, MTU |

A CloudFront 403 established that the request reached the HTTP layer, but did not establish the exact reason for denial. Egress address, CDN policies, geography, request characteristics and other factors can be involved.

Capture the initial behavior from a managed client before changing routes.

~~~bash
getent ahosts ui.com

curl --silent --show-error --location --max-time 30 \
  --output /dev/null \
  --write-out 'HTTP=%{http_code} remote=%{remote_ip} url=%{url_effective}\n' \
  https://ui.com/download/unifi
~~~

This is a GET with TLS verification enabled, following redirects and reporting the final URL and code. Firmware clients may use different endpoints, so a working website is only the first check.

## 2. Separate DNS and routing

The solution required two distinct mechanisms:

- conditional DNS forwarding for the required vendor domains via an accessible, trusted resolver;
- a separate routing table for a restricted set of approved source and destination addresses, using an approved tunnel path.

~~~text
Site A management sources ----+
                              |
Site B management sources ----+-- site edge router
                              |     |
                              |     +-- main routing -> normal Internet
                              |     |
                              |     +-- selected routing table
                              |           |
                              +------ existing protected tunnel
                                           |
                                       transit gateway
                                           |
                                  approved VPN Internet egress
                                           |
                                       vendor HTTPS
~~~

This represents the routing logic rather than the physical topology of the sites. GRE over IPsec provided inter-site transit in the existing deployment.

Changing only DNS does not redirect subsequent HTTPS flows. Changing only the routing table may also be insufficient if the client receives CDN addresses different from those expected by the policy. Validate both mechanisms independently, then together.

## 3. Conditional DNS forwarding in RouterOS

Forwarding entries on the transit gateway covered the relevant Ubiquiti domain families. In this case these included ui.com, ubnt.com and ubiquiti.com; verify the actual set against vendor documentation and observed requests/redirects.

Read-only RouterOS 7 diagnostics:

~~~routeros
/ip/dns/print
/ip/dns/static/print detail where type=FWD
/ip/dns/cache/print where name~"ui.com"
~~~

Syntax and parameter availability depend on the installed RouterOS 7 release. An FWD entry forwards selected queries to a DNS server; match-subdomain can include subdomains where required. Confirm the resolver is reachable from the DNS request source and its upstream path is appropriate.

If remote sites use the forwarding resolver, permit TCP and UDP 53 only for approved sources and tunnel paths. Do not expose recursive DNS to the WAN or replace corporate Active Directory DNS with public resolvers. Preserve internal zone resolution.

DNS-derived dynamic address lists require attention to TTL, multiple A/AAAA records, CNAMEs, third-party CDN domains, client caches and DNS over HTTPS. Such lists are not equivalent to exact hostname filters: a shared IP may serve unrelated sites.

## 4. Restrict policy routing to approved traffic

The existing routing was extended with a dedicated table for the alternative path. At the site edge, mangle rules classified approved sources and corresponding destination addresses. Traffic then followed the transit tunnel and the separate VPN egress policy.

Read-only router checks:

~~~routeros
/routing/table/print detail
/ip/route/print detail
/ip/firewall/mangle/print stats
/ip/firewall/filter/print stats
/ip/firewall/nat/print stats
~~~

Verify that:

1. main routing and the management path remain intact;
2. the selected table has an active and resolvable next hop;
3. classification affects only approved sources and destinations;
4. NAT occurs at the appropriate egress and return routing is symmetric;
5. the tunnel and IPsec policies do not conflict with NAT and routing;
6. FastTrack does not bypass required mangle or routing processing;
7. IPv6 behavior is explicitly considered where enabled, since IPv4 mangle does not control IPv6 traffic.

Define the failure policy explicitly. Fallback to the main table may reproduce the CDN error; preventing fallback may make updates temporarily unavailable while ordinary Internet traffic continues working. Choose according to the organization's requirements and validate it separately.

Do not copy a production configuration between sites without reviewing rule ordering, routes, firewall and FastTrack exclusions. This article deliberately omits a universal apply script.

## 5. Validate from HTTP to firmware installation

After the change, the same HTTP request returned a successful response where HTTP 403 had previously occurred.

Normalized observation:

~~~text
Before:  HTTP 403
After:   HTTP/2 200
Target:  https://ui.com/download/unifi
~~~

Access to firmware pages was also restored at another site. A separate operational check confirmed that official UniFi firmware was downloaded and installed on real devices.

That is stronger evidence than ping or a working web page alone: part of the intended maintenance workflow succeeded. It does not establish that every Ubiquiti cloud service or CDN endpoint is accessible.

For future changes, also check:

- DNS answers from the client that actually initiates updates;
- scoped mangle counters and next-hop reachability;
- absence of unintended redirection of ordinary user traffic;
- HTTP, TLS verification and redirects;
- complete download of an official image, vendor integrity/signature checks, and normal update of a pilot device;
- tunnel failure behavior and continued access to the management network.

When large downloads stall after successful TLS/HTTP establishment, investigate path MTU and TCP state before changing MSS globally.

## 6. Change control and rollback

Before applying new routing, save a current configuration export securely and arrange an alternative management path. Do not publish an unreviewed export that may contain keys, credentials or addresses.

Deploy in stages: conditional DNS forwarding, restricted traffic classification, a pilot source, route validation, and only then the next approved site.

If checks fail, restore modified rules and the routing table to their previous state according to the change plan. Do not dismantle existing VPN or IPsec connectivity as a shortcut. Recheck main routing, internal DNS zones, management access and normal services.

Never disable certificate verification to make a download succeed. Obtain firmware exclusively through trusted official channels.

## Outcome

The result was restored access to official UniFi update resources without globally rerouting traffic across the sites. Conditional DNS forwarding, a dedicated routing table and restricted traffic classification provide a bounded, diagnosable change.

HTTP 200 on the download page and successful firmware download/installation on the tested site are confirmed. Comprehensive coverage of every CDN endpoint and all failure scenarios is not claimed.

## Related resources

- [MikroTik RouterOS 7: multi-WAN policy routing with per-VLAN failover](/notes/networking/mikrotik-routeros7-multiwan-policy-routing/)
- [RouterOS: DNS](https://manual.mikrotik.com/docs/network-management/dns/)
- [RouterOS: Policy routing](https://help.mikrotik.com/docs/spaces/ROS/pages/59965508/Policy%20Routing)
- [RouterOS: Connection tracking](https://manual.mikrotik.com/docs/firewall-and-quality-of-service/connection-tracking/)
- [Ubiquiti: official UniFi downloads](https://ui.com/download/unifi)
