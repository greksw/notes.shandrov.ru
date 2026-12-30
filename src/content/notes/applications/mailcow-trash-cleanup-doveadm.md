---
title: "Mailcow: bulk Trash cleanup with doveadm"
description: "Preview messages by mailbox, apply a 14-day retention policy and verify the result without treating a failed search as an empty mailbox."
category: "Mail & Services"
tags: ["mailcow", "dovecot", "doveadm", "email", "bash", "operations"]
published: 2026-09-24
updated: 2026-09-24
status: current
testedOn: ["Mailcow Dockerized", "Dovecot 2.3.21.1", "Docker Compose"]
featured: false
lang: "en"
translationKey: "applications/mailcow-trash-cleanup-doveadm"
---

Dovecot's `doveadm expunge` handles individual deletions. For dozens of Mailcow accounts I wanted a preview and an automatic check after deletion. The resulting Bash script has two modes, `check` and `expunge`.

## 01 / Scope
Process all accounts but only their `Trash` folders. Count matches for `savedbefore 14d` per user, require an explicit deletion request and verify that no matches remain.

```text
all Mailcow users
        |
        v
mailbox Trash
        |
        v
savedbefore 14d
        |
        +--> check: count only
        |
        +--> expunge: delete
                    |
                    v
             verification search
```

## 02 / Why savedbefore instead of before

```text
savedbefore 14d
```

The retention clock starts when a message is saved or copied into Trash. The original message date does not tell us how long it has been there. Dovecot illustrates this with messages saved to Spam over two weeks ago. Mailcow gives this example:

```bash
docker compose exec dovecot-mailcow \
  doveadm expunge -A mailbox 'Junk' savedbefore 7d
```

Use the same query pattern for Trash.

## 03 / Test the search

```bash
cd /opt/mailcow-dockerized

docker compose exec -T dovecot-mailcow \
  doveadm search -A mailbox 'Trash' savedbefore 14d |
head -30
```

With `-A` the result includes the user, mailbox GUID and message UID. Count all matches:

```bash
docker compose exec -T dovecot-mailcow \
  doveadm search -A mailbox 'Trash' savedbefore 14d |
wc -l
```

Group by the first field, the username, as in Mailcow's examples:

```bash
docker compose exec -T dovecot-mailcow \
  doveadm search -A mailbox 'Trash' savedbefore 14d |
awk '{count[$1]++} END {
  for (user in count)
    print count[user], user
}' |
sort -nr
```

## 04 / Why a pipeline can hide a failure

```bash
docker compose exec -T dovecot-mailcow \
  doveadm search -A mailbox 'Trash' savedbefore 14d |
wc -l
```

This is convenient interactively, but `wc` can succeed and return zero after Dovecot fails. Enable strict mode:

```bash
set -Eeuo pipefail
```

Write results to a temporary file and check the search exit status before running `wc` or `awk`.

## 05 / Install the script
Location in the public repository:

```text
scripts/mailcow-trash-cleanup/mailcow-trash-cleanup.sh
```

Installation:

```bash
install -m 700 \
  mailcow-trash-cleanup.sh \
  /root/mailcow-trash-cleanup.sh
```

Settings:

```bash
MAILCOW_DIR="/opt/mailcow-dockerized"
MAILBOX="Trash"
AGE="14d"
MODE="${1:-check}"
```

The key default is:

```bash
MODE="${1:-check}"
```

Without arguments, the script only checks.

## 06 / Preview

```bash
/root/mailcow-trash-cleanup.sh check
```

Or simply:

```bash
/root/mailcow-trash-cleanup.sh
```

The script checks Dovecot, counts all Trash messages, searches for messages saved more than 14 days ago and reports per-user counts and a total. It exits before deletion.

```text
============================================================
 Mailcow Trash cleanup
 Mailbox : Trash
 Age     : 14d
 Mode    : check
============================================================

Total messages in Trash : 8120
Older than 14d          : 5300

CHECK ONLY.
No messages were deleted.
```

Always preview the first bulk operation.

## 07 / Expunge
After reviewing the result:

```bash
/root/mailcow-trash-cleanup.sh expunge
```

The underlying operation is:

```bash
docker compose exec -T dovecot-mailcow \
  doveadm expunge -A mailbox "$MAILBOX" savedbefore "$AGE"
```

Large runs can produce many informational lines like this:

```text
doveadm(user@example.org): Info: expunge: box=Trash, uid=..., msgid=<...>, size=...
```

## 08 / Verify
Even after a successful exit, repeat the search:

```bash
doveadm search -A mailbox "$MAILBOX" savedbefore "$AGE"
```

Expected result:

```text
Expunge completed successfully.

=== Verification ===
Remaining messages older than 14d: 0

OK: all matching Trash messages were expunged.
```

If matches remain, the script lists counts by account and exits with status `3`.

## 09 / Common errors

### doveadm: command not found
Run it in the Mailcow Dovecot container if the host lacks the binary:

```bash
docker compose exec -T dovecot-mailcow doveadm ...
```

### doveadm: unrecognized option: -
Avoid:

```bash
doveadm --version
```

Check the Dovecot version with:

```bash
docker compose exec -T dovecot-mailcow \
  dovecot --version
```

### Invalid mailbox name: Name is empty

```bash
doveadm search -A mailbox "$MAILBOX"
```

This can happen when `MAILBOX` is unset in the interactive shell. Specify the folder explicitly:

```bash
mailbox 'Trash'
```

The script sets it in advance:

```bash
MAILBOX="Trash"
```

## 10 / Change retention
For a 30-day policy:

```bash
AGE="30d"
```

Preview every change:

```bash
/root/mailcow-trash-cleanup.sh check
```

Only then run:

```bash
/root/mailcow-trash-cleanup.sh expunge
```

Do not replace `Trash` with a wildcard such as `%` without reviewing the wider deletion scope.

## 11 / Scheduling
Mailcow documents cron-based cleanup:

```cron
0 4 * * * /root/mailcow-trash-cleanup.sh expunge
```

Run several manual preview, deletion and verification cycles first. For unattended operation add `flock`, a dedicated rotated log, nonzero-exit alerts and a short summary instead of the entire expunge stream.

## 12 / Outcome

```text
search
  |
  +--> count total
  |
  +--> count by user
  |
  v
explicit expunge
  |
  v
verification search
  |
  +--> 0 matches = success
```

The extra checks make each operation auditable. Keep independent backups and an agreed retention policy.

## References
- [Mailcow message expunging guide](https://docs.mailcow.email/manual-guides/Dovecot/u_e-dovecot-expunge/)
- [Mailcow: More Examples with DOVEADM](https://docs.mailcow.email/manual-guides/Dovecot/u_e-dovecot-more/)
- [Dovecot: doveadm-expunge](https://doc.dovecot.org/main/core/man/doveadm-expunge.1.html)
