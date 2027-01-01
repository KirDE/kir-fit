"""Deterministic application writes and service retry boundaries."""

import configparser
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2] / "deploy/backup"
sys.path.insert(0, str(ROOT))
import backup as job

ID = "9a774801-d7f1-4500-8d47-000000000001"
IMAGE = "9a774801-d7f1-4500-8d47-000000000002.analysis.jpg"
TEMP = "manifest.json.9a774801-d7f1-4500-8d47-000000000003.tmp"
LABEL = f"repo_nutrition_private/{ID}/manifest.json"


class Rotation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.work = self.root / "work"
        self.work.mkdir()
        config = self.root / ".env"
        config.write_bytes(b"fixture")
        self.enterContext(patch.object(job, "ENV_FILE", config))
        self.enterContext(patch.object(job, "VOLUMES", self.root))
        for volume in job.NAMES:
            (self.root / volume / "_data").mkdir(parents=True)
        self.folder = self.root / "repo_nutrition_private/_data" / ID
        self.folder.mkdir()
        self.manifest = self.folder / "manifest.json"
        self.temp = self.folder / TEMP
        self.old = json.dumps(dict(analysisId=ID, status="processing")).encode()
        self.new = json.dumps(dict(analysisId=ID, status="completed")).encode()
        self.manifest.write_bytes(self.old)
        self.manifest.chmod(0o600)
        os.utime(self.manifest, (1000, 1000))

    def capture(self):
        with job.file_snapshot(self.work) as source, tarfile.open(fileobj=source) as archive:
            return {m.name: (archive.extractfile(m).read(), m) for m in archive if m.isfile()}

    def during_copy(self, action, label=LABEL):
        addfile = tarfile.TarFile.addfile

        def inject(archive, member, data=None):
            addfile(archive, member, data)
            if member.name == label:
                action()

        return patch.object(tarfile.TarFile, "addfile", inject)

    def rotate(self):
        self.temp.write_bytes(self.new)
        self.temp.replace(self.manifest)

    def test_pinned_version_survives_atomic_replace_and_disappearing_temp(self):
        self.temp.write_bytes(b'{"unfinished":')
        before = self.manifest.stat()
        with self.during_copy(self.rotate):
            files = self.capture()
        data, info = files[LABEL]
        self.assertEqual(self.manifest.read_bytes(), self.new)
        self.assertEqual(data, self.old)
        self.assertEqual((info.size, info.mode, info.uid, info.gid, info.mtime),
                         (len(self.old), 0o600, before.st_uid, before.st_gid, 1000))
        self.assertEqual(set(files), {".env", LABEL})

    def test_rotation_between_stat_and_open_captures_new_version(self):
        original = os.open

        def opening(name, *args, **kwargs):
            if name == "manifest.json":
                self.rotate()
            return original(name, *args, **kwargs)

        with patch.object(os, "open", opening):
            self.assertEqual(self.capture()[LABEL][0], self.new)

    def test_lookup_can_observe_an_already_unlinked_regular_inode(self):
        original = os.stat
        lookups = []

        def racing_stat(name, *args, **kwargs):
            if name == "manifest.json":
                lookups.append(name)
                if len(lookups) <= 2:
                    with self.manifest.open("rb") as old:
                        self.rotate()
                        return os.fstat(old.fileno())
            return original(name, *args, **kwargs)

        with patch.object(os, "stat", racing_stat):
            self.assertEqual(self.capture()[LABEL][0], self.new)
        self.assertEqual(len(lookups), 3)

    def test_only_exact_temporary_path_is_skipped(self):
        self.temp.write_bytes(b"pending")
        (self.folder / "notes.tmp").write_bytes(b"keep")
        (self.root / "repo_uploads/_data" / TEMP).write_bytes(b"keep")
        files = self.capture()
        self.assertEqual(set(files), {".env", LABEL, f"repo_nutrition_private/{ID}/notes.tmp",
                                      f"repo_uploads/{TEMP}"})
        self.temp.unlink()
        self.temp.symlink_to(self.manifest)
        with self.assertRaises(ValueError):
            self.capture()

    def test_symlink_replacement_and_non_atomic_rename_fail(self):
        def link():
            self.manifest.unlink()
            self.manifest.symlink_to(self.root / ".env")

        with self.during_copy(link), self.assertRaises(ValueError):
            self.capture()
        self.manifest.unlink()
        self.manifest.write_bytes(self.old)

        def keep_old_name():
            self.manifest.rename(self.folder / "saved")
            self.rotate()

        with self.during_copy(keep_old_name), self.assertRaises(RuntimeError):
            self.capture()

    def test_inode_changes_cannot_hide_behind_rotation(self):
        for change in (lambda: self.manifest.chmod(0o640),
                       lambda: os.utime(self.manifest, (3000, 3000)),
                       lambda: self.manifest.write_bytes(self.old.replace(b"processing", b"0123456789")),
                       lambda: self.manifest.write_bytes(b"{}")):
            self.manifest.write_bytes(self.old)
            self.manifest.chmod(0o600)
            os.utime(self.manifest, (1000, 1000))

            def mutate():
                change()
                self.rotate()

            with self.during_copy(mutate), self.assertRaises(RuntimeError):
                self.capture()

    def test_missing_manifest_corruption_and_missing_image_fail_closed(self):
        self.manifest.unlink()
        with self.assertRaises(BlockingIOError):
            self.capture()
        self.manifest.write_bytes(b'{"broken":')
        with self.assertRaises(ValueError):
            self.capture()
        self.manifest.write_text(json.dumps(dict(analysisId=ID, analysisFile=IMAGE)))
        with self.assertRaises(BlockingIOError):
            self.capture()
        self.assertEqual(list(self.work.iterdir()), [])

    def test_derivative_removed_during_capture_retries_the_updated_job(self):
        image = self.folder / IMAGE
        image.write_bytes(b"photo")
        self.manifest.write_text(json.dumps(dict(analysisId=ID, analysisFile=IMAGE)))

        def cleanup():
            image.unlink()
            self.rotate()

        with self.during_copy(cleanup, f"repo_nutrition_private/{ID}/{IMAGE}"):
            files = self.capture()
        self.assertEqual(set(files), {".env", LABEL})
        self.assertEqual(files[LABEL][0], self.new)

    def test_job_publication_and_removal_during_listing(self):
        self.manifest.rename(self.temp)
        original = os.listdir

        def publish_after_listing(fd):
            names = original(fd)
            if TEMP in names:
                self.temp.replace(self.manifest)
            return names

        with patch.object(os, "listdir", publish_after_listing):
            self.assertEqual(self.capture()[LABEL][0], self.old)

        def expire():
            self.manifest.unlink()
            self.folder.rmdir()

        with self.during_copy(expire):
            self.assertEqual(set(self.capture()), {".env"})

    def test_multer_growth_uses_a_fresh_copy(self):
        upload = self.root / "repo_uploads/_data" / (ID + ".jpg")
        upload.write_bytes(b"start")

        def finish():
            if upload.stat().st_size == 5:
                with upload.open("ab") as out:
                    out.write(b"finish")

        label = "repo_uploads/" + upload.name
        with self.during_copy(finish, label):
            self.assertEqual(self.capture()[label][0], b"startfinish")
        with self.during_copy(upload.unlink, label):
            self.assertNotIn(label, self.capture())


