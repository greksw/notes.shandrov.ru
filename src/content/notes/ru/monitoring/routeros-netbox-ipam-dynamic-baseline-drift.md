---
title: "RouterOS и NetBox IPAM: расследование DRIFT после отключения DHCP-клиента"
description: "Практический кейс: approved_dynamic_missing, проверка WAN и статической адресации, безопасное изменение baseline, обновление Prometheus и закрытие алерта."
category: "Мониторинг и безопасность"
tags: ["mikrotik", "routeros", "netbox", "ipam", "dhcp", "prometheus", "alertmanager", "systemd"]
published: 2026-12-02
updated: 2026-12-02
status: current
testedOn: ["RouterOS 7", "NetBox", "Python 3.11", "systemd", "Node Exporter", "Prometheus", "Alertmanager"]
featured: false
lang: ru
translationKey: "monitoring/routeros-netbox-ipam-dynamic-baseline-drift"
---

## Контекст

Ежедневный read-only аудит RouterOS и NetBox IPAM обнаружил расхождение и сформировал `RouterOSIPAMDrift` уровня warning. Повторные сообщения Alertmanager приходили с причиной repeat interval elapsed: это повтор уведомления о продолжающемся состоянии, а не доказательство новых изменений.

В отличие от [развёртывания аудитора](/ru/notes/monitoring/routeros-netbox-ipam-drift-ssh-readonly/) и [настройки мониторинга](/ru/notes/monitoring/routeros-netbox-ipam-prometheus-alerting/), здесь рассматривается повседневное расследование конкретного расхождения после отключения DHCP.

Имена устройств, интерфейсов, внутренних путей развёртывания, адреса и домены обезличены. Значения 192.0.2.0/24 используются только как документальные примеры (TEST-NET). Числа сверки сохранены.

## 1. Определяем категорию отклонения

На хосте аудитора:

~~~bash
systemctl list-timers --all netbox-routeros-ipam.timer
systemctl status netbox-routeros-ipam.service --no-pager -l
journalctl -u netbox-routeros-ipam.service -n 40 --no-pager
cat /var/lib/node_exporter/textfile_collector/netbox-routeros-ipam.prom
~~~

В существующей схеме oneshot-сервис запускает Python-экспортер. Код 1 означает DRIFT; при настроенном SuccessExitStatus=1 systemd считает аудит завершившимся штатно, хотя метрика остаётся ненулевой. Код 2 означает техническую ошибку. Состояние inactive (dead) после завершения oneshot само по себе нормально.

В рабочей директории проверенной установки аудитора:

~~~bash
/usr/bin/python3.11 -m routeros.run_local_audit
~~~

В кейсе получено:

~~~text
ROUTEROS IPAM AUDIT: DRIFT
Differences: 1
Categories: {"approved_dynamic_missing": 1}
~~~

| Объект | RouterOS | NetBox / baseline |
| --- | ---: | ---: |
| VLAN | 24 | 24 |
| Статические IPv4 | 38 | 38 |
| Динамические IPv4 | 0 | 1 |
| Отключённые IPv4 | 0 | — |

Количество совпадающих объектов само по себе не доказывает идентичность адресов. Здесь именно результат аудита подтвердил отсутствие других обнаруженных расхождений.

## 2. Проверяем WAN на RouterOS

Не включаем DHCP и не очищаем baseline до определения причины. Выполняем только команды чтения:

~~~text
/interface print detail where name="WAN-EXAMPLE"
/interface ethernet monitor WAN-EXAMPLE once
/ip dhcp-client print detail where interface="WAN-EXAMPLE"
/ip address print detail where interface="WAN-EXAMPLE"
/ip route print detail where dst-address=0.0.0.0/0
~~~

В реальном случае линк был поднят на 100 Мбит/с full duplex, DHCP-клиент был disabled/stopped, статические IP присутствовали, маршрут через статический шлюз был активен.

Вывод: ожидаемый динамический IP больше не соответствовал действующей конфигурации. Физический линк и активный маршрут не подтверждают сквозную доступность интернета, состояние приложений или готовность остальных резервных WAN. Эти проверки должны выполняться отдельно.

Если DHCP необходим по проекту, отсутствующий lease — повод восстанавливать канал, а не удалять ожидание из baseline. Изменение ниже допустимо только после подтверждения планового перехода на статическую адресацию.

## 3. Безопасно актуализируем baseline

В данном кейсе список approved_dynamic содержал единственную пару адрес/интерфейс. После проверки она была удалена: теперь динамических адресов ожидать не нужно. Это не отключает обнаружение новых неподтверждённых динамических адресов в реализации аудитора.

Пример исходного фрагмента конфигурации:

~~~json
{
  "approved_dynamic": [
    {"address": "192.0.2.20/24", "interface": "WAN-EXAMPLE"}
  ]
}
~~~

