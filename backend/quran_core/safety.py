"""Database safety safeguards preventing accidental operations on protected databases."""

from __future__ import annotations

import hashlib
import os
import re
import secrets
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from django.conf import settings
from django.db import DEFAULT_DB_ALIAS, connections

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
ALLOWED_LOCAL_TCP_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
ALLOWED_LOCAL_HOSTADDRS = frozenset({"127.0.0.1", "::1"})
SYSTEM_DEFAULT_PG_SOCKET_DIRS = frozenset({"/var/run/postgresql", "/run/postgresql"})
SAFE_PG_DRIVER_OPTIONS = frozenset({"connect_timeout", "application_name", "options", "client_encoding", "sslmode"})
PG_ENDPOINT_OPTIONS = frozenset({"host", "hostaddr", "port"})
FORBIDDEN_PG_REDIRECT_OPTIONS = frozenset({
    "conninfo", "service", "servicefile", "passfile", "target_session_attrs", "load_balance_hosts",
    "dbname", "user", "password",
})
# libpq reads these for every parameter a connection leaves unset. PGHOSTADDR, for example, sends a
# connection with an explicit HOST to a different server.
AMBIENT_PG_TARGET_ENV = (
    "PGDATABASE", "PGHOST", "PGHOSTADDR", "PGLOADBALANCEHOSTS", "PGOPTIONS", "PGPORT",
    "PGSERVICE", "PGSERVICEFILE", "PGTARGETSESSIONATTRS", "PGUSER",
)
LIBPQ_DEFAULT_PORT = "5432"
_PORT_RE = re.compile(r"[1-9][0-9]{0,4}", re.ASCII)
# What Django itself adds to the driver parameters. None of it selects a server, database or role.
DJANGO_DRIVER_PARAMS = frozenset({"client_encoding", "context", "cursor_factory", "prepare_threshold"})
DISPOSABLE_PG_TARGET_ENV = "FATHAKER_DISPOSABLE_PG_TARGET"


def _is_local_pg_socket_dir(host: str) -> bool:
    """Return True iff host is an existing absolute local Unix socket directory (no traversal)."""
    if not host or not os.path.isabs(host):
        return False
    # libpq splits a host at commas.
    if ".." in Path(host).parts or "," in host or any(ch.isspace() for ch in host):
        return False
    return Path(host).is_dir()


def _canonical_private_socket_dir(host: str) -> str:
    """Resolve aliases, then accept only a directory that no other account can put a socket in."""
    real = os.path.realpath(host)
    info = os.stat(real)
    if real in SYSTEM_DEFAULT_PG_SOCKET_DIRS or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise UnsafeDatabaseTargetError(
            "SHARED_SOCKET_DIRECTORY",
            f"Socket directory '{host}' resolves to '{real}', which is shared. Use a directory owned by "
            "the current user and writable by nobody else.",
        )
    if not _is_local_pg_socket_dir(real):  # an alias can hide a name that libpq would read differently
        raise UnsafeDatabaseTargetError(
            "INVALID_SOCKET_DIRECTORY", f"Socket directory '{host}' resolves to '{real}', which is not usable."
        )
    return real


def _exact_setting(source: Mapping[str, Any], key: str, label: str) -> str:
    """Return a setting exactly as Django passes it to the driver, or refuse it.

    Nothing is trimmed or converted here. A value that had to be cleaned up before it was checked
    could name another server, database or role than the one that the driver receives.
    """
    value = source.get(key)
    if value is None or value == "":
        return ""
    if key.lower() == "port" and type(value) is int:
        value = str(value)
    if not isinstance(value, str) or value != value.strip() or not value.isprintable():
        raise UnsafeDatabaseTargetError(
            "INEXACT_SETTING",
            f"PostgreSQL {label}={value!r} must be text without surrounding whitespace or control characters.",
        )
    return value


