---
title: "Proxmox Backup Server: auditing orphaned backups and controlled datastore cleanup"
description: "A production audit of PBS backup groups against PVE inventory, accounting for namespaces, VMID reuse and deduplication without discarding required recovery points."
category: "Storage & Backup"
tags: ["proxmox","pbs","backup","audit","cleanup","deduplication","zfs","retention"]
published: 2026-12-19
updated: 2026-12-19
status: current
testedOn: ["Proxmox VE","Proxmox Backup Server 4.2.15-1","ZFS datastore"]
featured: false
lang: en
translationKey: "storage/proxmox-backup-server-orphaned-backup-audit"
---

## Context

When a VM is removed from Proxmox VE, its backup history in PBS should not disappear automatically. That protects against accidental guest removal, but over time the datastore can accumulate backup groups that no longer match the current inventory.

In December 2026, I audited a production datastore containing several dozen groups and roughly five hundred snapshots. The goal was not unconditional cleanup but to identify potentially obsolete groups, review backup coverage and prepare a bounded list of candidates.

VM names, IDs, addresses, datastore names and credentials are anonymized; quantities are rounded. This case confirms the audit stage, not deletion or reclaimed capacity.

## 1. Inventory differences are not a deletion list

PBS stores backup groups and snapshots, whereas PVE describes the current guest inventory. Groups have types such as vm/ID, ct/ID and host/ID; snapshots within a namespace are identified by their creation time.

~~~
Datastore
  namespace: cluster-a
    vm/901
      2026-12-12T02:00:00Z
      2026-12-13T02:00:00Z
    ct/902
      2026-12-11T03:00:00Z
  namespace: cluster-b
    vm/901
      2026-12-13T03:00:00Z
~~~

Every identifier above is fictional.

Matching by VMID alone can produce false matches. Different clusters may reuse IDs, CT and VM are different backup types, and host backups may have no PVE counterpart. A VMID can also be reused after a guest is deleted, so a matching current ID does not prove that old snapshots describe the same instance.

## 2. Inventory all sources

On each PVE cluster, collect all guests, including stopped ones.

~~~bash
umask 077
pvesh get /cluster/resources --type vm --output-format json \
  > pve-guests.json
~~~

Record collection time and source identity (for instance, an illustrative cluster-a). Map each datastore and namespace to all relevant sources, including standalone hosts and synchronization jobs.

On PBS, review the datastore and its jobs:

~~~bash
proxmox-backup-manager datastore list
proxmox-backup-manager prune-job list
proxmox-backup-manager garbage-collection list
proxmox-backup-manager verify-job list
~~~

Collect groups and snapshots with the minimum necessary read access. PBS_REPOSITORY is configured through the usual client authentication mechanism; it must not contain a password in the command line.

~~~bash
umask 077
proxmox-backup-client list \
  --repository "$PBS_REPOSITORY" --output-format json > pbs-groups.json

proxmox-backup-client snapshot list \
  --repository "$PBS_REPOSITORY" --output-format json > pbs-snapshots.json
~~~

These examples cover the root namespace. For child namespaces, explicitly supply --ns and save the results separately. Every relevant inventory must complete successfully. An unavailable cluster or insufficient access means incomplete inventory, not proof of absence.

## 3. Normalize before comparing

A practical audit key is:

~~~
source / datastore / namespace / backup-type / backup-id
~~~

Source associates the archive with its owner or cluster; a VM number alone cannot establish it.

Illustrative report logic:

~~~
for each backup group:
    resolve the owning source and namespace
    if source is unknown or inventory is incomplete:
        classify as MANUAL_REVIEW
    elif group is not a PVE VM or CT backup:
        classify as SEPARATE_SOURCE
    elif matching guest exists:
        classify as ACTIVE_OR_ID_REUSED
    else:
        classify as ORPHAN_CANDIDATE
~~~

Reconcile candidate groups against VMID history, the latest snapshot configuration, owner, purpose, backup jobs and recovery requirements. A confirmed decommissioning record is useful where available.

