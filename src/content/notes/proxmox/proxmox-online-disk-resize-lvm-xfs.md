---
title: "Proxmox VE: online VM disk, LVM and XFS expansion without stopping PostgreSQL"
description: "Production case: expanding a 300 GiB VM disk to 400 GiB using growpart, pvresize, lvextend and xfs_growfs on AlmaLinux 9, followed by monitoring validation."
category: "Proxmox & Virtualization"
tags: ["proxmox", "almalinux", "lvm", "xfs", "growpart", "storage", "postgresql", "monitoring"]
published: 2026-12-02
updated: 2026-12-02
status: current
testedOn: ["Proxmox VE", "AlmaLinux 9", "LVM", "XFS", "PostgreSQL 17.11"]
featured: false
lang: en
translationKey: "proxmox/proxmox-online-disk-resize-lvm-xfs"
---

## Context and outcome

A PostgreSQL server supporting 1C triggered LinuxFilesystemSpaceLow when its root XFS filesystem reached 90% utilization. There were no free LVM extents. Instead of adding another virtual disk, we expanded the existing SCSI disk by 100 GiB and extended each storage layer inside the guest.

| Measurement | Before | After |
| --- | ---: | ---: |
| VM disk | 300 GiB | 400 GiB |
| LVM partition | 299 GiB | 399 GiB |
| Root XFS | 295 GiB | 395 GiB |
| Available filesystem space | 32 GiB | 132 GiB |
| Filesystem utilization | 90% | 67% |
| Hypervisor LVM storage utilization | 56.36% | 59.05% |

The VM was not rebooted. PostgreSQL responded to a verification query, and the disk-space alert disappeared from Prometheus and Alertmanager. An end-to-end test of every 1C database was not performed.

Production identifiers, hostnames and VG names are anonymized. Measurements are preserved; commands are adapted examples rather than a verbatim transcript.

## 1. Identify the storage layout

~~~bash
df -hT /
df -ih /
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS
findmnt /
pvs
vgs
lvs -a -o +devices
fdisk -l /dev/sda
~~~

The case used an MBR disk, with a 1 GiB boot partition followed by a 299 GiB LVM partition containing a 295 GiB XFS root LV and a 4 GiB swap LV.

Excessive WAL growth, deleted open files and backups accidentally written to an unmounted directory were investigated and ruled out as the primary cause. PostgreSQL and application data dominated consumption. Expansion created operational headroom rather than replacing diagnosis.

A second PV could also extend the VG, but root would then depend on both virtual disks. This would not provide mirroring.

## 2. Check the hypervisor

~~~bash
VMID=120
qm config "$VMID"
qm status "$VMID"
pvesm status
~~~

VMID 120 is an example. Confirm disk identity, storage type, absence of conflicting backup or migration tasks, and a recoverable backup. In this case a logical database backup had succeeded, but recovery of the complete VM from PBS was not independently verified.

For thick LVM, check allocatable capacity; for thin provisioning, check physical data and metadata usage; for Ceph, check cluster health and available capacity under its replication policy.

In the GUI, select Hardware → Hard Disk → Disk Action → Resize. Enter the increment, not the final size. The CLI equivalent is:

~~~bash
qm disk resize "$VMID" scsi0 +100G
qm config "$VMID" | grep '^scsi0:'
qm status "$VMID"
~~~

Use only one method. Repeating +100G adds another 100 GiB.

## 3. Verify the new guest disk size

~~~bash
echo 1 > /sys/class/block/sda/device/rescan
lsblk /dev/sda
fdisk -l /dev/sda
blockdev --getsize64 /dev/sda
~~~

The disk should now be 400 GiB while sda2 is still 299 GiB. Stop if the kernel has not detected the larger disk.

Install growpart on AlmaLinux 9 if necessary:

~~~bash
dnf install cloud-utils-growpart
~~~

## 4. Back up metadata and perform a dry run

~~~bash
set -e
umask 077
VG=almalinux_db
BKP="/root/disk-resize-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BKP"
sfdisk --dump /dev/sda > "$BKP/sda-partitions.txt"
vgcfgbackup -f "$BKP/lvm-vg.conf" "$VG"
cat /sys/class/block/sda2/start
growpart -N /dev/sda 2
~~~

Substitute the actual VG name. Store metadata backups outside the VM under the applicable backup policy. They do not contain filesystem data and cannot replace a recoverable VM backup.

The dry run must preserve the starting sector, partition type, disk identifier and other partitions. Only the final partition's length should change. Stop if free space is not contiguous or the layout differs. This example assumes a final ordinary LVM partition without intervening LUKS or MD layers.

## 5. Extend partition, PV, LV and XFS

Run the following only after checking the dry run and backups. Adapt the VG and expected size. All free extents are deliberately allocated to root; use an agreed fixed increment if a VG reserve is required.

~~~bash
bash <<'BASH'
set -euo pipefail
DISK=/dev/sda
PART=/dev/sda2
VG=almalinux_db
LV="/dev/$VG/root"

test "$(blockdev --getsize64 "$DISK")" -eq 429496729600
test "$(findmnt -n -o FSTYPE /)" = xfs
test "$(readlink -f "$(findmnt -n -o SOURCE /)")" = "$(readlink -f "$LV")"
test "$(pvs --noheadings -o vg_name "$PART" | xargs)" = "$VG"
START=$(cat /sys/class/block/sda2/start)
OLD=$(blockdev --getsize64 "$PART")

growpart "$DISK" 2
udevadm settle
test "$(cat /sys/class/block/sda2/start)" = "$START"
test "$(blockdev --getsize64 "$PART")" -gt "$OLD"
lsblk "$DISK"

pvresize "$PART"
pvs
vgs
lvextend -l +100%FREE "$LV"
xfs_growfs /
df -hT /
lvs -a -o +devices
BASH
~~~

Stop at any failed stage and inspect the resulting state rather than rerunning the entire block. If the LV has grown but XFS has not, verify the filesystem before retrying xfs_growfs separately. Do not use lvreduce or restore the old partition table as an automatic rollback after XFS expansion: XFS cannot be shrunk.

## 6. Verify the application and monitoring

~~~bash
df -hT /
lsblk
sudo -u postgres psql -X -d postgres \
    -c 'SELECT now(), pg_is_in_recovery();'
~~~

The query confirmed that the primary was reachable (pg_is_in_recovery = false). Application transactions and I/O errors should be checked separately.

Example filesystem utilization query:

~~~promql
100 * (1 - node_filesystem_avail_bytes{mountpoint="/"} /
           node_filesystem_size_bytes{mountpoint="/"})
~~~

Match the relevant instance and device labels and exclude unrelated filesystems. After the next scrape and rule evaluation, verify that the alert is absent from both Prometheus and Alertmanager without changing thresholds.

Related case: [targeted XID maintenance in PostgreSQL 17](/notes/applications/postgresql17-targeted-xid-freeze/).

## Documentation

- [Proxmox VE qm manual](https://pve.proxmox.com/pve-docs/qm.1.html)
- [RHEL 9 LVM administration](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html-single/configuring_and_managing_logical_volumes/index)
- [RHEL 9 filesystem administration](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/htmlsingle/managing_file_systems/index)
