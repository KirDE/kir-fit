# Kir Fit daily backup

The host timer runs at 03:07 UTC daily with up to five minutes of jitter. A missed run catches up when the persistent timer becomes active. A long backup can span timer ticks. A tick while the service is active does not start a parallel backup or queue another run. Application deployments do not install or update this job. No database, Docker or application service needs a restart.

## Check the host and destination

- Use Linux with systemd credentials and mount namespaces, Python 3.11+, GnuPG with `--recipient-file`, coreutils and PostgreSQL 15 tools under `/usr/lib/postgresql/15/bin`. The service and offline verifier require `cryptography` with Ed25519 support for the system Python (Debian package `python3-cryptography`).
- Confirm the local peer rule for OS user `postgres` and database role `postgres`. The job uses the Unix socket in `/var/run/postgresql`, port 5433 and database `fit_prod`. It checks the server major version, cluster name `15/main`, port, database, user, local connection and primary status. It ignores application connection settings. Both `public` and `prisma` must contain tables and have no invalid indexes.
- On the target running systemd 257.13, the bounding set alone left `CAP_SETUID` ineffective. `AmbientCapabilities=CAP_SETUID` lets the backup process drop to `postgres` before launching PostgreSQL tools. During a manual run, inspect `/proc/<pid>/status` for the service's `psql` or `pg_dump` child. The second value on the `Uid` line must match `id -u postgres`. Require zero for `CapPrm`, `CapEff` and `CapAmb`, and 1 for `NoNewPrivs`.
- Check that `/opt/kir-fit/repo/.env` is a nonempty regular file. It is archived as data and never sourced. Confirm the three mountpoints with the command below. Each must be `/var/lib/docker/volumes/<name>/_data`. The job reads these paths directly without pausing the application.

```sh
docker volume inspect --format '{{.Name}} {{.Mountpoint}}' \
  repo_uploads repo_nutrition_private repo_analysis_logs
```

- The private tmpfs limit is half of RAM. Allow room for the database dump and its ciphertext during database encryption. The database archive must fit locally. After plaintext database cleanup, the job budgets half the remaining space for the files tar and reserves the rest for encryption. If the files tar or its ciphertext runs out of space, the job switches to streaming. Use a host with swap disabled or encrypted. The service discards its mount on exit, including forced termination.
- Provision the dedicated NAS folder `/Storage/Backups/OpenClaw/telegram/<chat-id>/<topic-id>/tasks/kir-fit-daily-backup` using the recorded Fit topic identifiers. Use a dedicated account scoped to this folder. Require explicit FTPS with one of the trust modes below, passive data connections, AUTH TLS, PROT P, MKD, STOR, RETR, rename, MLSD and DELE. The absolute folder must be visible under that exact path. The job creates one UTC timestamp directory per run.

## Verify locally before installation

Run from the repository root in an isolated Linux test environment as an unprivileged user with writable tmpfs at `/dev/shm`. The first command uses archive fixtures, mocked FTP transfers and in-memory TLS handshakes with disposable certificates. The streaming tests force both capacity failures and exercise real subprocess pipes with a stand-in for GPG. The second command needs PostgreSQL 15 server and client binaries, GPG and permission to create local Unix sockets.

```sh
python3 -B -m unittest discover -s tests/backup -v
python3 -I -B tests/backup/restore.py
systemd-analyze verify deploy/backup/kir-fit-backup.service deploy/backup/kir-fit-backup.timer
systemd-analyze calendar '*-*-* 03:07:00 UTC'
```

The drill starts a disposable cluster with TCP disabled and a private socket inside a mode 0700 directory. Local trust is confined to that cluster. It creates synthetic rows and files, generates a one-day disposable key and supplies only its public export to the archiver. A concurrent insert after snapshot export must be absent from the restore. The drill decrypts both archives, compares file bytes, verifies the dump digest, restores into a second empty database in one transaction, checks both schemas and confirms that an unrelated schema was excluded. It stops its cluster and agent and removes the temporary directory. It uses no NAS access, production data or production private key.

## Provision credentials and install

Use a root-only directory outside the checkout for reviewed release files. Copy only `backup.py`, `kir-fit-backup.service` and `kir-fit-backup.timer` from `deploy/backup/` into `/root/kir-fit-backup-release/` as root-owned regular files. Verify their SHA-256 digests against a manifest independently obtained from the reviewed revision. Keep the directory, manifest and parent directories protected from writes by the deployment user. Run the following as root from this protected directory.

