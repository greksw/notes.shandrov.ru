// Editorial overrides for snippets. Keep the full article heading and lead.
export const searchMeta: Record<string, { title?: string; description?: string }> = {
  "/notes/applications/1c8-postgres-apache-almalinux/": {
    "description": "Deploy 1C 8.3.27 with Postgres Pro 1C 17 and Apache on AlmaLinux 9. Check service layout, web access, monitoring and rollback options."
  },
  "/notes/applications/1c83-1c85-parallel-clusters-almalinux/": {
    "title": "1C 8.3 and 8.5 on AlmaLinux with separate clusters"
  },
  "/notes/applications/postgresql17-targeted-xid-freeze/": {
    "description": "Find tables with old relfrozenxid values in PostgreSQL 17, run a targeted VACUUM FREEZE and verify the result.",
    "title": "Targeted VACUUM FREEZE for PostgreSQL 17 and 1C"
  },
  "/notes/automation/ansible-control-node-parallel-modernization/": {
    "description": "Run Ansible Core 2.16 and 2.22 side by side, test inventory compatibility and keep the system Python intact.",
    "title": "Upgrading Ansible Core in parallel on AlmaLinux"
  },
  "/notes/automation/forgejo-almalinux-ansible-postgresql-caddy/": {
    "title": "Deploy Forgejo with Ansible, PostgreSQL and Caddy on AlmaLinux"
  },
  "/notes/monitoring/1c-enterprise-prometheus-textfile-monitoring/": {
    "title": "Monitor 1C with node_exporter, Prometheus and Grafana"
  },
  "/notes/monitoring/1c-multi-cluster-prometheus-monitoring/": {
    "description": "Track 1C 8.3 and 8.5 independently in Prometheus. Check component health, metric freshness and alerts for each cluster.",
    "title": "Monitor 1C 8.3 and 8.5 clusters separately in Prometheus"
  },
  "/notes/monitoring/asterisk13-prometheus-textfile-monitoring/": {
    "title": "Monitor Asterisk 13 with node_exporter and Prometheus"
  },
  "/notes/monitoring/infrastructure-observability-architecture/": {
    "description": "See how metrics, availability checks, logs and security events fit together across servers, networks, storage and applications.",
    "title": "Monitoring with Prometheus, Grafana, Loki, Zabbix and Wazuh"
  },
  "/notes/monitoring/postgresql-postgrespro-prometheus-monitoring/": {
    "description": "Monitor PostgreSQL and Postgres Pro with postgres_exporter and Prometheus. Check exporter access and validate the collected metrics."
  },
  "/notes/monitoring/routeros-netbox-ipam-safe-production-rollout/": {
    "description": "Deploy a pinned IPAM auditor release, verify monitoring after the change and roll back with systemd if checks fail.",
    "title": "Upgrade the RouterOS and NetBox IPAM auditor with rollback"
  },
  "/notes/monitoring/wazuh-admin-password-recovery/": {
    "title": "Wazuh administrator password recovery"
  },
  "/notes/monitoring/wazuh-sca-validation-and-custom-policies/": {
    "description": "Verify Wazuh SCA results, add a custom policy and check whether the agent reports the expected configuration changes."
  },
  "/notes/monitoring/windows-dns-mikrotik-ipfix-traffic-correlation/": {
    "title": "Correlating Windows DNS queries with MikroTik IPFIX flows"
  },
  "/notes/networking/mikrotik-gre-ipsec-hysteria-pbr/": {
    "title": "MikroTik policy routing with GRE, IPsec and Hysteria"
  },
  "/notes/networking/mikrotik-wireguard-roles-hysteria-ipsec/": {
    "title": "WireGuard roles alongside Hysteria and IPsec on MikroTik"
  },
  "/notes/networking/unifi-firmware-access-routeros-policy-routing/": {
    "title": "Restoring UniFi firmware downloads with RouterOS policy routing"
  },
  "/notes/proxmox/proxmox-netbox-hardware-inventory/": {
    "title": "Inventory Proxmox VE hardware in NetBox"
  },
  "/notes/storage-backup/immich-truenas-tls-timeout-docker-pull-recovery/": {
    "title": "Immich on TrueNAS SCALE — Docker pull TLS timeout recovery"
  },
  "/notes/storage-backup/restic-truenas-scale-append-only-zfs-nginx/": {
    "description": "Back up Debian to TrueNAS SCALE with Restic REST Server, Nginx and ZFS. Check append-only access and test recovery.",
    "title": "Append-only Debian backups to TrueNAS with Restic and Nginx"
  },
  "/notes/storage-backup/truenas-picasso-importer-production-part-3/": {
    "title": "Picasso Importer on TrueNAS — production rollout, part 3"
  },
  "/notes/storage/proxmox-backup-server-orphaned-backup-audit/": {
    "title": "How to audit orphaned backups in Proxmox Backup Server"
  },
  "/notes/storage/proxmox-backup-server-policy-verification-restore/": {
    "title": "Proxmox Backup Server — retention, verification and restore tests"
  },
  "/notes/telephony/asterisk22-source-deployment-almalinux9/": {
    "title": "Build and deploy Asterisk 22 from source on AlmaLinux 9"
  },
  "/notes/windows/gpo-software-deployment-7zip-auto-update/": {
    "title": "Deploy and update 7-Zip with Group Policy"
  },
  "/notes/windows/gpo-windows-appx-cleanup-user-logon/": {
    "title": "Remove Windows 10 and 11 Appx packages at logon with GPO"
  },
  "/notes/windows/veyon-interception-rdp-troubleshooting/": {
    "title": "Veyon and RDP black screens — Interception driver diagnostics"
  },
  "/notes/windows/veyon-workgroup-ad-authentication-gpo-diagnostics/": {
    "title": "Veyon Master in a workgroup with Active Directory clients"
  },
  "/ru/notes/applications/1c83-1c85-parallel-clusters-almalinux/": {
    "title": "Два кластера 1С на AlmaLinux для версий 8.3 и 8.5"
  },
  "/ru/notes/applications/1c83-1c85-parallel-troubleshooting/": {
    "description": "Как проверяли лицензии, зависания HASP и загрузку процессора после совместного запуска 1С 8.3 и 8.5 на одном сервере."
  },
  "/ru/notes/automation/ansible-control-node-parallel-modernization/": {
    "title": "Как обновить Ansible Core на AlmaLinux с сохранением старой версии"
  },
  "/ru/notes/automation/forgejo-almalinux-ansible-postgresql-caddy/": {
    "title": "Установка Forgejo на AlmaLinux через Ansible с PostgreSQL и Caddy"
  },
  "/ru/notes/mail/mailcow-deferred-remote-mx/": {
    "title": "Как найти причину отложенной доставки в Mailcow на удалённый MX"
  },
  "/ru/notes/monitoring/1c-enterprise-prometheus-textfile-monitoring/": {
    "title": "Мониторинг 1С через node_exporter, Prometheus и Grafana"
  },
  "/ru/notes/monitoring/1c-multi-cluster-prometheus-monitoring/": {
    "title": "Раздельный мониторинг кластеров 1С 8.3 и 8.5 в Prometheus"
  },
  "/ru/notes/monitoring/asterisk13-prometheus-textfile-monitoring/": {
    "title": "Мониторинг Asterisk 13 через node_exporter и Prometheus"
  },
  "/ru/notes/monitoring/infrastructure-observability-architecture/": {
    "title": "Архитектура мониторинга с Prometheus, Grafana, Loki, Zabbix и Wazuh"
  },
  "/ru/notes/monitoring/ksc-openapi-ram-module-inventory/": {
    "title": "Инвентаризация модулей оперативной памяти через KSC OpenAPI"
  },
  "/ru/notes/monitoring/proxmox-netbox-guest-nic-drift/": {
    "title": "Сверка сетевых интерфейсов QEMU и LXC в Proxmox и NetBox"
  },
  "/ru/notes/monitoring/routeros-netbox-ipam-safe-production-rollout/": {
    "description": "Как обновить аудитор IPAM для RouterOS и NetBox, проверить метрики после перехода и вернуть прошлую версию через systemd.",
    "title": "Обновление аудитора IPAM для RouterOS и NetBox с откатом"
  },
  "/ru/notes/networking/mikrotik-routeros7-multiwan-policy-routing/": {
    "title": "Multi-WAN и маршрутизация по правилам в MikroTik RouterOS 7"
  },
  "/ru/notes/networking/unifi-firmware-access-routeros-policy-routing/": {
    "title": "Восстановление загрузки прошивок UniFi через маршрутизацию RouterOS"
  },
  "/ru/notes/networking/vpn-ca-project-overview/": {
    "description": "Как MikroTik направляет выбранный трафик TCP и UDP на локальный шлюз sing-box и как проверить работу маршрутов.",
    "title": "Проект VPN-CA — выборочная маршрутизация TCP и UDP через sing-box"
  },
  "/ru/notes/proxmox/proxmox-netbox-hardware-inventory/": {
    "title": "Инвентаризация оборудования девяти узлов Proxmox VE в NetBox"
  },
  "/ru/notes/security/netbox-microsoft-adcs-https/": {
    "description": "Как создать ключ и CSR в OpenSSL, выпустить сертификат через Microsoft AD CS и проверить HTTPS для NetBox на AlmaLinux."
  },
  "/ru/notes/storage-backup/immich-truenas-tls-timeout-docker-pull-recovery/": {
    "description": "После обновления Immich не запустился. Как нашли ошибку TLS при Docker Pull, проверили доступ к реестру и восстановили сервис.",
    "title": "Как запустить Immich после ошибки TLS при загрузке образов на TrueNAS"
  },
  "/ru/notes/storage-backup/restic-truenas-scale-append-only-zfs-nginx/": {
    "description": "Как настроить копирование Debian на TrueNAS через Restic и Nginx, ограничить удаление данных и проверить восстановление.",
    "title": "Резервное копирование Debian на TrueNAS через Restic в режиме append-only"
  },
  "/ru/notes/storage-backup/truenas-picasso-ez3d2009-merged-dataset-part-2/": {
    "title": "Объединение архивов Picasso и Ez3D2009 на TrueNAS, часть 2"
  },
  "/ru/notes/storage-backup/truenas-picasso-ez3d2009-pilot-part-1/": {
    "title": "Пилотный запуск Picasso Viewer и Ez3D2009 на TrueNAS, часть 1"
  },
  "/ru/notes/storage-backup/truenas-picasso-importer-sqlite-zfs-part-4/": {
    "title": "Ускорение Picasso Importer с SQLite и ZFS, часть 4"
  },
  "/ru/notes/storage/proxmox-backup-server-orphaned-backup-audit/": {
    "title": "Аудит резервных копий удалённых ВМ и контейнеров в PBS"
  },
  "/ru/notes/storage/proxmox-backup-server-policy-verification-restore/": {
    "title": "Политика хранения, проверка и восстановление копий в PBS"
  },
  "/ru/notes/telephony/asterisk22-source-deployment-almalinux9/": {
    "description": "Как проверить исходники Asterisk 22 по SHA-256, собрать нужную версию на AlmaLinux 9 и проверить запуск службы.",
    "title": "Сборка и установка Asterisk 22 из исходников на AlmaLinux 9"
  },
  "/ru/notes/windows/gpo-software-deployment-7zip-auto-update/": {
    "title": "Установка и автоматическое обновление 7-Zip через GPO"
  },
  "/ru/notes/windows/gpo-windows-appx-cleanup-user-logon/": {
    "title": "Удаление приложений Appx при входе в Windows 10 и 11 через GPO"
  },
  "/ru/notes/windows/veyon-fleet-v16-controlled-migration/": {
    "title": "Обновление Veyon до 4.11.6 на 82 компьютерах через GPO"
  },
  "/ru/notes/windows/veyon-workgroup-ad-authentication-gpo-diagnostics/": {
    "description": "Как подключить Veyon Master из рабочей группы к доменным компьютерам, проверить авторизацию и применить настройки через GPO.",
    "title": "Veyon Master вне домена и клиенты AD — вход, GPO и диагностика"
  }
};
