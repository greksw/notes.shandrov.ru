---
title: "Mailcow full-text search: Flatcurve indexing and performance checks"
description: "Measure Dovecot BODY searches on a 1.6 TB mail archive, tune worker limits and verify shared folders from the delegated user's account."
category: "Mail & Services"
tags: ["mailcow", "dovecot", "flatcurve", "fts", "email", "bash"]
published: 2026-11-20
updated: 2026-11-20
status: current
testedOn: ["Mailcow Dockerized", "Dovecot 2.3.21.1", "Docker Compose"]
featured: false
lang: "en"
translationKey: "mail/mailcow-flatcurve-full-text-search"
---

A client search in one large INBOX took roughly ten minutes. After indexing, the same search term returned 77 matches in under a second on the server.

| Test | Observation |
| --- | --- |
| Initial indexing, approximately 1.6 TB | 6–7 hours |
| Personal INBOX | 77 matches in 0.519 s |
| Shared INBOX after separate indexing | 77 matches in 0.311 s |
| Another server, approximately 71 GiB mailbox | Three queries took 2–5 s. A common term took under a minute initially, then returned almost immediately. |

Server timings include `docker compose exec` and `doveadm search`. The original client measurement also included network and rendering time. We did not isolate cache warming.

The [Mailcow FTS case study](https://shandrov.ru/en/projects/mailcow-fts/) compares search times before and after indexing.

## Verify FTS
Dovecot can use ordinary caches for subjects and senders. Test IMAP SEARCH BODY or SEARCH TEXT in one folder with a known term that occurs in the body.

Mailcow 2025-01 replaced Solr with Flatcurve and disabled FTS during the upgrade pending manual activation. A configuration block alone proves little. Inspect the container environment and active plugins:

```bash
cd /opt/mailcow-dockerized
docker compose exec -T dovecot-mailcow printenv SKIP_FTS FTS_HEAP FTS_PROCS
docker compose exec -T dovecot-mailcow cat /etc/dovecot/mail_plugins_imap
printf '\n'
docker compose exec -T dovecot-mailcow doveconf -n |
  sed -n '/^service indexer-worker {/,/^}/p'
docker compose exec -T dovecot-mailcow df -hT /var/vmail /var/vmail_index
```

On this Dovecot 2.3 installation both `fts` and `fts_flatcurve` appeared. If both paths share a filesystem, count free space once. Allow for delegated indexes and mail growth.

## Enable indexing and choose memory limits
Back up mailcow.conf and plan a short IMAP interruption while recreating Dovecot.

```bash
install -m 600 mailcow.conf "/root/mailcow.conf.before-fts-$(date +%Y%m%d-%H%M%S)"
```

Set `SKIP_FTS=n` and start with `FTS_PROCS=1`. FTS_HEAP limits virtual memory per indexer-worker. A large shared folder ran out of memory at 128 MB. With sufficient RAM, raising the limit to 512 MB let it finish in 8 minutes 9 seconds. On a 5.4 GiB host one 128 MB worker updated ten existing indexes successfully. For hosts below 8 GB, consider 128 or 256 MB depending on load.

```bash
docker compose up -d --no-deps --pull never dovecot-mailcow
```

Recheck plugins and vsz_limit, test IMAP and deliver a test message. To roll back, restore the saved configuration and repeat the Compose command. Mounted volumes persist.

## Populate the index
Start with one slow folder. Record elapsed time, free space and repeat search latency. With FTS active, `doveadm index` fills gaps. A second pass may report `Cache is already up to date`. Verify with a real search.

```bash
time docker compose exec -T dovecot-mailcow \
  doveadm -v index -u 'user@example.com' INBOX

(
  set -o pipefail
  time docker compose exec -T dovecot-mailcow \
    doveadm search -u 'user@example.com' MAILBOX INBOX BODY 'контрольное' |
    wc -l
)
```

Process the rest sequentially and check space between jobs. Delivery or the first search may also update indexes. Available space fell about 17 GiB over the entire run. This measures filesystem activity, not isolated FTS growth.

## Shared folders
Inspect `INDEX=` in the shared namespace. Here the delegate had a separate index path. A successful search as owner did not validate delegated access.

```bash
docker compose exec -T dovecot-mailcow \
  doveadm mailbox list -8 -u 'delegate@example.com' 'Shared/owner@example.com/*'
docker compose exec -T dovecot-mailcow \
  doveadm acl rights -u 'delegate@example.com' 'Shared/owner@example.com/INBOX'
```

With read permission, index the exact path as the delegate and repeat BODY under the same account. Use owner-specific patterns for batch work. `Shared/*` missed accessible folders in this deployment.

```bash
docker compose exec -T dovecot-mailcow \
  doveadm -v index -u 'delegate@example.com' 'Shared/owner@example.com/INBOX'
```

For `indexer failed to index mailbox`, correlate timestamps with Dovecot logs. Out-of-memory errors alongside `vsz_limit=128 MB` point to the worker limit.

```bash
docker compose logs --since=20m --no-color dovecot-mailcow 2>&1 |
  grep -Ei 'indexer|flatcurve|xapian|vsz_limit|out of memory' |
  tail -n 60
```

## Storage and cleanup
Keep indexes on persistent SSD storage. Linux caches pages in RAM. With tmpfs we would have to rebuild after reboot, costing another 6–7 hours.

Normal expunges notify Flatcurve of deletions. Trash cleanup usually needs no full rebuild. Xapian files may shrink later during compaction. Use SAVEDBEFORE for time spent in Trash and select retention separately.

## Scripts
The GitHub toolkit covers diagnosis, planning, sequential indexing and search benchmarks. See its README for examples and limitations.

## References
- [Mailcow January 2025 release](https://mailcow.email/posts/2025/release-2025-01/)
- [Dovecot 2.3 FTS](https://doc.dovecot.org/2.3/configuration_manual/fts/)
- [Mailcow full-text search](https://docs.mailcow.email/manual-guides/Dovecot/u_e-dovecot-fts/)
- [Mailcow FTS configuration](https://docs.mailcow.email/manual-guides/Dovecot/u_e-dovecot-fts/#fts-full-text-search-specific-options-in-mailcowconf)
- [Docker Compose up](https://docs.docker.com/reference/cli/docker/compose/up/)
- [Mailcow FTS reindexing](https://docs.mailcow.email/manual-guides/Dovecot/u_e-dovecot-fts/#reindex-fts-full-text-search-database)
- [shared_mailboxes](https://doc.dovecot.org/2.3/configuration_manual/shared_mailboxes/shared_mailboxes/)
- [docker-entrypoint.sh](https://github.com/mailcow/mailcow-dockerized/blob/master/data/Dockerfiles/dovecot/docker-entrypoint.sh)
- [Linux page cache](https://docs.kernel.org/admin-guide/mm/concepts.html#page-cache)
- [Flatcurve events](https://slusarz.github.io/dovecot-fts-flatcurve/events.html)
- [Mailcow: bulk Trash cleanup with doveadm](/notes/applications/mailcow-trash-cleanup-doveadm/)
- [mailcow fts](https://github.com/greksw/notes.shandrov.ru/tree/main/scripts/mailcow-fts)
