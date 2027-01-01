"""PG15 archive composition and FTPS trust tests with disposable fixtures."""

import json
import ssl
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job


class PortableDump(unittest.TestCase):
    public = b"6; 2615 2200 SCHEMA - public pg_database_owner\n"
    objects = (b"7; 2615 16386 SCHEMA - prisma postgres\n"
               b"215; 1259 16387 TABLE prisma meta postgres\n"
               b"216; 1259 16390 TABLE public Fit Test postgres\n"
               b"3345; 0 16387 TABLE DATA prisma meta postgres\n"
               b"3346; 0 16390 TABLE DATA public Fit Test postgres\n")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        popen = self.enterContext(patch.object(job.sp, "Popen"))
        self.session = popen.return_value.__enter__.return_value
        self.session.returncode = 0
        self.session.communicate.return_value = ('{"public.Fit Test":1,"prisma.meta":1}\n0\n', None)
        self.excluded = ["unrelated", 'strange".*Name']
        self.source = [15, "15/main", "5433", "fit_prod", "postgres", True, False, "snapshot-id"]
        self.command = self.enterContext(patch.object(job.sp, "run", side_effect=self.invoke))
        self.redump = self.enterContext(patch.object(job.sp, "check_call", side_effect=self.write_dump))
        self.final_toc = self.objects.replace(b"3346;", b"3370;")
        self.ddl = b"CREATE SCHEMA prisma;\n"

    def invoke(self, cmd, **kwargs):
        if cmd[0].name == "pg_dump":
            kwargs["stdout"].write(b"reference")
        elif "--list" in cmd:
            data = kwargs["stdin"].read()
            entries = self.public + self.objects if data == b"reference" else self.final_toc
            kwargs["stdout"].write(b"; Selected TOC Entries:\n" + entries)
        else:
            self.assertIn("--schema-only", cmd)
            self.assertIn("--file=-", cmd)
            source = kwargs["stdin"].read()
            kwargs["stdout"].write(b"CREATE SCHEMA public;\n" if source == b"reference" else self.ddl)

    def write_dump(self, cmd, **kwargs):
        self.session.communicate.assert_not_called()
        self.assertIn("pg_namespace", self.session.stdin.write.call_args.args[0])
        self.assertEqual(cmd[cmd.index("--snapshot") + 1], "snapshot-id")
        self.assertEqual(cmd[0], job.PG_BIN / "pg_dump")
        self.assertIn("--format=custom", cmd)
        self.assertFalse(any(arg.startswith("--schema=") for arg in cmd[1:]))
        self.assertEqual(kwargs["user"], "postgres")
        kwargs["stdout"].write(b"portable")

    def dump(self):
        self.session.stdout.readline.side_effect = [json.dumps(self.source), json.dumps(self.excluded)]
        return job.database(self.work)

    def test_scoped_portable_archive_and_digest(self):
        dump, controls = self.dump()
        self.assertEqual(dump.read_bytes(), b"portable")
        self.assertEqual(job.digest(dump), json.loads(controls.read_bytes())["sha256"])
        cmd = self.redump.call_args.args[0]
        self.assertIn('--exclude-schema="unrelated"', cmd)
        self.assertIn('--exclude-schema="strange"".*Name"', cmd)

    def test_no_other_schemas_and_nondefault_public_owner(self):
        self.excluded = []
        self.final_toc += self.public.replace(b"pg_database_owner", b"fit_owner")
        self.ddl += b"-- *not* creating schema, since initdb creates it\n"
        self.dump()
        self.assertFalse(any(a.startswith("--exclude-schema=") for a in self.redump.call_args.args[0][1:]))

    def test_foreign_object_rejected(self):
        self.final_toc += b"217; 1259 16395 TABLE unrelated excluded postgres\n"
        with self.assertRaises(ValueError):
            self.dump()

    def test_missing_table_data_rejected(self):
        self.final_toc = self.objects.split(b"3346;")[0]
        with self.assertRaises(ValueError):
            self.dump()

    def test_recreation_rejected_even_with_matching_toc(self):
        self.ddl += b"CREATE SCHEMA public;\n"
        with self.assertRaises(ValueError):
            self.dump()


def issue(key, issuer, signing_key, *, ca=False, expired=False):
    now = datetime.now(timezone.utc)
    subject = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "server.invalid")])
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(issuer or subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=2))
            .not_valid_after(now + timedelta(days=-1 if expired else 1))
            .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
            .sign(signing_key, hashes.SHA256()))
    return cert.public_bytes(serialization.Encoding.PEM).decode("ascii")


