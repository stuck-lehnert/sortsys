"""Disposable process fixture for local Zero Trust workflow tests."""

import contextlib
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import selectors
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parent.parent


def api_endpoint(process):
    deadline = time.monotonic() + 30
    pending = b""

    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        while time.monotonic() < deadline:
            if not selector.select(timeout=max(0, deadline - time.monotonic())):
                break

            data = os.read(process.stdout.fileno(), 4096)
            if not data:
                raise RuntimeError("Die isolierte API konnte nicht starten")

            lines = (pending + data).split(b"\n")
            pending = lines.pop()
            for line in lines:
                try:
                    record = json.loads(line)
                except ValueError:
                    print(line.decode(errors="replace"), flush=True)
                    continue

                if not isinstance(record, dict) or "endpoint" not in record:
                    continue

                endpoint = record["endpoint"]
                address = (
                    re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/", endpoint)
                    if isinstance(endpoint, str) else None
                )
                if address is None or int(address[1]) > 65535:
                    raise RuntimeError("Die Test-API muss eine lokale Loopback-Adresse melden")

                return endpoint

    raise RuntimeError("Die isolierte API hat keine Adresse gemeldet")


def preserve_failed_store(directory, destination):
    data = directory / "duckdb"
    if not data.is_dir():
        return

    try:
        destination.mkdir(mode=0o700)
        data.rename(destination / "duckdb")
    except OSError as error:
        print(f"DuckDB-Fehlerstand konnte nicht gesichert werden: {error.strerror}", flush=True)
    else:
        print(f"Geschlossener DuckDB-Fehlerstand: {destination / 'duckdb'}", flush=True)


@contextlib.contextmanager
def isolated_services(api, store, extensions, bun, password, replicas=1, *, failed_store=None):
    auth = runpy.run_path(str(ROOT / "scripts/test-native-auth"))
    admin_hash = subprocess.check_output(
        [bun, "-e", "console.log(await Bun.password.hash(await Bun.stdin.text(), "
         "{algorithm: 'bcrypt', cost: 4}))"],
        input=password,
        text=True,
        timeout=60,
    ).strip()

    with tempfile.TemporaryDirectory(prefix="sortsys-native-fixture-") as temp:
        directory = Path(temp)
        env = auth["case_environment"]({
            **os.environ,
            "SORTSYS_DISPOSABLE_AUTH_TEST": "1",
            "DUCKDB_EXTENSION_DIRECTORY": str(extensions.resolve()),
        }, directory)
        datastore = subprocess.Popen([store.resolve()], env=env, start_new_session=True)
        apis = []
        failed = False

        try:
            auth["wait_for_store"](datastore, env)
            api_env = {
                **env,
                "SORTSYS_ISOLATED_API_CONTROL_URL": env["DUCKDB_CONTROL_URL"],
                "SORTSYS_ISOLATED_API_QUACK_URI": env["DUCKDB_QUACK_URI"],
                "SORTSYS_ISOLATED_API_SERVICE_TOKEN": env["DUCKDB_SERVICE_TOKEN"],
                "SORTSYS_ISOLATED_API_EXTENSIONS": env["DUCKDB_EXTENSION_DIRECTORY"],
                "SORTSYS_ISOLATED_API_JWT_SECRET": secrets.token_urlsafe(32),
                "SORTSYS_ISOLATED_API_ADMIN_HASH": admin_hash,
                "SORTSYS_ISOLATED_API_OFFICE_ORIGIN": "",
            }
            endpoints = []
            for _ in range(replicas):
                process = subprocess.Popen(
                    [api.resolve()], env=api_env, stdout=subprocess.PIPE, start_new_session=True,
                )
                apis.append(process)
                endpoints.append(api_endpoint(process))

            yield directory, env, endpoints
        except (OSError, RuntimeError, subprocess.SubprocessError):
            failed = True
            api_status = [process.poll() for process in apis]
            print(
                f"Prozessstatus vor Aufräumen: API={api_status}, DuckDB={datastore.poll()} (None=läuft)",
                flush=True,
            )
            raise
        finally:
            for process in apis:
                auth["stop"](process)
            auth["stop"](datastore)

            if failed and failed_store is not None:
                preserve_failed_store(directory, failed_store)
