"""Disposable PostgreSQL 15 + GPG restore drill. Run as an unprivileged user."""

import json
import os
from pathlib import Path
import subprocess as sp
import sys
import tarfile
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/backup"))
import backup as job

BIN = job.PG_BIN
execute = sp.run


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def exercise(root):
    socket = str(root)
    connection = ["-w", "-h", socket, "-p", "5433", "-U", "postgres"]

    def sql(db, query):
        return execute([BIN / "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", *connection, "-d", db],
                       input=query, text=True, capture_output=True, check=True).stdout.strip()

    sql("postgres", "CREATE DATABASE fit_prod;\nCREATE DATABASE restored;")
    sql("fit_prod", """
        CREATE SCHEMA prisma;
        CREATE TABLE prisma.meta (id int PRIMARY KEY);
        INSERT INTO prisma.meta VALUES (1);
        CREATE TABLE public."Fit Test" (id int PRIMARY KEY);
        INSERT INTO public."Fit Test" VALUES (42);
        CREATE SCHEMA unrelated;
        CREATE TABLE unrelated.excluded (id int);
    """)

    # Export only the disposable public key to the production encryption function.
    home = root / "drill-key"
    home.mkdir()
    gpg = ["/usr/bin/gpg", "--no-options", "--batch", "--homedir", home]
    execute([*gpg, "--pinentry-mode", "loopback", "--passphrase-fd", "0",
             "--quick-generate-key", "Fit disposable drill", "rsa2048", "encr", "1d"],
            input=b"\n", check=True)
    key = root / "recipient.asc"
    execute([*gpg, "--armor", "--output", key, "--export"], check=True)

    work = root / "work"
    work.mkdir()
    env = root / ".env"
    env.write_bytes(b"synthetic configuration\n")
    expected = {".env": env.read_bytes()}
    for name in job.NAMES:
        data = root / name / "_data" / "nested"
        data.mkdir(parents=True)
        sample = os.urandom(128)
        (data / "sample").write_bytes(sample)
        expected[f"{name}/nested/sample"] = sample

    def concurrent_write(cmd, **kwargs):
        if cmd[0] == BIN / "pg_dump":
            sql("fit_prod", 'INSERT INTO public."Fit Test" VALUES (43);')
        return execute(cmd, **kwargs)

    # Only replace host paths and the OS identity. Keep the source checks intact.
    with (patch.object(job, "CONNECTION", [*connection, "-d", "fit_prod"]),
          patch.object(job, "postgres_process", return_value={}),
          patch.object(job, "ENV_FILE", env), patch.object(job, "VOLUMES", root),
          patch.object(job.sp, "run", concurrent_write)):
        db, files = job.archives(work, key, "20270101T030700Z")

    def decrypt(archive):
        out = root / archive.stem
        execute([*gpg, "--output", out, "--decrypt", archive], check=True)
        return tarfile.open(out, "r:")

    with decrypt(files) as bundle:
        actual = {m.name: bundle.extractfile(m).read() for m in bundle if m.isfile()}
        check(actual == expected, "File set or contents differ")
    with decrypt(db) as bundle:
        check(sorted(bundle.getnames()) == ["controls.json", "database.dump"], "Unexpected DB members")
        controls = json.load(bundle.extractfile("controls.json"))
        dump = root / "restored.dump"
        dump.write_bytes(bundle.extractfile("database.dump").read())
    check(job.digest(dump) == controls["sha256"], "Dump digest differs")
    execute([BIN / "pg_restore", *connection, "-d", "restored", "--no-owner", "--no-acl",
             "--single-transaction", "--exit-on-error", dump], check=True)
    counts = job.read_controls(sql("restored", "BEGIN;\n" + job.CONTROLS + "COMMIT;"))
    check(counts == controls["counts"] == {"public.Fit Test": 1, "prisma.meta": 1},
          "Snapshot or restored counts differ")
    check(sql("fit_prod", 'SELECT count(*) FROM public."Fit Test";') == "2", "Missing concurrent write")
    check(sql("restored", 'SELECT id FROM public."Fit Test";') == "42", "Wrong snapshot")
    check(sql("restored", "SELECT to_regnamespace('unrelated') IS NULL;") == "t", "Extra schema")


def main():
    check(os.geteuid() != 0, "Use an unprivileged test account")
    check(sp.check_output(["/usr/bin/stat", "-f", "-c", "%T", "/dev/shm"]) == b"tmpfs\n",
          "A tmpfs is required")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir="/dev/shm") as tmp:
        root = Path(tmp)
        os.environ.clear()
        os.environ.update(HOME=tmp, TMPDIR=tmp, PATH="/usr/bin:/bin", LC_ALL="C")
        data = root / "data"
        ctl = [BIN / "pg_ctl", "-D", data, "-w"]
        execute([BIN / "initdb", "-D", data, "--locale=C", "--encoding=UTF8", "--no-sync",
                 "-U", "postgres", "--auth-local=trust", "--auth-host=reject"], check=True)
        execute([*ctl, "-o", f"-k {tmp} -p 5433 -c listen_addresses='' -c cluster_name=15/main",
                 "start"], check=True)
        try:
            exercise(root)
        finally:
            try:
                execute([*ctl, "-m", "immediate", "stop"], check=True)
            finally:
                if (root / "drill-key").exists():
                    execute(["/usr/bin/gpgconf", "--homedir", root / "drill-key",
                             "--kill", "gpg-agent"], check=True)
    print("Disposable Kir Fit restore passed")


if __name__ == "__main__":
    main()
