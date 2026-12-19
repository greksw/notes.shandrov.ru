---
title: "Monitoring parallel 1C 8.3 and 8.5 clusters with Prometheus: instance-aware metrics and alert rules"
description: "An evolution from single-instance 1C monitoring to independent cluster and component metrics, freshness and missing-data detection, 72 successful tests and a Prometheus reload without restart."
category: "Monitoring & Security"
tags: ["1c","prometheus","grafana","node-exporter","systemd","textfile-collector","alerting","observability"]
published: 2026-12-19
updated: 2026-12-19
status: current
testedOn: ["AlmaLinux 9","1C:Enterprise 8.3.27.2325","1C:Enterprise 8.5.4.2072","Prometheus","node_exporter textfile collector"]
featured: false
lang: en
translationKey: "monitoring/1c-multi-cluster-prometheus-monitoring"
---

## Context

The production 1C server already had a [single-instance monitoring pattern using the node_exporter textfile collector](/notes/monitoring/1c-enterprise-prometheus-textfile-monitoring/). It monitored service state, ragent/rmngr/rphost process counts, listeners and collector freshness.

In December 2026, a [parallel 1C 8.5 pilot](/notes/applications/1c83-1c85-parallel-clusters-almalinux/) was added beside the existing 8.3 on the same AlmaLinux host. The existing checks were still useful, but not sufficient for the new instance. Counting ragent by name could produce a healthy result even while the required version was down.

The objective was to modernize the local collector and add dedicated 8.5 rules without breaking the existing 8.3 alerts.

Internal host names, monitoring URLs, organization identifiers and deployed configuration files are omitted. New metric names and PromQL snippets below are illustrative; they demonstrate the model rather than reproduce the full deployed collector contract.

## 1. What changed

| Parameter | 8.3 | 8.5 |
| --- | --- | --- |
| Build | 8.3.27.2325 | 8.5.4.2072 |
| Instance | default | pilot |
| Server agent / cluster manager | 1540 / 1541 | 2540 / 2541 |
| Worker range | 1560–1591 | 2560–2591 |
| Administrative RAS | Per 8.3 configuration | 2545 |
| Metrics | Existing contract plus per-instance state | Per-instance state and new rules |

~~~text
1C 8.3 cluster ----+
                   |
1C 8.5 cluster ----+--> version-aware collector (oneshot)
                   |             |
RAS / licensing ---+             v
                           atomic .prom file
                                 |
                           node_exporter
                                 |
                             Prometheus
                         /               \
             existing 8.3 rules       new 8.5 rules
                         \               /
                          Grafana / alerts
~~~

Collector version 2.0.0 was deployed to monitor two instances. It preserves compatibility with the established scheme and adds separate cluster and component metric families, collector information and success, listeners and service states.

PostgreSQL, operating system, network and application-level operations remain separate monitoring layers.

## 2. Why pgrep -x is no longer sufficient

Suppose each platform version has one ragent process.

~~~bash
pgrep -x ragent
~~~

The command returns PIDs but does not identify which belongs to 8.3 and which to 8.5. If one fails, the total count remains nonzero.

A per-instance collector needs to match each process against the expected instance, actual /proc/PID/exe path, build identity and service/cgroup attribution. The executable version alone may also be ambiguous where one build runs several instances.

Likewise, a listener must be associated with its expected port and owning process. Any process listening on 2541 is not necessarily the correct rmngr.

Separate two service properties:

- ActiveState — whether the unit is currently running;
- UnitFileState — whether its startup policy matches expectations.

An oneshot metrics collector can legitimately be inactive between invocations; do not monitor it as a perpetual daemon.

## 3. A bounded-cardinality metric model

A stable cluster identity consists of:

~~~text
host identity + cluster role/name + platform build
~~~

Prometheus typically gets host identity from scrape-target labels. Add a bounded component enumeration and expected port for component and listener metrics.

Illustrative exposition follows. The example_1c_ prefix and label names are chosen for the article; substitute the actual exporter schema before using the snippets in Grafana or alert rules.

~~~text
example_1c_cluster_service_up{cluster="legacy",build="8.3.27.2325"} 1
example_1c_cluster_service_up{cluster="pilot",build="8.5.4.2072"} 1
example_1c_cluster_service_enabled{cluster="legacy",build="8.3.27.2325"} 1
example_1c_cluster_service_enabled{cluster="pilot",build="8.5.4.2072"} 1

