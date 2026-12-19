---
title: "Wazuh SIEM: retention policy and controlled archive cleanup"
description: "A production case study on separating manager and indexer retention, approving a reviewable plan and executing a bounded archive cleanup pilot."
category: "Monitoring & Security"
tags: ["wazuh","siem","retention","opensearch","systemd","security","operations"]
published: 2026-12-19
updated: 2026-12-19
status: current
testedOn: ["Wazuh 4.x","AlmaLinux 9","systemd"]
featured: false
lang: en
translationKey: "monitoring/wazuh-retention-policy-controlled-cleanup"
---

## Context

Deleting old SIEM data is not routine disk housekeeping. Removing the largest or oldest files without understanding their role can destroy incident evidence, interfere with ingestion, or leave an incomplete searchable history.

In December 2026, I divided the task into a formally approved retention policy and a controlled implementation. The first production pilot ran on a Linux Wazuh server without changing agents or detection rules.

Host names, internal tooling paths, event data and authorization details are omitted. This is an engineering case study, not a mass-deletion script.

## 1. Classify data by purpose, not directory

A package-based Wazuh 4.x deployment has several independent storage layers.

~~~text
Endpoints and network devices
           |
       Wazuh manager
       /            \
  Local archives   Local alerts
                        |
                    Filebeat
                        |
                   Wazuh indexer
        alerts / monitoring / statistics
                   + state indices
                        |
                    Dashboard
~~~

- Archives contain received events, including those that do not generate alerts, when archiving is configured.
- Alerts contain events that meet the configured alerting criteria.
- The indexer stores searchable data with a lifecycle independent of manager files.
- State indices represent inventory, vulnerability and other component state, rather than ordinary historical logs.
- Incident investigation evidence is a separate class that must not be subject to routine cleanup.

Deleting a local log does not automatically remove the corresponding searchable documents. Recovering indexer disk space does not solve manager filesystem exhaustion either.

## 2. Define a retention matrix

The following is an example profile for a medium-sized infrastructure. Data owners, security and operations stakeholders should approve actual periods based on applicable requirements, storage capacity and investigation needs.

| Data class | Example retention | Mechanism |
| --- | ---: | --- |
| Full JSON Archives and historical text Archives | 30 days | Completed rotated files only |
| Local Alerts JSON / LOG | 365 days | Separate filesystem policy |
| Alerts indices | 180 days | Separate lifecycle/ISM policy |
| Monitoring and Statistics indices | 90 days | Separate policies by family |
| State indices | No automatic age-based deletion | Component-aware management |
| Investigation evidence | Case-specific | Separate protected storage |

These are not Wazuh defaults or universal recommendations. Indexed archives, if enabled, require their own explicitly approved indexer policy.

## 3. Inventory without modifying data

On the manager, inspect filesystem capacity and the actual rotation structure first.

~~~bash
df -h /var/ossec
df -i /var/ossec
sudo du -xsh /var/ossec/logs/archives /var/ossec/logs/alerts
sudo find /var/ossec/logs/archives /var/ossec/logs/alerts \
  -xdev -type f -printf '%TY-%Tm-%Td %s %p\n' | head -50
~~~

The final command samples file names and sizes rather than enumerating the full data volume. Review output for sensitive information before sharing it; there is no need to print raw events for this assessment.

In indexer Dev Tools, use an appropriately scoped read-only account:

~~~text
GET _cluster/health
GET _cat/indices/wazuh-*?v&h=health,status,index,docs.count,store.size,creation.date.string
~~~

Review index age and size, disk and inode availability, ingestion rate, existing policies and snapshot repository availability. Do not assume Wazuh 4.x policies apply unchanged to another generation of the product.

## 4. Separate planning from deletion

Rather than run an unrestricted cleanup from cron, I used a versioned tool with durable state independent of its systemd unit and a separate retention policy.

~~~text
PRECHECK -> DISCOVERY -> PLAN -> APPROVAL
                       |
                    revalidate
                       |
                    APPLY -> RESULT -> POSTCHECK
~~~

A plan should identify the tool and policy versions, cutoff calculation, allowed root, exact candidates with metadata, and aggregate size. Revalidate before APPLY: a file may have changed, been replaced, become a symlink or appeared on an unexpected mount.

Determine age from the validated rotation date and agreed time zone instead of trusting modification time alone. Define the boundary explicitly: only completed periods strictly older than the cutoff qualify.

Record each outcome separately: removed, skipped, changed candidate or error. A retry must not silently broaden the approved target set.

## 5. Required guardrails

For a retention tool, I require:

- explicit allowed roots and path resolution checks;
- exclusion of live archives.json, archives.log and active alert files;
- recognition of completed rotation formats only, including associated control files only when authorized;
- a stop on changed candidate metadata or a failed tool checksum;
- mutual exclusion between concurrent runs;
- a plan-only mode;
- manual authorization of the first APPLY for a specific plan and limited file set;
- minimal operational logs without event contents.

Ordinary file backups and indexer snapshots solve different problems. If indexed data must be retained, verify that a suitable snapshot can be restored before deleting it. For local archives, verify an independent copy of the selected files or obtain explicit approval for irreversible expiry.

An unrestricted find -delete over /var/ossec/logs cannot distinguish active logs, completed rotations, service files and investigation material.

## 6. First production pilot

After policy approval, the first APPLY was restricted to two preselected historical Archives files. The deployed components passed checksum verification. The operator manually authorized the bounded set and invoked it via a temporary systemd service.

Normalized evidence from the execution:

~~~text
Manual authorization: accepted
Pilot service: finished successfully
Main process exit status: 0
Runtime: approximately 16.5 seconds
~~~

This confirms completion of that bounded pilot only, not estate-wide expiry or the deployment of every indexer ISM policy.

After a run, reconcile the actual removed objects against the plan, check that live rotation and ingestion continue, and confirm that retained history is still accessible. For scheduled runs, inspect the timer, service result, journal and capacity metrics separately.

~~~bash
# Illustrative unit name; substitute your actual tool's unit.
systemctl status retention-pilot.service --no-pager
journalctl -u retention-pilot.service --no-pager -n 100
systemctl list-timers --all
~~~

Track candidate count, successful removals, errors, reclaimed capacity and oldest available period. Zero candidates can be healthy; zero exit status alone is not proof of every expected outcome.

## 7. Treat indexer policies as a separate change

Inventory existing indices, templates and policy attachments in Index Management first. Target explicit index families, such as historical alerts and monitoring, instead of the broad wazuh-* pattern.

Check that:

- the age reference and expiry condition are appropriate;
- the policy covers the intended current and future indices;
- the active write index and state indices are excluded;
- an appropriate snapshot is available and restoration has been tested;
- cluster health, ingestion and Dashboard access are monitored after each stage.

Exact ISM syntax and behavior depend on the installed indexer version. Policy deployment is a separate production change, not a side effect of a filesystem pilot.

## Outcome

The important change was moving from disk cleanup to a governed data lifecycle, with separate retention classes, a reviewable plan and bounded APPLY. This reduces the risk of losing evidence accidentally and makes the automation auditable.

At the time of writing, the limited file pilot is confirmed. Full automation of every data class and subsequent cycles require separate validation.

## Related resources

- [Wazuh SCA: validating scans and rolling out custom hardening policies](/notes/monitoring/wazuh-sca-validation-and-custom-policies/)
- [Wazuh 4.14: Event logging](https://documentation.wazuh.com/4.14/user-manual/manager/event-logging.html)
- [Wazuh 4.14: Indexer indices](https://documentation.wazuh.com/4.14/user-manual/wazuh-indexer/wazuh-indexer-indices.html)
