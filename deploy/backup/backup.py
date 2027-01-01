"""One Kir Fit backup. Run only through kir-fit-backup.service."""

import errno
import ftplib
import hashlib
import io
import json
import os
import re
import shutil
import ssl
import stat
import subprocess as sp
import sys
import tarfile
import tempfile
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

PG_BIN = Path("/usr/lib/postgresql/15/bin")
CONNECTION = ["-w", "-h", "/var/run/postgresql", "-p", "5433", "-U", "postgres", "-d", "fit_prod"]
ENV_FILE = Path("/opt/kir-fit/repo/.env")
VOLUMES = Path("/var/lib/docker/volumes")
NAMES = ("repo_uploads", "repo_nutrition_private", "repo_analysis_logs")
APPEND_LOG = "repo_analysis_logs/nutrition-analysis.jsonl"
STATE = Path("/var/lib/kir-fit-backup/last-success.json")
STAMP = "%Y%m%dT%H%M%SZ"
TASK = "kir-fit-daily-backup"

EXPORT = """
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SELECT json_build_array(current_setting('server_version_num')::int / 10000,
    current_setting('cluster_name'), current_setting('port'), current_database(),
    current_user, inet_server_addr() IS NULL, pg_is_in_recovery(), pg_export_snapshot());
"""
# Quote both identifiers and labels on the server. Reuse this query after restore.
CONTROLS = r"""
SET LOCAL search_path = pg_catalog;
SELECT format('SELECT jsonb_object_agg(label, n) FROM (%s) AS counts',
    string_agg(format('SELECT %L AS label, count(*) AS n FROM %I.%I',
                      nspname || '.' || relname, nspname, relname), ' UNION ALL '))
FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
WHERE nspname IN ('public', 'prisma') AND relkind IN ('r', 'p')
\gexec
SELECT count(*) FROM pg_index JOIN pg_class ON indexrelid = pg_class.oid
JOIN pg_namespace ON pg_namespace.oid = relnamespace
WHERE nspname IN ('public', 'prisma') AND NOT indisvalid;
"""

EXCLUSIONS = """
SELECT coalesce(json_agg(nspname ORDER BY nspname), '[]')
FROM pg_namespace
WHERE nspname NOT IN ('public', 'prisma', 'information_schema')
  AND left(nspname, 3) <> 'pg_';
"""


def postgres_process():
    # Never inherit libpq settings, the credentials directory or root's groups.
    return dict(user="postgres", group="postgres", extra_groups=[], cwd="/",
                env={"LC_ALL": "C", "PGCLIENTENCODING": "UTF8", "PGPASSFILE": "/dev/null"},
                stderr=sp.DEVNULL)


def read_controls(output):
    rows, invalid = output.splitlines()
    counts = json.loads(rows)
    if invalid != "0" or not all(any(k.startswith(s) for k in counts)
                                 for s in ("public.", "prisma.")):
        raise ValueError("Invalid Fit schemas or indexes")
    return counts


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def toc(dump, pg):
    with dump.open("rb") as data, tempfile.TemporaryFile(dir=dump.parent) as listing:
        sp.run([PG_BIN / "pg_restore", "--list"], stdin=data, stdout=listing, check=True, **pg)
        listing.seek(0)
        # Dump IDs can change between runs. Keep catalog IDs, object types,
        # namespaces, names and owners, including the TABLE DATA entries.
        return Counter(line.partition(b"; ")[2].rstrip() for line in listing
                       if re.match(rb"^[0-9]+; ", line))


def creates_public(dump, pg):
    with dump.open("rb") as data, tempfile.TemporaryFile(dir=dump.parent) as schema:
        sp.run([PG_BIN / "pg_restore", "--schema-only", "--no-owner", "--no-acl",
                "--file=-"], stdin=data, stdout=schema, check=True, **pg)
        schema.seek(0)
        return any(re.match(rb'^CREATE SCHEMA (?:public|"public");', line) for line in schema)


