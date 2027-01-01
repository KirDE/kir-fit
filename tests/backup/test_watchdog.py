"""Simulate slow data processing without a running systemd, GPG or NAS."""

import configparser
import hashlib
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2] / "deploy/backup"
sys.path.insert(0, str(ROOT))
import backup as job

ENV = {"NOTIFY_SOCKET": "@fit-test", "WATCHDOG_USEC": "3600000000"}
MIB = 1024 * 1024


class Watchdog(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.pings = []
        self.enterContext(patch.object(job, "time", Mock(monotonic=lambda: self.now)))
        self.socket = self.enterContext(patch.object(job.socket, "socket"))
        self.send = self.socket.return_value.__enter__.return_value.sendto
        self.send.side_effect = lambda *args: self.pings.append(self.now)
        self.enterContext(patch.object(job, "watchdog", job.Watchdog()))
        job.watchdog.enable(ENV)

    def test_only_progress_resets_the_unit_watchdog(self):
        unit = configparser.ConfigParser(strict=False, interpolation=None)
        unit.read(ROOT / "kir-fit-backup.service")
        service = unit["Service"]
        self.assertEqual(service["Type"], "exec")
        self.assertEqual(service["WatchdogSec"], "1h")
        self.assertEqual(service["NotifyAccess"], "main")
        self.assertNotIn("RuntimeMaxSec", service)

        reader = job.ProgressReader(io.BytesIO(b"x" * 1001))
        for _ in range(1000):
            reader.read(1)
        self.socket.assert_called_once_with(job.socket.AF_UNIX, job.socket.SOCK_DGRAM)
        self.send.assert_called_once_with(b"WATCHDOG=1", "\0fit-test")
        self.now += 60
        reader.read(1)
        self.assertEqual(self.pings, [0, 60])
        self.now += 3601
        self.assertEqual(reader.read(1), b"")
        self.assertGreater(self.now - self.pings[-1], 3600)
        self.assertEqual(self.socket.call_count, 2)

    def test_disabled_or_wrong_process_is_silent(self):
        for env in ({}, dict(ENV, WATCHDOG_PID=str(os.getpid() + 1)),
                    dict(ENV, WATCHDOG_USEC="0")):
            watchdog = job.Watchdog()
            watchdog.enable(env)
            watchdog.progress()
        self.socket.assert_not_called()

    def fixture(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        source = Path(tmp.name) / "random.jpg"
        with source.open("wb") as file:
            for _ in range(4):
                file.write(os.urandom(MIB))
        return source

    def advance(self, block):
        self.now += len(block) / 1024  # 1 KiB/s, 4096 seconds per pass.
        return block

    def check_pass(self, start):
        end = start + 4096
        times = [start, *(t for t in self.pings if start < t < end), end]
        self.assertLess(max(b - a for a, b in zip(times, times[1:])), 3600)

    def test_both_tar_modes_report_within_one_file_and_its_second_read(self):
        source = self.fixture()
        advance = self.advance
        pread = os.pread

        class SlowFile(io.FileIO):
            def read(self, size):
                return advance(super().read(size))

        def slow_open(fd, mode, buffering, closefd):
            return SlowFile(fd, mode, closefd=closefd)

        for streaming in (False, True):
            start = self.now
            path = source.with_suffix(".tar")
            output = path.open("wb") if streaming else job.SnapshotFile(path, 5 * MIB)
            with (self.subTest(streaming=streaming), output,
                  patch.object(os, "fdopen", slow_open),
                  patch.object(os, "pread", lambda *args: advance(pread(*args))),
                  job.FileTar.open(fileobj=output, mode="w|" if streaming else "w") as archive):
                job.add_source(archive, source, "repo_uploads/random.jpg", False)
            self.assertEqual(self.now, start + 8192)
            self.check_pass(start)
            self.check_pass(start + 4096)

    def test_snapshot_encryption_keeps_advancing(self):
        source = self.fixture()
        work = source.parent
        with (source.open("rb") as data, patch.object(job.sp, "Popen") as popen):
            gpg = popen.return_value.__enter__.return_value
            gpg.stdin = (work / "output").open("wb")
            gpg.stderr = iter(())
            gpg.wait.return_value = 0
            snapshot = Mock(read=lambda size: self.advance(data.read(size)))
            result = job.encrypt(work, work / "unused", "output", snapshot=snapshot)
        self.assertEqual(job.digest(source), job.digest(result))
        self.assertEqual(self.now, 4096)
        self.check_pass(0)

    def test_send_and_readback_each_exceed_an_hour_for_both_modes(self):
        source = self.fixture()
        expected = hashlib.sha256()
        with source.open("rb") as file:
            while block := file.read(MIB):
                expected.update(block)

        def store(command, data, callback=None):
            while block := data.read(8192):
                self.advance(block)
                if callback:
                    callback(block)

        def retrieve(command, compare):
            with source.open("rb") as file:
                while block := file.read(32768):
                    compare(self.advance(block))

        ftp = Mock(storbinary=store, retrbinary=retrieve)
        files = job.StreamFiles(source.parent, source.parent / "unused", source.name)
        for item in (source, files):
            start = self.now
            with (self.subTest(streaming=item is files), source.open("rb") as ciphertext,
                  patch.object(job.sp, "Popen") as popen, patch.object(job, "feed_gpg")):
                gpg = popen.return_value.__enter__.return_value
                gpg.stdout = ciphertext
                gpg.wait.return_value = 0
                receipt = job.verify_upload(ftp, item)
            self.assertEqual(receipt["sha256"], expected.hexdigest())
            self.assertEqual(receipt["bytes"], 4 * MIB)
            self.assertEqual(self.now, start + 8192)
            self.check_pass(start)
            self.check_pass(start + 4096)
