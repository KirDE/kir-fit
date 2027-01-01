"""Reproduce writes at deterministic points in live-volume capture."""

import errno
import os
from pathlib import Path
import stat
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job


class Staging(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.work = root / "work"
        self.work.mkdir(mode=0o700)
        self.env = root / ".env"
        self.env.write_bytes(b"fixture")
        self.enterContext(patch.object(job, "ENV_FILE", self.env))
        self.enterContext(patch.object(job, "VOLUMES", root))
        for name in job.NAMES:
            (root / name / "_data").mkdir(parents=True)
        self.uploads = root / "repo_uploads/_data"
        self.image = self.uploads / "original.jpg"
        self.image.write_bytes(b"original")
        self.image.chmod(0o640)
        os.utime(self.image, (1000, 1000))
        self.log = root / "repo_analysis_logs/_data/nutrition-analysis.jsonl"
        self.log.write_bytes(b"first line\n" * 2048)

    def during_member(self, label, action, *, after=False):
        original = tarfile.TarFile.addfile

        def addfile(archive, info, data=None):
            if info.name == label and not after:
                action()
            original(archive, info, data)
            if info.name == label and after:
                action()

        return patch.object(tarfile.TarFile, "addfile", addfile)

    def test_upload_during_traversal_and_writes_during_encryption(self):
        original = os.listdir
        listings = []

        def list_once(fd):
            names = original(fd)
            if os.path.samestat(os.fstat(fd), self.uploads.stat()):
                listings.append(names)
                (self.uploads / "late.jpg").write_bytes(b"later")
                (self.uploads / "new-folder").mkdir()
                (self.uploads / "new-folder").rmdir()
            return names

        before = self.image.stat()
        with patch.object(os, "listdir", list_once), job.file_snapshot(self.work) as source:
            self.assertEqual(listings, [["original.jpg"]])
            self.assertFalse(source.writable())
            self.assertEqual(os.fstat(source.fileno()).st_nlink, 0)
            self.image.write_bytes(b"changed after capture")
            with tarfile.open(fileobj=source) as archive:
                self.assertNotIn("repo_uploads/late.jpg", archive.getnames())
                info = archive.getmember("repo_uploads/original.jpg")
                self.assertEqual(archive.extractfile(info).read(), b"original")
                self.assertEqual((info.uid, info.gid, info.mode, info.mtime),
                                 (before.st_uid, before.st_gid, stat.S_IMODE(before.st_mode), 1000))
        self.assertEqual(list(self.work.iterdir()), [])

    def test_append_captures_only_the_original_log_prefix(self):
        initial = self.log.read_bytes()
        os.utime(self.log, (2000, 2000))

        def append():
            with self.log.open("ab") as out:
                out.write(b"new entry\n")

        with self.during_member(job.APPEND_LOG, append), job.file_snapshot(self.work) as source:
            with tarfile.open(fileobj=source) as archive:
                self.assertEqual(archive.extractfile(job.APPEND_LOG).read(), initial)
                self.assertEqual(archive.getmember(job.APPEND_LOG).mtime, 2000)
        self.assertEqual(self.log.read_bytes(), initial + b"new entry\n")

    def test_prefix_rewrite_with_growth_and_truncation_are_fatal(self):
        def rewrite():
            self.log.write_bytes(b"X" * (self.log.stat().st_size + 1))

        for action in (rewrite, lambda: self.log.write_bytes(b"")):
            with self.during_member(job.APPEND_LOG, action, after=True):
                with self.assertRaises(RuntimeError), job.file_snapshot(self.work):
                    self.fail("Unsafe log change reached encryption")
            self.assertEqual(list(self.work.iterdir()), [])

    def test_changed_regular_file_or_configuration_is_fatal(self):
        for label, path in (("repo_uploads/original.jpg", self.image), (".env", self.env)):
            def replace_contents():
                path.write_bytes(b"x" * path.stat().st_size)
                os.utime(path, (3000, 3000))

            with self.during_member(label, replace_contents, after=True):
                with self.assertRaises(RuntimeError), job.file_snapshot(self.work):
                    self.fail("Changed source reached encryption")

    def test_growth_outside_log_and_atomic_config_replacement_are_fatal(self):
        def grow():
            with self.image.open("ab") as out:
                out.write(b"more")

        def replace():
            replacement = self.env.with_suffix(".new")
            replacement.write_bytes(self.env.read_bytes())
            replacement.replace(self.env)

        for label, action in (("repo_uploads/original.jpg", grow), (".env", replace)):
            with self.during_member(label, action, after=True):
                with self.assertRaises(RuntimeError), job.file_snapshot(self.work):
                    self.fail("Changed source reached encryption")
            self.assertEqual(list(self.work.iterdir()), [])

    def test_encryption_failure_releases_snapshot_without_retry(self):
        with patch.object(job, "stage_files", wraps=job.stage_files) as stage:
            with self.assertRaises(BlockingIOError), job.file_snapshot(self.work) as source:
                raise BlockingIOError(errno.EAGAIN, "downstream failure")
            self.assertTrue(source.closed)
            stage.assert_called_once()
        self.assertEqual(list(self.work.iterdir()), [])

    def test_missing_listed_file_or_unsafe_type_is_fatal(self):
        original = os.listdir

        def remove_listed(fd):
            names = original(fd)
            if os.path.samestat(os.fstat(fd), self.uploads.stat()):
                self.image.unlink()
            return names

        with patch.object(os, "listdir", remove_listed):
            with self.assertRaises(FileNotFoundError), job.file_snapshot(self.work):
                self.fail("Incomplete listing reached encryption")
        os.mkfifo(self.image)
        with self.assertRaises(OSError), job.file_snapshot(self.work):
            self.fail("FIFO reached encryption")
        self.assertEqual(list(self.work.iterdir()), [])

    def test_budget_is_enforced_before_writing(self):
        path = self.work / "limited"
        with job.SnapshotFile(path, 8) as output:
            output.write(b"1234")
            with self.assertRaises(OSError) as exc:
                output.write(b"56789")
            self.assertEqual(exc.exception.errno, errno.ENOSPC)
        self.assertEqual(path.read_bytes(), b"1234")

    def test_transient_error_retries_once_with_fresh_staging(self):
        stage = job.stage_files
        attempts = []

        def interrupted(work, path):
            attempts.append(path)
            if len(attempts) == 1:
                path.write_bytes(b"incomplete")
                raise OSError(errno.ESTALE, "stale")
            self.assertFalse(attempts[0].exists())
            stage(work, path)

        with patch.object(job, "stage_files", interrupted), job.file_snapshot(self.work) as source:
            with tarfile.open(fileobj=source) as archive:
                self.assertIn("repo_uploads/original.jpg", archive.getnames())
        self.assertEqual(len(attempts), 2)
        with patch.object(job, "stage_files", side_effect=BlockingIOError(errno.EAGAIN, "busy")) as retry:
            with self.assertRaises(BlockingIOError), job.file_snapshot(self.work):
                self.fail("Persistent error reached encryption")
            self.assertEqual(retry.call_count, 2)
        self.assertEqual(list(self.work.iterdir()), [])