def resolve_effective_pg_connection_params(
    cfg: Mapping[str, Any] | None = None,
    *,
    using: str = DEFAULT_DB_ALIAS,
    require_explicit_disposable_target: bool = False,
) -> dict[str, Any]:
    """Resolve and validate effective Django PostgreSQL connection parameters (Phase 6E.0B / L2).

    Prevents:
    - Hidden remote hosts inside OPTIONS['host'] / OPTIONS['hostaddr'] bypassing HOST checks.
    - Conflicting HOST vs OPTIONS['host'] or PORT vs OPTIONS['port'].
    - Combining Unix socket HOST with TCP OPTIONS['hostaddr'].
    - Redirect driver options such as OPTIONS['service'].
    - libpq environment variables that would fill in or replace part of the target.
    - Lists of hosts or ports, from which libpq picks one at connection time.
    - Values that would have to be trimmed or converted before they can be compared.

    With require_explicit_disposable_target=True it also requires a complete, unambiguous target: an
    explicit role, no unknown driver options, and either a numeric loopback address with an explicit
    port other than 5432 or a private Unix socket directory. The returned port is always explicit, and
    a socket directory is returned by its real path. Django keeps the original settings until
    pin_disposable_pg_connection() replaces them.
    """
    settings_dict = cfg if cfg is not None else connections[using].settings_dict
    engine = str(settings_dict.get("ENGINE", "") or "")
    if "postgresql" not in engine and "postgis" not in engine:
        raise UnsafeDatabaseTargetError(
            "NOT_POSTGRESQL", f"Expected a PostgreSQL engine configuration, got '{engine}'."
        )

    ambient = [name for name in AMBIENT_PG_TARGET_ENV if os.environ.get(name)]
    if ambient:
        raise UnsafeDatabaseTargetError(
            "AMBIENT_LIBPQ_TARGET",
            f"Unset {', '.join(ambient)}: libpq would apply it to connections that do not set it themselves.",
        )

    dbname = _exact_setting(settings_dict, "NAME", "NAME")
    if not dbname:
        raise UnsafeDatabaseTargetError("EMPTY_DATABASE_NAME", "Empty PostgreSQL database NAME is not permitted.")

    raw_opts = settings_dict.get("OPTIONS")
    if raw_opts is None:
        opts: Mapping[str, Any] = {}
    elif isinstance(raw_opts, Mapping):
        opts = raw_opts
    else:
        raise UnsafeDatabaseTargetError("INVALID_OPTIONS", "PostgreSQL OPTIONS must be a mapping.")

    for forbidden_opt in sorted(FORBIDDEN_PG_REDIRECT_OPTIONS):
        if forbidden_opt in opts:  # even an empty value overrides the main setting
            raise UnsafeDatabaseTargetError(
                "FORBIDDEN_OPTION",
                f"Refusing PostgreSQL OPTIONS['{forbidden_opt}'] override on disposable target '{dbname}'.",
            )

    top_host = _exact_setting(settings_dict, "HOST", "HOST")
    opt_host = _exact_setting(opts, "host", "OPTIONS['host']")
    opt_hostaddr = _exact_setting(opts, "hostaddr", "OPTIONS['hostaddr']")
    top_port = _exact_setting(settings_dict, "PORT", "PORT")
    opt_port = _exact_setting(opts, "port", "OPTIONS['port']")

    if any("," in value for value in (top_host, opt_host, opt_hostaddr, top_port, opt_port)):
        raise UnsafeDatabaseTargetError(
            "MULTIPLE_ENDPOINTS", "A PostgreSQL target must be a single endpoint, not a comma-separated list."
        )
    if top_host and opt_host and top_host != opt_host:
        raise UnsafeDatabaseTargetError(
            "CONFLICTING_HOST",
            f"Inconsistent PostgreSQL target: HOST='{top_host}' conflicts with OPTIONS['host']='{opt_host}'.",
        )
    if top_port and opt_port and top_port != opt_port:
        raise UnsafeDatabaseTargetError(
            "CONFLICTING_PORT",
            f"Inconsistent PostgreSQL target: PORT='{top_port}' conflicts with OPTIONS['port']='{opt_port}'.",
        )

    effective_host = top_host or opt_host
    effective_port = top_port or opt_port

    if effective_host:
        if effective_host.startswith("/"):
            if not _is_local_pg_socket_dir(effective_host):
                raise UnsafeDatabaseTargetError(
                    "INVALID_SOCKET_DIRECTORY",
                    f"Refusing non-existent or unsafe local PostgreSQL socket directory '{effective_host}'.",
                )
        elif effective_host not in ALLOWED_LOCAL_TCP_HOSTS:
            raise UnsafeDatabaseTargetError(
                "NON_LOCAL_HOST",
                f"Refusing to run Quran Core import/rehearsal against non-local PostgreSQL host '{effective_host}'. "
                "Only loopback or private local Unix socket disposable PostgreSQL instances are permitted.",
            )

    if opt_hostaddr:
        if opt_hostaddr not in ALLOWED_LOCAL_HOSTADDRS:
            raise UnsafeDatabaseTargetError(
                "NON_LOCAL_HOSTADDR", f"Refusing non-local PostgreSQL OPTIONS['hostaddr']='{opt_hostaddr}'."
            )
        if effective_host.startswith("/"):
            raise UnsafeDatabaseTargetError(
                "CONFLICTING_HOSTADDR",
                f"Inconsistent PostgreSQL target: Unix socket '{effective_host}' cannot be combined with OPTIONS['hostaddr']='{opt_hostaddr}'.",
            )
        if effective_host in ALLOWED_LOCAL_HOSTADDRS and effective_host != opt_hostaddr:
            raise UnsafeDatabaseTargetError(
                "CONFLICTING_HOSTADDR",
                f"Inconsistent PostgreSQL target: host '{effective_host}' conflicts with OPTIONS['hostaddr']='{opt_hostaddr}'.",
            )

    # int() would also accept forms such as '055432', '55_432' or '+55432'.
    if effective_port and not (_PORT_RE.fullmatch(effective_port) and int(effective_port) <= 65535):
        raise UnsafeDatabaseTargetError("INVALID_PORT", f"Invalid PostgreSQL port '{effective_port}'.")

    user = _exact_setting(settings_dict, "USER", "USER")
    if require_explicit_disposable_target:
        if effective_host.startswith("/"):
            effective_host = _canonical_private_socket_dir(effective_host)
            effective_port = effective_port or LIBPQ_DEFAULT_PORT
        elif effective_host not in ALLOWED_LOCAL_TCP_HOSTS or effective_port in ("", LIBPQ_DEFAULT_PORT):
            raise UnsafeDatabaseTargetError(
                "DEFAULT_OR_AMBIGUOUS_TARGET",
                f"Ambiguous or default PostgreSQL target refused (host={effective_host!r}, port={effective_port!r}, "
                f"dbname={dbname!r}). Configure an explicit private Unix socket directory or loopback TCP with a non-5432 port.",
            )
        elif effective_host == "localhost" and not opt_hostaddr:
            raise UnsafeDatabaseTargetError(
                "AMBIGUOUS_HOSTNAME",
                "'localhost' can name two servers, one on 127.0.0.1 and one on ::1. Use the numeric address.",
            )
        unknown = sorted(set(opts) - SAFE_PG_DRIVER_OPTIONS - PG_ENDPOINT_OPTIONS)
        if unknown:
            raise UnsafeDatabaseTargetError(
                "UNSUPPORTED_OPTION", f"Unsupported PostgreSQL OPTIONS on a disposable target: {', '.join(unknown)}."
            )
        if not user:
            raise UnsafeDatabaseTargetError(
                "MISSING_ROLE", "Name the PostgreSQL role explicitly. libpq would otherwise use the system account."
            )

    address = opt_hostaddr or effective_host
    driver_options: dict[str, Any] = {}
    for opt_name in sorted(SAFE_PG_DRIVER_OPTIONS):
        if opt_name in opts and opts[opt_name] not in (None, ""):
            if opt_name == "sslmode" and effective_host.startswith("/"):
                continue
            driver_options[opt_name] = opts[opt_name]

    return {
        "dbname": dbname,
        "host": effective_host,
        "port": effective_port,
        "hostaddr": opt_hostaddr,
        "endpoint": f"[{address}]:{effective_port}" if ":" in address else f"{address}:{effective_port}",
        "user": user,
        "password": str(settings_dict.get("PASSWORD") or ""),
        "driver_options": driver_options,
        "transport": "unix_socket" if effective_host.startswith("/") else "tcp",
    }