```sh
cd /root/kir-fit-backup-release
sha256sum --check --strict SHA256SUMS
install -d -o root -g root -m 0700 /etc/kir-fit-backup /usr/local/lib/kir-fit-backup
```

Stop on any mismatch. Provision these two root-owned files with mode 0600 using the protected credential store. Avoid shell arguments, command history, logs and repository files.

| File under `/etc/kir-fit-backup/` | Contents |
| --- | --- |
| `nas.json` | One JSON object with nonempty string fields `host` (DNS name only), `user`, `password`, `tasks` (absolute Fit topic path ending in `/tasks`, no trailing slash), optional integer `port` (default 21) and optional string `pinned_leaf_pem`. |
| `public-key.asc` | One ASCII-armored public encryption key. Verify its full fingerprint with the recovery operator through an independent channel. Keep the private key offline. |

### Choose the FTPS trust mode

Omit `pinned_leaf_pem` for the system trust store and mandatory hostname verification. A server using a separately verified certificate with a mismatched hostname requires the pinned mode.

For pinned mode, put the entire verified leaf certificate in `pinned_leaf_pem` as one JSON string, including the PEM certificate delimiters and JSON-escaped line breaks (`\n`). Verify its SHA-256 fingerprint independently before provisioning. Supply exactly one end-entity certificate. CA certificates, bundles, private keys, empty strings and null values are rejected. Keep the existing host, port and task path.

The pinned TLS context starts empty and trusts only that leaf with partial-chain validation. It requires a valid certificate and skips hostname matching. The job also compares the exact DER bytes after AUTH TLS before sending login credentials and on every protected data connection before using it. Failure aborts the run without falling back to system trust. Renewal requires independent verification and replacement of the pin even when the server keeps its key. Update the protected credential and confirm a successful manual run after rotation. Never print the JSON credential for troubleshooting.

### Bootstrap the signing identity

The first service run creates a dedicated Ed25519 host identity in `/var/lib/kir-fit-backup/`. The existing unit supplies this root-owned mode 0700 directory. Keep it on persistent storage that supports hard links and directory fsync. The signing key is independent of the GPG recovery key and the FTPS certificate. No additional systemd credential is needed.

| Private state path relative to this directory | Purpose |
| --- | --- |
| `receipt-key.pem` | Host signing private key. Keep it root-only on the host. Never display it, send it to the NAS or copy it to the recovery system. |
| `receipt-key.pub` | Public verification key in PEM format. Export this file through an authenticated channel to the recovery operator. |
| `receipts/signer.sha256` | Local check on the enrolled public key, retained across rotations. |
| `receipts/kir-fit-receipt-<UTC>.json` | Per-run signed receipt stored independently of the NAS and the status file. |
| `last-success.json` | Latest operational status with the existing `takenAt` and `archives` fields. |

The service creates the signing files and receipts atomically with mode 0600. It checks the key pair and local pin on subsequent runs. Missing, unsafe or inconsistent signing state blocks the backup. Investigate interrupted initialization or key loss with the timer disabled. Never delete remaining state to force a new identity. A complete loss of all signing state is indistinguishable locally from first installation. After host loss, deliberately enroll a replacement host as a new signer and retain the old public key and its applicable timestamps for earlier pairs.

### Start the job

Systemd loads these files into its credential directory for each run. The job appends the fixed task folder. Install only the verified copies and check the first run before enabling the timer.

```sh
set -eu
cd /root/kir-fit-backup-release
sha256sum --check --strict SHA256SUMS
install -o root -g root -m 0600 backup.py /usr/local/lib/kir-fit-backup/backup.py
install -o root -g root -m 0644 kir-fit-backup.service kir-fit-backup.timer /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/kir-fit-backup.service /etc/systemd/system/kir-fit-backup.timer
systemctl daemon-reload
receipt=/var/lib/kir-fit-backup/last-success.json
previous=none
if [ -f "$receipt" ]; then
    previous=$(sha256sum "$receipt")
fi
started=$(date -u +%s)
rc=0
systemctl start --wait kir-fit-backup.service || rc=$?
systemctl show kir-fit-backup.service -p Result -p ExecMainStatus
test "$rc" -eq 0
test "$(systemctl show kir-fit-backup.service -p Result --value)" = success
test "$(systemctl show kir-fit-backup.service -p ExecMainStatus --value)" = 0
test -s "$receipt"
test "$(sha256sum "$receipt")" != "$previous"
taken=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["takenAt"])' < "$receipt")
test "$(date -d "$taken" +%s)" -ge "$started"
cat "$receipt"
```