def portable_dump(dump, session, command, pg):
    reference = toc(dump, pg)
    if not creates_public(dump, pg):
        return

    # PG15 explicitly creates public when selected by -n. Let pg_dump apply
    # its built-in public handling instead, keeping the exporter transaction open.
    session.stdin.write(EXCLUSIONS)
    session.stdin.flush()
    names = json.loads(session.stdout.readline())
    exclusions = ['--exclude-schema="' + name.replace('"', '""') + '"' for name in names]
    with dump.open("wb") as target:
        sp.check_call([*command, "--no-blobs", "--no-publications", "--no-subscriptions",
                       *exclusions], stdin=sp.DEVNULL, stdout=target, **pg)

    def objects(entries):
        # A default-owned public schema can disappear from the TOC altogether.
        return Counter({k: n for k, n in entries.items()
                        if not re.match(rb"^2615 [0-9]+ SCHEMA - public ", k)
                        and not re.match(rb"^0 0 (COMMENT|ACL) - SCHEMA public ", k)})

    if not reference or objects(toc(dump, pg)) != objects(reference):
        raise ValueError("Portable archive contents differ")
    if creates_public(dump, pg):
        raise ValueError("Archive attempts to recreate public")


def database(work):
    dump = work / "database.dump"
    pg = postgres_process()
    with sp.Popen([PG_BIN / "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", *CONNECTION],
                  stdin=sp.PIPE, stdout=sp.PIPE, text=True, encoding="utf-8", **pg) as session:
        session.stdin.write(EXPORT)
        session.stdin.flush()
        *source, snapshot = json.loads(session.stdout.readline())
        if source != [15, "15/main", "5433", "fit_prod", "postgres", True, False]:
            raise ValueError("Unexpected PostgreSQL source")
        # Keep the exporting transaction open until the dump has finished.
        command = [PG_BIN / "pg_dump", *CONNECTION, "--format=custom", "--snapshot", snapshot]
        with dump.open("xb") as target:
            sp.run([*command, "--strict-names", "--schema=public", "--schema=prisma"],
                   stdin=sp.DEVNULL, stdout=target, check=True, **pg)
        portable_dump(dump, session, command, pg)
        output, _ = session.communicate(CONTROLS + "COMMIT;\n")
        if session.returncode:
            raise RuntimeError("Snapshot controls failed")
    controls = work / "controls.json"
    controls.write_text(json.dumps({"sha256": digest(dump), "counts": read_controls(output)}))
    return dump, controls


class SnapshotFile(io.BufferedRandom):
    def __init__(self, path, limit):
        super().__init__(io.FileIO(path, "x+"))
        self.remaining = limit

    def write(self, block):
        if len(block) > self.remaining:
            raise OSError(errno.ENOSPC, "File snapshot exceeds tmpfs budget")
        self.remaining -= len(block)
        return super().write(block)

    def verify_copy(self, fd, size):
        # The last tar member ends at the next block boundary. Recheck the
        # captured prefix even on filesystems with coarse timestamp resolution.
        end = self.tell()
        self.seek(end - size - (-size % tarfile.BLOCKSIZE))
        chunk = 1024 * 1024
        for offset in range(0, size, chunk):
            length = min(size - offset, chunk)
            block = os.pread(fd, length, offset)
            if len(block) != length or block != self.read(length):
                raise RuntimeError("File contents changed during backup")
        self.seek(end)


def add_tree(archive, parent, name, label, directory):
    # Anchor every lookup to an open directory. Never follow links from the
    # mutable checkout or a volume, including during concurrent replacement.
    entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if not (stat.S_ISDIR(entry.st_mode) or stat.S_ISREG(entry.st_mode)):
        raise OSError("Unsafe source type")
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        before = os.fstat(fd)
        if not os.path.samestat(entry, before):
            raise RuntimeError("Source replaced during backup")
        info = tarfile.TarInfo(label)
        info.uid, info.gid = before.st_uid, before.st_gid
        info.mode, info.mtime = stat.S_IMODE(before.st_mode), int(before.st_mtime)
        if stat.S_ISDIR(before.st_mode) and directory is not False:
            info.type = tarfile.DIRTYPE
            archive.addfile(info)
            # New entries after this listing belong to a later run. A listed
            # entry that cannot be opened is still an error.
            for child in sorted(os.listdir(fd)):
                add_tree(archive, fd, child, f"{label}/{child}", None)
        elif stat.S_ISREG(before.st_mode) and directory is not True:
            if directory is False and not before.st_size:
                raise ValueError("Empty configuration")
            info.size = before.st_size
            with os.fdopen(fd, "rb", buffering=0, closefd=False) as data:
                # addfile copies exactly info.size bytes and fails on short reads.
                archive.addfile(info, data)
            copied = os.fstat(fd)
            staged = isinstance(archive.fileobj, SnapshotFile)
            if staged:
                archive.fileobj.verify_copy(fd, info.size)
            after = os.fstat(fd)
            if staged and label == APPEND_LOG and after.st_size > before.st_size:
                if (not before.st_size <= copied.st_size <= after.st_size
                        or after.st_mode != before.st_mode or after.st_uid != before.st_uid
                        or after.st_gid != before.st_gid):
                    raise RuntimeError("Log changed during backup")
            elif any(s.st_size != before.st_size or s.st_ctime_ns != before.st_ctime_ns
                     or s.st_mtime_ns != before.st_mtime_ns for s in (copied, after)):
                raise RuntimeError("Source changed during backup")
        else:
            raise ValueError("Unexpected source type")
        if not os.path.samestat(before, os.stat(name, dir_fd=parent, follow_symlinks=False)):
            raise RuntimeError("Source replaced during backup")
    finally:
        os.close(fd)


