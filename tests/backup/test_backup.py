"""Offline tests. No Docker, database, network, host credentials or GPG agent."""

import configparser
import io
import json
import os
import ssl
import sys
import tarfile
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[2] / "deploy/backup"
sys.path.insert(0, str(ROOT))
import backup as job

NOW = datetime(2027, 1, 1, 3, 7, tzinfo=timezone.utc)
STAMP = NOW.strftime(job.STAMP)
TASKS = "/Storage/Backups/OpenClaw/telegram/-1/2/tasks"


class Transfer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.pair = [Path(tmp.name) / f"kir-fit-{kind}-{STAMP}.tar.gpg" for kind in ("pg", "files")]
        for n, path in enumerate(self.pair):
            path.write_bytes(bytes([n]) * 12)
        self.config = dict(tasks=TASKS, host="example.invalid", user="test", password=os.urandom(8).hex())
        self.tls = self.enterContext(patch.object(job.ftplib, "FTP_TLS"))
        self.ftp = self.tls.return_value.__enter__.return_value
        self.ftp.storbinary.side_effect = self.upload
        self.ftp.retrbinary.side_effect = self.readback

    def upload(self, cmd, data):
        self.assertEqual(cmd, "STOR " + Path(data.name).name + ".part")
        self.remote = data.read()

    def readback(self, cmd, callback):
        self.assertEqual(cmd, "RETR " + self.ftp.storbinary.call_args.args[0][5:])
        callback(self.remote[:3])
        callback(self.remote[3:])

    def transfer(self):
        job.transfer(self.config, self.pair, NOW)

    def test_tls_order_and_scope(self):
        self.transfer()
        context = self.tls.call_args.kwargs["context"]
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertEqual([c[0] for c in self.ftp.method_calls], [
            "connect", "auth", "login", "prot_p", "cwd", "mkd", "cwd",
            "storbinary", "retrbinary", "storbinary", "retrbinary",
            "rename", "rename", "cwd", "mlsd"])
        folder = TASKS + "/kir-fit-daily-backup"
        self.assertEqual([c.args[0] for c in self.ftp.cwd.call_args_list],
                         [folder, folder + "/" + STAMP, folder])

    def test_tls_required(self):
        self.ftp.auth.side_effect = OSError
        with self.assertRaises(OSError):
            self.transfer()
        self.ftp.login.assert_not_called()
        self.ftp.auth.side_effect = None
        self.ftp.prot_p.side_effect = OSError
        with self.assertRaises(OSError):
            self.transfer()
        self.ftp.storbinary.assert_not_called()

    def test_wrong_directory(self):
        for name in ("/", TASKS + "/../tasks", TASKS + "\r\n"):
            self.config["tasks"] = name
            with self.assertRaises(ValueError):
                self.transfer()
        self.tls.assert_not_called()

    def test_incomplete_pair_or_failed_rename_never_rotates(self):
        with self.assertRaises(ValueError):
            job.transfer(self.config, self.pair[:1], NOW)
        self.tls.assert_not_called()
        self.ftp.rename.side_effect = [None, OSError()]
        with self.assertRaises(OSError):
            self.transfer()
        self.ftp.mlsd.assert_not_called()

    def test_mismatch_truncation_or_overrun_on_either_download_prevents_rotation(self):
        for index in (1, 2):
            for change in (lambda b: b[:-1], lambda b: b + b"x", lambda b: b"x" + b[1:]):
                def corrupt(cmd, callback):
                    if self.ftp.retrbinary.call_count == index:
                        self.remote = change(self.remote)
                    self.readback(cmd, callback)

                self.ftp.reset_mock()
                self.ftp.retrbinary.side_effect = corrupt
                with self.assertRaises(ValueError):
                    self.transfer()
                self.ftp.rename.assert_not_called()
                self.ftp.mlsd.assert_not_called()
                self.ftp.delete.assert_not_called()

    def test_only_exact_old_fit_files(self):
        cutoff = NOW - timedelta(days=30)
        old = (cutoff - timedelta(seconds=1)).strftime(job.STAMP)
        pg, files = [f"kir-fit-{kind}-{old}.tar.gpg" for kind in ("pg", "files")]
        dirs = [(k, {"type": "dir"}) for k in (
            old, cutoff.strftime(job.STAMP), STAMP, "20260231T030700Z", "../" + old, old + "x")]
        entries = [(k, {"type": "file"}) for k in (
            pg, files, pg + ".part", files + "\n", pg.upper(), "../" + pg,
            pg.replace(old, STAMP), pg.replace("kir-fit", "loud-weekend"))]
        self.ftp.mlsd.side_effect = [dirs, entries + [(pg, {"type": "dir"})]]
        self.transfer()
        self.assertEqual(self.ftp.mlsd.call_args.args, (old,))
        self.assertEqual([c.args[0] for c in self.ftp.delete.call_args_list],
                         [old + "/" + pg, old + "/" + files])