class LeafTrust(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ca_key = ec.generate_private_key(ec.SECP256R1())
        cls.ca = issue(ca_key, None, ca_key, ca=True)
        issuer = x509.load_pem_x509_certificate(cls.ca.encode()).subject
        cls.key = ec.generate_private_key(ec.SECP256R1())
        cls.pem = issue(cls.key, issuer, ca_key)
        cls.renewed = issue(cls.key, issuer, ca_key)
        cls.expired = issue(cls.key, issuer, ca_key, expired=True)
        cls.der = ssl.PEM_cert_to_DER_cert(cls.pem)

    def handshake(self, pin, presented):
        context, _ = job.pinned_context(pin)
        server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        with tempfile.TemporaryDirectory(dir="/dev/shm") as tmp:
            bundle = Path(tmp) / "fixture.pem"
            bundle.write_bytes(presented.encode() + self.key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption()))
            server.load_cert_chain(bundle)
        to_client, to_server = ssl.MemoryBIO(), ssl.MemoryBIO()
        client_out, server_out = ssl.MemoryBIO(), ssl.MemoryBIO()
        client = context.wrap_bio(to_client, client_out, server_hostname="different.invalid")
        remote = server.wrap_bio(to_server, server_out, server_side=True)
        for _ in range(10):
            for peer, output, incoming in ((client, client_out, to_server),
                                           (remote, server_out, to_client)):
                try:
                    peer.do_handshake()
                except ssl.SSLWantReadError:
                    pass
                incoming.write(output.read())
            if client.version() and remote.version():
                return client.getpeercert(binary_form=True)
        self.fail("TLS handshake did not finish")

    def test_only_exact_leaf_trusted_even_with_name_mismatch(self):
        with patch.object(ssl, "create_default_context", side_effect=AssertionError):
            context, der = job.pinned_context(self.pem)
            self.assertEqual(der, self.der)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            self.assertFalse(context.check_hostname)
            self.assertTrue(context.verify_flags & ssl.VERIFY_X509_PARTIAL_CHAIN)
            self.assertEqual(context.cert_store_stats(), {"x509": 1, "x509_ca": 0, "crl": 0})
            self.assertEqual(self.handshake(self.pem, self.pem), self.der)
        with self.assertRaises(ssl.SSLCertVerificationError):
            self.handshake(self.pem, self.renewed)
        with self.assertRaises(ssl.SSLCertVerificationError):
            self.handshake(self.expired, self.expired)

    def test_reject_ca_chain_invalid_or_empty_pin_without_fallback(self):
        with patch.object(ssl, "create_default_context", side_effect=AssertionError):
            for value in (self.ca, self.pem + self.ca, self.pem + self.pem, "bad", "", None):
                with self.assertRaises(ValueError):
                    job.PinnedFTP(value)

    def test_control_mismatch_prevents_login(self):
        taken = datetime.now(timezone.utc)
        pair = tuple(map(Path, job.archive_names(taken.strftime(job.STAMP))))
        config = dict(tasks="/Storage/Backups/OpenClaw/telegram/-1/2/tasks", host="different.invalid",
                      user="fixture", password="fixture", pinned_leaf_pem=self.pem)

        def connect(client, host, port):
            client.sock = MagicMock()
            client.sock.getpeercert.return_value = ssl.PEM_cert_to_DER_cert(self.renewed)

        with (patch.object(job.PinnedFTP, "connect", connect),
              patch.object(job.ftplib.FTP_TLS, "auth"),
              patch.object(job.PinnedFTP, "quit"),
              patch.object(job.PinnedFTP, "login") as login):
            with self.assertRaises(ssl.SSLCertVerificationError):
                job.transfer(config, pair, taken)
            login.assert_not_called()

    def test_data_connection_checked_before_use(self):
        client = job.PinnedFTP(self.pem)
        conn = MagicMock()
        with patch.object(job.ftplib.FTP_TLS, "ntransfercmd", return_value=(conn, 12)):
            with self.assertRaises(RuntimeError):
                client.ntransfercmd("MLSD")
            client._prot_p = True
            conn.getpeercert.return_value = self.der
            self.assertEqual(client.ntransfercmd("STOR file"), (conn, 12))
            conn.getpeercert.return_value = ssl.PEM_cert_to_DER_cert(self.renewed)
            with self.assertRaises(ssl.SSLCertVerificationError):
                client.ntransfercmd("RETR file")
            conn.close.assert_called_once()