def assert_provisioned_disposable_pg_target(
    cfg: Mapping[str, Any] | None = None,
    *,
    using: str = DEFAULT_DB_ALIAS,
) -> dict[str, Any]:
    """Gate for creating or dropping databases and roles. Runs before any connection is opened.

    No property of a loopback address shows whether the server behind it is disposable, so whoever
    provisioned it must also name it in FATHAKER_DISPOSABLE_PG_TARGET, as `127.0.0.1:<port>`,
    `[::1]:<port>` or `<socket directory>:<port>`. It has to equal the endpoint the settings resolve to.
    """
    params = resolve_effective_pg_connection_params(cfg, using=using, require_explicit_disposable_target=True)
    declared = os.environ.get(DISPOSABLE_PG_TARGET_ENV, "")
    if not declared.strip():
        raise UnsafeDatabaseTargetError(
            "DISPOSABLE_TARGET_NOT_DECLARED",
            f"Set {DISPOSABLE_PG_TARGET_ENV}={params['endpoint']} only if that server was created for this run "
            "and may be destroyed.",
        )
    if declared != params["endpoint"]:
        raise UnsafeDatabaseTargetError(
            "DISPOSABLE_TARGET_MISMATCH",
            f"The settings resolve to '{params['endpoint']}', but {DISPOSABLE_PG_TARGET_ENV} names '{declared}'.",
        )
    return params


