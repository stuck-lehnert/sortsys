#!/usr/bin/env python3
"""Run session and business workflows against disposable Zero Trust APIs."""

import argparse
from pathlib import Path
import secrets
import subprocess

from native_test_fixture import ROOT, isolated_services


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("api", type=Path, help="Path to the isolated-api example executable")
    parser.add_argument("store", type=Path, help="Path to the sortsys-duckdb executable")
    parser.add_argument("--extensions", type=Path, required=True)
    parser.add_argument("--client", type=Path, help="Built webapp client directory")
    parser.add_argument("--chromium", type=Path)
    parser.add_argument("--bun", default="bun")
    parser.add_argument(
        "--scenario",
        choices=("all", "session", "project", "offer-retirement", "project-api", "project-events-api"),
        default="all",
        help="project-api uses the same client logic without Chromium or the SPA proxy",
    )
    parser.add_argument(
        "--revoke-on-peer", action="store_true",
        help="Revoke the offer deletion grant on a second API while Chromium has the confirmation open",
    )
    parser.add_argument("--timeout", type=int, default=300, help="Timeout per phase in seconds")
    args = parser.parse_args()

    if args.revoke_on_peer and args.scenario != "offer-retirement":
        parser.error("--revoke-on-peer requires --scenario offer-retirement")

    direct = args.scenario in ("project-api", "project-events-api")
    if not direct:
        if args.client is None or not (args.client / "index.html").is_file():
            parser.error("Browser scenarios need --client with a built SPA index.html")
    if args.timeout <= 0:
        parser.error("The test timeout must be positive")

    operator_password = secrets.token_urlsafe(32)
    with isolated_services(
        args.api, args.store, args.extensions, args.bun, operator_password,
        replicas=2 if args.revoke_on_peer else 1,
    ) as (_, env, endpoints):
        env.update({
            "SORTSYS_AUTH_E2E_API": endpoints[0],
            "SORTSYS_AUTH_E2E_OPERATOR_PASSWORD": operator_password,
            "SORTSYS_AUTH_E2E_USERNAME": "builder@browser-auth-test",
            "SORTSYS_AUTH_E2E_PASSWORD": secrets.token_urlsafe(32),
            "SORTSYS_AUTH_E2E_SCENARIO": args.scenario,
        })
        env.pop("SORTSYS_AUTH_E2E_REVOKE_API", None)
        if args.scenario == "offer-retirement":
            env["SORTSYS_AUTH_E2E_OFFER_TITLE"] = "Dachsanierung – Löschprüfung"
        if args.revoke_on_peer:
            env["SORTSYS_AUTH_E2E_REVOKE_API"] = endpoints[1]
            env["SORTSYS_E2E_BUN"] = args.bun
        print(f"Session fixture: {len(endpoints)} disposable API instance(s) ready", flush=True)

        webapp = ROOT / "sortsys-webapp-v2"
        subprocess.run(
            [args.bun, "scripts/e2e/prepareAuthOwner.ts"],
            cwd=webapp, env=env, check=True, timeout=args.timeout,
        )

        del env["SORTSYS_AUTH_E2E_OPERATOR_PASSWORD"]
        if direct:
            command = [args.bun, "scripts/e2e/projectCreation.native.ts"]
        else:
            env["SORTSYS_E2E_APPLICATION_BUILD"] = str(args.client.resolve())
            if args.chromium:
                env["SORTSYS_E2E_CHROMIUM"] = str(args.chromium.resolve())
            command = ["node", "scripts/e2e/authSession.browser.mjs"]
        subprocess.run(command, cwd=webapp, env=env, check=True, timeout=args.timeout)


if __name__ == "__main__":
    main()
