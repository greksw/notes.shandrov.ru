---
title: "Proxmox VE: онлайн-расширение диска VM, LVM и XFS без остановки PostgreSQL"
description: "Практический production-кейс: увеличение диска с 300 до 400 ГиБ, безопасный growpart, pvresize, lvextend и xfs_growfs на AlmaLinux 9 с проверкой мониторинга."
category: "Proxmox и виртуализация"
tags: ["proxmox", "almalinux", "lvm", "xfs", "growpart", "storage", "postgresql", "monitoring"]
published: 2026-12-02
updated: 2026-12-02
status: current
testedOn: ["Proxmox VE", "AlmaLinux 9", "LVM", "XFS", "PostgreSQL 17.11"]
featured: false
lang: ru
translationKey: "proxmox/proxmox-online-disk-resize-lvm-xfs"
---

## Контекст и результат

На сервере PostgreSQL для 1С сработало предупреждение `LinuxFilesystemSpaceLow`: корневая XFS достигла 90% заполнения. Свободных экстентов в LVM не было. Вместо добавления второго виртуального диска расширили существующий SCSI-диск на 100 ГиБ, затем все уровни хранения внутри гостевой ОС.

| Показатель | До | После |
| --- | ---: | ---: |
| Виртуальный диск | 300 ГиБ | 400 ГиБ |
| LVM-раздел | 299 ГиБ | 399 ГиБ |
| Корневая XFS | 295 ГиБ | 395 ГиБ |
| Свободно в XFS | 32 ГиБ | 132 ГиБ |
| Заполнение XFS | 90% | 67% |
| Заполнение LVM storage гипервизора | 56,36% | 59,05% |

VM не перезагружалась, PostgreSQL ответил на контрольный запрос, а предупреждение о дисковом пространстве исчезло из Prometheus и Alertmanager. Сквозной тест каждой информационной базы 1С не проводился.

Идентификаторы VM, имена узлов и VG обезличены. Численные результаты сохранены; команды ниже адаптированы для повторного применения, а не являются дословным журналом.

## 1. Определяем причину и схему хранения

На гостевой ОС:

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

Для кейса схема выглядела так:

~~~text
scsi0 (Proxmox LVM storage)
  /dev/sda (300G, MBR)
    /dev/sda1 (1G, XFS, /boot)
    /dev/sda2 (299G, LVM PV)
      VG almalinux_db
        root (295G, XFS, /)
        swap (4G)
~~~

Перед расширением исключили чрезмерный рост WAL, удалённые, но открытые файлы и запись бэкапов в незамонтированный каталог. На диске преобладали данные PostgreSQL и служебные файлы приложения. Диск расширяли для создания устойчивого запаса, а не вместо расследования.

Второй PV также позволил бы увеличить VG, но тогда root зависел бы от обоих виртуальных дисков. При доступной операции resize существующего диска это лишняя сложность и не является зеркалированием.

## 2. Проверки на гипервизоре

На узле Proxmox, где работает VM, проверяем конфигурацию и ёмкость:

~~~bash
VMID=120
qm config "$VMID"
qm status "$VMID"
pvesm status
~~~

VMID 120 — пример. Перед изменением проверьте идентичность диска, тип storage, отсутствие конфликтующих задач backup/migration и наличие восстановимой резервной копии. В кейсе логический бэкап БД завершился успешно; отдельная проверка восстановления всей VM в PBS не была зафиксирована.

При LVM-хранилище учитываем свободную выделяемую ёмкость, при thin provisioning — физические данные и метаданные пула, а при Ceph — состояние кластера и доступную ёмкость с учётом политики репликации.

Расширение через GUI: Hardware → Hard Disk → Disk Action → Resize. Вводится прирост, а не итоговый размер. Эквивалентная операция CLI:

~~~bash
qm disk resize "$VMID" scsi0 +100G
qm config "$VMID" | grep '^scsi0:'
qm status "$VMID"
~~~

Использовать только один способ. Повторный вызов с +100G увеличит диск ещё на 100 ГиБ.

## 3. Гостевая ОС должна увидеть новый размер

В данном случае гостевой SCSI-диск — /dev/sda:

~~~bash
echo 1 > /sys/class/block/sda/device/rescan
lsblk /dev/sda
fdisk -l /dev/sda
blockdev --getsize64 /dev/sda
~~~

Ожидание: диск 400 ГиБ, раздел sda2 пока 299 ГиБ. Если ядро не видит новый размер, не пытайтесь расширять следующие уровни.

На AlmaLinux 9 для расширения последнего раздела установили:

~~~bash
dnf install cloud-utils-growpart
~~~

## 4. Сохраняем метаданные и проверяем dry-run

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

Подставьте действительное имя VG. Сохраните метаданные вне изменяемой VM по принятой политике резервирования. Они не содержат данных файловой системы и не заменяют полный бэкап.

В dry-run должны совпадать начальный сектор, тип раздела, идентификатор диска и параметры остальных разделов. Изменяется только длина последнего раздела. Если свободное пространство не смежное или разметка отличается, остановитесь: пример рассчитан на последний обычный LVM-раздел, без промежуточного LUKS/MD.

## 5. Расширяем partition → PV → LV → XFS

Следующий блок выполняется после проверки dry-run и резервной копии. VG и ожидаемый размер необходимо адаптировать. Все свободные экстенты намеренно выделяются root; при необходимости оставить резерв используйте согласованный фиксированный прирост LV.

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

Если какой-либо этап не завершился успешно, остановитесь и проверьте текущее состояние. Не повторяйте автоматически весь блок. Если вырос LV, но не XFS, отдельно проверяйте файловую систему перед повторным xfs_growfs. Не используйте lvreduce или восстановление старой таблицы разделов как автоматический откат после успешного увеличения XFS: XFS не поддерживает уменьшение размера.

## 6. Проверяем приложение и мониторинг

~~~bash
df -hT /
lsblk
sudo -u postgres psql -X -d postgres \
    -c 'SELECT now(), pg_is_in_recovery();'
~~~

Запрос подтвердил доступность primary (pg_is_in_recovery = false). Отдельно следует проверять прикладные операции и отсутствие ошибок I/O.

В Prometheus можно проверить:

~~~promql
100 * (1 - node_filesystem_avail_bytes{mountpoint="/"} /
           node_filesystem_size_bytes{mountpoint="/"})
~~~

Сопоставляйте лейблы конкретного узла и устройства, исключая нерелевантные файловые системы. После следующего scrape и evaluation проверяем отсутствие целевого алерта в Prometheus и Alertmanager, не меняя пороги.

Связанный кейс: [точечное обслуживание XID в PostgreSQL 17](/ru/notes/applications/postgresql17-targeted-xid-freeze/).

## Документация

- [Proxmox VE: qm manual](https://pve.proxmox.com/pve-docs/qm.1.html)
- [RHEL 9: управление LVM](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html-single/configuring_and_managing_logical_volumes/index)
- [RHEL 9: управление файловыми системами](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/htmlsingle/managing_file_systems/index)