Пример — только фрагмент, не полный файл конфигурации. В существующем JSON остальные поля должны остаться неизменными. Указанные пути и ожидаемую пару замените проверенными значениями. Блок рассчитан на единственный подтверждённый устаревший элемент, обычный root-owned файл и конкретную реализацию аудитора с validate_config.

~~~bash
bash <<'BASH'
set -euo pipefail
umask 077

CFG=/etc/netbox-inventory/routeros-ipam.json
DIR=/opt/netbox-inventory-toolkit-REVIEWED_SHA
BACKUP="$CFG.bak.$(date +%Y%m%d-%H%M%S)"

cd "$DIR"
test -f "$CFG" && test ! -L "$CFG"
jq -e '.approved_dynamic == [
  {"address":"192.0.2.20/24","interface":"WAN-EXAMPLE"}
]' "$CFG" >/dev/null

cp -a -- "$CFG" "$BACKUP"
TMP=$(mktemp "$CFG.XXXXXX")
trap 'rm -f -- "$TMP"' EXIT
cp -a -- "$CFG" "$TMP"
jq '.approved_dynamic = []' "$BACKUP" > "$TMP"

/usr/bin/python3.11 - "$TMP" <<'PY'
import json
import sys
from routeros.run_local_audit import validate_config
with open(sys.argv[1]) as f:
    validate_config(json.load(f))
print("CONFIG_VALIDATION=OK")
PY

cmp -s "$CFG" "$BACKUP"
mv -f -- "$TMP" "$CFG"
BASH
~~~

Сохраняйте права доступа и SELinux-контекст, если применяется SELinux. Выполняйте изменение без параллельных редакторов конфигурации. Не публикуйте сам рабочий конфиг, ключи SSH и API-токены. При наличии других approved_dynamic entries этот пример намеренно остановится — редактировать нужно только согласованную запись.

Резервная копия предназначена для восстановления baseline при ошибке, но возвращение устаревшего ожидания снова вызовет DRIFT. Изменения на маршрутизаторе и в NetBox не выполнялись.

## 4. Проверяем аудит и актуальность метрик

В рабочем каталоге аудитора:

~~~bash
/usr/bin/python3.11 -m routeros.run_local_audit
systemctl start netbox-routeros-ipam.service
journalctl -u netbox-routeros-ipam.service -n 10 --no-pager
grep -v '^#' /var/lib/node_exporter/textfile_collector/netbox-routeros-ipam.prom
~~~

Подтверждённый результат:

~~~text
ROUTEROS IPAM AUDIT: CLEAN
Differences: 0
Categories: {}

netbox_routeros_ipam_audit_status 0
netbox_routeros_ipam_audit_differences 0
netbox_routeros_ipam_audit_routeros_dynamic_ipv4 0
~~~

Число VLAN и статических IPv4 не изменилось. Проверяем timestamp последней попытки и успешность получения данных, а не только нулевое значение.

В API Prometheus и Alertmanager проверяем закрытие:

~~~bash
PROM=http://192.0.2.10:9090
AM=http://127.0.0.1:9093
curl -fsS "$PROM/-/healthy"
curl -fsS "$PROM/api/v1/alerts" |
    jq '[.data.alerts[] | select(.labels.alertname | test("IPAM"; "i"))]'
curl -fsS "$AM/api/v2/alerts" |
    jq '[.[] | select(.labels.alertname | test("IPAM"; "i"))]'
~~~

В этом инциденте Prometheus слушал только management-IP, поэтому localhost:9090 возвращал Connection refused при работающей службе. Проверить фактический bind можно через ss -lntp и systemctl show prometheus -p ExecStart. Не нужно менять bind ради диагностической команды.

В итоговой проверке обоих API IPAM-алерт отсутствовал. Получение отдельного RESOLVED-уведомления конечным получателем не проверялось.

## 5. Выводы для дальнейшей эксплуатации

- Отделять постоянную адресацию и ожидаемое состояние DHCP lease от контроля доступности WAN.
- Сохранять read-only режим аудитора и ручное согласование изменений baseline.
- Добавлять в уведомления конкретную категорию расхождения, интерфейс и безопасный диагностический контекст; не раскрывать секреты и не создавать бесконтрольную кардинальность Prometheus.
- Контролировать свежесть данных и ошибки сборщика независимо от DRIFT.
- Проверять после восстановления не только журнал службы, но и Prometheus/Alertmanager.

Аудит в рассматриваемом случае работал раз в сутки. Уменьшение интервала до 15 минут и детализация уведомлений предложены как будущие изменения; в рамках инцидента они не внедрялись.

## Документация и связанные материалы

- [RouterOS DHCP](https://help.mikrotik.com/docs/spaces/ROS/pages/24805500/DHCP)
- [NetBox IPAM](https://netbox.readthedocs.io/en/stable/features/ipam/)
- [Безопасное внедрение IPAM-аудитора](/ru/notes/monitoring/routeros-netbox-ipam-safe-production-rollout/)
- [netbox-inventory-toolkit](https://github.com/greksw/netbox-inventory-toolkit)
