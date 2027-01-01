"""Freeze streaming directory names before a slow child can extend the scan."""

from contextlib import closing
import errno
import io
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import tracemalloc
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job


class StreamListing(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.uploads = Path(tmp.name)
        temporary = tempfile.TemporaryFile

        def anonymous(*, dir):
            self.assertEqual(dir, "/tmp")
            listing = temporary(dir="/dev/shm")
            self.assertEqual(os.fstat(listing.fileno()).st_nlink, 0)
            return listing

        self.enterContext(patch.object(tempfile, "TemporaryFile", anonymous))

    def capture(self):
        stream = io.BytesIO()
        with job.FileTar.open(fileobj=stream, mode="w|") as archive:
            job.add_source(archive, self.uploads, "repo_uploads", True)
        stream.seek(0)
        with tarfile.open(fileobj=stream) as archive:
            return {os.fsencode(m.name): archive.extractfile(m).read()
                    for m in archive if m.isfile()}

    def test_publication_during_copy_waits_for_next_capture(self):
        first = self.uploads / "existing.jpg"
        first.write_bytes(b"existing")
        staging = self.uploads / Path(job.EXERCISE_STAGING).name
        staging.mkdir(mode=0o700)
        pending = staging / "pending"
        pending.write_bytes(b"completed")
        late = self.uploads / "9a774801-d7f1-4500-8d47-000000000001.jpg"

        def live_scan(fd):
            self.assertTrue(os.path.samestat(os.fstat(fd), self.uploads.stat()))
            yield SimpleNamespace(name=first.name)
            yield SimpleNamespace(name=staging.name)
            # Model a directory iterator that sees a rename between reads.
            if late.exists():
                yield SimpleNamespace(name=late.name)

        addfile = tarfile.TarFile.addfile

        def publish(archive, member, data=None):
            addfile(archive, member, data)
            if member.name == "repo_uploads/existing.jpg":
                pending.rename(late)

        with (patch.object(os, "scandir", lambda fd: closing(live_scan(fd))),
              patch.object(tarfile.TarFile, "addfile", publish)):
            self.assertEqual(self.capture(), {b"repo_uploads/existing.jpg": b"existing"})
        self.assertEqual(self.capture()[b"repo_uploads/" + os.fsencode(late.name)], b"completed")

    def test_nested_names_round_trip_as_filesystem_bytes(self):
        directory = self.uploads / os.fsdecode(b"nested\n\xff")
        directory.mkdir()
        expected = {}
        for raw in (b"\nline\r\n", b"\xff\xfe.jpg", b"  spaces  ", b"x" * 255,
                    "фото.png".encode()):
            (directory / os.fsdecode(raw)).write_bytes(raw)
            expected[b"repo_uploads/nested\n\xff/" + raw] = raw
        self.assertEqual(self.capture(), expected)

    def test_scan_error_prevents_any_child_copy(self):
        def broken():
            yield SimpleNamespace(name="first")
            raise OSError(errno.EIO, "scan failed")

        with (patch.object(os, "scandir", lambda fd: closing(broken())),
              patch.object(job, "add_child") as child, self.assertRaises(OSError) as caught):
            self.capture()
        self.assertEqual(caught.exception.errno, errno.EIO)
        child.assert_not_called()

    def test_listing_failures_never_look_like_a_shorter_directory(self):
        for name in ("one", "two"):
            (self.uploads / name).write_bytes(b"data")

        class Fault(io.BytesIO):
            def write(self, data):
                if failure == "short write":
                    return super().write(data[:-1])
                return super().write(data)

            def flush(self):
                if failure == "full":
                    raise OSError(errno.ENOSPC, "tmpfs full")
                super().flush()

            def seek(self, offset):
                if failure == "extra":
                    self.write(b"x")
                else:
                    # Lose a whole final record, part of its header or one name byte.
                    self.truncate({"boundary": 5, "header": 6, "name": 9}[failure])
                return super().seek(offset)

        for failure in ("short write", "full", "boundary", "header", "name", "extra"):
            with self.subTest(failure=failure):
                listing = Fault()
                with (patch.object(tempfile, "TemporaryFile", return_value=listing),
                      self.assertRaises(OSError) as caught):
                    self.capture()
                self.assertEqual(caught.exception.errno, errno.ENOSPC if failure == "full" else errno.EIO)
                self.assertTrue(listing.closed)

    def test_wide_listing_does_not_accumulate_python_names(self):
        count = 0

        def visit(archive, parent, name, label):
            nonlocal count
            count += 1

        def scan(fd):
            return closing(SimpleNamespace(name=f"{i:0200}") for i in range(20000))

        with patch.object(os, "scandir", scan), patch.object(job, "add_child", visit):
            tracemalloc.start()
            try:
                self.capture()
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
        self.assertEqual(count, 20000)
        self.assertLess(peak, 2 * 1024 * 1024)
