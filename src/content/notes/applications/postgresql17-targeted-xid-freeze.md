---
title: "PostgreSQL 17 for 1C: targeted VACUUM FREEZE instead of database-wide maintenance"
description: "Production case: identifying two relations with old relfrozenxid, reducing database XID age from 91.57% to 62.45% in 37 ms of VACUUM execution, and validating Prometheus recovery."
category: "Applications & Services"
tags: ["postgresql", "postgres-pro", "1c", "xid", "vacuum", "autovacuum", "prometheus"]
testedOn: ["AlmaLinux 9", "Postgres Pro 1C 17.11", "1C:Enterprise 8.3", "postgres_exporter", "Prometheus"]
published: 2026-12-02
updated: 2026-12-02
status: current
featured: false
lang: en
translationKey: "applications/postgresql17-targeted-xid-freeze"
---

## Production incident

A Postgres Pro 1C 17.11 server triggered PostgresXIDFreezeWarning. The oldest database XID age was 183 million, or 91.57% of autovacuum_freeze_max_age. Unlike our [earlier multi-database maintenance case](/notes/applications/postgres-pro-1c-xid-vacuum-maintenance/), this incident required only two small tables to be vacuumed.

| Metric | Before | After |
| --- | ---: | ---: |
| Affected database XID age | 183,139,262 | 124,903,906 |
| Affected database freeze threshold usage | 91.57% | 62.45% |
| Maximum across the instance | 91.57% | 88.49% |
| Main tables vacuumed | — | 2 |
| Total execution time of both VACUUM commands | — | 36.949 ms |
| Tuple versions frozen | — | 6,086 |

Database and relation names are illustrative; measured values are retained. The timing is specific to these small relations and is not a benchmark for large tables.

## 1. Interpret the threshold correctly

The instance used autovacuum_freeze_max_age = 200000000. A value near 90% is approaching the forced anti-wraparound autovacuum threshold, not the absolute 32-bit XID wraparound boundary.

A rarely modified table can retain an old relfrozenxid while XIDs advance elsewhere in the instance. This does not establish that autovacuum is broken. In this case it was enabled, and a point-in-time inspection showed no active workers, prepared transactions, replication slots or transactions older than five minutes. These conditions can change.

## 2. Inspect the instance

Check recoverable backups, free disk space and workload before starting. In this case [root XFS was first expanded from 295 to 395 GiB](/notes/proxmox/proxmox-online-disk-resize-lvm-xfs/).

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

The observed freeze_max_age and freeze_table_age were 200 million and 150 million. Do not raise them merely to suppress an alert.

Check potential blockers:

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

Do not automatically terminate user transactions or remove slots.

## 3. Find the oldest relations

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

Include system catalogs, materialized views and TOAST relations. Among 22,793 relations of the inspected kinds, only two exceeded 150 million XIDs. Their total sizes including indexes and TOAST were about 3.3 and 8.2 MiB. The next oldest relation was near 125 million.

Missing last_autovacuum statistics for a small table do not independently establish a fault. Inspect relation age and storage options as well.

## 4. Perform targeted maintenance

Replace the example database and table names with the verified targets. Coordinate the maintenance window with the application owner. Regular VACUUM permits concurrent DML but can conflict with DDL, consume I/O and generate WAL.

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

FREEZE requests aggressive freezing; TRUNCATE FALSE avoids the exclusive lock associated with truncating the table tail; PARALLEL 0 avoids additional index-phase workers. The timeouts are a local policy for these small relations, not universal values. VACUUM must run outside an explicit transaction block.

Both target relations reached XID age zero, including successful processing of their associated TOAST tables. Database-wide statistics were updated normally because SKIP_DATABASE_STATS was not used. If that option is used for batch maintenance in PostgreSQL 17, finish with VACUUM (ONLY_DATABASE_STATS) in the same database; this updates aggregate statistics but does not freeze tuples itself.

VACUUM FULL is unnecessary for this task: it rewrites tables and requires additional disk space and an exclusive lock. An actual impending wraparound requires a separate emergency runbook.

## 5. Verify Prometheus recovery

The PostgreSQL exporter exposes pg_database_wraparound_age_datfrozenxid_seconds in this deployment. Despite its suffix, the value represents **XID count, not elapsed seconds**.

For per-database percentages:

~~~promql
100 *
pg_database_wraparound_age_datfrozenxid_seconds
/
on(instance, job) group_left
pg_settings_autovacuum_freeze_max_age
~~~

This example assumes one settings series per instance/job pair. Adapt matching to actual scrape labels when multiple sources exist.

The deployed aggregate recording rule used warning >90% and <100% for 15 minutes and critical >=100% for five minutes. Critical means that the forced maintenance threshold has been reached, not that wraparound is imminent. Exactly 90% does not trigger the existing warning.

Immediately after maintenance, Prometheus still showed 91.57%. After scrape and evaluation, it showed 88.49%, and the alert became inactive and disappeared from Alertmanager. No exporter or Prometheus restart was needed.

~~~bash
PROM=http://192.0.2.10:9090
AM=http://127.0.0.1:9093
curl -fsS "$PROM/api/v1/alerts" | jq '.data.alerts'
curl -fsS "$AM/api/v2/alerts" | jq '.'
~~~

Use the actual listening address; Prometheus may bind only to its management interface.

## 6. Prevent recurrence

Thirteen other databases remained above 80% of freeze_max_age, and another exceeded 75%. Resolving an alert does not eliminate the maintenance backlog.

A possible follow-up is a daily read-only candidate report, followed by explicitly approved, bounded maintenance outside the backup window, with I/O, free-space, lock and execution-time safeguards. Automation and the new schedule were not deployed as part of this incident.

## References

- [PostgreSQL 17: Routine Vacuuming](https://www.postgresql.org/docs/17/routine-vacuuming.html)
- [PostgreSQL 17: VACUUM](https://www.postgresql.org/docs/17/sql-vacuum.html)
- [PostgreSQL 17: Automatic Vacuuming](https://www.postgresql.org/docs/17/runtime-config-autovacuum.html)
- [PostgreSQL monitoring with postgres_exporter](/notes/monitoring/postgresql-postgrespro-prometheus-monitoring/)
