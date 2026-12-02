---
title: "Proxmox VE: online VM disk, LVM and XFS expansion without stopping PostgreSQL"
description: "Production case: growing a 300 GiB virtual disk to 400 GiB on AlmaLinux 9, with growpart dry-run, LVM and XFS checks and monitoring validation."
category: "Proxmox & Virtualization"
tags: ["proxmox", "almalinux", "lvm", "xfs", "growpart", "storage", "postgresql", "monitoring"]
testedOn: ["Proxmox VE", "AlmaLinux 9", "LVM", "XFS", "PostgreSQL 17.11"]
published: 2026-12-02
updated: 2026-12-02
status: current
featured: false
lang: en
translationKey: "proxmox/proxmox-online-disk-resize-lvm-xfs"
---

## Context and measured outcome

A production PostgreSQL server for 1C:Enterprise triggered LinuxFilesystemSpaceLow when its root XFS filesystem reached 90% utilization. The volume group had no free extents. Instead of adding another virtual disk, we extended the existing SCSI disk by 100 GiB and grew each storage layer inside the guest.

| Metric | Before | After |
| --- | ---: | ---: |
| Virtual disk | 300 GiB | 400 GiB |
| LVM partition | 299 GiB | 399 GiB |
| Root XFS | 295 GiB | 395 GiB |
| Free filesystem space | 32 GiB | 132 GiB |
| Filesystem utilization | 90% | 67% |
| Hypervisor LVM storage utilization | 56.36% | 59.05% |

The VM was not rebooted. PostgreSQL answered the post-change query, and the filesystem alert disappeared from Prometheus and Alertmanager. End-to-end testing of every 1C database was not recorded.

Hostnames, VM identifiers, storage names and VG names are anonymized. Measurements are retained; commands are adapted examples, not verbatim terminal transcripts.

## 1. Establish the storage layout

On the guest:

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

The case used this layout:

~~~text
scsi0 (Proxmox LVM storage)
  /dev/sda (300G, MBR)
    /dev/sda1 (1G, XFS, /boot)
    /dev/sda2 (299G, LVM PV)
      VG almalinux_db
        root (295G, XFS, /)
        swap (4G)
~~~

We checked WAL growth, deleted-but-open files and accidental local backup writes before resizing. Database files and application data accounted for most usage. Adding another PV would work, but would make root dependent on both virtual disks without providing redundancy.

## 2. Grow the disk on Proxmox

Check the VM and the storage pool on its current host:

~~~bash
VMID=120
qm config "$VMID"
qm status "$VMID"
pvesm status
~~~

VMID 120 is illustrative. Verify the actual disk identity, available capacity, recoverable backups and absence of conflicting backup or migration jobs. The database logical backup completed successfully in this case; a full VM restore test from PBS was not documented.

For conventional LVM storage, check free allocatable capacity. For thin pools, check physical data and metadata capacity; for Ceph, consider cluster health and replication.

In the GUI select Hardware → Hard Disk → Disk Action → Resize and enter the increment. Alternatively:

~~~bash
qm disk resize "$VMID" scsi0 +100G
qm config "$VMID" | grep '^scsi0:'
qm status "$VMID"
~~~

Use one method only. Repeating +100G adds another 100 GiB.

## 3. Rescan the guest disk

~~~bash
echo 1 > /sys/class/block/sda/device/rescan
lsblk /dev/sda
fdisk -l /dev/sda
blockdev --getsize64 /dev/sda
dnf install cloud-utils-growpart
~~~

The expected intermediate state is a 400 GiB disk and a 299 GiB partition. Stop if the guest has not recognized the new disk size.

## 4. Back up metadata and inspect the dry-run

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

Adapt the VG name. Preserve the metadata outside the guest according to the backup policy; these files are not a filesystem or VM backup.

The dry-run must preserve the start sector, partition type, disk identifier and all other partitions. Only the length of the last partition should grow. This procedure assumes adjacent free space and a plain LVM partition without an intervening LUKS or MD layer.

## 5. Grow the partition, PV, LV and XFS

Proceed only after reviewing the dry-run and backup. The following example assigns all free extents to root intentionally; use an explicit increment if the VG must retain capacity.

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

If any stage fails, inspect the actual state rather than blindly rerunning the block. If the LV has grown but XFS has not, investigate and resume at the filesystem step. Do not attempt an automatic rollback with lvreduce or the old partition table after XFS has grown: XFS cannot be shrunk.

## 6. Validate the workload and monitoring

~~~bash
df -hT /
lsblk
sudo -u postgres psql -X -d postgres \
    -c 'SELECT now(), pg_is_in_recovery();'
~~~

The SQL query confirmed the primary was reachable (pg_is_in_recovery = false). Application-level checks and inspection of I/O errors are separate steps.

A useful PromQL expression:

~~~promql
100 * (1 - node_filesystem_avail_bytes{mountpoint="/"} /
           node_filesystem_size_bytes{mountpoint="/"})
~~~

Select the correct instance and device. After the next scrape and evaluation, check that the alert has cleared in both Prometheus and Alertmanager without changing thresholds.

Related case: [targeted XID maintenance in PostgreSQL 17](/notes/applications/postgresql17-targeted-xid-freeze/).

## References

- [Proxmox VE qm manual](https://pve.proxmox.com/pve-docs/qm.1.html)
- [RHEL 9: configuring and managing logical volumes](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html-single/configuring_and_managing_logical_volumes/index)
- [RHEL 9: managing file systems](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/htmlsingle/managing_file_systems/index)