With `Type=exec`, use `--wait` to wait for completion. Require `Result=success`, `ExecMainStatus=0` and fresh status with `takenAt` at or after the manual start. A failed run can leave older status in place. Check the signed receipt and obtain the public key fingerprint on the trusted host.

```sh
state=/var/lib/kir-fit-backup
stamp=$(date -u -d "$taken" +%Y%m%dT%H%M%SZ)
test -s "$state/receipts/kir-fit-receipt-$stamp.json"
sha256sum "$state/receipt-key.pub"
```

Before enabling the timer, independently authenticate the initial fingerprint with the recovery operator and compare it with the SHA-256 of their exported public PEM. Keep the pinned PEM, its fingerprint and an authenticated record of each successful UTC stamp outside both the host and NAS. Record the signer for each stamp. Retain these records for as long as any corresponding backup may be needed. On upgrades compare the export with the existing independent pin. Stop on any unexpected change. A NAS-provided key or a fingerprint stored beside the backup cannot establish trust.

Check that both NAS archives are nonempty, match the status sizes and have a signed sidecar identical to the host receipt. Run the offline check below on the initial pair before enabling the timer.

```sh
systemctl enable --now kir-fit-backup.timer
systemctl list-timers --all kir-fit-backup.timer
```

Check the next natural run in the same way. To suspend future runs, use `systemctl disable --now kir-fit-backup.timer`. To update, repeat the protected verification and installation procedure when the service is idle.

## Verification, retention and recovery

PostgreSQL 15 can emit `CREATE SCHEMA public` when `public` is selected explicitly. The job inspects the schema SQL produced by `pg_restore` for the strictly scoped custom dump. If that statement is present, it records the archive inventory and reuses the same tmpfs file for a second custom dump from the same exported snapshot. It excludes every other user schema by literal name from that snapshot and lets PostgreSQL handle the built-in `public` schema. Allow time for two database reads.

Before encryption the job compares both inventories, including table data. It ignores per-dump entry numbering and the built-in `public` schema's own definition, comment and ACL. Unexpected objects, missing entries or a remaining `CREATE SCHEMA public` fail the run. Only the final archive is hashed for `controls.json`. Restore into a fresh database with its existing `public` schema intact.

### Live file capture

The job normally builds a private tar in tmpfs. Both modes finish listing each directory before copying any of its children. A name created during the scan may appear in that listing. Once the scan ends, later publications in that directory wait for the next capture, even if encryption or FTPS is slow. Each directory has its own listing time. The job opens entries relative to their directory descriptors without following links. Changes to a directory's timestamps alone are harmless. Each file retains its initial owner, group, permissions, modification time and byte count. The job compares the staged bytes against a second read from the same descriptor.

The capture rules follow the application's write patterns. Each file has its own capture time, which can differ from the database snapshot.

- Exercise uploads stream to disk in private request directories under `repo_uploads/.kir-fit-exercise-staging-v1/` (mode 0700, HTTP access denied). After the multipart body completes and validation succeeds, the app renames the finished file on the same filesystem to its usual UUID filename under `/uploads/`. A backup can see the complete image or pick it up on the next run. The app removes the request directory on success or failure. Once the image is public, it keeps the file even if the database acknowledgement is lost, because the insert may have committed.
- Both backup modes exclude only that exact staging directory at the root of `repo_uploads`. A link or other file type occupying the reserved name fails capture. Before rollout, check that the new reserved path is unused. Preserve any pre-existing data there before enabling the exclusion. Keep the directory private, owned by the application user and on the uploads filesystem. The app recreates it when absent. Existing public images, similarly named paths and nested directories remain in scope. Growth or removal of a listed legacy upload still triggers a fresh capture.
- Each `repo_nutrition_private/<UUIDv4>/` job publishes `manifest.json` by renaming a regular `manifest.json.<UUIDv4>.tmp` file. Only that temporary name in that location is skipped. Links and special files are rejected. The open descriptor pins one published version. Its bytes, size, mode, owner, group and modification time must remain stable. A change to inode status time is allowed only when the old inode has lost its link and the published name points to a different regular file. The job checks the captured JSON and the presence of referenced analysis and thumbnail JPEGs.
- Both capture modes hold one top-level nutrition UUID job at a time in an anonymous file on the service's private tmpfs. The directory header and all members enter the files archive together only after verification and a final check of the directory identity. If cleanup removes a listed job before or during capture, the backup confirms absence relative to the open volume directory without following links. It discards that job and continues with its neighbors. Cleanup after the final check can leave a complete captured job in the backup.
- Photo creation writes JPEGs before the first manifest. Cleanup can remove a derivative before updating the manifest. For these races the backup retries the affected job once using the same open directory. A missing required manifest or referenced image in a surviving job still blocks publication if the inconsistency persists. Invalid members, links, directory replacement and unexpected I/O errors fail capture.
- Only `repo_analysis_logs/nutrition-analysis.jsonl` can grow while its original byte prefix is retained. The next run captures later appends. A changed prefix, truncation, in-place manifest rewrite or change to `.env` fails capture. Configuration replacement is always rejected.

