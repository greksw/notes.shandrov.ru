---
title: "Consolidating five Picasso and Ez3D2009 archives on TrueNAS, part 2"
description: "Merge five Windows archives, verify 108,809 source files and test SMB access on isolated ZFS clones before switching workstations."
category: "Storage and Backup"
tags: ["truenas", "zfs", "smb", "windows-11", "active-directory", "picasso-viewer", "ez3d2009", "dicom", "powershell", "sha256", "backup", "migration"]
published: 2026-11-03
updated: 2026-11-03
status: lab
testedOn: ["TrueNAS SCALE 25.10.4", "ZFS SSD/HDD", "Windows", "Active Directory", "SMB", "Picasso Viewer 4.0.42", "PowerShell"]
featured: false
lang: "en"
translationKey: "storage-backup/truenas-picasso-ez3d2009-merged-dataset-part-2"
---

## Scope as of 3 November 2026
Part 1 tested viewing a few studies over SMB. Here we consolidated the available local archives while retaining a way to verify each source. We matched paths and sizes across five live workstations and directly compared SHA-256 hashes on one. Two rooms tested viewing. A separate clone handled the write test.

**Production cutover was still pending.** Saving a new study in the application, identifying the scanner's write path and prolonged concurrent access remained unverified. The intermittent `Can not open ProjectFile` error on a third workstation remained open.

Names of machines, domains, shares and datasets are examples. Patient data, real accounts, SIDs and logs are omitted.

## 01 / Original layout
Five domain computers used this local layout.

~~~text
C:\Ez3D2009\
├── Picasso\
├── Patient\
└── DBFile\
~~~

Picasso and Patient held studies and projects. DBFile contained Jet/MDB databases, templates and Ez3D2009 settings. We excluded it from the automatic merge pending a separate review.

An HDD pool held backups. An SSD pool on the same TrueNAS SCALE server held the combined data and clones. Both pools share the same failure site.

~~~text
WIN-01 ─┐
WIN-02 ─┤
WIN-03 ─┼──> HDD: separate backups
WIN-04 ─┤                │
WIN-05 ─┘                v
                  SSD: staging dataset
                         │ SHA-256
                         v
                  SSD: merged dataset
                         │
                  ZFS snapshot
                         │
             ┌───────────┴─────────────┐
             v                         v
     Validation clone            WriteTest clone
      read only                  temporary, removed
~~~

Staging included an additional historical copy. Only the five active sources went into this merge.

## 02 / Back up first
We copied each machine to its own HDD directory, preserving relative paths and leaving Windows originals intact. After checking completion and hashes we took a snapshot. The SSD staging copy matched the HDD source across **150,131 files**, including historical and control files, with zero SHA-256 mismatches.

A separate staging snapshot preserved that state. Keep `verified.json` and audit reports private because even relative paths may identify patients.

## 03 / Merge by path and content
Compare relative paths and SHA-256 hashes together. Consolidate identical copies and investigate conflicting content before writing anything at the same path.

| Measure | Files |
| --- | ---: |
| Inputs from Picasso and Patient | 108,809 |
| Unique files in the merge | 102,618 |
| Repeated copies | 6,191 |
| Merged Picasso | 83,091 |
| Merged Patient | 19,527 |

Every backed-up source file matched content in the result. We found 146 NPJ project files in Picasso and 42 in Patient. Directory counts do not establish study or patient counts. ZFS reported about 66.3 GiB compressed, which differs from logical Windows file sizes.

## 04 / Snapshot and isolated clones
After hash verification we took a snapshot and created a validation clone. Adapt the example to the actual pool.

~~~bash
zfs snapshot ssdpool/imaging-merged@initial-sha256-verified

zfs clone \
  ssdpool/imaging-merged@initial-sha256-verified \
  ssdpool/imaging-validation

zfs set readonly=on ssdpool/imaging-validation

zfs get origin,readonly,mounted,mountpoint \
  ssdpool/imaging-validation
~~~

Check the effective mountpoint with TrueNAS SCALE's `/mnt` altroot to avoid a duplicate prefix. Snapshots help restore filesystem state. Keep a separate copy off the NAS as well.

## 05 / Active Directory, NFSv4 ACLs and SMB
The NAS was domain joined. We checked filesystem and share permissions independently.

| Clone | Filesystem | SMB |
| --- | --- | --- |
| Validation | readonly=on, users READ | readonly=true, share READ |
| WriteTest | One MODIFY, nine READ | One CHANGE, nine READ |

