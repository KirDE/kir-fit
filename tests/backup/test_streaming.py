"""Capacity fallback with real subprocess pipes, synthetic data and no network."""

import errno
import hashlib
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import tracemalloc
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job

TAKEN = datetime(2027, 1, 1, 3, 7, tzinfo=timezone.utc)
STAMP = TAKEN.strftime(job.STAMP)
DB, FILES = job.archive_names(STAMP)
CONFIG = dict(tasks="/Storage/Backups/OpenClaw/telegram/-1/2/tasks",
              host="example.invalid", user="fixture", password="fixture")
# Frame the input so the test can inspect tar contents and distinguish wire
# bytes from plaintext. Use a child process to exercise pipe backpressure.
FILTER = """
import shutil, sys
output, failure = sys.argv[1:]
dest = sys.stdout.buffer if output == '-' else open(output, 'xb')
with dest:
    dest.write(b'fixture-frame\\n')
    if failure == 'full':
        print('write failed: No space left on device', file=sys.stderr)
        sys.exit(2)
    shutil.copyfileobj(sys.stdin.buffer, dest, length=32768)
    if failure == 'bad':
        sys.exit(2)
"""


class Streaming(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.work = self.root / "work"
        self.work.mkdir()
        self.remote = self.root / "remote"
        self.remote.mkdir()
        self.key = self.root / "unused"
        self.env = self.root / ".env"
        self.env.write_bytes(b"synthetic configuration")
        for volume in job.NAMES:
            (self.root / volume / "_data").mkdir(parents=True)
        self.image = self.root / "repo_uploads/_data/data.jpg"
        self.image.write_bytes(b"test image")
        self.log = self.root / "repo_analysis_logs/_data/nutrition-analysis.jsonl"
        self.log.write_bytes(b"original log\n")
        self.enterContext(patch.object(job, "VOLUMES", self.root))
        self.enterContext(patch.object(job, "ENV_FILE", self.env))
        self.enterContext(patch.object(job, "database", side_effect=self.database))
        self.enterContext(patch.object(job, "gpg_command", side_effect=self.command))
        self.enterContext(patch.object(job, "rotate"))
        self.verified = Mock()
        self.failure = {}
        self.readback = None
        self.tls = self.enterContext(patch.object(job.ftplib, "FTP_TLS"))
        self.ftp = self.tls.return_value.__enter__.return_value
        self.ftp.storbinary.side_effect = self.store
        self.ftp.retrbinary.side_effect = self.retrieve

    def database(self, work):
        dump, controls = work / "database.dump", work / "controls.json"
        dump.write_bytes(b"fixture")
        controls.write_bytes(b"{}")
        return dump, controls

    def command(self, work, key, output):
        return [sys.executable, "-I", "-B", "-c", FILTER, str(output),
                self.failure.get(Path(output).name, "ok")]

    def store(self, command, source, callback=None):
        target = self.remote / command.removeprefix("STOR ")
        with target.open("wb") as out:
            while block := source.read(8192):
                out.write(block)
                if callback:
                    callback(block)

    def retrieve(self, command, consume):
        path = self.remote / command.removeprefix("RETR ")
        if self.readback and path.name == FILES + ".part":
            self.readback(path, consume)
            return
        with path.open("rb") as data:
            while block := data.read(1777):
                consume(block)

    def pair(self):
        # A real bounded SnapshotFile runs out of space while writing the tar.
        with patch.object(job.os, "statvfs", return_value=Mock(f_bavail=2, f_frsize=512)):
            pair = job.archives(self.work, self.key, STAMP)
        self.assertIsInstance(pair[1], job.StreamFiles)
        self.assertEqual(list(self.work.iterdir()), [self.work / DB])
        return pair

    def send(self, pair):
        return job.transfer(CONFIG, pair, TAKEN, self.verified)

    def unpublished(self):
        self.ftp.rename.assert_not_called()
        self.verified.assert_not_called()
        job.rotate.assert_not_called()

    def contents(self):
        with (self.remote / (FILES + ".part")).open("rb") as data:
            self.assertEqual(data.readline(), b"fixture-frame\n")
            with tarfile.open(fileobj=data, mode="r|") as archive:
                return {m.name: archive.extractfile(m).read() for m in archive if m.isfile()}

    def test_capacity_fallback_verifies_pair_contents_and_receipts(self):
        self.send_and_check(self.pair())

    def test_run_publishes_stream_receipt_only_after_verification(self):
        state = self.root / "last-success.json"
        state.write_bytes(b"old")
        (self.root / "nas.json").write_text(json.dumps(CONFIG))
        pair = self.pair()
        self.addCleanup(os.umask, os.umask(0o077))
        with (patch.dict(os.environ, CREDENTIALS_DIRECTORY=str(self.root)),
              patch.object(job, "STATE", state),
              patch.object(job, "datetime") as clock,
              patch.object(job, "archives", return_value=pair),
              patch.object(job.sp, "check_output", return_value=b"tmpfs\n"),
              patch.object(job.tempfile, "TemporaryDirectory") as staging):
            staging.return_value.__enter__.return_value = str(self.work)
            clock.now.return_value = TAKEN
            self.readback = lambda path, consume: consume(b"bad")
            with self.assertRaises(ValueError):
                job.run(self.verified)
            self.assertEqual(state.read_bytes(), b"old")
            self.unpublished()
            self.readback = None
            job.run(self.verified)
        self.verified.assert_called_once()
        receipt = json.loads(state.read_bytes())
        self.assertEqual(receipt["takenAt"], TAKEN.isoformat())
        wire = (self.remote / (FILES + ".part")).read_bytes()
        self.assertEqual(receipt["archives"][1], dict(name=FILES, bytes=len(wire),
                                                     sha256=hashlib.sha256(wire).hexdigest()))

    def send_and_check(self, pair):
        receipts = self.send(pair)
        for receipt, name in zip(receipts, (DB, FILES), strict=True):
            wire = (self.remote / (name + ".part")).read_bytes()
            self.assertEqual(receipt, dict(name=name, bytes=len(wire),
                                           sha256=hashlib.sha256(wire).hexdigest()))
        self.assertEqual(self.contents(), {".env": self.env.read_bytes(),
                                           "repo_uploads/data.jpg": self.image.read_bytes(),
                                           job.APPEND_LOG: self.log.read_bytes()})
        self.assertEqual([c.args for c in self.ftp.rename.call_args_list],
                         [(DB + ".part", DB), (FILES + ".part", FILES)])
        self.verified.assert_called_once()
        job.rotate.assert_called_once()
        self.ftp.prot_p.assert_called_once()

    def test_local_ciphertext_full_discards_partial_file(self):
        self.failure[FILES] = "full"
        self.image.write_bytes(b"a" * 256000)
        pair = job.archives(self.work, self.key, STAMP)
        self.assertIsInstance(pair[1], job.StreamFiles)
        self.assertEqual(list(self.work.iterdir()), [self.work / DB])
        self.send_and_check(pair)

    def test_other_errors_never_trigger_fallback(self):
        with patch.object(job, "stage_files", side_effect=PermissionError()):
            with self.assertRaises(PermissionError):
                job.archives(self.work, self.key, STAMP)
        self.failure[FILES] = "bad"
        with tempfile.TemporaryDirectory(dir=self.root) as work:
            with self.assertRaises(RuntimeError):
                job.archives(Path(work), self.key, STAMP)
        self.tls.assert_not_called()

    def test_large_source_uses_bounded_buffers(self):
        with self.image.open("wb") as out:
            for _ in range(128):
                out.write(b"x" * 65536)
        pair = self.pair()
        tracemalloc.start()
        try:
            receipts = self.send(pair)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        self.assertGreater(receipts[1]["bytes"], self.image.stat().st_size)
        self.assertLess(peak, 5 * 1024 * 1024)

    def test_manifest_validation_never_skips_an_oversized_json_object(self):
        pair = self.pair()
        folder = self.root / "repo_nutrition_private/_data/9a774801-d7f1-4500-8d47-000000000001"
        folder.mkdir()
        (folder / "manifest.json").write_text(json.dumps(dict(analysisId=folder.name)))
        with patch.object(job, "MANIFEST_PARSE_BYTES", 16), self.assertRaises(ValueError):
            self.send(pair)
        self.unpublished()

    def test_readback_corruption_truncation_and_extra_data_stop_publication(self):
        pair = self.pair()
        for change in (lambda b: b"!" + b[1:], lambda b: b[:-1], lambda b: b + b"!"):
            self.readback = lambda path, consume: consume(change(path.read_bytes()))
            with self.assertRaises(ValueError):
                self.send(pair)
            self.unpublished()

    def test_gpg_failure_even_after_all_bytes_sent_stops_publication(self):
        self.failure["-"] = "bad"
        with self.assertRaises(RuntimeError):
            self.send(self.pair())
        self.unpublished()

    def test_transient_retries_are_bounded_and_do_not_repeat_database_upload(self):
        pair = self.pair()
        with patch.object(job, "write_files", side_effect=BlockingIOError(errno.ESTALE, "stale")):
            with self.assertRaises(BlockingIOError):
                self.send(pair)
        self.assertEqual([call.args[0] for call in self.ftp.storbinary.call_args_list], [
            "STOR " + name + ".part" for name in (DB, FILES, FILES)])
        self.unpublished()

    def test_broken_upload_releases_blocked_producer(self):
        self.image.write_bytes(b"z" * 1024 * 1024)

        def disconnect(command, source, callback=None):
            if callback:
                source.read(100)
                raise ConnectionResetError()
            self.store(command, source)

        self.ftp.storbinary.side_effect = disconnect
        with self.assertRaises(ConnectionResetError):
            self.send(self.pair())
        self.unpublished()

    def test_symlink_and_same_size_rewrite_abort_after_partial_transfer(self):
        pair = self.pair()
        self.image.unlink()
        self.image.symlink_to(self.env)
        with self.assertRaises(OSError):
            self.send(pair)
        self.unpublished()
        self.image.unlink()
        self.image.write_bytes(b"old")
        copy = tarfile.TarFile.addfile

        def rewrite(archive, member, data=None):
            copy(archive, member, data)
            if member.name == "repo_uploads/data.jpg":
                self.image.write_bytes(b"new")

        with patch.object(tarfile.TarFile, "addfile", rewrite):
            with self.assertRaisesRegex(RuntimeError, "contents changed"):
                self.send(pair)
        self.unpublished()

    def test_stream_retry_and_concurrent_log_append_and_manifest_rotation(self):
        pair = self.pair()
        uid = "9a774801-d7f1-4500-8d47-000000000001"
        folder = self.root / "repo_nutrition_private/_data" / uid
        folder.mkdir()
        manifest = folder / "manifest.json"
        original = json.dumps(dict(analysisId=uid, status="processing")).encode()
        manifest.write_bytes(original)
        tmp = folder / ("manifest.json." + uid + ".tmp")
        tmp.write_bytes(b"pending")
        copy = tarfile.TarFile.addfile
        first = True

        def change(archive, member, data=None):
            nonlocal first
            copy(archive, member, data)
            if first:
                first = False
                raise BlockingIOError(errno.EAGAIN, "busy")
            if member.name == job.APPEND_LOG:
                with self.log.open("ab") as out:
                    out.write(b"more\n")
            if member.name.endswith("/manifest.json"):
                tmp.write_text(json.dumps(dict(analysisId=uid, status="completed")))
                tmp.replace(manifest)

        with patch.object(tarfile.TarFile, "addfile", change):
            self.send(pair)
        files = self.contents()
        self.assertEqual(files[job.APPEND_LOG], b"original log\n")
        self.assertEqual(files[f"repo_nutrition_private/{uid}/manifest.json"], original)
        self.assertFalse(any(name.endswith(".tmp") for name in files))
        self.assertEqual(self.ftp.storbinary.call_count, 3)
        self.verified.assert_called_once()
