---
title: "PostgreSQL 17 for 1C: targeted VACUUM FREEZE instead of whole-database maintenance"
description: "Production case: identifying two relations with old relfrozenxid, completing targeted VACUUM FREEZE in 37 ms, lowering database freeze age from 91.57% to 62.45%, and validating Prometheus."
category: "Applications & Services"
tags: ["postgresql", "postgres-pro", "1c", "xid", "vacuum", "autovacuum", "prometheus"]
published: 2026-12-02
updated: 2026-12-02
status: current
testedOn: ["AlmaLinux 9", "Postgres Pro 1C 17.11", "1С:Предприятие 8.3", "postgres_exporter", "Prometheus"]
featured: false
lang: en
translationKey: "applications/postgresql17-targeted-xid-freeze"
---

## Context

A production 1C server running Postgres Pro 1C 17.11 triggered PostgresXIDFreezeWarning. The oldest database XID age reached approximately 183 million, or 91.57% of autovacuum_freeze_max_age. Unlike the [earlier multi-database maintenance case](/notes/applications/postgres-pro-1c-xid-vacuum-maintenance/), this incident required only two small tables.

| Measurement | Before | After |
| --- | ---: | ---: |
| Affected database XID age | 183,139,262 | 124,903,906 |
| Affected database freeze threshold utilization | 91.57% | 62.45% |
| Maximum across the PostgreSQL instance | 91.57% | 88.49% |
| Main tables serviced | — | 2 |
| Combined VACUUM execution time | — | 36.949 ms |
| Tuple versions frozen | — | 6,086 |

Database and table names are anonymized. Measured results are retained. The elapsed time applies to these small relations only and is not a benchmark for large tables.

## 1. Interpret the warning

autovacuum_freeze_max_age was 200 million. The 90% warning represents proximity to the forced anti-wraparound autovacuum threshold, not the absolute 32-bit XID wraparound limit.

A rarely modified relation can retain an old relfrozenxid while the global XID counter advances because of activity in other databases. Autovacuum is not necessarily broken.

Autovacuum was enabled. A point-in-time inspection found no active workers, prepared transactions, replication slots or transactions older than five minutes. This does not establish their absence at other times.

## 2. Check PostgreSQL before maintenance

Check free space, backups and current load. In this case, the [root XFS had first been expanded from 295 to 395 GiB](/notes/proxmox/proxmox-online-disk-resize-lvm-xfs/).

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

The observed autovacuum_freeze_max_age and vacuum_freeze_table_age were 200 million and 150 million respectively. Do not increase the thresholds solely to silence a warning.

Inspect potential cleanup blockers:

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

Do not automatically drop replication slots or terminate application transactions.

## 3. Identify the oldest relations

Connect to the affected database, for example with sudo -u postgres psql -X -d accounting_demo.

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

Include system catalogs, materialized views and TOAST relations. Of the 22,793 relations of the examined types, only two exceeded 150 million XIDs. Their total sizes, including indexes and TOAST, were about 3.3 and 8.2 MiB. The next oldest relation was approximately 125 million XIDs old.

A missing last_autovacuum timestamp for a small table is not independently evidence of malfunction. Inspect relation age and storage options as well as maintenance history.

## 4. Perform targeted maintenance

The example names public.settings_demo and public.reference_demo must be replaced with the relations identified by the query. Coordinate maintenance with the application owner. Ordinary VACUUM permits concurrent DML but can conflict with DDL, compete for resources and generate WAL.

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

FREEZE requests aggressive freezing; TRUNCATE FALSE avoids tail truncation and its associated exclusive lock; PARALLEL 0 disables additional parallel workers for index phases. The timeouts are a local policy for small relations, not universal settings. Run VACUUM outside an explicit transaction block.

Both table ages fell to zero in this case, and their associated TOAST relations were serviced automatically. Database-wide statistics were updated because SKIP_DATABASE_STATS was not used. If that option is used for batch maintenance in PostgreSQL 17, follow it with VACUUM (ONLY_DATABASE_STATS) in the relevant database. That command does not itself freeze tuples.

VACUUM FULL is unnecessary here: it rewrites the table, needs additional space and takes an exclusive lock. A system truly approaching wraparound requires a dedicated emergency runbook.

## 5. Verify Prometheus as well as SQL

The XID metrics came from postgres_exporter. In this deployment, pg_database_wraparound_age_datfrozenxid_seconds contains an XID count despite its suffix; do not interpret it as elapsed seconds.

Example per-database percentage:

~~~promql
100 *
pg_database_wraparound_age_datfrozenxid_seconds
/
on(instance, job) group_left
pg_settings_autovacuum_freeze_max_age
~~~

This expression assumes a single settings series per instance/job pair. Adapt matching to actual labels if multiple sources or duplicate scrapes exist.

The existing recording rule aggregated the maximum. Warning was >90% and <100% for 15 minutes; critical was >=100% for five minutes. Critical here denotes the forced maintenance threshold, not imminent wraparound. Exactly 90% did not trigger the configured warning.

Immediately after maintenance, Prometheus still reported 91.57%. After another scrape and rule evaluation it reported 88.49%. The rule became inactive and the alert disappeared from Alertmanager without restarting the exporter or Prometheus.

API verification with example addresses:

~~~bash
PROM=http://192.0.2.10:9090
AM=http://127.0.0.1:9093
curl -fsS "$PROM/api/v1/alerts" | jq '.data.alerts'
curl -fsS "$AM/api/v2/alerts" | jq '.'
~~~

Use the actual Prometheus listening address; it may be bound only to a management interface.

## 6. Remaining work

Thirteen databases remained above 80% and one additional database above 75% of the freeze threshold. Resolving the current warning does not eliminate the need for preventive maintenance. A possible next step is a daily read-only candidate scan followed by bounded, approved maintenance outside backup windows, with I/O, lock, duration, capacity and XID checks. Neither an automated maintenance script nor a new schedule was deployed in this case.

## Documentation

- [PostgreSQL 17: Routine Vacuuming](https://www.postgresql.org/docs/17/routine-vacuuming.html)
- [PostgreSQL 17: VACUUM](https://www.postgresql.org/docs/17/sql-vacuum.html)
- [PostgreSQL 17: Automatic Vacuuming](https://www.postgresql.org/docs/17/runtime-config-autovacuum.html)
- [PostgreSQL monitoring with postgres_exporter](/notes/monitoring/postgresql-postgrespro-prometheus-monitoring/)
