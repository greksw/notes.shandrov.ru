---
title: "Speeding up the Picasso importer with SQLite and ZFS snapshots, part 4"
description: "Reuse verified DICOM identifiers across snapshots. A production run checked 620,981 existing files without reopening their headers and imported 668 new DICOM files."
category: "Storage and Backup"
tags: ["truenas", "zfs", "openzfs", "python", "sqlite", "dicom", "picasso-viewer", "performance", "sha256"]
published: 2026-12-14
updated: 2026-12-14
status: current
testedOn: ["TrueNAS SCALE 25.10.8", "OpenZFS 2.3.9", "Python 3.11.9", "SQLite 3.40.1"]
featured: false
lang: "en"
translationKey: "storage-backup/truenas-picasso-importer-sqlite-zfs-part-4"
---

## From shared storage to a slow queue
Earlier parts covered reading from central storage, merging the archives and importing studies that opened in 3D in Picasso Viewer. The importer validates workstation packages, checks DICOM files and the original project, rejects duplicates and publishes a study to the shared archive.

With more than 620,000 files, checking every header for every package became expensive. I reviewed the code with ChatGPT to find the bottleneck while preserving duplicate detection and data protection.

## 1. An 89-minute wait
On the morning of 14 December a workstation submitted 274 DICOM files and the original `Default.npj`. With no clear completion message, the user submitted the same package again.

Logs, running processes, incoming files and checksums showed that transfer had succeeded and processing was still underway. Both manifests had identical hashes. The first job returned `IMPORTED_VERIFIED` after about 89 minutes in the queue. The second returned `DUPLICATE_STUDY_SKIPPED`. Only one study appeared. This release addressed processing time. User feedback remained a separate issue.

## 2. Why the importer was busy
The ZFS pools and scheduler were healthy. Python continued reading while the global lock correctly prevented overlapping runs. In version 1.0.0 each publication took an immutable Production snapshot and extracted Study Instance UID and SOP Instance UID from every existing DICOM to compare with the incoming package. Unbuffered reads added many small operations.

```text
Incoming package → Verify source → Production snapshot
    → Read every DICOM header in the archive
    → Check UIDs → Publish → Final snapshot and result
```

Skipping the check would have allowed duplicates and identifier conflicts. I changed how the importer obtains those identifiers.

## 3. A local SQLite index
SQLite provides transactions and field indexes without a separate database server. The database lives in a restricted administrative area. Each row contains a byte path relative to the archive, inode, size, nanosecond mtime and ctime, and both UIDs. A metadata table records schema version, dataset GUID, snapshot name, GUID and TXG, and row count.

```sql
CREATE TABLE uids (
    path  BLOB PRIMARY KEY,
    inode INTEGER NOT NULL,
    size  INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    ctime INTEGER NOT NULL,
    study TEXT NOT NULL,
    sop   TEXT NOT NULL
);
CREATE INDEX uids_study ON uids(study);
CREATE INDEX uids_sop ON uids(sop);
```

The index can be rebuilt from the archive. The first run parses all files from an immutable snapshot. Later runs still walk metadata, check snapshot identity and inspect ZFS changes. They reuse verified rows, parse new files and rebuild if reuse cannot be justified. Failure of a mandatory check stops processing.

```text
Incoming package → Verify source → Production snapshot
    → ZFS diff + check metadata
       ├─ Unchanged DICOM → SQLite UID Index
       ├─ New DICOM → Parser → Update SQLite
       └─ Freshness uncertain → Rebuild index
    → Check UIDs → Publish → Final snapshot and result
```

I also changed parser buffering.

```python
# v1.0
with os.fdopen(descriptor, "rb", buffering=0) as stream:
    ...

# v1.1 RC2
with os.fdopen(descriptor, "rb", buffering=65536) as stream:
    ...
```

This reduces small-read overhead during initial indexing and new imports. I did not measure the buffering change in isolation.

## 4. Check freshness with OpenZFS
The `zfs diff -FH` policy permits new files and directories and directory metadata changes. Deletions, renames, changes to existing files or unfamiliar diff formats require a rebuild. The importer also checks the path set and each metadata fingerprint.

OpenZFS escaped spaces, non-ASCII bytes and other special bytes. The first candidate could rebuild unnecessarily. RC2 strictly decodes `\0ooo` byte sequences and rejects malformed input. Diff paths are never used to open files or written to logs. On a real snapshot pair, 274 of 275 additions contained escaped bytes. The 274 DICOM files and one NPJ passed the revised incremental policy.