example_1c_component_processes{cluster="legacy",build="8.3.27.2325",component="ragent"} 1
example_1c_component_processes{cluster="pilot",build="8.5.4.2072",component="ragent"} 1

example_1c_component_listener_up{cluster="legacy",build="8.3.27.2325",component="rmngr",port="1541"} 1
example_1c_component_listener_up{cluster="pilot",build="8.5.4.2072",component="rmngr",port="2541"} 1
~~~

Avoid PID, usernames, sensitive infobase names, session IDs, raw error text, passwords and connection strings as labels. Such values can generate excessive cardinality or disclose confidential data.

Exact rphost count is not a universal health criterion. Define the required minimum and assess resource usage separately. RAS or licensing components may be optional for one cluster and mandatory for another; express that in the expected inventory.

## 4. Freshness and legacy compatibility

Metric generation and scraping occur independently. An old valid .prom file can remain readable even if its producer stops running.

Use separate signals:

1. up for node_exporter scrape reachability.
2. node_textfile_scrape_error for reading textfiles.
3. Last successful collector execution time, represented as a gauge value rather than an exposition sample timestamp.
4. State of every expected cluster and component.

Write a temporary file in the same directory, with a suffix other than .prom, validate the exposition, and atomically replace the finished file. If generation fails, the old result must not receive a new success timestamp.

The previous metric contract was already consumed by production rules and dashboards. For a multi-instance transition, preserve the legacy 8.3 semantics and add new labeled families separately. Do not silently turn a legacy unlabeled service gauge into an aggregate of both versions.

The deployed update added cluster and component metrics while preserving nine existing 1C rules. Protect the established monitoring baseline throughout the change.

## 5. Missing, zero and stale values

Treat each case differently:

| Situation | Interpretation |
| --- | --- |
| Metric = 0 | The collector observes failure of the relevant entity |
| Series missing | The expected entity is not represented or data has disappeared |
| Series = 1, collector timestamp stale | A previous result can no longer establish current health |

Example for an observed service failure:

~~~promql
example_1c_cluster_service_up == 0
~~~

Example collector freshness check, using an illustrative 30-second run interval and 120-second threshold:

~~~promql
time() - example_1c_collector_timestamp_seconds > 120
~~~

Tune the threshold to the actual timer, scrape and rule evaluation intervals. If the timestamp series disappears, the expression is empty rather than firing. Missing-data checks are necessary as well.

For one known instance:

~~~promql
absent_over_time(
  example_1c_cluster_service_up{
    instance="app.example.net:9100",
    cluster="pilot",
    build="8.5.4.2072"
  }[5m]
)
~~~

At larger scale, maintain an independent expected-cluster inventory based on configuration or another inventory source. An illustrative comparison:

~~~promql
(example_1c_expected_cluster_info == 1)
unless on (instance, cluster, build)
example_1c_cluster_service_up
~~~

The expected inventory must be independent of the monitored collector and use aligned identifiers. If both signals disappear together, the comparison also yields no result. Monitor inventory health, scrape availability and key uniqueness separately; account for additional job/replica labels as needed.

These expressions demonstrate failure detection techniques, not the exact eight deployed rules.

## 6. Static validation and functional testing

YAML syntax validation alone does not prove an expression will detect missing series or distinguish platform versions.

Use a synthetic test matrix such as:

| Scenario | Expected behavior |
| --- | --- |
| Both platform instances healthy | No availability alert |
| 8.3 down, 8.5 healthy | Alert identifies only 8.3 |
| 8.5 down, 8.3 healthy | Alert identifies only 8.5 |
| Mandatory listener absent | Alert identifies expected component |
| Optional RAS disabled | No false alert |
| Collector stops updating | Freshness alert |
| Cluster disappears from series | Missing-data alert |
| Failure and recovery | Alert returns to inactive after recovery |

This is a recommended subset, not a reconstruction of the 72 original tests.

Use the promtool matching the installed Prometheus version:

~~~bash
# Illustrative staging paths; substitute your validated package.
promtool check rules ./1c-pilot.rules.yml
promtool test rules ./1c-pilot.tests.yml
promtool check config ./prometheus.yml
~~~