## 4. The candidate report is a decision register

Illustrative rows:

| Group | Snapshots | Status | Decision |
| --- | ---: | --- | --- |
| vm/901 | 3 | Guest found | KEEP; check VMID history |
| ct/902 | 2 | Guest not found | REVIEW; owner confirmation |
| vm/903 | 1 | Decommissioned archive | HOLD; check retention |
| host/lab-example | 4 | Separate source | SEPARATE; not a PVE comparison |

Record namespace, backup type, ID, owner, oldest and newest snapshot, count, protection flags, decision rationale and accountable reviewer.

Distinguish ACTIVE, ORPHAN_CANDIDATE, ARCHIVE/HOLD, MANUAL_REVIEW and APPROVED. Approval applies to a particular snapshot list and scope, not a whole datastore.

The audit identified several potentially orphaned groups. None should be considered disposable merely because the corresponding guest is absent from a current cluster inventory.

## 5. Logical backup sizes do not predict reclaimed disk space

Summing logical snapshot sizes is useful for prioritization, but PBS deduplicates backup chunks across snapshot indices. The logical total may exceed physical datastore use.

~~~
Snapshot A -----+---- chunk 1
                +---- chunk 2
Snapshot B -----+---- chunk 2
                +---- chunk 3
~~~

Removing Snapshot A leaves chunk 2 referenced by Snapshot B. Only unreferenced chunks are eligible for reclamation during garbage collection, subject to PBS safety intervals.

Do not calculate reclaimed capacity by summing forgotten snapshot sizes. Measure the actual effect using GC results, datastore statistics, filesystem and ZFS capacity. ZFS snapshots retaining deleted blocks may also affect physical reclamation.

## 6. A controlled cleanup stage

Any later removal is a separate authorized change:

1. Verify that all sources are accounted for and the candidate list is current.
2. Obtain approval for exact recovery points and check snapshot protection and retention requirements.
3. Confirm recoverability from remaining or independent copies; preserve required archives separately.
4. Produce an immutable manifest of the datastore, namespace, type/id and UTC snapshot timestamps.
5. Revalidate and stop upon any mismatch.
6. Remove only approved snapshots through supported PBS operations, using narrowly scoped temporary privileges and an audit trail.
7. Reconcile the results with the manifest, confirm that other snapshots were not affected, and use normal GC in an agreed maintenance window.
8. Verify remaining backups, scheduled jobs and actual free space.

Never directly remove datastore files or directories, including the internal chunk store. Do not bypass snapshot protection to undermine policy. This article intentionally omits a command that automatically deletes the inventory difference.

## 7. Make the report recurring

A read-only report can monitor:

- guests without an expected backup;
- groups with an unconfirmed source;
- age of the latest successful and verified recovery point;
- snapshot counts and logical volume by group;
- backup, prune, GC and verification job failures;
- physical capacity and datastore growth.

Unknown ownership should trigger a notification, not removal. Retention and decommissioning decisions need an owner and review date.

## Outcome

In this production audit of hundreds of snapshots, inventory reconciliation identified possible orphan groups while separating logical backup size from actual disk usage. It turns cleanup into a reviewable recovery-point management process while preserving the ability to recover an accidentally deleted or recently retired guest.

The inventory and candidate-identification stages are confirmed. Subsequent removal and reclaimed capacity are not claimed here.

## Related resources

- [Proxmox Backup Server: backup policy, exclusions, verification and restore testing](/notes/storage/proxmox-backup-server-policy-verification-restore/)
- [PBS: Terminology](https://pbs.proxmox.com/docs/terminology.html)
- [PBS: Backup Storage](https://pbs.proxmox.com/docs/storage.html)
- [PBS: Maintenance Tasks](https://pbs.proxmox.com/docs/maintenance.html)
- [PBS: Client command synopsis](https://pbs.proxmox.com/docs/proxmox-backup-client/synopsis.html)
