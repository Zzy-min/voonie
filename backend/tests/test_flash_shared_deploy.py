"""Offline deployment checks: staged backup, narrow env merge, rollback."""

import importlib.util
import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace

import pytest


@pytest.fixture
def deployment(tmp_path, monkeypatch):
    script = (
        Path(__file__).resolve().parents[2] / "deploy/deploy_flash_shared_20261020.py"
    )
    spec = importlib.util.spec_from_file_location("flash_shared_deploy", script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root, candidate = tmp_path / "site", tmp_path / "candidate"
    (root / "backups").mkdir(parents=True)
    monkeypatch.setattr(module, "BASE", root)
    monkeypatch.setattr(module.os, "chown", lambda *args: None, raising=False)
    for relative in module.FILES + module.PROTECTED:
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"# original\n")
    env = root / "backend/.env"
    env.write_bytes(
        b"IMAGE_PROVIDER=dashscope\r\nARK_IMAGE_MODEL=old\r\nARK_API_KEY=offline-private-value\r\nOTHER=preserve-me\r\n"
    )
    with sqlite3.connect(root / "backend/voonie.db") as db:
        db.execute("create table jobs(status text)")
        db.execute("create table diary_entries(status text, audio_delete_after text)")
    files = {}
    for relative in module.FILES:
        path = candidate / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"# reviewed candidate\n")
        files[relative] = module.digest(path)
    expected = {
        relative: module.digest(root / relative)
        for relative in module.FILES + module.PROTECTED + ("backend/.env",)
    }
    (candidate / "manifest.json").write_text(
        json.dumps({"files": files, "expected": expected})
    )
    actions = []
    monkeypatch.setattr(module, "control", actions.append)
    monkeypatch.setattr(module, "ready", lambda: None)
    monkeypatch.setattr(module, "offline_check", lambda: None)
    monkeypatch.setattr(module, "runtime_check", lambda: None)
    return module, root, candidate, actions


def prepared(deployment):
    module, root, candidate, actions = deployment
    result = module.prepare(candidate)
    backup = Path(result["backup"])
    (backup / "local-backup-confirmed.json").write_text(json.dumps(result["public"]))
    return module, root, candidate, actions, backup


def test_prepare_is_non_disruptive_and_public_manifest_excludes_keys(deployment):
    module, root, candidate, actions = deployment
    original = (root / "backend/.env").read_bytes()
    result = module.prepare(candidate)
    assert actions == [] and (root / "backend/.env").read_bytes() == original
    assert "backend/.env" not in result["public"]["files"]
    assert "offline-private-value" not in json.dumps(result)
    backup = Path(result["backup"])
    assert (
        "offline-private-value"
        not in (backup / "configuration-public.json").read_text()
    )
    with sqlite3.connect(backup / "voonie.db") as db:
        assert db.execute("pragma integrity_check").fetchone()[0] == "ok"


def test_merge_changes_only_three_keys_and_rejects_duplicates(deployment):
    module = deployment[0]
    original = (
        b"# retained\r\nOTHER='value $literal'\r\nexport IMAGE_PROVIDER=dashscope\r\n"
    )
    updated = module.env_replacement(original)
    assert b"# retained\r\nOTHER='value $literal'\r\n" in updated
    assert b"IMAGE_PROVIDER=ark" in updated
    assert b"ARK_IMAGE_MODEL=doubao-seedream-5-0-flash-260915" in updated
    with pytest.raises(RuntimeError, match="Duplicate"):
        module.env_replacement(b"IMAGE_PROVIDER=auto\nimage_provider=dashscope\n")


def test_apply_requires_local_backup_ack_before_any_service_stop(deployment):
    module, root, candidate, actions = deployment
    result = module.prepare(candidate)
    with pytest.raises(FileNotFoundError):
        module.apply(candidate, Path(result["backup"]))
    assert not actions


