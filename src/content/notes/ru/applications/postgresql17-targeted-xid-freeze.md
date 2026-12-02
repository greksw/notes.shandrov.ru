---
title: "PostgreSQL 17 для 1С: точечный VACUUM FREEZE вместо обслуживания всей базы"
description: "Production-кейс: поиск двух отношений с высоким relfrozenxid, контролируемый VACUUM FREEZE за 37 мс, снижение XID age с 91,57% до 62,45% и проверка Prometheus."
category: "Приложения и сервисы"
tags: ["postgresql", "postgres-pro", "1c", "xid", "vacuum", "autovacuum", "prometheus"]
published: 2026-12-02
updated: 2026-12-02
status: current
testedOn: ["AlmaLinux 9", "Postgres Pro 1C 17.11", "1С:Предприятие 8.3", "postgres_exporter", "Prometheus"]
featured: false
lang: ru
translationKey: "applications/postgresql17-targeted-xid-freeze"
---

## Контекст

На production-сервере 1С с Postgres Pro 1C 17.11 сработал алерт `PostgresXIDFreezeWarning`. Возраст старейшего XID одной базы составлял 183 млн, или 91,57% от autovacuum_freeze_max_age. В отличие от [предыдущего кейса массового обслуживания нескольких баз](/ru/notes/applications/postgres-pro-1c-xid-vacuum-maintenance/), на этот раз удалось ограничиться двумя маленькими таблицами.

| Показатель | До | После |
| --- | ---: | ---: |
| XID age проблемной БД | 183 139 262 | 124 903 906 |
| Доля от freeze_max_age для этой БД | 91,57% | 62,45% |
| Максимум по экземпляру PostgreSQL | 91,57% | 88,49% |
| Обслужено основных таблиц | — | 2 |
| Время двух VACUUM | — | 36,949 мс |
| Заморожено версий строк | — | 6 086 |

Имена баз и таблиц в командах заменены примерами; результаты измерений сохранены. Время относится только к двум небольшим таблицам в конкретном случае и не является ориентиром для больших таблиц.

## 1. Что показывает алерт

В экземпляре PostgreSQL использовался порог autovacuum_freeze_max_age = 200000000. Доля 90% означает приближение к порогу принудительного anti-wraparound autovacuum, а не к абсолютному пределу 32-битного XID.

При низкой активности конкретной таблицы её relfrozenxid может оставаться старым, хотя глобальный счётчик выделяемых XID растёт из-за работы других баз. Автоматический VACUUM не обязательно неисправен.

В этом случае autovacuum был включён, а моментальный снимок не показал активных workers, подготовленных транзакций, replication slots и транзакций старше пяти минут. Это не исключает их появления в другое время.

## 2. Проверяем экземпляр PostgreSQL

Сначала проверяем свободное место, резервные копии и текущую нагрузку. В данном случае предварительно [расширили корневую XFS со 295 до 395 ГиБ](/ru/notes/proxmox/proxmox-online-disk-resize-lvm-xfs/).

~~~sql
SHOW autovacuum;
SHOW autovacuum_freeze_max_age;
SHOW vacuum_freeze_table_age;

SELECT datname, datallowconn,
       age(datfrozenxid) AS xid_age,
       mxid_age(datminmxid) AS mxid_age,
       round(100.0 * age(datfrozenxid) /
           current_setting('autovacuum_freeze_max_age')::numeric, 2)
           AS freeze_pct
FROM pg_database
ORDER BY xid_age DESC;
~~~

На момент проверки настройки autovacuum_freeze_max_age и vacuum_freeze_table_age составляли 200 млн и 150 млн соответственно. Не увеличиваем эти значения исключительно для подавления алерта.

Проверяем возможные ограничения очистки:

~~~sql
SELECT pid, datname, state, now() - xact_start AS xact_age,
       age(backend_xmin) AS xmin_age, wait_event_type, wait_event
FROM pg_stat_activity
WHERE xact_start IS NOT NULL
  AND pid <> pg_backend_pid()
ORDER BY xact_start;

SELECT database, prepared, age(transaction) AS xid_age
FROM pg_prepared_xacts;

SELECT slot_name, active, age(xmin), age(catalog_xmin)
FROM pg_replication_slots;

SELECT * FROM pg_stat_progress_vacuum;
~~~

Не удаляйте слоты и не завершайте пользовательские транзакции автоматически.

## 3. Находим старейшие отношения

Подключаемся к базе с максимальным datfrozenxid. Пример подключения: sudo -u postgres psql -X -d accounting_demo.

~~~sql
SELECT n.nspname AS schema_name, c.relname, c.relkind,
       age(c.relfrozenxid) AS xid_age,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
       s.last_autovacuum, s.last_vacuum,
       s.n_live_tup, s.n_dead_tup
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_all_tables s ON s.relid = c.oid
WHERE c.relkind IN ('r', 'm', 't')
  AND c.relfrozenxid <> '0'::xid
ORDER BY age(c.relfrozenxid) DESC
LIMIT 30;
~~~

Важно включать системные каталоги, материализованные представления и TOAST. В кейсе из 22 793 отношений рассматриваемых типов только два имели возраст более 150 млн XID. Размеры этих отношений вместе с индексами и TOAST — около 3,3 и 8,2 МиБ. Возраст следующего старейшего отношения — около 125 млн.