On a transient capture error (`EAGAIN` or `ESTALE`), the job discards the partial tar and retries staging once. Once staging succeeds, the job closes the writer, opens the tar read-only and unlinks it. GPG reads only this private snapshot. Closing the reader releases the plaintext, including on encryption failure.

### Streaming when the files archive exceeds tmpfs capacity

If staging reaches its budget or local file encryption reports `ENOSPC`, the job discards the incomplete local files archive and keeps the encrypted database archive. It starts a fresh traversal using the same source checks. The tar flows through GPG to the files `.part` object over the same protected FTPS connection. No complete files tar or files ciphertext is retained locally in this mode.

Streaming records directory names in anonymous files on the service's private tmpfs. It stores the original filesystem bytes with a two-byte length per name and reads one record at a time. Parent listings remain open while the job processes subdirectories. Allow space for the largest combined size of listings along any active path, the encrypted database and the largest individual nutrition job including tar overhead. Each nutrition job still keeps its own member names in memory for manifest checks. A failed scan, short listing read or write, or exhausted tmpfs stops the attempt without publishing a partial pair.

Budget for two reads of the source files, encryption, a full upload and a full download of both archives. Incompressible images can produce ciphertext as large as the input plus archive and encryption overhead. Allow additional time for discarded staging work and retries. The NAS needs space for retained backups, the new pair and any unfinished parts before rotation. Streaming cannot compensate for insufficient NAS space, a database archive that exceeds tmpfs or sustained throughput too low for daily recovery points. Monitor elapsed time and the age of the latest verified pair as volumes grow.

For each file the producer counts and hashes exactly the initial bytes fed to tar. It rereads that extent from the pinned descriptor and checks its SHA-256. A transient capture error permits one fresh traversal and replacement of the unfinished files part after the previous transfer has closed. A source error, failed GPG process or interrupted transfer prevents publication. Incomplete remote parts can remain for inspection.

Uploads, images and logs are processed in chunks regardless of size. The job still parses individual nutrition manifests to validate image references. To bound that JSON buffer, a single manifest above 8 MiB fails validation in either mode. The job never skips the manifest or publishes a truncated archive.

### Progress watchdog and service retries

The `Type=exec` service uses `WatchdogSec=1h` and `NotifyAccess=main`. There is no fixed run duration. Systemd stops an attempt if an hour passes after startup or the last watchdog notification without another notification. The main Python process sends only `WATCHDOG=1`, at most once a minute, as it processes data. Both capture modes report progress within large files, including the second source read. Feeding GPG, sending ciphertext, checking read-back and hashing local archives also advance the watchdog. A stalled job cannot keep itself alive with an idle heartbeat.

Time spent waiting for external tools or a database query without observable progress counts toward the timeout. A single such wait can still expire the watchdog. Individual network operations retain their shorter timeouts.

Systemd waits five minutes before retrying an abnormal termination, timeout or temporary failure (exit 75). The unit permits three starts in four hours, including the original start and any manual starts. Temporary failures include exhausted staging retries, network interruptions, temporary DNS errors and transient FTP replies. Invalid credentials or certificates, unsafe sources and verification failures do not request a retry. Each retry starts with fresh private storage and a new timestamp.