def test_success_preserves_database_and_protected_files(deployment):
    module, root, candidate, actions, backup = prepared(deployment)
    original_db = (root / "backend/voonie.db").read_bytes()
    result = module.apply(candidate, backup)
    assert result["status"] == "deployed" and result["paid_requests"] == 0
    assert actions == ["stop", "start"]
    assert (root / "backend/voonie.db").read_bytes() == original_db
    assert all(
        (root / relative).read_bytes() == b"# original\n"
        for relative in module.PROTECTED
    )
    assert b"OTHER=preserve-me" in (root / "backend/.env").read_bytes()
    assert b"ARK_API_KEY=offline-private-value" in (root / "backend/.env").read_bytes()


@pytest.mark.parametrize("failure", ["offline_check", "runtime_check"])
def test_failed_validation_restores_original_files_and_service(
    deployment, monkeypatch, failure
):
    module, root, candidate, actions, backup = prepared(deployment)
    original = {
        name: (root / name).read_bytes() for name in module.FILES + ("backend/.env",)
    }

    def fail():
        raise RuntimeError("synthetic validation failure")

    monkeypatch.setattr(module, failure, fail)
    with pytest.raises(RuntimeError, match="synthetic"):
        module.apply(candidate, backup)
    assert actions[-1] == "start"
    assert all((root / name).read_bytes() == data for name, data in original.items())


def test_changed_baseline_blocks_deployment_without_stopping_service(deployment):
    module, root, candidate, actions, backup = prepared(deployment)
    (root / module.PROTECTED[0]).write_bytes(b"# another agent's update\n")
    with pytest.raises(RuntimeError, match="baseline changed"):
        module.apply(candidate, backup)
    assert not actions


def test_deployment_lock_rejects_overlap_and_releases_after_failure(
    deployment, monkeypatch
):
    module = deployment[0]
    holder = []

    def flock(fd, flags):
        if flags == 8:
            assert holder == [fd]
            holder.clear()
        elif holder:
            raise BlockingIOError("already locked")
        else:
            assert flags == 3
            holder.append(fd)

    monkeypatch.setitem(
        sys.modules,
        "fcntl",
        SimpleNamespace(flock=flock, LOCK_EX=1, LOCK_NB=2, LOCK_UN=8),
    )
    with pytest.raises(ValueError):
        with module.deployment_lock():
            with pytest.raises(RuntimeError, match="Another deployment"):
                with module.deployment_lock():
                    pytest.fail("overlapping operation entered")
            raise ValueError("synthetic failure")
    with module.deployment_lock():
        assert holder
    assert not holder


@pytest.mark.parametrize("fail_validation", [False, True])
def test_prompt_only_deployment_never_writes_environment(
    deployment, monkeypatch, fail_validation
):
    module, root, candidate, actions = deployment
    prompt = "backend/app/services/prompt_builder.py"
    module.PROTECTED = tuple(
        p for p in (*module.FILES, *module.PROTECTED) if p != prompt
    )
    module.FILES = (prompt,)
    target = candidate / prompt
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"# reviewed natural expression\n")
    expected = {
        name: module.digest(root / name)
        for name in module.FILES + module.PROTECTED + ("backend/.env",)
    }
    (candidate / "manifest.json").write_text(
        json.dumps({"files": {prompt: module.digest(target)}, "expected": expected})
    )
    result = module.prepare(candidate)
    backup = Path(result["backup"])
    (backup / "local-backup-confirmed.json").write_text(json.dumps(result["public"]))
    before_env = (root / "backend/.env").stat().st_mtime_ns
    original_write = module.atomic_write
    writes = []

    def limited_write(path, data, metadata):
        writes.append(path.relative_to(root).as_posix())
        assert path != root / "backend/.env"
        return original_write(path, data, metadata)

    monkeypatch.setattr(module, "atomic_write", limited_write)
    if fail_validation:

        def fail():
            raise RuntimeError("synthetic prompt validation failure")

        monkeypatch.setattr(module, "offline_check", fail)
        with pytest.raises(RuntimeError, match="synthetic prompt"):
            module.apply(candidate, backup, update_environment=False)
        assert (root / prompt).read_bytes() == b"# original\n"
    else:
        receipt = module.apply(candidate, backup, update_environment=False)
        assert receipt["environment_unchanged"] is True
        assert (root / prompt).read_bytes() == target.read_bytes()
    assert writes == [prompt]
    assert (root / "backend/.env").stat().st_mtime_ns == before_env
