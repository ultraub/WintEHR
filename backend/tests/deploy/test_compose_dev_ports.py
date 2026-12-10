"""docker-compose.yml: dev-profile ports bind to loopback unless DEV_BIND_ADDR says otherwise.

The dev profile publishes Redis, Postgres, HAPI, the backend and the Vite dev
server for local tooling. Those used to listen on every interface, so a dev
box on a classroom or cloud network exposed an unauthenticated HAPI and a
Postgres with the example password. These tests read the compose file as
written (no Docker needed) and, when the Docker CLI is present, also check
the real ``docker compose config`` output.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parents[3]
COMPOSE_FILE = REPO / "docker-compose.yml"
SERVICES = yaml.safe_load(COMPOSE_FILE.read_text(encoding="utf-8"))["services"]

DEV_PUBLISHERS = {"redis-dev", "postgres-dev", "hapi-fhir-dev", "backend-dev", "frontend-dev"}
DEV_ENTRY = re.compile(r"\$\{DEV_BIND_ADDR:-127\.0\.0\.1\}:\$\{(?P<var>[A-Z_]+_PORT):-(?P<port>\d+)\}:(?P<target>\d+)")


def _publishers(profile):
    return {
        name: svc["ports"] for name, svc in SERVICES.items()
        # A service with no profiles key runs under every profile.
        if svc.get("ports") and (not svc.get("profiles") or profile in svc["profiles"])
    }


def test_dev_profile_publishes_the_same_five_services_as_before():
    assert set(_publishers("dev")) == DEV_PUBLISHERS


def test_every_dev_mapping_reads_dev_bind_addr_with_a_loopback_default():
    for name, entries in _publishers("dev").items():
        for entry in entries:
            assert DEV_ENTRY.fullmatch(str(entry)), (name, entry)


def test_default_host_ports_are_unchanged():
    got = {}
    for name, entries in _publishers("dev").items():
        m = DEV_ENTRY.fullmatch(entries[0])
        got[name] = (m.group("var"), m.group("port"), m.group("target"))
    assert got == {
        "redis-dev": ("REDIS_PORT", "6379", "6379"),
        "postgres-dev": ("POSTGRES_PORT", "5432", "5432"),
        "hapi-fhir-dev": ("HAPI_FHIR_PORT", "8888", "8080"),
        "backend-dev": ("BACKEND_PORT", "8000", "8000"),
        "frontend-dev": ("FRONTEND_PORT", "3000", "3000"),
    }


def test_prod_publishes_only_nginx_and_dicom_stays_on_literal_loopback():
    assert set(_publishers("prod")) == {"nginx"}
    # nginx stays on every interface, with its own port variables.
    assert _publishers("prod")["nginx"] == ["${HTTP_PORT:-80}:80", "${HTTPS_PORT:-443}:443"]
    dicom = _publishers("dicom")
    assert set(dicom) == {"ldap", "db", "arc"}
    for name, entries in dicom.items():
        assert all(str(e).startswith("127.0.0.1:") for e in entries), name


def test_dev_bind_addr_is_used_only_by_dev_services():
    for name, svc in SERVICES.items():
        text = json.dumps(svc)
        if "DEV_BIND_ADDR" in text:
            assert name in DEV_PUBLISHERS, name


def test_env_example_documents_dev_bind_addr_commented_out():
    lines = (REPO / ".env.example").read_text(encoding="utf-8").splitlines()
    assert "# DEV_BIND_ADDR=0.0.0.0" in lines
    assert not any(line.startswith("DEV_BIND_ADDR=") for line in lines)


def test_docs_say_to_bracket_an_ipv6_address():
    # Compose's own short syntax writes an IPv6 host address in brackets
    # ("[::1]:8888:8080"), so the docs show the bracketed form.
    for path in (".env.example", "docs/CONFIGURATION.md", "docs/DEPLOYMENT.md"):
        assert "DEV_BIND_ADDR=[::]" in (REPO / path).read_text(encoding="utf-8"), path


# --------------------------------------------------------------------------
# Cross-check against the real CLI when it is installed (CI runners have it)
# --------------------------------------------------------------------------


def _docker_compose_ports(tmp_path, extra_env):
    if shutil.which("docker") is None:
        pytest.skip("Docker CLI not installed; the file checks above still ran")
    if subprocess.run(["docker", "compose", "version"], capture_output=True).returncode != 0:
        pytest.skip("docker compose plugin not available")
    empty_env = tmp_path / "empty.env"
    empty_env.write_text("", encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.endswith("_PORT") and k != "DEV_BIND_ADDR"}
    env.update(extra_env)
    out = subprocess.run(
        [
            "docker", "compose", "--project-directory", str(REPO), "-f", str(COMPOSE_FILE),
            "--env-file", str(empty_env), "--profile", "dev", "config", "--format", "json",
        ],
        capture_output=True, text=True, env=env, cwd=str(REPO),
    )
    assert out.returncode == 0, out.stderr
    services = json.loads(out.stdout)["services"]
    return {name: [p.get("host_ip") for p in svc.get("ports") or []] for name, svc in services.items() if svc.get("ports")}


@pytest.mark.parametrize(
    "extra_env, expected",
    [
        ({}, "127.0.0.1"),
        ({"DEV_BIND_ADDR": ""}, "127.0.0.1"),
        ({"DEV_BIND_ADDR": "0.0.0.0"}, "0.0.0.0"),
        ({"DEV_BIND_ADDR": "[::]"}, "::"),
    ],
    ids=["unset", "empty", "all-interfaces", "ipv6-all"],
)
def test_docker_compose_binds_where_the_file_says(tmp_path, extra_env, expected):
    got = _docker_compose_ports(tmp_path, extra_env)
    assert set(got) == DEV_PUBLISHERS
    assert all(ips == [expected] for ips in got.values()), got


# --------------------------------------------------------------------------
# The loopback promise has a Docker Engine floor
# --------------------------------------------------------------------------


def test_docs_name_the_docker_28_floor_for_loopback_ports():
    # On Linux, Engine before 28.0.0 lets a machine on the same network
    # segment reach ports published to 127.0.0.1, so "reachable from the
    # machine running Docker and nowhere else" is only true from 28.0.0 or
    # behind a firewall rule. Every place that makes the promise says so.
    for path in ("docs/DEPLOYMENT.md", "docs/SECURITY.md", "docs/CONFIGURATION.md", ".env.example"):
        text = (REPO / path).read_text(encoding="utf-8")
        assert "28.0.0" in text, path
        assert "same network segment" in text or "same network" in text, path