def add_source(archive, path, label, directory):
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    parent = os.open("/", flags)
    try:
        for component in path.parent.parts[1:]:
            child = os.open(component, flags, dir_fd=parent)
            os.close(parent)
            parent = child
        add_tree(archive, parent, path.name, label, directory)
    finally:
        os.close(parent)


def stage_files(work, path):
    # Reserve half the remaining private tmpfs for ciphertext and GPG overhead.
    space = os.statvfs(work)
    limit = space.f_bavail * space.f_frsize // 2
    with SnapshotFile(path, limit) as output:
        with tarfile.open(fileobj=output, mode="w") as archive:
            add_source(archive, ENV_FILE, ".env", False)
            for name in NAMES:
                add_source(archive, VOLUMES / name / "_data", name, True)


@contextmanager
def file_snapshot(work):
    for attempt in range(2):
        with tempfile.TemporaryDirectory(dir=work) as tmp:
            path = Path(tmp) / "files.tar"
            try:
                stage_files(work, path)
            except OSError as error:
                if attempt or error.errno not in (errno.EAGAIN, errno.ESTALE):
                    raise
                continue
            # No writable handles or directory entry remain during encryption.
            with path.open("rb") as snapshot:
                path.unlink()
                yield snapshot
                return


def encrypt(work, key, name, sources=None, *, snapshot=None):
    path = work / name
    with sp.Popen(["/usr/bin/gpg", "--no-options", "--batch", "--no-autostart",
                   "--homedir", work, "--recipient-file", key, "--output", path, "--encrypt"],
                  stdin=sp.PIPE, stdout=sp.DEVNULL, stderr=sp.DEVNULL) as gpg:
        if snapshot is not None:
            shutil.copyfileobj(snapshot, gpg.stdin)
        else:
            with tarfile.open(fileobj=gpg.stdin, mode="w|") as archive:
                for source, label, directory in sources:
                    add_source(archive, source, label, directory)
        gpg.stdin.close()
        if gpg.wait() or not path.stat().st_size:
            raise RuntimeError("Encryption failed")
    return path


def archive_names(stamp):
    return f"kir-fit-pg-{stamp}.tar.gpg", f"kir-fit-files-{stamp}.tar.gpg"


def archives(work, key, stamp):
    db_name, files_name = archive_names(stamp)
    dump, controls = database(work)
    db = encrypt(work, key, db_name,
                 [(dump, dump.name, False), (controls, controls.name, False)])
    dump.unlink()
    controls.unlink()
    with file_snapshot(work) as snapshot:
        files = encrypt(work, key, files_name, snapshot=snapshot)
    return db, files


def verify_upload(ftp, path):
    with path.open("rb") as data:
        ftp.storbinary("STOR " + path.name + ".part", data)
        data.seek(0)

        def compare(block):
            if data.read(len(block)) != block:
                raise ValueError("Read-back mismatch")

        ftp.retrbinary("RETR " + path.name + ".part", compare)
        if data.read(1):
            raise ValueError("Truncated read-back")


def rotate(ftp, cutoff):
    for stamp, attrs in ftp.mlsd():
        if attrs.get("type") != "dir" or not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z", stamp):
            continue
        try:
            date = datetime.strptime(stamp, STAMP).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        if date >= cutoff:
            continue
        owned = archive_names(stamp)
        for name, entry in ftp.mlsd(stamp):
            if entry.get("type") == "file" and name in owned:
                ftp.delete(f"{stamp}/{name}")


