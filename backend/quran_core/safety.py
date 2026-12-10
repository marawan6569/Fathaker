"""Database safety safeguards preventing accidental operations on protected databases."""

from __future__ import annotations

import hashlib
from pathlib import Path

from django.conf import settings
from django.db import connections

from .exceptions import UnsafeDatabaseTargetError

PROTECTED_ORIGINAL_DB_SHA256 = (
    "2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523"
)
PROTECTED_BACKUP_DB_SHA256 = (
    "39ab658d49c63b282e1bb4e1522687f789ff6e4fb1536c532f9a6ffb10b0368c"
)
PROTECTED_DB_DIGESTS = frozenset({
    PROTECTED_ORIGINAL_DB_SHA256,
    PROTECTED_BACKUP_DB_SHA256,
})
ALLOWED_LOCAL_PG_HOSTS = frozenset({"", "localhost", "127.0.0.1", "::1"})


def _repo_root() -> Path:
    # backend/quran_core/safety.py -> backend -> repo root
    return Path(__file__).resolve().parents[2]


def _backend_dir() -> Path:
    return Path(__file__).resolve().parents[1]


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def is_protected_sqlite_path(db_name: str) -> tuple[bool, str]:
    """Return (is_protected, reason) for a SQLite database NAME setting."""
    if not db_name:
        return True, "Empty SQLite database path is not permitted."
    if db_name == ":memory:" or db_name.startswith("file:memorydb_"):
        return False, ""

    raw_path = db_name
    if raw_path.startswith("file:"):
        raw_path = raw_path[len("file:"):].split("?", 1)[0]

    resolved = Path(raw_path).expanduser().resolve()
    repo_root = _repo_root().resolve()
    backend_dir = _backend_dir().resolve()

    protected_paths = {
        (repo_root / "db.sqlite3").resolve(),
        (repo_root / "db_backup.sqlite3").resolve(),
        (backend_dir / "db.sqlite3").resolve(),
        (backend_dir / "db_backup.sqlite3").resolve(),
    }
    if resolved in protected_paths:
        return True, (
            f"Refusing to operate on protected repository SQLite file: {resolved}. "
            "Configure an explicit disposable SQLITE_PATH outside the repository."
        )

    if resolved.name in {"db.sqlite3", "db_backup.sqlite3"} and (
        resolved.is_relative_to(repo_root)
    ):
        return True, (
            f"Refusing to operate on repository database {resolved}. "
            "Use a disposable database outside the Git checkout."
        )

    if resolved.is_relative_to(repo_root):
        return True, (
            f"Refusing to write to a SQLite database inside the Git checkout: {resolved}. "
            "Use an isolated disposable SQLITE_PATH outside the repository or ':memory:'."
        )

    if resolved.is_file() and resolved.stat().st_size == 5959680:
        digest = _sha256_file(resolved)
        if digest in PROTECTED_DB_DIGESTS and "readonly" in resolved.name.lower():
            return True, (
                f"Refusing to mutate read-only source copy {resolved} (SHA-256 {digest})."
            )

    return False, ""


def assert_disposable_database(
    using: str = "default",
    *,
    allow_read_only: bool = False,
) -> dict[str, str]:
    """Verify the active Django DB connection is a safe disposable target.

    Raises UnsafeDatabaseTargetError if PRODUCTION is active, if the target is
    the original repository SQLite file, or if PostgreSQL points at a non-local
    host.
    """
    if getattr(settings, "PRODUCTION", False):
        raise UnsafeDatabaseTargetError(
            "Refusing to run Quran Core import/rehearsal command with PRODUCTION=True."
        )

    conn = connections[using]
    cfg = conn.settings_dict
    engine = str(cfg.get("ENGINE", ""))
    name = str(cfg.get("NAME", ""))

    if "sqlite3" in engine:
        protected, reason = is_protected_sqlite_path(name)
        if protected and not allow_read_only:
            raise UnsafeDatabaseTargetError(reason)
        return {"engine": "sqlite3", "name": name}

    if "postgresql" in engine:
        host = str(cfg.get("HOST", "") or "").strip()
        if host not in ALLOWED_LOCAL_PG_HOSTS:
            raise UnsafeDatabaseTargetError(
                f"Refusing to run Quran Core import/rehearsal against non-local PostgreSQL host '{host}'. "
                "Only loopback disposable PostgreSQL instances are permitted."
            )
        return {"engine": "postgresql", "name": name, "host": host or "localhost"}

    raise UnsafeDatabaseTargetError(f"Unsupported database engine for Quran Core command: {engine}")
