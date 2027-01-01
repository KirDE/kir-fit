"""One Kir Fit backup under systemd, or offline verification of a signed pair."""

import argparse
import errno
import ftplib
import hashlib
import io
import json
import os
import re
import shutil
import socket
import ssl
import stat
import subprocess as sp
import sys
import tarfile
import tempfile
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

PG_BIN = Path("/usr/lib/postgresql/15/bin")
CONNECTION = ["-w", "-h", "/var/run/postgresql", "-p", "5433", "-U", "postgres", "-d", "fit_prod"]
ENV_FILE = Path("/opt/kir-fit/repo/.env")
VOLUMES = Path("/var/lib/docker/volumes")
NAMES = ("repo_uploads", "repo_nutrition_private", "repo_analysis_logs")
APPEND_LOG = "repo_analysis_logs/nutrition-analysis.jsonl"
UUID4 = r"(?i:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})"
PHOTO_JOB = rf"repo_nutrition_private/{UUID4}"
MANIFEST = re.compile(rf"{PHOTO_JOB}/manifest\.json")
MANIFEST_TMP = re.compile(rf"{PHOTO_JOB}/manifest\.json\.{UUID4}\.tmp")
MANIFEST_PARSE_BYTES = 8 * 1024 * 1024
PHOTO = re.compile(rf"{PHOTO_JOB}/{UUID4}\.(analysis|thumbnail)\.jpg")
UPLOAD = re.compile(rf"repo_uploads/{UUID4}(?:\.[^./]*)?")
EXERCISE_STAGING = "repo_uploads/.kir-fit-exercise-staging-v1"
STATE = Path("/var/lib/kir-fit-backup/last-success.json")
STAMP = "%Y%m%dT%H%M%SZ"
TASK = "kir-fit-daily-backup"
RECEIPT_DOMAIN = TASK + "/archive-pair/v1"
STAMP_PATTERN = r"[0-9]{8}T[0-9]{6}Z"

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


class Watchdog:
    """Share one rate limit between the tar producer and the FTPS consumer."""

    def __init__(self):
        self.address = None
        self.lock = threading.Lock()
        self.next_ping = 0

    def enable(self, env):
        address = env.get("NOTIFY_SOCKET")
        if not address or env.get("WATCHDOG_PID", str(os.getpid())) != str(os.getpid()):
            return
        timeout = int(env.get("WATCHDOG_USEC", "0"))
        if timeout > 0:
            self.interval = min(60, timeout / 2_000_000)
            self.address = "\0" + address[1:] if address.startswith("@") else address

    def progress(self):
        if not self.address or time.monotonic() < self.next_ping:
            return
        with self.lock:
            now = time.monotonic()
            if now < self.next_ping:
                return
            with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
                notify.settimeout(1)
                notify.sendto(b"WATCHDOG=1", self.address)
            self.next_ping = now + self.interval


watchdog = Watchdog()


class ProgressReader:
    """Observe bounded reads by tar, copyfileobj and FTP.storbinary."""

    def __init__(self, source):
        self.source = source

    @property
    def name(self):
        return self.source.name

    def read(self, size=-1):
        block = self.source.read(size)
        if block:
            watchdog.progress()
        return block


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
    result = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            result.update(block)
            watchdog.progress()
    return result.hexdigest()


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


class FileTar(tarfile.TarFile):
    def addfile(self, tarinfo, fileobj=None):
        super().addfile(tarinfo, fileobj)
        watchdog.progress()  # Includes directories and empty files.
        # A write-only tar never needs the accumulated index of prior members.
        self.members.clear()


class HashedReader(ProgressReader):
    def __init__(self, source):
        super().__init__(source)
        self.hash = hashlib.sha256()
        self.size = 0

    def read(self, size):
        block = super().read(size)
        self.hash.update(block)
        self.size += len(block)
        return block