class Retry(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.enterContext(patch.dict(os.environ, RUNTIME_DIRECTORY=tmp.name))
        self.enterContext(patch.object(sys, "stderr", io.StringIO()))

    def test_bounded_systemd_retry_settings(self):
        unit = configparser.ConfigParser(strict=False, interpolation=None)
        unit.read(ROOT / "kir-fit-backup.service")
        self.assertEqual(unit["Unit"]["StartLimitBurst"], "3")
        self.assertEqual(unit["Unit"]["StartLimitIntervalSec"], "4h")
        self.assertEqual(unit["Service"]["Restart"], "on-abnormal")
        self.assertEqual(unit["Service"]["RestartSec"], "5min")
        self.assertEqual(unit["Service"]["RestartForceExitStatus"], str(os.EX_TEMPFAIL))
        self.assertEqual(unit["Service"]["RuntimeDirectoryPreserve"], "restart")

    def test_only_transient_errors_request_restart(self):
        for error in (TimeoutError(), ConnectionResetError(), job.ftplib.error_temp()):
            with patch.object(job, "run", side_effect=error):
                self.assertEqual(job.main(), os.EX_TEMPFAIL)
        for error in (FileNotFoundError(), ValueError(), RuntimeError(), job.ftplib.error_perm(),
                      job.ssl.SSLCertVerificationError()):
            with patch.object(job, "run", side_effect=error):
                self.assertEqual(job.main(), 1)
        with patch.object(job, "run"):
            self.assertEqual(job.main(), 0)

    def test_verified_pair_is_not_replayed_after_rotation_failure_or_restart(self):
        taken = datetime.now(timezone.utc)
        pair = tuple(self.root / n for n in job.archive_names(taken.strftime(job.STAMP)))
        config = dict(tasks="/Storage/Backups/OpenClaw/telegram/-1/2/tasks",
                      host="example.invalid", user="fixture", password="fixture")
        with (patch.object(job.ftplib, "FTP_TLS") as tls,
              patch.object(job, "verify_upload") as verify,
              patch.object(job, "rotate", side_effect=TimeoutError()),
              patch.object(job, "run", side_effect=lambda mark: job.transfer(config, pair, taken, mark))):
            self.assertEqual(job.main(), 1)
            self.assertEqual(job.main(), 1)
            self.assertEqual(verify.call_count, 2)
            self.assertEqual(tls.return_value.__enter__.return_value.rename.call_count, 2)

    def test_interruption_before_final_rename_allows_retry(self):
        taken = datetime.now(timezone.utc)
        pair = tuple(self.root / n for n in job.archive_names(taken.strftime(job.STAMP)))
        config = dict(tasks="/Storage/Backups/OpenClaw/telegram/-1/2/tasks",
                      host="example.invalid", user="fixture", password="fixture")
        with (patch.object(job.ftplib, "FTP_TLS") as tls,
              patch.object(job, "verify_upload"), patch.object(job, "rotate") as rotate,
              patch.object(job, "run", side_effect=lambda mark: job.transfer(config, pair, taken, mark))):
            ftp = tls.return_value.__enter__.return_value
            ftp.rename.side_effect = [None, TimeoutError()]
            self.assertEqual(job.main(), os.EX_TEMPFAIL)
            rotate.assert_not_called()
            ftp.rename.side_effect = None
            self.assertEqual(job.main(), 0)
            rotate.assert_called_once()