def assert_pinned_disposable_pg_connection(connection) -> dict[str, Any]:
    """Require that Django connects, or is connected, to exactly the validated disposable target.

    Checks the arguments that this wrapper gives to the driver and, if a session is already open, the
    endpoint that libpq reports for it. Opens no connection.
    """
    params = assert_provisioned_disposable_pg_target(connection.settings_dict)
    validated = {name: params[name] for name in ("dbname", "user", "password", "host", "port", "hostaddr") if params[name]}

    def comparable(driver_params):
        return {name: str(value) for name, value in driver_params.items() if name not in DJANGO_DRIVER_PARAMS}

    expected = comparable({**validated, **params["driver_options"]})
    actual = comparable(connection.get_connection_params())
    different = sorted(name for name in {*expected, *actual} if expected.get(name) != actual.get(name))
    if different:
        shown = {name: (expected.get(name), actual.get(name)) for name in different if name != "password"}
        raise UnsafeDatabaseTargetError(
            "DRIVER_TARGET_MISMATCH",
            f"Django would not connect with the validated settings. Different: {', '.join(different)} "
            f"(validated, actual): {shown}.",
        )
    if connection.connection is not None:
        info = connection.connection.info
        session = [info.host, str(info.port), info.dbname, info.user]
        target = [params["host"], params["port"], params["dbname"], params["user"]]
        if params["transport"] == "tcp":
            session.append(info.hostaddr)
            target.append(params["hostaddr"] or params["host"])
        if session != target:
            raise UnsafeDatabaseTargetError(
                "OPEN_SESSION_MISMATCH", f"The open session is {session}, but the validated target is {target}."
            )
    return params


def pin_disposable_pg_connection(using: str = DEFAULT_DB_ALIAS) -> dict[str, Any]:
    """Make the validated target the only configuration that Django has for this alias.

    Call this before the first connection. The settings are changed in place, because Django derives
    everything else from the same dictionary: the maintenance connection that creates and drops test
    databases, the clones of parallel test workers, and connections in other threads.
    """
    connection = connections[using]
    if connection.connection is not None:
        raise UnsafeDatabaseTargetError(
            "ALREADY_CONNECTED", f"'{using}' was connected before its target was validated."
        )
    assert_disposable_database(using)
    params = assert_provisioned_disposable_pg_target(connection.settings_dict)
    options = dict(params["driver_options"])
    if params["hostaddr"]:
        options["hostaddr"] = params["hostaddr"]
    connection.settings_dict.update(HOST=params["host"], PORT=params["port"], OPTIONS=options)
    return assert_pinned_disposable_pg_connection(connection)


def build_disposable_psycopg_connect_kwargs(
    cfg: Mapping[str, Any] | None = None,
    *,
    using: str = DEFAULT_DB_ALIAS,
    user: str | None = None,
    password: str | None = None,
    require_explicit_disposable_target: bool = True,
) -> dict[str, Any]:
    """Build explicit psycopg.connect() keyword arguments with zero fallback to libpq defaults."""
    params = resolve_effective_pg_connection_params(
        cfg,
        using=using,
        require_explicit_disposable_target=require_explicit_disposable_target,
    )
    kwargs: dict[str, Any] = {
        "dbname": params["dbname"],
        "user": params["user"] if user is None else user,
        "password": params["password"] if password is None else password,
    }
    if params["host"]:
        kwargs["host"] = params["host"]
    if params["port"]:
        kwargs["port"] = int(params["port"])
    if params["hostaddr"]:
        kwargs["hostaddr"] = params["hostaddr"]
    kwargs.update(params["driver_options"])
    return kwargs