def verify_prefix(fd, size, *, manifest, snapshot=None, captured=None):
    # Re-read only the original extent, even if the analysis log keeps growing.
    if manifest and size > MANIFEST_PARSE_BYTES:
        raise ValueError("Nutrition manifest exceeds safe JSON parsing budget")
    second = hashlib.sha256() if captured is not None else None
    contents = bytearray() if manifest else None
    chunk = 1024 * 1024
    for offset in range(0, size, chunk):
        length = min(size - offset, chunk)
        block = os.pread(fd, length, offset)
        if len(block) != length:
            raise RuntimeError("File truncated during backup")
        if captured is not None:
            second.update(block)
        elif block != snapshot.read(length):
            raise RuntimeError("File contents changed during backup")
        watchdog.progress()
        if manifest:
            contents.extend(block)
    if captured is not None and (captured.size != size or captured.hash.digest() != second.digest()):
        raise RuntimeError("File contents changed during backup")
    if manifest:
        return json.loads(contents)


class SnapshotFile(io.BufferedRandom):
    def __init__(self, path, limit):
        super().__init__(io.FileIO(path, "x+") if path is not None else
                         tempfile.TemporaryFile(dir="/tmp", buffering=0))
        self.remaining = limit

    def write(self, block):
        if len(block) > self.remaining:
            raise OSError(errno.ENOSPC, "File snapshot exceeds tmpfs budget")
        self.remaining -= len(block)
        return super().write(block)

    def verify_copy(self, fd, size, *, manifest=False):
        # The last tar member ends at the next block boundary. Recheck the
        # captured prefix even on filesystems with coarse timestamp resolution.
        end = self.tell()
        self.seek(end - size - (-size % tarfile.BLOCKSIZE))
        try:
            return verify_prefix(fd, size, manifest=manifest, snapshot=self)
        finally:
            self.seek(end)


class JobChanged(BlockingIOError):
    """A publication or cleanup race that can be retried on the pinned job."""

    def __init__(self, message):
        super().__init__(errno.EAGAIN, message)