Отсутствие last_autovacuum в статистике маленькой таблицы не является самостоятельным признаком ошибки. Проверяем возраст и параметры хранения отношения, а не только историю запусков.

## 4. Выполняем выборочное обслуживание

Ниже используются условные имена public.settings_demo и public.reference_demo. Замените их на отношения, установленные запросом. Работы согласуйте с владельцем приложения; обычный VACUUM допускает DML, но может конфликтовать с DDL, конкурировать за ресурсы и создавать WAL.

~~~bash
sudo -u postgres psql -X -v ON_ERROR_STOP=1 \
  -P pager=off -d accounting_demo <<'SQL'
\timing on
SET lock_timeout = '3s';
SET statement_timeout = '5min';

VACUUM (FREEZE, VERBOSE, TRUNCATE FALSE, PARALLEL 0)
    public.settings_demo;

VACUUM (FREEZE, VERBOSE, TRUNCATE FALSE, PARALLEL 0)
    public.reference_demo;

SELECT oid::regclass AS relation, age(relfrozenxid) AS xid_age
FROM pg_class
WHERE oid IN ('public.settings_demo'::regclass,
              'public.reference_demo'::regclass);

SELECT datname, age(datfrozenxid) AS xid_age
FROM pg_database
ORDER BY xid_age DESC;
SQL
~~~

FREEZE применяет агрессивное замораживание старых версий; TRUNCATE FALSE исключает усечение хвоста таблицы с соответствующей эксклюзивной блокировкой; PARALLEL 0 не запускает дополнительных worker для индексных фаз. Таймауты — локальная политика обслуживания небольших отношений, не универсальная настройка для произвольных таблиц. VACUUM запускается вне явного блока транзакции.

В реальном кейсе возраст обеих таблиц снизился до нуля, а связанные TOAST были обработаны автоматически. Отдельное обновление database-wide статистики не потребовалось, поскольку SKIP_DATABASE_STATS не использовался. Если этот параметр используется при пакетной обработке PostgreSQL 17, после неё выполняют VACUUM (ONLY_DATABASE_STATS) в соответствующей базе; такая команда сама по себе не замораживает строки.

VACUUM FULL не нужен для этой задачи. Он переписывает таблицу, требует дополнительного пространства и эксклюзивной блокировки. При действительно близком wraparound нужен отдельный аварийный runbook, а не механическое использование FREEZE.

## 5. Проверяем Prometheus, а не только SQL

В текущей архитектуре XID собирает postgres_exporter. Метрика экспортера в данном развертывании имеет имя pg_database_wraparound_age_datfrozenxid_seconds, хотя содержит **число XID, а не секунды**. Это следует учитывать при расчётах и выборе единицы в Grafana.

Пример выражения для просмотра по БД конкретного экземпляра:

~~~promql
100 *
pg_database_wraparound_age_datfrozenxid_seconds
/
on(instance, job) group_left
pg_settings_autovacuum_freeze_max_age
~~~

Пример предполагает один ряд настройки на сочетание instance/job. При нескольких источниках или дублированных scrape необходимо адаптировать matching к фактическим лейблам.

Существующее правило использовало агрегированную recording rule и два порога: warning >90% и <100% в течение 15 минут, critical >=100% в течение 5 минут. Critical здесь означает превышение порога принудительного обслуживания, а не неизбежный wraparound. Предупреждение на точном значении 90% не срабатывало по действующей конфигурации.

Сразу после SQL-обслуживания Prometheus ещё показывал старые 91,57%. После очередного scrape и evaluation значение стало 88,49%, правило перешло в inactive и исчезло из Alertmanager. Перезапуск exporter и Prometheus не потребовался.

Проверка через API (адреса условные):

~~~bash
PROM=http://192.0.2.10:9090
AM=http://127.0.0.1:9093
curl -fsS "$PROM/api/v1/alerts" | jq '.data.alerts'
curl -fsS "$AM/api/v2/alerts" | jq '.'
~~~

Используйте фактический адрес прослушивания Prometheus, который может быть ограничен конкретным management-интерфейсом.

## 6. Что дальше

После обслуживания осталось 13 баз выше 80% freeze_max_age и ещё одна выше 75%. Закрытие текущего алерта не отменяет необходимость профилактики. Возможный следующий этап — ежедневный dry-run списка старых отношений, затем согласованное ограниченное обслуживание вне окна backup с контролем I/O, lock timeout, времени, места и повторной проверкой XID. Автоматический скрипт и новый график в данном кейсе не внедрялись.

## Документация

- [PostgreSQL 17: Routine Vacuuming](https://www.postgresql.org/docs/17/routine-vacuuming.html)
- [PostgreSQL 17: VACUUM](https://www.postgresql.org/docs/17/sql-vacuum.html)
- [PostgreSQL 17: Automatic Vacuuming](https://www.postgresql.org/docs/17/runtime-config-autovacuum.html)
- [Мониторинг PostgreSQL через postgres_exporter](/ru/notes/monitoring/postgresql-postgrespro-prometheus-monitoring/)