## 5. Safeguards
We retained the original NPJ and study format, backup replication readiness check, incoming SHA-256 validation, immutable source snapshot, pre- and post-publication snapshots, ACL checks, staging and atomic `renameat2` with `RENAME_NOREPLACE`. The importer keeps INTENT and RESULT records, the global lock and the source package.

An SOP UID found both in the target study and under another Study UID counts as a collision. The index contains sensitive paths and identifiers. Access is restricted to root with mode `0600`, NFSv4 ACL checks, SQLite integrity checks and transactional updates.

## 6. Tests before deployment
I ran local regression tests for the algorithm and decoder, then used synthetic data on separate TrueNAS 25.10.8 datasets to exercise ZFS, SQLite and ACLs.

| Scenario | Parsed | Reused | Result |
| --- | ---: | ---: | --- |
| Initial build | 2 | 0 | PASS |
| Same snapshot | 0 | 2 | PASS |
| Added file | 1 | 2 | PASS |
| Modified existing file | 3 | 0 | PASS |

The server also passed new publication, retry of the same job, resubmission with a new job ID and rejection of an SOP UID collision. The original test study stayed unchanged. A synthetic NPJ could verify server handling only. Viewer compatibility required separate testing.

## 7. Indexing the real archive
I built the initial index separately from the running importer using a replicated immutable Production snapshot.

| Measure | Result |
| --- | ---: |
| Study directories | 1,112 |
| DICOM files | 620,981 |
| Logical DICOM size | 542.80 GiB |
| Metadata walk | 6.169 s |
| Initial build | 112.498 s |
| Repeat verification | 5.570 s |
| Files parsed again | 0 |
| SQLite size | 260.84 MiB |

Verification on the same snapshot was 20.20 times faster than building the index. `PRAGMA integrity_check` returned `ok`. Row counts matched and the known duplicate was detected. Low physical reads in `zpool iostat` were consistent with a warm ARC after previous scans. A cold start may differ. These timings cover indexing alone.

## 8. Deployment
I checked for an empty queue, no unfinished work and a free global lock. The auxiliary Tomograms importer verifies the main script's SHA-256. I checked functions and constants, backed up the scripts and took an administrative snapshot.

With Cron paused and locks held, I attached the prepared index, atomically replaced the script and updated the expected checksum in Tomograms v3. All 957 monitored jobs retained their previous status. I restored Cron. Version 1.1.0-rc2 went live at 22:37 Moscow time without changing workstations, GPOs, upload protocol or existing study directories.

## 9. First production import
A previously unimported historical study contained 668 DICOM files and an original Default.npj, totaling 637,482,678 bytes (607.95 MiB).

| Moscow time | Event |
| --- | --- |
| 22:50:19 | Tomograms transfer started |
| 22:50:53 | Package queued in Inbox |
| 22:51:03 | INTENT created |
| 22:51:16 | Index verification started |
| 22:51:22 | Index verified |
| 22:52:29 | Import completed |

Redacted log:

```text
status=INDEX_VERIFIED job=<redacted> parsed=0 reused=620981 total=620981
status=IMPORTED_VERIFIED job=<redacted>
```

The server took 85.56 seconds from INTENT to confirmation, about 96 seconds from queuing and 130 seconds from transfer start. Production gained one directory with 668 DICOM files and the original NPJ. All four snapshots were present, covering source, pre-publication, post-publication and administrative result. The lock was released and the pools were healthy.

The larger evening package finished much sooner. These were different jobs under operating conditions, so the comparison cannot isolate the contribution of SQLite or buffering.

## 10. Remaining checks
Server publication succeeded. Opening this study in Picasso Viewer and confirming replication were still pending. The next production run should parse the newly added files and reuse unchanged entries at scale.

Remaining work includes a visible status for clinicians, optimizing `--plan` and the independent Tomograms archive scan, adding Prometheus and Grafana metrics and distinguishing replication delays from failures.

Patient names, medical UIDs, internal paths, addresses and job IDs have been omitted.

## References
- [Picasso Viewer and Ez3D2009 on TrueNAS: centralized CBCT storage pilot (Part 1)](/notes/storage-backup/truenas-picasso-ez3d2009-pilot-part-1/)
- [Consolidating five Picasso and Ez3D2009 archives on TrueNAS, part 2](/notes/storage-backup/truenas-picasso-ez3d2009-merged-dataset-part-2/)
- [Picasso Importer on TrueNAS: from a complete export to a working 3D view (Part 3)](/notes/storage-backup/truenas-picasso-importer-production-part-3/)