def check_manifest_inode(parent, fd, before, copied):
    # writeJsonAtomic can unlink the open inode by renaming a new regular
    # file over it. Only the link count and ctime may change on that inode.
    final = os.fstat(fd)
    for _ in range(3):
        current = os.stat("manifest.json", dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISREG(current.st_mode) or current.st_nlink > 1:
            raise ValueError("Unsafe manifest replacement")
        # A concurrent rename can unlink even the inode just found by stat.
        if current.st_nlink == 1:
            break
    else:
        raise JobChanged("Manifest rotating during lookup")
    replaced = not os.path.samestat(before, current)
    if replaced:
        final = os.fstat(fd)  # The rename can occur between fstat and stat.
    for sample in (copied, final):
        if (sample.st_size != before.st_size or sample.st_mode != before.st_mode
                or sample.st_uid != before.st_uid or sample.st_gid != before.st_gid
                or sample.st_mtime_ns != before.st_mtime_ns):
            raise RuntimeError("Manifest changed in place")
        if sample.st_ctime_ns != before.st_ctime_ns and not (replaced and sample.st_nlink == 0):
            raise RuntimeError("Unexpected manifest change")
    if final.st_nlink != (0 if replaced else 1):
        raise RuntimeError("Unexpected manifest link count")


def check_manifest_images(manifest, job, children):
    if not isinstance(manifest, dict) or manifest.get("analysisId", job) != job:
        raise ValueError("Invalid nutrition manifest")
    for kind in ("analysis", "thumbnail"):
        image = manifest.get(kind + "File")
        if image is None:
            continue
        if not isinstance(image, str) or not re.fullmatch(rf"{UUID4}\.{kind}\.jpg", image):
            raise ValueError("Invalid nutrition image name")
        # Check the captured listing. Cleanup can already have removed a
        # successfully captured derivative from the live directory.
        if image not in children:
            raise JobChanged("Missing nutrition image")


def job_present(parent, name, expected):
    try:
        current = os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        return False
    if not stat.S_ISDIR(current.st_mode):
        raise ValueError("Unsafe nutrition job")
    if expected is not None and not os.path.samestat(expected, current):
        raise RuntimeError("Nutrition job replaced during backup")
    return True


def add_job(archive, parent, name, fd, before, info):
    # Keep the directory pinned across a local retry. Even a streaming tar
    # must be able to discard the entire job, including its directory header.
    for attempt in range(2):
        output = archive.fileobj
        with (SnapshotFile(None, output.remaining) if isinstance(output, SnapshotFile)
              else tempfile.TemporaryFile(dir="/tmp")) as scratch:
            with FileTar.open(fileobj=scratch, mode="w") as staged:
                staged.addfile(info)
                try:
                    children = sorted(os.listdir(fd))
                    if "manifest.json" not in children:
                        raise JobChanged("Nutrition job not yet published")
                    for child in children:
                        value = add_child(staged, fd, child, f"{info.name}/{child}")
                        if child == "manifest.json":
                            check_manifest_images(value, name, children)
                except (JobChanged, FileNotFoundError) as error:
                    if not job_present(parent, name, before):
                        return
                    if attempt or not isinstance(error, JobChanged):
                        raise
                    continue
                # Save the end of the actual records before tar adds its trailer.
                length = staged.offset
            if not job_present(parent, name, before):
                return
            scratch.seek(0)
            tarfile.copyfileobj(ProgressReader(scratch), output, length)
            archive.offset += length
            return


def add_child(archive, parent, name, label):
    if label == EXERCISE_STAGING:
        # Multer's unpublished files live only here. Never walk this directory
        # or silently hide a link or an existing file occupying the same name.
        entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISDIR(entry.st_mode):
            raise ValueError("Unsafe exercise upload staging directory")
        return
    if MANIFEST_TMP.fullmatch(label):
        try:
            temporary = os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            return  # Already renamed by writeJsonAtomic.
        if not stat.S_ISREG(temporary.st_mode) or temporary.st_nlink > 1:
            raise ValueError("Unsafe temporary manifest")
        return
    try:
        return add_tree(archive, parent, name, label, None)
    except FileNotFoundError as error:
        if MANIFEST.fullmatch(label) or PHOTO.fullmatch(label):
            raise JobChanged("Nutrition cleanup during capture") from error
        if UPLOAD.fullmatch(label):
            raise BlockingIOError(errno.EAGAIN, "Application cleanup during capture") from error
        raise


def add_stream_children(archive, fd, label):
    # Finish the live scan before any child can block on GPG or FTPS.
    # The service mounts a private tmpfs at /tmp. Keep one listing per
    # active directory, with no Python collection proportional to its width.
    with tempfile.TemporaryFile(dir="/tmp") as listing:
        count = 0
        with os.scandir(fd) as entries:
            for entry in entries:
                raw = os.fsencode(entry.name)
                record = len(raw).to_bytes(2, "big") + raw
                if listing.write(record) != len(record):
                    raise OSError(errno.EIO, "Short directory listing write")
                count += 1
                watchdog.progress()

        listing.flush()
        listing.seek(0)
        # Count records independently so even EOF on a record boundary fails.
        for _ in range(count):
            header = listing.read(2)
            if len(header) != 2:
                raise OSError(errno.EIO, "Truncated directory listing")
            size = int.from_bytes(header, "big")
            raw = listing.read(size)
            if (len(raw) != size or raw in (b"", b".", b"..")
                    or b"/" in raw or b"\0" in raw):
                raise OSError(errno.EIO, "Invalid directory listing entry")
            name = os.fsdecode(raw)
            add_child(archive, fd, name, f"{label}/{name}")
        if listing.read(1):
            raise OSError(errno.EIO, "Unexpected directory listing data")


def add_tree(archive, parent, name, label, directory):
    # Anchor every lookup to an open directory. Never follow links from the
    # mutable checkout or a volume, including during concurrent replacement.
    live = isinstance(archive, FileTar)
    streaming = live and not isinstance(archive.fileobj, SnapshotFile)
    manifest = live and MANIFEST.fullmatch(label) is not None
    photo_job = re.fullmatch(PHOTO_JOB, label)
    try:
        entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if photo_job and not stat.S_ISDIR(entry.st_mode):
            raise ValueError("Unsafe nutrition job")
        if PHOTO.fullmatch(label) and (not stat.S_ISREG(entry.st_mode) or not entry.st_size):
            raise ValueError("Invalid nutrition image")
        if manifest and (not stat.S_ISREG(entry.st_mode) or entry.st_nlink > 1):
            raise ValueError("Unsafe manifest")
        if not (stat.S_ISDIR(entry.st_mode) or stat.S_ISREG(entry.st_mode)):
            raise OSError("Unsafe source type")
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    except FileNotFoundError:
        if photo_job and not job_present(parent, name, None):
            return
        raise
    try:
        before = os.fstat(fd)
        if manifest:
            # Rotation between lstat and open pins the newer version instead.
            if not stat.S_ISREG(before.st_mode) or before.st_nlink not in (0, 1):
                raise ValueError("Unsafe open manifest")
        elif not os.path.samestat(entry, before):
            raise RuntimeError("Source replaced during backup")
        info = tarfile.TarInfo(label)
        info.uid, info.gid = before.st_uid, before.st_gid
        info.mode, info.mtime = stat.S_IMODE(before.st_mode), int(before.st_mtime)
        if stat.S_ISDIR(before.st_mode) and directory is not False:
            info.type = tarfile.DIRTYPE
            if photo_job:
                return add_job(archive, parent, name, fd, before, info)
            archive.addfile(info)
            if streaming:
                add_stream_children(archive, fd, label)
            else:
                for child in sorted(os.listdir(fd)):
                    add_child(archive, fd, child, f"{label}/{child}")
        elif stat.S_ISREG(before.st_mode) and directory is not True:
            if directory is False and not before.st_size:
                raise ValueError("Empty configuration")
            info.size = before.st_size
            with os.fdopen(fd, "rb", buffering=0, closefd=False) as data:
                # addfile copies exactly info.size bytes and fails on short reads.
                reader = HashedReader(data) if streaming else ProgressReader(data)
                archive.addfile(info, reader)
            copied = os.fstat(fd)
            if streaming:
                contents = verify_prefix(fd, info.size, manifest=manifest, captured=reader)
            elif live:
                contents = archive.fileobj.verify_copy(fd, info.size, manifest=manifest)
            if manifest:
                check_manifest_inode(parent, fd, before, copied)
                return contents
            after = os.fstat(fd)
            if live and label == APPEND_LOG and after.st_size > before.st_size:
                if (not before.st_size <= copied.st_size <= after.st_size
                        or after.st_mode != before.st_mode or after.st_uid != before.st_uid
                        or after.st_gid != before.st_gid):
                    raise RuntimeError("Log changed during backup")
            elif live and UPLOAD.fullmatch(label) and after.st_size > before.st_size:
                raise BlockingIOError(errno.EAGAIN, "Upload still being written")
            elif any(s.st_size != before.st_size or s.st_ctime_ns != before.st_ctime_ns
                     or s.st_mtime_ns != before.st_mtime_ns for s in (copied, after)):
                if after.st_nlink == 0 and re.match(rf"{PHOTO_JOB}/", label):
                    # A different inode at the same name is a replacement, not cleanup.
                    os.stat(name, dir_fd=parent, follow_symlinks=False)
                if after.st_nlink == 0 and UPLOAD.fullmatch(label):
                    raise BlockingIOError(errno.EAGAIN, "Image removed during capture")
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


def write_files(archive):
    add_source(archive, ENV_FILE, ".env", False)
    for name in NAMES:
        add_source(archive, VOLUMES / name / "_data", name, True)


def stage_files(work, path):
    # Reserve half the remaining private tmpfs for ciphertext and GPG overhead.
    space = os.statvfs(work)
    limit = space.f_bavail * space.f_frsize // 2
    with SnapshotFile(path, limit) as output:
        with FileTar.open(fileobj=output, mode="w") as archive:
            write_files(archive)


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


def gpg_command(work, key, output):
    return ["/usr/bin/gpg", "--no-options", "--batch", "--no-autostart",
            "--homedir", work, "--recipient-file", key, "--output", output, "--encrypt"]


def out_of_space(errors):
    # GPG owns the output descriptor. Drain its private C-locale diagnostics
    # concurrently, keeping only the capacity indication, never the text.
    full = False
    for line in errors:
        if b"No space left on device" in line:
            full = True
    return full


def encrypt(work, key, name, sources=None, *, snapshot=None):
    path = work / name
    with sp.Popen(gpg_command(work, key, path), stdin=sp.PIPE, stdout=sp.DEVNULL,
                  stderr=sp.PIPE if snapshot is not None else sp.DEVNULL,
                  env={**os.environ, "LC_ALL": "C"}) as gpg:
        if snapshot is None:
            with tarfile.open(fileobj=gpg.stdin, mode="w|") as archive:
                for source, label, directory in sources:
                    add_source(archive, source, label, directory)
            gpg.stdin.close()
        else:
            with ThreadPoolExecutor(max_workers=1) as pool:
                full = pool.submit(out_of_space, gpg.stderr)
                try:
                    with gpg.stdin:
                        shutil.copyfileobj(ProgressReader(snapshot), gpg.stdin)
                except BrokenPipeError:
                    if full.result():
                        raise OSError(errno.ENOSPC, "File ciphertext exceeds tmpfs")
                    raise
                if full.result():
                    raise OSError(errno.ENOSPC, "File ciphertext exceeds tmpfs")
        if gpg.wait() or not path.stat().st_size:
            raise RuntimeError("Encryption failed")
    return path


def archive_names(stamp):
    return f"kir-fit-pg-{stamp}.tar.gpg", f"kir-fit-files-{stamp}.tar.gpg"


@dataclass(frozen=True)
class StreamFiles:
    work: Path
    key: Path
    name: str


def archives(work, key, stamp):
    db_name, files_name = archive_names(stamp)
    dump, controls = database(work)
    db = encrypt(work, key, db_name,
                 [(dump, dump.name, False), (controls, controls.name, False)])
    dump.unlink()
    controls.unlink()
    try:
        with file_snapshot(work) as snapshot:
            files = encrypt(work, key, files_name, snapshot=snapshot)
    except OSError as error:
        if error.errno != errno.ENOSPC:
            raise
        (work / files_name).unlink(missing_ok=True)
        files = StreamFiles(work, key, files_name)
    return db, files


def feed_gpg(pipe):
    with pipe, FileTar.open(fileobj=pipe, mode="w|") as archive:
        write_files(archive)


def stream_upload(ftp, files):
    part = files.name + ".part"
    for attempt in range(2):
        sent = hashlib.sha256()
        size = 0

        def measure(block):
            nonlocal size
            sent.update(block)
            size += len(block)
            if block:
                watchdog.progress()

        with sp.Popen(gpg_command(files.work, files.key, "-"), stdin=sp.PIPE,
                      stdout=sp.PIPE, stderr=sp.DEVNULL) as gpg:
            with ThreadPoolExecutor(max_workers=1) as pool:
                producer = pool.submit(feed_gpg, gpg.stdin)
                try:
                    ftp.storbinary("STOR " + part, gpg.stdout, callback=measure)
                    if gpg.stdout.read(1):
                        raise RuntimeError("Incomplete ciphertext upload")
                except BaseException:
                    # Release the producer if the consumer stops draining stdout.
                    gpg.kill()
                    raise
                result = gpg.wait()
                try:
                    producer.result()
                except OSError as error:
                    if attempt or error.errno not in (errno.EAGAIN, errno.ESTALE):
                        raise
                    continue  # STOR completed. Replace only this unfinished part.
                if result or not size:
                    raise RuntimeError("Streaming encryption failed")
                break

    received = hashlib.sha256()
    count = 0

    def compare(block):
        nonlocal count
        if count + len(block) > size:
            raise ValueError("Streamed ciphertext read-back mismatch")
        received.update(block)
        count += len(block)
        if block:
            watchdog.progress()

    ftp.retrbinary("RETR " + part, compare)
    if count != size or received.digest() != sent.digest():
        raise ValueError("Streamed ciphertext read-back mismatch")
    return {"name": files.name, "bytes": size, "sha256": sent.hexdigest()}


def upload_checked(ftp, name, data):
    ftp.storbinary("STOR " + name + ".part", ProgressReader(data))
    data.seek(0)
    verified = HashedReader(data)

    def compare(block):
        if verified.read(len(block)) != block:
            raise ValueError("Read-back mismatch")

    ftp.retrbinary("RETR " + name + ".part", compare)
    if data.read(1):
        raise ValueError("Truncated read-back")
    return {"name": name, "bytes": verified.size, "sha256": verified.hash.hexdigest()}


def verify_upload(ftp, path):
    if isinstance(path, StreamFiles):
        return stream_upload(ftp, path)
    with path.open("rb") as data:
        return upload_checked(ftp, path.name, data)


def receipt_name(stamp):
    return f"kir-fit-receipt-{stamp}.json"


def stamp_date(stamp):
    if not re.fullmatch(STAMP_PATTERN, stamp):
        raise ValueError("Invalid Fit timestamp")
    return datetime.strptime(stamp, STAMP).replace(tzinfo=timezone.utc)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("ascii")


def manifest(stamp, archives):
    stamp_date(stamp)
    if not isinstance(archives, list) or len(archives) != 2:
        raise ValueError("Expected one Fit archive pair")
    for item, name in zip(archives, archive_names(stamp), strict=True):
        if (not isinstance(item, dict) or set(item) != {"name", "bytes", "sha256"}
                or item["name"] != name or type(item["bytes"]) is not int or item["bytes"] <= 0
                or not re.fullmatch("[0-9a-f]{64}", item["sha256"])):
            raise ValueError("Invalid Fit archive record")
    return {"domain": RECEIPT_DOMAIN, "stamp": stamp, "archives": archives}


def check_receipt(data, stamp, public):
    envelope = json.loads(data)
    body = manifest(stamp, envelope["manifest"]["archives"])
    signature = envelope["signature"]
    if (not re.fullmatch("[0-9a-f]{128}", signature)
            or data != canonical({"manifest": body, "signature": signature}) + b"\n"):
        raise ValueError("Unexpected signed receipt")
    public.verify(bytes.fromhex(signature), canonical(body))
    return body["archives"]


def signed_receipt(signer, stamp, archives):
    body = manifest(stamp, archives)
    signature = signer.sign(canonical(body))
    return canonical({"manifest": body, "signature": signature.hex()}) + b"\n"


def sync_directory(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_state(target, data, *, replace=False):
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        path = Path(tmp.name)
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            if replace:
                os.replace(path, target)
            else:
                # Never overwrite a signing identity or a prior timestamp.
                os.link(path, target)
        finally:
            path.unlink(missing_ok=True)
    sync_directory(target.parent)


def private_directory(path):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid()
            or stat.S_IMODE(info.st_mode) != 0o700):
        raise PermissionError("Unsafe backup state directory")


def open_regular(path, *, dir_fd=None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dir_fd)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise ValueError("Expected a regular file")
    return os.fdopen(fd, "rb")


def read_small(path, *, private=False):
    with open_regular(path) as source:
        info = os.fstat(source.fileno())
        if private and (info.st_uid != os.geteuid() or info.st_nlink != 1
                        or stat.S_IMODE(info.st_mode) != 0o600):
            raise PermissionError("Unsafe backup state file")
        data = source.read(4097)
        if len(data) > 4096 or len(data) != info.st_size:
            raise ValueError("Invalid key or receipt length")
        return data


def public_pem(key):
    return key.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)


