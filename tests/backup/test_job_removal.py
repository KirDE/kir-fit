"""Inject nutrition cleanup while building staged and streaming file archives."""

import errno
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job

VOLUME = "repo_nutrition_private"
IMAGE = "9a774801-d7f1-4500-8d47-000000000001.analysis.jpg"


def uid(number):
    return f"9a774801-d7f1-4500-8d47-{number:012d}"


class JobRemoval(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.work = root / "work"
        self.work.mkdir()
        config = root / ".env"
        config.write_bytes(b"fixture")
        self.enterContext(patch.object(job, "VOLUMES", root))
        self.enterContext(patch.object(job, "ENV_FILE", config))
        for volume in job.NAMES:
            (root / volume / "_data").mkdir(parents=True)
        self.jobs = root / VOLUME / "_data"
        self.keep = self.create(5)
        (root / "repo_analysis_logs/_data/tail").write_bytes(b"after jobs")

    def create(self, number):
        folder = self.jobs / uid(number)
        folder.mkdir()
        (folder / IMAGE).write_bytes(b"photo" * 16384)
        manifest = dict(analysisId=folder.name, analysisFile=IMAGE)
        (folder / "manifest.json").write_text(json.dumps(manifest) + " " * 65536)
        return folder

    def capture(self, streaming):
        def read(source):
            with tarfile.open(fileobj=source) as archive:
                members = {}
                for member in archive:
                    self.assertNotIn(member.name, members)
                    members[member.name] = archive.extractfile(member).read() if member.isfile() else None
                return members

        if streaming:
            stream = io.BytesIO()
            with job.FileTar.open(fileobj=stream, mode="w|") as archive:
                job.write_files(archive)
            stream.seek(0)
            return read(stream)
        with job.file_snapshot(self.work) as source:
            return read(source)

    def check_survivor(self, streaming):
        with patch.object(job, "write_files", wraps=job.write_files) as traverse:
            entries = self.capture(streaming)
        traverse.assert_called_once()
        expected = {VOLUME + "/" + self.keep.name: None}
        for member in self.keep.iterdir():
            expected[f"{VOLUME}/{self.keep.name}/{member.name}"] = member.read_bytes()
        self.assertEqual({k: v for k, v in entries.items() if k.startswith(VOLUME + "/")}, expected)
        self.assertEqual(entries[".env"], b"fixture")
        self.assertEqual(entries["repo_analysis_logs/tail"], b"after jobs")
        self.assertEqual(list(self.work.iterdir()), [])

    def test_multiple_listed_jobs_expire_before_stat_and_open_in_one_traversal(self):
        original, opening, lookup = job.add_child, os.open, os.stat
        for streaming in (False, True):
            with self.subTest(streaming=streaming):
                pending = {self.create(i).name for i in (1, 2, 6, 7)}
                lookups = {name: 0 for name in pending}

                def visit(archive, parent, name, label):
                    if name in (uid(1), uid(6)):
                        shutil.rmtree(self.jobs / name)
                    return original(archive, parent, name, label)

                def race(name, *args, **kwargs):
                    if name in (uid(2), uid(7)):
                        shutil.rmtree(self.jobs / name)
                    return opening(name, *args, **kwargs)

                def check(name, *args, **kwargs):
                    if name in pending:
                        self.assertFalse(kwargs["follow_symlinks"])
                        self.assertTrue(os.path.samestat(os.fstat(kwargs["dir_fd"]), self.jobs.stat()))
                        lookups[name] += 1
                    return lookup(name, *args, **kwargs)

                with (patch.object(job, "add_child", visit), patch.object(os, "open", race),
                      patch.object(os, "stat", check)):
                    self.check_survivor(streaming)
                self.assertEqual(lookups, dict.fromkeys(pending, 2))
                self.assertEqual(list(self.jobs.iterdir()), [self.keep])

    def test_deletion_mid_read_discards_directory_and_every_member(self):
        addfile = tarfile.TarFile.addfile
        for streaming in (False, True):
            with self.subTest(streaming=streaming):
                targets = {}
                for i, member in enumerate((IMAGE, "manifest.json", "notes"), 1):
                    folder = self.create(i)
                    (folder / "notes").write_bytes(b"x" * 65536)
                    targets[f"{VOLUME}/{folder.name}/{member}"] = folder
                copied = []

                def inject(archive, member, data=None):
                    copied.append(member.name)
                    if member.name in targets:
                        read = data.read

                        def remove(size):
                            block = read(size)
                            if member.name in targets:
                                self.assertTrue(0 < len(block) < member.size)
                                shutil.rmtree(targets.pop(member.name))
                            return block

                        data.read = remove
                    return addfile(archive, member, data)

                with patch.object(tarfile.TarFile, "addfile", inject):
                    self.check_survivor(streaming)
                self.assertFalse(targets)
                self.assertEqual(copied.count(f"{VOLUME}/{self.keep.name}/manifest.json"), 1)

    def test_expiry_after_member_checks_discards_the_complete_job(self):
        check = job.check_manifest_images
        for streaming in (False, True):
            with self.subTest(streaming=streaming):
                folder = self.create(1)

                def expire(manifest, name, children):
                    check(manifest, name, children)
                    if name == folder.name:
                        shutil.rmtree(folder)

                with patch.object(job, "check_manifest_images", expire):
                    self.check_survivor(streaming)
                self.assertFalse(folder.exists())

    def test_first_publication_retries_only_the_pinned_job(self):
        listing = os.listdir
        for streaming in (False, True):
            with self.subTest(streaming=streaming):
                folder = self.create(1)
                manifest = folder / "manifest.json"
                manifest.rename(folder / "pending")

                def publish(fd):
                    children = listing(fd)
                    if "pending" in children:
                        (folder / "pending").replace(manifest)
                    return children

                with (patch.object(os, "listdir", publish),
                      patch.object(job, "write_files", wraps=job.write_files) as traverse):
                    entries = self.capture(streaming)
                traverse.assert_called_once()
                self.assertEqual(entries[f"{VOLUME}/{folder.name}/manifest.json"], manifest.read_bytes())
                shutil.rmtree(folder)

    def test_surviving_job_must_be_valid(self):
        for streaming in (False, True):
            for failure in ("manifest", "image", "invalid", "link"):
                with self.subTest(streaming=streaming, failure=failure):
                    folder = self.create(1)
                    if failure == "invalid":
                        (folder / "manifest.json").write_text("{")
                    elif failure == "manifest":
                        (folder / "manifest.json").unlink()
                    else:
                        (folder / IMAGE).unlink()
                        if failure == "link":
                            (folder / IMAGE).symlink_to(self.keep / IMAGE)
                    error = BlockingIOError if failure in ("manifest", "image") else ValueError
                    with self.assertRaises(error):
                        self.capture(streaming)
                    shutil.rmtree(folder)

    def test_replacement_and_unexpected_errors_are_never_cleanup(self):
        addfile = tarfile.TarFile.addfile
        for streaming in (False, True):
            for failure in ("directory", "link", "io"):
                with self.subTest(streaming=streaming, failure=failure):
                    folder = self.create(1)

                    def inject(archive, member, data=None):
                        addfile(archive, member, data)
                        if member.name == f"{VOLUME}/{folder.name}/manifest.json":
                            shutil.rmtree(folder)
                            if failure == "io":
                                raise OSError(errno.EIO, "read failed")
                            if failure == "link":
                                folder.symlink_to(self.keep)
                            else:
                                self.create(1)

                    error = {"io": OSError, "link": ValueError, "directory": RuntimeError}[failure]
                    with patch.object(tarfile.TarFile, "addfile", inject), self.assertRaises(error) as raised:
                        self.capture(streaming)
                    if failure == "io":
                        self.assertEqual(raised.exception.errno, errno.EIO)
                    elif failure == "link":
                        folder.unlink()
                    else:
                        shutil.rmtree(folder)