After all three read-backs and final renames, the service creates a private `pair-verified` marker in its systemd runtime directory. The marker survives automatic restarts and prevents a second upload if rotation, cleanup or status publication is interrupted. Such failures still require inspection. Check the NAS pair, signed receipt and last successful status before starting the job manually. Systemd removes the runtime directory when the service stops outside a restart.

### Transfer and recovery

The job uploads each encrypted file with a temporary `.part` suffix. For local archives it compares every downloaded byte including the end of the stream. For a streamed archive it measures ciphertext length and SHA-256 on send, then independently computes both during a full download. Both values must match.

After both checks, the host signs one canonical JSON manifest binding the domain `kir-fit-daily-backup/archive-pair/v1`, UTC stamp, both exact filenames, byte counts and SHA-256 digests. It verifies the signature and uploads `kir-fit-receipt-<UTC>.json.part` to the same NAS directory. It compares the full download byte for byte, durably stores the identical signed receipt locally without overwriting an existing stamp and checks that copy. Only then does it rename the sidecar followed by both archives. Failed renames can leave a receipt or incomplete set. A receipt alone does not establish that the run completed.

Signing, receipt or publication failures prevent rotation. After verified publication, rotation applies only to regular files strictly older than 30 days by UTC stamp. On the NAS it matches the two exact Fit archive names and the receipt inside their matching timestamp directory. Locally it matches only per-stamp receipts in `receipts/`. Other files, partial uploads, directories and signing state remain untouched. Investigate incomplete sets separately.

The root-only status is replaced atomically after successful rotation and local cleanup. It contains the UTC start time, encrypted filenames, sizes and SHA-256 digests. A failure leaves the previous success intact. Monitor the service result and status age together. Inspect `journalctl -u kir-fit-backup.service` for failures. The job suppresses private diagnostics. Check space, source availability, credential provisioning, certificate validity and NAS permissions before retrying the service.

### Authenticate both archives offline before decryption

Select an explicit UTC stamp from the independent success record. Never infer the latest run from a NAS listing. An older valid signature alone cannot establish freshness. On an isolated recovery system use an independently reviewed copy of `backup.py`, the public PEM pinned for that stamp and private staging protected against concurrent writes. Obtain both ciphertexts and the matching signed sidecar from the same NAS directory. If the original host receipt is available, compare it byte for byte with the sidecar and stop on any difference. After host loss, the NAS sidecar can be verified using the independent pin and trusted stamp.

The example assumes the selected stamp has been confirmed independently. Replace it with that exact value. The directory must contain the two unchanged ciphertext filenames.

```sh
set -eu
stamp=20270310T030700Z
pair=/recovery/private/"$stamp"
python3 -I -B /recovery/reviewed/backup.py verify \
  --stamp "$stamp" \
  --public-key /recovery/trust/receipt-key.pub \
  --receipt "$pair/kir-fit-receipt-$stamp.json" \
  --directory "$pair"
```

The verifier runs offline without service credentials or a GPG key. It checks the signature, domain, trusted stamp and exact pair, then verifies both ciphertext sizes and SHA-256 digests. Require exit status zero before making the offline GPG recovery key available. Stop if the trusted stamp, pinned key, signed receipt or either archive is absent or mismatched. Unsigned historical pairs cannot pass this procedure. Never automatically fall back to an older pair. Select another recovery point only through an independent decision and repeat verification.

Keep the verified inputs isolated and unchanged through decryption. Inspect both tar member lists before extraction. Reject unexpected paths or links. Never overwrite live paths during verification.

- `kir-fit-pg-<UTC>.tar.gpg` contains `database.dump` and `controls.json`. Check the dump SHA-256 against `sha256`. Use PostgreSQL 15 `pg_restore --exit-on-error --single-transaction --no-owner --no-acl` against a new empty isolated database owned by the intended Fit role. Compare every table count with `counts` and check for invalid indexes using the `CONTROLS` query in the verified script inside a transaction. The dump covers the two schemas and excludes cluster roles and server configuration.
- `kir-fit-files-<UTC>.tar.gpg` contains `.env` and the three directories named after the Docker volumes. Check contents, ownership and permissions before restoring to separately provisioned replacement volumes. Treat the configuration as sensitive. The database controls share the dump's snapshot. Files are read live afterward, so check database references against the restored uploads.

Remove temporary recovery material after verification. Keep backup copies only on the NAS.