def open_verified_secondary_pg_connection(
    *,
    primary_connection,
    user: str,
    password: str,
    autocommit: bool = False,
):
    """Open a secondary psycopg connection and prove it hits the exact same live disposable cluster & DB.

    The target must first be a declared disposable server: two sessions that match each other only
    show that they reached the same server, not that it may be modified.

    Proof uses BOTH `(current_database(), pg_postmaster_start_time())` equality AND live shared-memory
    session advisory-lock contention (`pg_try_advisory_lock(k1, k2)` MUST fail while the primary
    connection holds the lock, then succeed after release), working identically inside transactions
    and autocommit without requiring table writes or elevated privileges.
    """
    import psycopg

    assert_disposable_database(primary_connection.alias)
    assert_pinned_disposable_pg_connection(primary_connection)
    kwargs = build_disposable_psycopg_connect_kwargs(
        primary_connection.settings_dict,
        using=primary_connection.alias,
        user=user,
        password=password,
        require_explicit_disposable_target=True,
    )

    k1 = secrets.randbelow(2**30 - 1) + 1
    k2 = secrets.randbelow(2**30 - 1) + 1

    with primary_connection.cursor() as pcur:
        assert_pinned_disposable_pg_connection(primary_connection)  # now of the open session, too
        pcur.execute("SELECT current_database(), pg_catalog.pg_postmaster_start_time()")
        primary_db, primary_start = pcur.fetchone()
        pcur.execute("SELECT pg_catalog.pg_try_advisory_lock(%s, %s)", [k1, k2])
        if not pcur.fetchone()[0]:
            raise UnsafeDatabaseTargetError(
                "PRIMARY_LOCK_UNAVAILABLE", "Failed to acquire primary disposable-cluster verification lock."
            )

    secondary = None
    try:
        secondary = psycopg.connect(**kwargs, autocommit=autocommit)
        with secondary.cursor() as scur:
            scur.execute("SELECT current_database(), pg_catalog.pg_postmaster_start_time()")
            sec_db, sec_start = scur.fetchone()
            if (sec_db, sec_start) != (primary_db, primary_start):
                raise UnsafeDatabaseTargetError(
                    "SECONDARY_SERVER_MISMATCH",
                    f"Secondary PostgreSQL connection target mismatch: primary=({primary_db}, {primary_start}) "
                    f"!= secondary=({sec_db}, {sec_start}).",
                )
            scur.execute("SELECT pg_catalog.pg_try_advisory_lock(%s, %s)", [k1, k2])
            if scur.fetchone()[0]:
                scur.execute("SELECT pg_catalog.pg_advisory_unlock(%s, %s)", [k1, k2])
                raise UnsafeDatabaseTargetError(
                    "SECONDARY_LOCK_NOT_SHARED",
                    "Secondary PostgreSQL connection failed live advisory-lock contention proof "
                    "(not connected to the same disposable postmaster instance).",
                )
        with primary_connection.cursor() as pcur:
            pcur.execute("SELECT pg_catalog.pg_advisory_unlock(%s, %s)", [k1, k2])
        with secondary.cursor() as scur:
            scur.execute("SELECT pg_catalog.pg_try_advisory_lock(%s, %s)", [k1, k2])
            if not scur.fetchone()[0]:
                raise UnsafeDatabaseTargetError(
                    "SECONDARY_LOCK_NOT_RELEASED",
                    "Secondary PostgreSQL connection could not acquire verification lock after primary release.",
                )
            scur.execute("SELECT pg_catalog.pg_advisory_unlock(%s, %s)", [k1, k2])
        if not autocommit:
            secondary.commit()
        return secondary
    except Exception:
        try:
            with primary_connection.cursor() as pcur:
                pcur.execute("SELECT pg_catalog.pg_advisory_unlock(%s, %s)", [k1, k2])
        except Exception:
            pass
        if secondary is not None:
            try:
                secondary.close()
            except Exception:
                pass
        raise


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

    This guards the management commands, which may work on a developer's local
    database. Creating databases needs the stricter pin_disposable_pg_connection(), and creating roles
    assert_pinned_disposable_pg_connection().
    """
    if getattr(settings, "PRODUCTION", False):
        raise UnsafeDatabaseTargetError(
            "PRODUCTION_MODE", "Refusing to run Quran Core import/rehearsal command with PRODUCTION=True."
        )

    conn = connections[using]
    cfg = conn.settings_dict
    engine = str(cfg.get("ENGINE", ""))
    name = str(cfg.get("NAME", ""))

    if "sqlite3" in engine:
        protected, reason = is_protected_sqlite_path(name)
        if protected and not allow_read_only:
            raise UnsafeDatabaseTargetError("PROTECTED_SQLITE", reason)
        return {"engine": "sqlite3", "name": name}

    if "postgresql" in engine or "postgis" in engine:
        params = resolve_effective_pg_connection_params(cfg, using=using)
        return {
            "engine": "postgresql",
            "name": params["dbname"],
            "host": params["host"] or "localhost",
            "port": params["port"],
            "transport": params["transport"],
        }

    raise UnsafeDatabaseTargetError(
        "UNSUPPORTED_ENGINE", f"Unsupported database engine for Quran Core command: {engine}"
    )