def pinned_context(pem):
    from cryptography import x509
    from cryptography.hazmat.primitives.serialization import Encoding

    if not isinstance(pem, str) or not re.fullmatch(
            r"-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*", pem):
        raise ValueError("Expected one PEM server certificate")
    cert = x509.load_pem_x509_certificate(pem.encode("ascii"))
    for extension in cert.extensions:
        value = extension.value
        if ((isinstance(value, x509.BasicConstraints) and value.ca) or
                (isinstance(value, x509.KeyUsage) and value.key_cert_sign)):
            raise ValueError("A CA cannot be pinned as a server")

    # Start with an empty trust store. Keep chain and validity checks enabled.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_REQUIRED
    context.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
    der = cert.public_bytes(Encoding.DER)
    context.load_verify_locations(cadata=der)
    stats = context.cert_store_stats()
    if stats["x509"] != 1 or stats["x509_ca"]:
        raise ValueError("Invalid server trust store")
    return context, der


class PinnedFTP(ftplib.FTP_TLS):
    def __init__(self, pem):
        context, self.leaf = pinned_context(pem)
        super().__init__(context=context, timeout=60)

    def check_peer(self, sock):
        if sock.getpeercert(binary_form=True) != self.leaf:
            raise ssl.SSLCertVerificationError("FTPS server certificate mismatch")

    def auth(self):
        reply = super().auth()
        self.check_peer(self.sock)
        return reply

    def ntransfercmd(self, cmd, rest=None):
        if not self._prot_p:
            raise RuntimeError("Protected FTPS data channel required")
        conn, size = super().ntransfercmd(cmd, rest)
        try:
            self.check_peer(conn)
        except Exception:
            conn.close()
            raise
        return conn, size


def transfer(config, pair, taken):
    base = config["tasks"]
    if not re.fullmatch(r"/Storage/Backups/OpenClaw/telegram/-?[0-9]+/[0-9]+/tasks", base):
        raise ValueError("Invalid NAS task root")
    if not all(config[k] for k in ("host", "user", "password")):
        raise ValueError("Incomplete NAS credential")
    folder = f"{base}/{TASK}"
    stamp = taken.strftime(STAMP)
    pair = tuple(pair)
    if tuple(p.name for p in pair) != archive_names(stamp):
        raise ValueError("Incomplete backup pair")
    client = (PinnedFTP(config["pinned_leaf_pem"]) if "pinned_leaf_pem" in config
              else ftplib.FTP_TLS(context=ssl.create_default_context(), timeout=60))
    with client as ftp:
        ftp.connect(config["host"], config.get("port", 21))
        ftp.auth()
        ftp.login(config["user"], config["password"])
        ftp.prot_p()
        ftp.cwd(folder)
        ftp.mkd(stamp)
        ftp.cwd(f"{folder}/{stamp}")
        for path in pair:
            verify_upload(ftp, path)
        for path in pair:
            ftp.rename(path.name + ".part", path.name)
        ftp.cwd(folder)
        rotate(ftp, taken - timedelta(days=30))


def publish(status):
    with tempfile.NamedTemporaryFile(dir=STATE.parent, delete=False) as tmp:
        path = Path(tmp.name)
        try:
            tmp.write(json.dumps(status).encode() + b"\n")
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(path, STATE)
        finally:
            path.unlink(missing_ok=True)


def run():
    os.umask(0o077)
    creds = Path(os.environ["CREDENTIALS_DIRECTORY"])
    config = json.loads((creds / "nas.json").read_bytes())
    if sp.check_output(["/usr/bin/stat", "-f", "-c", "%T", "/tmp"]) != b"tmpfs\n":
        raise RuntimeError("Private tmpfs required")
    taken = datetime.now(timezone.utc).replace(microsecond=0)
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        pair = archives(Path(tmp), creds / "public-key.asc", taken.strftime(STAMP))
        transfer(config, pair, taken)
        status = {"takenAt": taken.isoformat(), "archives": [
            {"name": p.name, "bytes": p.stat().st_size, "sha256": digest(p)} for p in pair]}
    publish(status)


if __name__ == "__main__":
    try:
        run()
    except Exception:
        # Remote replies, filenames and subprocess diagnostics can contain private data.
        sys.exit("Kir Fit backup failed. Last successful status unchanged.")