class Snapshot(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.popen = self.enterContext(patch.object(job.sp, "Popen"))
        self.session = self.popen.return_value.__enter__.return_value
        self.source = [15, "15/main", "5433", "fit_prod", "postgres", True, False, "snapshot-id"]
        self.session.returncode = 0
        self.session.communicate.return_value = ('{"public.A":2,"prisma.B":1}\n0\n', None)
        self.command = self.enterContext(patch.object(job.sp, "run"))

    def dump(self):
        self.session.stdout.readline.return_value = json.dumps(self.source)
        return job.database(self.work)

    def test_reject_other_sources(self):
        for i, bad in enumerate([13, "15/other", "5432", "postgres", "root", False, True]):
            with patch.object(self, "source", self.source.copy()):
                self.source[i] = bad
                with self.assertRaises(ValueError):
                    self.dump()
        self.command.assert_not_called()

    def test_peer_and_snapshot(self):
        def check(cmd, **kwargs):
            if cmd[0].name == "pg_dump":
                self.session.communicate.assert_not_called()
                kwargs["stdout"].write(b"synthetic dump")
        self.command.side_effect = check
        dump, controls = self.dump()
        self.assertEqual(json.loads(controls.read_bytes())["sha256"], job.digest(dump))
        for call in (self.popen.call_args, self.command.call_args_list[0]):
            self.assertEqual(call.kwargs["user"], "postgres")
            self.assertNotIn("PGPASSWORD", call.kwargs["env"])
            self.assertIn("/var/run/postgresql", call.args[0])
            self.assertIn("5433", call.args[0])
            self.assertIn("fit_prod", call.args[0])
        args = self.command.call_args_list[0].args[0]
        self.assertEqual(args[args.index("--snapshot") + 1], "snapshot-id")
        self.assertIn("--schema=public", args)
        self.assertIn("--schema=prisma", args)
        self.assertIn("--format=custom", args)
        self.assertIn("pg_export_snapshot()", self.session.stdin.write.call_args.args[0])
        self.assertIn(job.CONTROLS, self.session.communicate.call_args.args[0])

    def test_missing_schema_or_invalid_indexes(self):
        for output in ('{"public.A":2}\n0', '{"prisma.B":1}\n0', '{"prisma.B":1,"public.A":2}\n1'):
            with self.assertRaises(ValueError):
                job.read_controls(output)


class Local(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.enterContext(patch.object(job, "STATE", self.work / "status"))
        self.addCleanup(os.umask, os.umask(0o077))

    def test_file_archive_allowlist(self):
        # Capture the synthetic tar stream at the GPG boundary.
        config = self.work / ".env"
        config.write_bytes(b"synthetic configuration")
        (self.work / "other").write_bytes(b"excluded")
        for name in job.NAMES:
            data = self.work / name / "_data"
            data.mkdir(parents=True)
            (data / "sample").write_bytes(name.encode())
        dump, controls = self.work / "database.dump", self.work / "controls.json"
        dump.write_bytes(b"fixture")
        controls.write_bytes(b"{}")

        def capture(cmd, **kwargs):
            process = MagicMock()
            process.__enter__.return_value = process
            process.stdin = cmd[cmd.index("--output") + 1].open("wb")
            process.wait.return_value = 0
            return process

        with (patch.object(job, "database", return_value=(dump, controls)),
              patch.object(job, "ENV_FILE", config), patch.object(job, "VOLUMES", self.work),
              patch.object(job.sp, "Popen", side_effect=capture)):
            db, files = job.archives(self.work, self.work / "key", STAMP)
        with tarfile.open(db) as bundle:
            self.assertEqual(bundle.getnames(), ["database.dump", "controls.json"])
        with tarfile.open(files) as bundle:
            self.assertEqual({m.name for m in bundle if m.isfile()}, {
                ".env", "repo_uploads/sample", "repo_nutrition_private/sample", "repo_analysis_logs/sample"})
            self.assertEqual(bundle.extractfile(".env").read(), config.read_bytes())

    def test_disk_staging_rejected(self):
        (self.work / "nas.json").write_text("{}")
        with (patch.dict(os.environ, CREDENTIALS_DIRECTORY=str(self.work)),
              patch.object(job.sp, "check_output", return_value=b"ext4\n"),
              patch.object(job, "archives") as build):
            with self.assertRaises(RuntimeError):
                job.run()
            build.assert_not_called()

    def test_fail_closed_on_missing_empty_or_linked_sources(self):
        with tarfile.open(fileobj=io.BytesIO(), mode="w|") as archive:
            path = self.work / "file"
            with self.assertRaises(FileNotFoundError):
                job.add_source(archive, path, ".env", False)
            path.touch()
            with self.assertRaises(ValueError):
                job.add_source(archive, path, ".env", False)
            path.write_bytes(b"fixture")
            (self.work / "link").symlink_to(path)
            with self.assertRaises(OSError):
                job.add_source(archive, self.work, "repo_uploads", True)

    def test_publish_is_atomic_and_private(self):
        job.publish({"old": True})
        with patch.object(job.os, "replace", side_effect=OSError):
            with self.assertRaises(OSError):
                job.publish({"new": True})
        self.assertEqual(json.loads(job.STATE.read_bytes()), {"old": True})
        self.assertEqual(list(self.work.iterdir()), [job.STATE])
        self.assertEqual(job.STATE.stat().st_mode & 0o777, 0o600)

    def test_transfer_failure_cleans_work_and_preserves_success(self):
        (self.work / "nas.json").write_text("{}")
        job.publish({"old": True})
        staging = tempfile.TemporaryDirectory(dir=self.work)
        with (patch.dict(os.environ, CREDENTIALS_DIRECTORY=str(self.work)),
              patch.object(job.sp, "check_output", return_value=b"tmpfs\n"),
              patch.object(job.tempfile, "TemporaryDirectory", return_value=staging),
              patch.object(job, "archives", return_value=()),
              patch.object(job, "transfer", side_effect=OSError)):
            with self.assertRaises(OSError):
                job.run()
        self.assertFalse(Path(staging.name).exists())
        self.assertEqual(json.loads(job.STATE.read_bytes()), {"old": True})

    def test_units(self):
        timer = configparser.ConfigParser()
        timer.read(ROOT / "kir-fit-backup.timer")
        self.assertEqual(timer["Timer"]["OnCalendar"], "*-*-* 03:07:00 UTC")
        self.assertEqual(timer["Timer"]["RandomizedDelaySec"], "5min")
        self.assertTrue(timer["Timer"].getboolean("Persistent"))
        service = (ROOT / "kir-fit-backup.service").read_text()
        self.assertIn("ExecStart=/usr/bin/python3 -I -B /usr/local/lib/kir-fit-backup/backup.py", service)
        self.assertIn("TemporaryFileSystem=/tmp:", service)
        self.assertNotIn("EnvironmentFile", service)
        self.assertEqual(service.count("LoadCredential="), 2)