def signing_key():
    root = STATE.parent
    private_directory(root)
    receipts = root / "receipts"
    secret = root / "receipt-key.pem"
    export = root / "receipt-key.pub"
    pin = receipts / "signer.sha256"
    # The directory also records onboarding, even if both key files disappear.
    # A partial initialization requires operator intervention.
    if not any(os.path.lexists(p) for p in (receipts, secret, export)):
        receipts.mkdir(mode=0o700)
        sync_directory(root)
        key = Ed25519PrivateKey.generate()
        public = public_pem(key.public_key())
        write_state(secret, key.private_bytes(serialization.Encoding.PEM,
                                            serialization.PrivateFormat.PKCS8,
                                            serialization.NoEncryption()))
        write_state(export, public)
        write_state(pin, hashlib.sha256(public).hexdigest().encode("ascii"))
    private_directory(receipts)
    key = serialization.load_pem_private_key(read_small(secret, private=True), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise ValueError("Invalid signing identity")
    public = public_pem(key.public_key())
    if (read_small(export, private=True) != public
            or read_small(pin, private=True) != hashlib.sha256(public).hexdigest().encode("ascii")):
        raise ValueError("Changed signing identity")
    return key


def verify_pair(stamp, public_key, receipt, directory):
    stamp_date(stamp)
    pem = read_small(public_key)
    public = serialization.load_pem_public_key(pem)
    if not isinstance(public, Ed25519PublicKey) or public_pem(public) != pem:
        raise ValueError("Expected a pinned Ed25519 public key")
    archives = check_receipt(read_small(receipt), stamp, public)
    parent = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        for item in archives:
            with open_regular(item["name"], dir_fd=parent) as data:
                before = os.fstat(data.fileno())
                if (before.st_size != item["bytes"]
                        or hashlib.file_digest(data, "sha256").hexdigest() != item["sha256"]
                        or os.fstat(data.fileno()).st_ctime_ns != before.st_ctime_ns):
                    raise ValueError("Archive verification failed")
    finally:
        os.close(parent)


def rotate_receipts(cutoff):
    directory = STATE.parent / "receipts"
    private_directory(directory)
    with os.scandir(directory) as entries:
        for entry in entries:
            match = re.fullmatch(rf"kir-fit-receipt-({STAMP_PATTERN})\.json", entry.name)
            if not match:
                continue
            info = entry.stat(follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
                continue
            try:
                date = stamp_date(match[1])
            except ValueError:
                continue
            if date < cutoff:
                os.unlink(entry.path)
    sync_directory(directory)


def rotate(ftp, cutoff, *, signed=False):
    for stamp, attrs in ftp.mlsd():
        if attrs.get("type") != "dir":
            continue
        try:
            date = stamp_date(stamp)
        except ValueError:
            continue
        if date >= cutoff:
            continue
        owned = archive_names(stamp)
        if signed:
            owned += (receipt_name(stamp),)
        for name, entry in ftp.mlsd(stamp):
            if entry.get("type") == "file" and name in owned:
                ftp.delete(f"{stamp}/{name}")
    if signed:
        rotate_receipts(cutoff)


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


def transfer(config, pair, taken, on_verified=None, *, signer=None):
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
        receipts = [verify_upload(ftp, path) for path in pair]
        if signer is not None:
            sidecar = receipt_name(stamp)
            data = signed_receipt(signer, stamp, receipts)
            if check_receipt(data, stamp, signer.public_key()) != receipts:
                raise ValueError("Signed records differ from verified uploads")
            upload_checked(ftp, sidecar, io.BytesIO(data))
            local = STATE.parent / "receipts" / sidecar
            private_directory(local.parent)
            write_state(local, data)
            if read_small(local, private=True) != data:
                raise ValueError("Local receipt mismatch")
            # Keep the second archive rename as the verified-pair boundary.
            ftp.rename(sidecar + ".part", sidecar)
        for path in pair:
            ftp.rename(path.name + ".part", path.name)
        if on_verified is not None:
            on_verified()
        ftp.cwd(folder)
        cutoff = taken - timedelta(days=30)
        rotate(ftp, cutoff, signed=signer is not None)
    return receipts


def publish(status):
    write_state(STATE, json.dumps(status).encode() + b"\n", replace=True)


def run(on_verified=None):
    os.umask(0o077)
    creds = Path(os.environ["CREDENTIALS_DIRECTORY"])
    config = json.loads((creds / "nas.json").read_bytes())
    if sp.check_output(["/usr/bin/stat", "-f", "-c", "%T", "/tmp"]) != b"tmpfs\n":
        raise RuntimeError("Private tmpfs required")
    signer = signing_key()
    taken = datetime.now(timezone.utc).replace(microsecond=0)
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        pair = archives(Path(tmp), creds / "public-key.asc", taken.strftime(STAMP))
        receipts = transfer(config, pair, taken, on_verified, signer=signer)
        status = {"takenAt": taken.isoformat(), "archives": receipts}
    publish(status)


def transient(error):
    if isinstance(error, socket.gaierror):
        return error.errno == socket.EAI_AGAIN
    return (isinstance(error, (ftplib.error_temp, ConnectionError, TimeoutError, EOFError))
            or isinstance(error, OSError) and error.errno in (
                errno.EAGAIN, errno.ESTALE, errno.EINTR, errno.ENETDOWN,
                errno.ENETUNREACH, errno.EHOSTUNREACH))


def main():
    verified = False

    def mark_verified():
        nonlocal verified
        verified = True
        marker.touch(mode=0o600, exist_ok=False)

    try:
        # systemd preserves this private directory across automatic restarts
        # only. A timeout after both renames must not replay a verified pair.
        marker = Path(os.environ["RUNTIME_DIRECTORY"]) / "pair-verified"
        if marker.exists():
            return 1
        watchdog.enable(os.environ)
        run(mark_verified)
        return 0
    except Exception as error:
        # Remote replies, filenames and subprocess diagnostics can contain private data.
        print("Kir Fit backup failed. Check the last successful status.", file=sys.stderr)
        return os.EX_TEMPFAIL if not verified and transient(error) else 1


def verify_cli(args):
    parser = argparse.ArgumentParser(description="Authenticate both Kir Fit ciphertexts offline.",
                                     allow_abbrev=False)
    parser.add_argument("command", choices=["verify"])
    parser.add_argument("--stamp", required=True, help="Independently trusted YYYYMMDDTHHMMSSZ")
    parser.add_argument("--public-key", type=Path, required=True, help="Pinned Ed25519 public PEM")
    parser.add_argument("--receipt", type=Path, required=True)
    parser.add_argument("--directory", type=Path, required=True, help="Directory holding both ciphertexts")
    options = parser.parse_args(args)
    try:
        verify_pair(options.stamp, options.public_key, options.receipt, options.directory)
    except Exception:
        print("Kir Fit verification failed. Do not decrypt.", file=sys.stderr)
        return 1
    print(f"Verified both Kir Fit archives for {options.stamp}.")
    return 0


if __name__ == "__main__":
    sys.exit(verify_cli(sys.argv[1:]) if len(sys.argv) > 1 else main())
