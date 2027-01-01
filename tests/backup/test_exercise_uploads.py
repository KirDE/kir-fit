"""Both files-archive paths must ignore only the private Multer staging root."""

import io
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job

STAGING = ".kir-fit-exercise-staging-v1"


class ExerciseUploads(unittest.TestCase):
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
        for name in job.NAMES:
            (root / name / "_data").mkdir(parents=True)
        self.uploads = root / "repo_uploads/_data"
        self.staging = self.uploads / STAGING
        self.other = root / "repo_analysis_logs/_data" / STAGING

    def capture(self, streaming):
        def read(source):
            with tarfile.open(fileobj=source) as archive:
                return {m.name: archive.extractfile(m).read() if m.isfile() else None
                        for m in archive}

        if streaming:
            buffer = io.BytesIO()
            with job.FileTar.open(fileobj=buffer, mode="w|") as archive:
                job.write_files(archive)
            buffer.seek(0)
            return read(buffer)
        with job.file_snapshot(self.work) as source:
            return read(source)

    def test_active_upload_is_never_read_and_publication_is_complete(self):
        self.staging.mkdir(mode=0o700)
        (self.uploads / "existing.jpg").write_bytes(b"existing")
        for directory in (self.uploads / "nested" / STAGING, self.other,
                          self.uploads / (STAGING + "-old")):
            directory.mkdir(parents=True)
            (directory / "keep").write_bytes(b"keep")

        original = job.add_child
        for streaming in (False, True):
            with self.subTest(streaming=streaming):
                pending = self.staging / "active"
                pending.write_bytes(b"first")
                public = self.uploads / f"complete-{streaming}.jpg"

                def concurrent(archive, parent, name, label):
                    if label == "repo_uploads/" + STAGING:
                        with pending.open("ab") as file:
                            file.write(b"second")
                        result = original(archive, parent, name, label)
                        pending.replace(public)
                        return result
                    return original(archive, parent, name, label)

                with patch.object(job, "add_child", concurrent):
                    entries = self.capture(streaming)
                self.assertFalse(any(p == "repo_uploads/" + STAGING or
                                     p.startswith("repo_uploads/" + STAGING + "/") for p in entries))
                self.assertEqual(entries["repo_uploads/existing.jpg"], b"existing")
                self.assertEqual(entries[f"repo_uploads/nested/{STAGING}/keep"], b"keep")
                self.assertEqual(entries[f"repo_analysis_logs/{STAGING}/keep"], b"keep")
                self.assertEqual(entries[f"repo_uploads/{STAGING}-old/keep"], b"keep")
                label = "repo_uploads/" + public.name
                if label in entries:
                    self.assertEqual(entries[label], b"firstsecond")
                self.assertEqual(self.capture(streaming)[label], b"firstsecond")

    def test_reserved_name_must_be_a_real_directory(self):
        for streaming in (False, True):
            with self.subTest(streaming=streaming):
                self.staging.symlink_to(self.work, target_is_directory=True)
                with self.assertRaises(ValueError):
                    self.capture(streaming)
                self.staging.unlink()
                self.staging.write_bytes(b"existing")
                with self.assertRaises(ValueError):
                    self.capture(streaming)
                self.assertEqual(self.staging.read_bytes(), b"existing")
                self.staging.unlink()