We created the WriteTest share disabled and kept the clone read-only until the test window. Afterwards we disabled access, restored `readonly=on` and removed both the temporary share and clone.

Read-only diagnostics:

~~~bash
zfs get origin,readonly,mountpoint ssdpool/imaging-validation
midclt call sharing.smb.query
~~~

SMB CHANGE still depends on dataset ACLs and the ZFS readonly property.

## 06 / Picasso Viewer read test
Two Windows workstations temporarily used this type of UNC path in Picasso Viewer 4.0.42.

~~~text
\\nas.example.local\Imaging-Validation\Ez3D2009\Picasso
~~~

The merged list appeared and images opened from the NAS. The second machine opened a study missing from its local archive. Another workstation opened the selected study too. These results cover only the tested read scenario.

## 07 / Isolated SMB writes
A standard domain account created a randomly named test directory outside the clinical folders on the separate clone, wrote 4 KiB of random bytes, read them back, compared them and removed the test data.

| Operation | Result |
| --- | --- |
| Create a test directory | Passed |
| Write 4 KiB | Passed |
| Read and compare bytes | Passed |
| Remove test data | Passed |
| Disable SMB and restore readonly=on | Passed |
| Remove the share and clone | Passed |

Actual studies remained unchanged. Ez3D2009 still needed its own save test.

## 08 / Check the live Windows directories
New studies could have arrived after backup. We found no LastWriteTime changes after 1 November 2026, but timestamps alone cannot prove identity. We checked each live path and size against the NAS.

| Workstation | Files | Missing | Size mismatch |
| --- | ---: | ---: | ---: |
| WIN-01 | 73,022 | 0 | 0 |
| WIN-02 | 23,127 | 0 | 0 |
| WIN-03 | 2,891 | 0 | 0 |
| WIN-04 | 9,318 | 0 | 0 |
| WIN-05 | 451 | 0 | 0 |
| Total | 108,809 | 0 | 0 |

WIN-05 had only Patient, as expected.

## 09 / Direct SHA-256 comparison
Compute a hash on Windows and another on the corresponding NAS file over SMB.

~~~powershell
$LocalFile = 'C:\Ez3D2009\Picasso\example-study\Default.npj'
$NasFile = '\\nas.example.local\Imaging-Validation\Ez3D2009\Picasso\example-study\Default.npj'

$LocalHash = (Get-FileHash -LiteralPath $LocalFile -Algorithm SHA256).Hash
$NasHash = (Get-FileHash -LiteralPath $NasFile -Algorithm SHA256).Hash

if ($LocalHash -ne $NasHash) {
    throw 'SHA-256 mismatch: stop migration'
}
~~~

The full script derived each relative path and stopped at the first mismatch. Paths and manifests remain private. One machine completed the check.

~~~text
Picasso: 16 842 files, SHA-256 mismatches: 0
Patient:  6 285 files, SHA-256 mismatches: 0
Total:   23 127 files, SHA-256 mismatches: 0
LIVE SHA256 VERIFIED
~~~

That covers 23,127 live files with zero discrepancies. The four remaining live comparisons are separate from the completed backup verification.

## 10 / Before production
1. Complete direct comparisons on the other four machines.
2. Locate the scanner and application write paths. Some local folders had been unchanged for a long time.
3. Freeze writes during an agreed window, check for changes and resolve conflicts.
4. Create a permanent share with minimal permissions.
5. Create, save and reopen a test study. Read it on another machine and include the workstation with the intermittent error.
6. Set up backups, snapshots, monitoring, an independent off-site copy and a restore test.
7. Switch Viewer paths with a rollback plan and retire the validation resources after testing.
8. Import and verify the historical archive separately.

At this stage the merged archive was ready for further validation. Part 3 follows the subsequent export, server import and 3D checks.

## References
- [Picasso Viewer and Ez3D2009 on TrueNAS: centralized CBCT storage pilot (Part 1)](/notes/storage-backup/truenas-picasso-ez3d2009-pilot-part-1/)
- [TrueNAS SCALE documentation](https://www.truenas.com/docs/scale/)
- [Microsoft Get-FileHash](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/get-filehash)
- [Picasso Importer on TrueNAS: from a complete export to a working 3D view (Part 3)](/notes/storage-backup/truenas-picasso-importer-production-part-3/)