Record tested package versions and checksums, and ensure deployed artifacts correspond to the validated files. Synthetic unit tests do not require deliberately stopping a production 1C cluster.

The project recorded **72/72 PASS** for functional tests of the new rules.

## 7. Loading rules without restarting Prometheus

The new rules were appended rather than replacing the existing group. Prometheus was reloaded via SIGHUP; no service restart or restart-induced monitoring discontinuity was required for the rule_files change.

~~~text
capture current state / rule inventory
        |
prepare staging config + rules
        |
promtool check + functional tests
        |
explicit approval + install validated files
        |
reload Prometheus (SIGHUP)
        |
check loaded rules + health + PID + data freshness
~~~

The deployment recorded the Prometheus PID before and after loading the rules.

Confirmed results:

| Check | Result |
| --- | --- |
| Existing 1C rules | 9 preserved |
| New 8.5 rules | 8 |
| 1C rules after reload | 17 |
| promtool functional tests | 72/72 PASS |
| Prometheus PID | Unchanged |
| New rule health | 8/8 ok |
| New rule state | Inactive during normal-state validation |

Combined, these signals confirm successful loading without restarting Prometheus. Inactive is normal during healthy operation, but does not demonstrate test notification delivery through Alertmanager or another receiver.

A read-only post-check can use the HTTP API through loopback or an authenticated administration endpoint:

~~~bash
curl -fsS 'http://127.0.0.1:9090/-/ready'
curl -fsS 'http://127.0.0.1:9090/api/v1/rules' |
  jq -r '.data.groups[] | .rules[] |
    select(.type == "alerting") |
    [.name, .health, .state] | @tsv'
~~~

This example prints rule names and state locally, not full raw responses that may contain internal labels or annotations. If HTTPS is used, validate certificate trust rather than bypass it.

Also inspect loaded configuration, reload result, expected series, rule evaluation errors and collector freshness. Rollback requires the previous configuration and recoverable rule files, followed by validation and another reload.

## 8. Grafana: distinct instance views

Recommended dashboard structure:

~~~text
1C application server
  ├─ Node exporter / textfile health
  ├─ Collector freshness
  ├─ 8.3.27.2325 / legacy
  │    ├─ service active / enabled
  │    ├─ ragent / rmngr / rphost
  │    └─ required listeners
  ├─ 8.5.4.2072 / pilot
  │    ├─ service active / enabled
  │    ├─ ragent / rmngr / rphost
  │    ├─ required listeners
  │    └─ administration / licensing components
  └─ Database and host resources
~~~

Replace a single aggregate "1C is up" panel with separate rows or panels by cluster/build, or dashboard variables that select an explicit instance. Missing data should render as No data rather than default green or zero. Distinguish scrape-down, stale-collector and cluster-down alerts.

This is the recommended visualization layout; a completed new Grafana dashboard is not confirmed in this case. The deployment of new metrics and Prometheus rules is confirmed.

## Outcome

After the 8.5 pilot became operational alongside 8.3, monitoring moved from name-based process counts to instance-aware cluster and component checks. Collector version 2.0.0 was deployed, the established metric contract was preserved, and eight additional rules were loaded without restarting Prometheus. Functional validation recorded 72/72 successful tests.

These metrics demonstrate infrastructure-level state of the two instances. They do not prove the availability of every infobase, business transaction success, workload performance, exact client license allocation or alert notification delivery.

## Related resources and documentation

- [Parallel 1C 8.3 and 8.5 clusters on AlmaLinux](/notes/applications/1c83-1c85-parallel-clusters-almalinux/)
- [Previous single-instance 1C monitoring](/notes/monitoring/1c-enterprise-prometheus-textfile-monitoring/)
- [Prometheus: recording rules and syntax check](https://prometheus.io/docs/prometheus/latest/configuration/recording_rules/)
- [Prometheus: Unit testing for rules](https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/)
- [Prometheus: alerting rules](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/)
- [Prometheus: query functions](https://prometheus.io/docs/prometheus/latest/querying/functions/)
- [node_exporter: Textfile Collector](https://github.com/prometheus/node_exporter#textfile-collector)
