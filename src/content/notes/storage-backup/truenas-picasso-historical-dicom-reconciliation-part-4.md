---
title: "Picasso on TrueNAS: reconciling missing CBCT studies and safe archival (Part 4)"
description: "Historical archive reconciliation: 27 studies and 11,672 DICOM files verified by UID and SHA-256, originals archived without deletion, and 45 nonstandard studies deliberately left untouched."
category: "Storage and Backup"
tags: ["truenas", "zfs", "dicom", "cbct", "picasso-viewer", "ez3d2009", "sha256", "migration", "data-integrity", "python"]
published: 2026-12-02
updated: 2026-12-02
status: current
testedOn: ["TrueNAS SCALE 25.10.8", "ZFS", "Python 3", "DICOM", "Picasso Viewer 4.0.42"]
featured: false
lang: en
translationKey: "storage-backup/truenas-picasso-historical-dicom-reconciliation-part-4"
---

[Part 3](/notes/storage-backup/truenas-picasso-importer-production-part-3/) documented routine intake of **new** studies through a personal SMB Inbox, the TrueNAS importer, ZFS snapshots and an application-level viewing test. A different question remained: which **older exports** had never reached Production, and how could we migrate only those backed by sufficient evidence?

This is a retrospective reconciliation of historical data, not a new acquisition workflow. Protecting a working clinical archive took precedence over importing every DICOM file that could be found.

## Outcome as of December 2, 2026

| Verification point | Result |
|---|---:|
| Source DICOM files in the audited subset | 35,970 |
| Unique Study Instance UIDs in that subset | 73 |
| Studies already fully represented in Production | 1 |
| Standard studies imported | **27** |
| DICOM files imported | **11,672** |
| SHA-256 checks: DICOM and vendor project files | **11,672 + 27 NPJ** |
| Original study directories archived | **27** |
| Left for individual review | **45 Study UIDs / 23,402 DICOM** |

Every selected job reached `IMPORTED_VERIFIED`. A separate reconciliation confirmed complete SOP Instance UID coverage for all 27 studies, followed by file-by-file SHA-256 comparison of the source with the published copies. The source directories were moved to a dedicated historical archive area, **not deleted**.

This is a file-integrity and DICOM audit. The 3D viewer was tested separately on **one pilot study**; this is not a claim that all 27 received individual clinical viewing acceptance.

## 01 / Directories are not studies

The source was a separate historical tomogram tree. Inventory identified 76 candidates requiring additional review and successfully parsed 35,970 DICOM files, including 500 using Implicit VR. There were no parsing errors.

Directory counts are not reliable study counts: a single Study UID may appear in multiple exports, while one folder may contain more than one Study UID. We therefore used **Study Instance UID** to identify studies and **sets of SOP Instance UIDs** to assess completeness, rather than patient names or directory names.

At baseline, 72 out of the 73 Study UIDs were absent from Production. The importer-compatible audit also parsed 609,035 production DICOM files without errors.

## 02 / Selecting a low-risk migration group

We selected 27 complete exports with an original `Default.npj`, a predictable DICOM layout and no matching Study UID in Production. The source inventory, expected file counts and allowed filenames were checked before queueing.

We used the **existing production importer**, not a direct file copy into the viewer directory. Its safeguards included one Study UID, unique SOP UIDs, CT modality, consistent Patient ID, source SHA-256 checks, overlap detection against Production and publication without overwriting. Each job retained its result and relevant ZFS snapshots.

A pilot was followed by nine small batches, giving us a clear stop point if any check failed.

## 03 / Independent verification after import

An `IMPORTED_VERIFIED` job result is necessary but not sufficient evidence for completeness of an archive migration. We independently reconciled the historical source inventory against the entire Production DICOM set.

After the final batch, the new scan parsed **620,707** production DICOM files without errors: an increase of **exactly 11,672**.

| Study UID reconciliation | Before | After |
|---|---:|---:|
| All source SOP UIDs found in Production | 1 | 28 |
| Study UID absent from Production | 72 | 45 |
| Partially matching SOP UID sets | 0 | 0 |

A targeted check for all 27 selected candidates confirmed that the baseline source UID sets were unchanged and each had zero missing or extra SOP UIDs. The independent audit returned `ALL_27_UID_SETS_VERIFIED`.

**A UID match is not a content hash.** We therefore separately computed and compared SHA-256 for all 11,672 original DICOM files and all 27 original `Default.npj` projects against their exact production copies. No mismatches were found.

## 04 / Archiving originals safely

After verification, we had to move processed exports out of the active discovery tree, or the next inventory would rediscover the same folders.

Instead of a custom `mv` script, we used the existing archival operation. It recalculates the source manifest; checks the importer result, published copy and verification snapshot; offers a dry-run; performs a no-overwrite atomic rename on the same filesystem; and records the original and destination directory identities.

A broad dry-run showed **107 previously archived** jobs and the **27 newly eligible** jobs. Applying the operation only to those 27 explicit job IDs prevented accidental changes to other historical entries.

The final independent check confirmed **27 directories, 11,672 DICOM files and 27 NPJ projects** in the archive area. Their original paths were absent and the directory device/inode identities were preserved. Other source folders were untouched. Archiving did **not** delete the originals: it moved them elsewhere on the same storage system.

## 05 / Why 45 studies were not imported

The remaining **45 Study UIDs occupied 48 source directories** and contained **23,402 DICOM files**.

The set was heterogeneous: exports without `Default.npj`, repeated SOP UIDs across source directories, nested trees containing bundled viewers and executable libraries, Implicit VR files, single-file exports, and one source folder spanning multiple Study UIDs.

We validated **one** otherwise simple DICOM-only candidate: 300 files, one Study UID, one series, unique SOP UIDs, CT modality and one Patient ID. The stock DICOM validator accepted it. **It was not imported.**

Successfully parsing DICOM and supporting an older DICOM-only marker protocol do not establish that Picasso Viewer will display the study properly. An earlier acceptance test had shown the significance of the original NPJ project for 3D viewing. We therefore **stopped rather than bulk-importing nonstandard data**.

The remaining files were not declared corrupt. They were preserved for case-by-case assessment should a specific study be required.

## 06 / Operational lessons

- Track “discovered,” “imported,” “UID coverage verified,” “SHA-256 verified,” “opened in the application” and “archived” as separate outcomes.
- Do not equate directories or filename counts with DICOM studies.
- Verify both the DICOM images and the vendor's original project files when the viewer relies on them.
- Reconcile source against Production **before** moving folders; old inventory paths become stale after archival.
- Use ZFS snapshots, immutable verification evidence, no-overwrite renames and independent checks. A snapshot on the same pool is not an independent backup.
- Set an explicit stop condition when the input differs from a proven, supported export.

**Scope of the outcome:** routine complete-export ingestion was left unchanged; 27 historical complete exports were imported and archived; 45 studies without adequate application-level evidence were left untouched. No patient names, real host paths, job identifiers or raw manifests are disclosed here.

[Previous part: production importer and Viewer acceptance](/notes/storage-backup/truenas-picasso-importer-production-part-3/) · [Project page](https://shandrov.ru/en/projects/picasso-importer/).
