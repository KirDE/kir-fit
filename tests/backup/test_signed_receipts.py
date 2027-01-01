"""Synthetic Ed25519 identities, ciphertexts and FTPS transfers only."""

from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job

TAKEN = datetime(2027, 3, 10, 3, 7, tzinfo=timezone.utc)
STAMP = TAKEN.strftime(job.STAMP)
SIDE = job.receipt_name(STAMP)
CONFIG = dict(tasks="/Storage/Backups/OpenClaw/telegram/-1/2/tasks",
              host="example.invalid", user="fixture", password="fixture")


class SignedReceipts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.enterContext(patch.object(job, "STATE", self.state / "last-success.json"))
        self.local = self.state / "receipts" / SIDE
        self.private = self.state / "receipt-key.pem"
        self.export = self.state / "receipt-key.pub"
        self.pair = [self.root / name for name in job.archive_names(STAMP)]
        for path in self.pair:
            path.write_bytes(os.urandom(256))
        self.ftp = self.enterContext(patch.object(job.ftplib, "FTP_TLS")).return_value.__enter__.return_value
        self.remote = {}
        self.mark = Mock()
        self.ftp.storbinary.side_effect = self.store
        self.ftp.retrbinary.side_effect = self.retrieve
        self.ftp.rename.side_effect = self.rename

    def store(self, command, source):
        self.remote[command.removeprefix("STOR ")] = source.read()

    def retrieve(self, command, callback):
        data = self.remote[command.removeprefix("RETR ")]
        callback(data[:13])
        callback(data[13:])

    def rename(self, old, new):
        self.assertEqual(self.ftp.retrbinary.call_count, 3)
        self.assertEqual(self.local.read_bytes(), self.remote.get(SIDE, self.remote.get(SIDE + ".part")))
        self.remote[new] = self.remote.pop(old)

    def transfer(self):
        return job.transfer(CONFIG, self.pair, TAKEN, self.mark, signer=job.signing_key())

    def test_service_signs_verified_pair_and_preserves_status_schema(self):
        class Clock(datetime):
            @classmethod
            def now(cls, tz):
                return TAKEN

        self.addCleanup(os.umask, os.umask(0o077))
        (self.root / "nas.json").write_text(json.dumps(CONFIG))
        with (patch.dict(os.environ, CREDENTIALS_DIRECTORY=str(self.root)),
              patch.object(job.sp, "check_output", return_value=b"tmpfs\n"),
              patch.object(job, "datetime", Clock),
              patch.object(job, "archives", return_value=self.pair)):
            job.run(self.mark)
        self.mark.assert_called_once_with()
        self.assertEqual(set(self.remote), {SIDE, *(p.name for p in self.pair)})
        self.assertEqual(self.local.read_bytes(), self.remote[SIDE])
        records = [dict(name=p.name, bytes=p.stat().st_size,
                        sha256=hashlib.sha256(p.read_bytes()).hexdigest()) for p in self.pair]
        self.assertEqual(json.loads(job.STATE.read_bytes()), dict(takenAt=TAKEN.isoformat(), archives=records))
        envelope = json.loads(self.remote[SIDE])
        self.assertEqual(envelope["manifest"], dict(domain=job.RECEIPT_DOMAIN, stamp=STAMP, archives=records))
        public = serialization.load_pem_public_key(self.export.read_bytes())
        public.verify(bytes.fromhex(envelope["signature"]), job.canonical(envelope["manifest"]))
        for file in (self.local, self.private, self.export, job.STATE):
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.local.parent.stat().st_mode & 0o777, 0o700)

    def test_persistent_identity_rejects_replacement_and_loss(self):
        original = job.public_pem(job.signing_key().public_key())
        self.assertEqual(job.public_pem(job.signing_key().public_key()), original)
        self.private.chmod(0o644)
        with self.assertRaises(PermissionError):
            job.signing_key()
        self.private.chmod(0o600)
        other = Ed25519PrivateKey.generate()
        self.private.write_bytes(other.private_bytes(serialization.Encoding.PEM,
                                                     serialization.PrivateFormat.PKCS8,
                                                     serialization.NoEncryption()))
        with self.assertRaises(ValueError):
            job.signing_key()
        self.export.write_bytes(job.public_pem(other.public_key()))
        with self.assertRaises(ValueError):
            job.signing_key()
        self.private.unlink()
        with self.assertRaises(FileNotFoundError):
            job.signing_key()
        self.export.unlink()
        with self.assertRaises(FileNotFoundError):
            job.signing_key()
        self.assertFalse(self.private.exists())

    def test_offline_cli_after_host_loss_requires_pinned_key_receipt_and_trusted_stamp(self):
        self.transfer()
        pin = self.root / "offline.pub"
        pin.write_bytes(self.export.read_bytes())
        sidecar = self.root / SIDE
        sidecar.write_bytes(self.remote[SIDE])
        self.private.unlink()
        self.export.unlink()
        self.local.unlink()

        def verify(stamp=STAMP):
            return subprocess.run([sys.executable, "-I", "-B", job.__file__, "verify",
                                   "--stamp", stamp, "--public-key", pin, "--receipt", sidecar,
                                   "--directory", self.root], capture_output=True, check=False)

        self.assertEqual(verify().returncode, 0)
        self.assertNotEqual(verify("20270311T030700Z").returncode, 0)
        self.assertNotEqual(verify("latest").returncode, 0)
        sidecar.write_bytes(self.remote[SIDE][:-8])
        self.assertNotEqual(verify().returncode, 0)
        sidecar.unlink()
        self.assertNotEqual(verify().returncode, 0)
        sidecar.write_bytes(self.remote[SIDE])
        pin.write_bytes(job.public_pem(Ed25519PrivateKey.generate().public_key()))
        self.assertNotEqual(verify().returncode, 0)
        pin.unlink()
        self.assertNotEqual(verify().returncode, 0)

    def test_each_ciphertext_is_required_and_checked_before_success(self):
        self.transfer()
        for path in self.pair:
            original = path.read_bytes()
            for data in (original[:-1], original + b"x", bytes([original[0] ^ 1]) + original[1:]):
                path.write_bytes(data)
                with self.assertRaises(ValueError):
                    job.verify_pair(STAMP, self.export, self.local, self.root)
            path.unlink()
            with self.assertRaises(FileNotFoundError):
                job.verify_pair(STAMP, self.export, self.local, self.root)
            saved = self.root / "saved"
            saved.write_bytes(original)
            path.symlink_to(saved)
            with self.assertRaises(OSError):
                job.verify_pair(STAMP, self.export, self.local, self.root)
            path.unlink()
            path.write_bytes(original)

    def test_rejects_forged_hash_and_even_signed_wrong_domain_or_composition(self):
        self.transfer()
        key = job.signing_key()
        envelope = json.loads(self.remote[SIDE])
        envelope["manifest"]["archives"][0]["sha256"] = "0" * 64
        self.local.write_bytes(job.canonical(envelope) + b"\n")
        with self.assertRaises(InvalidSignature):
            job.verify_pair(STAMP, self.export, self.local, self.root)
        for mutate in (lambda body: body.update(domain="other"),
                       lambda body: body["archives"].reverse(),
                       lambda body: body["archives"].pop(),
                       lambda body: body["archives"][0].update(name="../other"),
                       lambda body: body["archives"][1].update(bytes=True)):
            body = json.loads(self.remote[SIDE])["manifest"]
            mutate(body)
            signature = key.sign(job.canonical(body)).hex()
            self.local.write_bytes(job.canonical(dict(manifest=body, signature=signature)) + b"\n")
            with self.assertRaises(ValueError):
                job.verify_pair(STAMP, self.export, self.local, self.root)

    def test_signature_readback_and_durability_failures_prevent_publication_and_retention(self):
        job.signing_key()
        bad = json.loads(job.signed_receipt(job.signing_key(), STAMP, [
            dict(name=p.name, bytes=1, sha256="0" * 64) for p in self.pair]))
        bad["signature"] = "00" * 64

        def corrupt(command, consume):
            if command.endswith(SIDE + ".part"):
                consume(self.remote[SIDE + ".part"][:-1])
            else:
                self.retrieve(command, consume)

        for failure, error in (
                (patch.object(job, "signed_receipt", return_value=job.canonical(bad) + b"\n"), InvalidSignature),
                (patch.object(self.ftp, "retrbinary", side_effect=corrupt), ValueError),
                (patch.object(job.os, "fsync", side_effect=OSError), OSError)):
            with failure, self.assertRaises(error):
                self.transfer()
            self.assertFalse(self.local.exists())
            self.ftp.rename.assert_not_called()
            self.ftp.mlsd.assert_not_called()
            self.mark.assert_not_called()
        job.write_state(self.local, b"existing")
        with self.assertRaises(FileExistsError):
            self.transfer()
        self.assertEqual(self.local.read_bytes(), b"existing")
        self.ftp.rename.assert_not_called()
        self.ftp.mlsd.assert_not_called()

    def test_failed_rename_does_not_rotate_and_marker_precedes_retention(self):
        self.ftp.rename.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            self.transfer()
        self.mark.assert_not_called()
        self.ftp.mlsd.assert_not_called()
        self.local.unlink()
        self.ftp.reset_mock()
        self.ftp.rename.side_effect = self.rename

        def interrupted():
            self.mark.assert_called_once_with()
            raise TimeoutError

        self.ftp.mlsd.side_effect = interrupted
        with self.assertRaises(TimeoutError):
            self.transfer()
        self.assertEqual(self.local.read_bytes(), self.remote[SIDE])

    def test_retention_uses_exact_owned_names_dates_and_types(self):
        job.signing_key()
        cutoff = TAKEN - timedelta(days=30)
        boundary = cutoff.strftime(job.STAMP)
        old = (cutoff - timedelta(seconds=1)).strftime(job.STAMP)
        expired = job.receipt_name(old)
        keep = [expired + ".part", expired.upper(), job.receipt_name(boundary),
                job.receipt_name("20270230T000000Z"), "other.json"]
        for name in [expired, *keep]:
            job.write_state(self.local.parent / name, b"fixture")
        link = self.local.parent / job.receipt_name("20270101T000000Z")
        link.symlink_to(self.local.parent / "other.json")
        self.ftp.mlsd.side_effect = [
            [(stamp, {"type": "dir"}) for stamp in (old, boundary, "20270230T000000Z")],
            [(name, {"type": "file"}) for name in [expired, *keep]] + [(expired, {"type": "dir"})]]
        self.transfer()
        self.ftp.delete.assert_called_once_with(old + "/" + expired)
        self.assertFalse((self.local.parent / expired).exists())
        self.assertTrue(link.is_symlink())
        for name in keep:
            self.assertEqual((self.local.parent / name).read_bytes(), b"fixture")
        self.assertEqual(self.local.read_bytes(), self.remote[SIDE])
