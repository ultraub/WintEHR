"""
scripts/sync-modules.py tests (module platform Phase 3, docs/MODULES.md).

Runs the real script (subprocess, --root against a temp tree skeleton) and
pins the composition contract: an external standalone module vendors into
the right places, both generated registries derive from the composition
file, key mismatches fail loudly, and --reset restores the defaults.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "sync-modules.py"


def make_tree(tmp: Path) -> Path:
    root = tmp / "tree"
    (root / "frontend/src/modules").mkdir(parents=True)
    (root / "backend/api/routers").mkdir(parents=True)
    # a builtin module dir so "builtin" entries can be verified
    (root / "frontend/src/modules/flowsheets").mkdir()
    return root


def make_external(tmp: Path, key: str = "referrals") -> Path:
    src = tmp / f"wintehr-module-{key}"
    (src / "frontend").mkdir(parents=True)
    (src / "backend").mkdir()
    (src / "module.json").write_text(json.dumps({
        "key": key,
        "label": "Referrals",
        "backendTarget": "api/referrals",
        "routers": [{"name": "Referrals", "module": "router",
                     "attr": "router", "tags": ["Referrals"]}],
    }))
    (src / "frontend/index.js").write_text("export default { id: 'referrals' };\n")
    (src / "backend/router.py").write_text("router = None\n")
    return src


def run_sync(root: Path, config: Path | None = None, reset: bool = False):
    cmd = [sys.executable, str(SCRIPT), "--root", str(root)]
    if config:
        cmd += ["--config", str(config)]
    if reset:
        cmd += ["--reset"]
    return subprocess.run(cmd, capture_output=True, text=True)


def test_compose_vendors_and_regenerates_registries(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [
        {"key": "flowsheets", "source": "builtin"},
        {"key": "referrals", "source": str(src)},
    ]}))

    result = run_sync(root, config)
    assert result.returncode == 0, result.stderr

    # Vendored into the composition targets
    assert (root / "frontend/src/modules/referrals/index.js").is_file()
    assert (root / "backend/api/referrals/router.py").is_file()

    # Registries derive from the composition
    fe = (root / "frontend/src/modules/registry.generated.js").read_text()
    assert "import referrals from './referrals';" in fe
    assert "referrals," in fe
    be = (root / "backend/api/routers/modules_generated.py").read_text()
    assert "'referrals':" in be
    assert "'api.referrals.router'" in be
    assert "GENERATED" in fe and "GENERATED" in be


def test_key_mismatch_between_entry_and_module_json_fails_loudly(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path, key="referrals")
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [
        {"key": "not-referrals", "source": str(src)},
    ]}))
    result = run_sync(root, config)
    assert result.returncode != 0
    assert "must agree" in result.stderr


def test_missing_builtin_fails_loudly(tmp_path):
    root = make_tree(tmp_path)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [
        {"key": "nonexistent", "source": "builtin"},
    ]}))
    result = run_sync(root, config)
    assert result.returncode != 0
    assert "not found" in result.stderr


def test_reset_removes_composed_modules_and_generated_files(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    assert run_sync(root, config).returncode == 0

    result = run_sync(root, reset=True)
    assert result.returncode == 0, result.stderr
    # Nothing composed is left behind; the loaders read "no registry" as "no external modules".
    assert not (root / "frontend/src/modules/referrals").exists()
    assert not (root / "backend/api/referrals").exists()
    assert not (root / "frontend/src/modules/registry.generated.js").exists()
    assert not (root / "backend/api/routers/modules_generated.py").exists()
    assert not (root / "wintehr.modules.lock.json").exists()
    # A builtin directory is never touched.
    assert (root / "frontend/src/modules/flowsheets").is_dir()


def test_composed_directories_are_untracked_and_self_describing(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    assert run_sync(root, config).returncode == 0

    for vendored in (root / "frontend/src/modules/referrals", root / "backend/api/referrals"):
        # A directory whose .gitignore is "*" ignores itself, .gitignore included.
        assert "*" in (vendored / ".gitignore").read_text().split()
        marker = json.loads((vendored / ".wintehr-external.json").read_text())
        assert marker["key"] == "referrals" and marker["source"] == str(src)
    lock = json.loads((root / "wintehr.modules.lock.json").read_text())
    assert lock["modules"][0]["frontendDir"] == "frontend/src/modules/referrals"


def test_dropping_a_module_from_the_composition_removes_it(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    assert run_sync(root, config).returncode == 0
    config.write_text(json.dumps({"modules": [{"key": "flowsheets", "source": "builtin"}]}))
    assert run_sync(root, config).returncode == 0
    assert not (root / "frontend/src/modules/referrals").exists()
    assert "referrals" not in (root / "frontend/src/modules/registry.generated.js").read_text()


def test_an_external_module_cannot_take_a_builtin_modules_directory(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path, key="flowsheets")
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "flowsheets", "source": str(src)}]}))
    result = run_sync(root, config)
    assert result.returncode != 0
    assert "builtin module owns this key" in result.stderr
    assert not (root / "frontend/src/modules/flowsheets/index.js").exists()  # untouched


def test_exclude_patterns_and_symlinked_sources(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    # A module directory may link to code that lives elsewhere in its repository.
    shared = tmp_path / "app-src"
    shared.mkdir()
    (shared / "view.ts").write_text("export const view = 1;\n")
    (shared / "view.test.ts").write_text("// not composed\n")
    (src / "frontend/app").symlink_to(shared, target_is_directory=True)
    meta = json.loads((src / "module.json").read_text())
    meta["exclude"] = ["*.test.ts"]
    (src / "module.json").write_text(json.dumps(meta))
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    assert run_sync(root, config).returncode == 0

    app = root / "frontend/src/modules/referrals/app"
    assert app.is_dir() and not app.is_symlink()
    assert (app / "view.ts").is_file() and not (app / "view.test.ts").exists()


def test_resync_keeps_packages_npm_installed_inside_the_module(tmp_path):
    """npm nests a package in the module when the platform has an incompatible
    version. Re-vendoring must not delete it, or the build breaks until the
    next install."""
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    assert run_sync(root, config).returncode == 0
    nested = root / "frontend/src/modules/referrals/node_modules/ajv"
    nested.mkdir(parents=True)
    (nested / "package.json").write_text("{}")
    (src / "frontend/index.js").write_text("export default { id: 'referrals', changed: true };\n")

    assert run_sync(root, config).returncode == 0
    assert (nested / "package.json").is_file()
    assert "changed" in (root / "frontend/src/modules/referrals/index.js").read_text()


def write_package(src: Path, **overrides) -> None:
    package = {"name": "@wintehr-module/referrals", "private": True,
               "dependencies": {"three": "^0.170.0", "date-fns": "^3.0.0"},
               "peerDependencies": {"react": "^18.2.0"}}
    package.update(overrides)
    (src / "frontend/package.json").write_text(json.dumps(package))


def compose_with_package(tmp_path, **overrides):
    root = make_tree(tmp_path)
    (root / "frontend/package.json").write_text(json.dumps({"dependencies": {"date-fns": "^2.30.0", "react": "^18.2.0"}}))
    src = make_external(tmp_path)
    write_package(src, **overrides)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    return root, run_sync(root, config)


def test_declared_packages_are_reported_and_recorded(tmp_path):
    root, result = compose_with_package(tmp_path)
    assert result.returncode == 0, result.stderr
    assert "adds        three ^0.170.0" in result.stdout
    assert "shared      date-fns module ^3.0.0 / core ^2.30.0" in result.stdout and "ranges differ" in result.stdout
    assert "from host   react ^18.2.0" in result.stdout
    packages = json.loads((root / "wintehr.modules.lock.json").read_text())["modules"][0]["packages"]
    assert packages["adds"] == {"three": "^0.170.0"}
    assert packages["sharedWithCore"] == {"date-fns": {"module": "^3.0.0", "core": "^2.30.0"}}


def test_host_owned_libraries_may_not_be_bundled_by_a_module(tmp_path):
    _, result = compose_with_package(tmp_path, dependencies={"react": "^18.2.0", "@mui/material": "^5.0.0"})
    assert result.returncode != 0
    assert "must be peerDependencies" in result.stderr and "react" in result.stderr


def test_module_package_must_be_named_for_its_key_and_private(tmp_path):
    _, result = compose_with_package(tmp_path, name="referrals")
    assert result.returncode != 0 and "@wintehr-module/referrals" in result.stderr
    _, result = compose_with_package(tmp_path / "again", private=False)
    assert result.returncode != 0 and "private" in result.stderr


def test_backend_requirements_are_aggregated(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    (src / "backend/requirements.txt").write_text("# comment\njsonschema>=4.23\n")
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    result = run_sync(root, config)
    assert result.returncode == 0, result.stderr
    assert "jsonschema>=4.23" in (root / "backend/requirements.modules.txt").read_text()
    assert run_sync(root, reset=True).returncode == 0
    assert not (root / "backend/requirements.modules.txt").exists()


def test_source_parsing_handles_refs_with_slashes_and_userinfo():
    import importlib.util

    spec = importlib.util.spec_from_file_location("sync_modules", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    parse = module.parse_source
    assert parse("git+https://github.com/o/r") == ("https://github.com/o/r", None, None)
    assert parse("git+https://github.com/o/r@v1.0") == ("https://github.com/o/r", "v1.0", None)
    assert parse("git+https://github.com/o/r@feature/x#subdirectory=a/b") == ("https://github.com/o/r", "feature/x", "a/b")
    assert parse("git+https://user@github.com/o/r") == ("https://user@github.com/o/r", None, None)
    assert parse("git+git@github.com:o/r@main") == ("git@github.com:o/r", "main", None)


def test_git_source_with_subdirectory(tmp_path):
    """A module may live in a subdirectory of a larger repository."""
    repo = tmp_path / "bigrepo"
    module_dir = repo / "integrations" / "wintehr"
    module_dir.mkdir(parents=True)
    src = make_external(tmp_path)
    for item in src.iterdir():
        item.rename(module_dir / item.name)
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.org", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@example.org", "PATH": __import__("os").environ["PATH"]}
    for cmd in (["git", "init", "-q", "-b", "main"], ["git", "add", "-A"], ["git", "commit", "-q", "-m", "module"]):
        subprocess.run(cmd, cwd=repo, check=True, env=env, capture_output=True)
    root = make_tree(tmp_path)
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [
        {"key": "referrals", "source": f"git+file://{repo}@main#subdirectory=integrations/wintehr"},
    ]}))
    result = run_sync(root, config)
    assert result.returncode == 0, result.stderr
    assert (root / "frontend/src/modules/referrals/index.js").is_file()
    lock = json.loads((root / "wintehr.modules.lock.json").read_text())
    assert len(lock["modules"][0]["commit"]) == 40


def test_illegal_backend_target_is_rejected(tmp_path):
    root = make_tree(tmp_path)
    src = make_external(tmp_path)
    meta = json.loads((src / "module.json").read_text())
    meta["backendTarget"] = "../outside"
    (src / "module.json").write_text(json.dumps(meta))
    config = tmp_path / "wintehr.modules.json"
    config.write_text(json.dumps({"modules": [{"key": "referrals", "source": str(src)}]}))
    result = run_sync(root, config)
    assert result.returncode != 0
    assert "illegal backendTarget" in result.stderr
