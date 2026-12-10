"""Domain exceptions for Fathaker V2 Quran Core Phase 1."""


class QuranCoreError(Exception):
    """Base error for Quran Core domain and workflow operations."""


class UnsafeDatabaseTargetError(QuranCoreError):
    """Raised when a mutating or research command targets a protected database."""


class ImmutableRecordError(QuranCoreError):
    """Raised when code attempts to mutate or delete an immutable record or published release."""


class ReleaseLifecycleError(QuranCoreError):
    """Raised on invalid ContentRelease or ReleaseChannel state transitions."""


class CorpusIntegrityError(QuranCoreError):
    """Raised when canonical Quran Core invariants are violated."""


class SourceVersionConflictError(QuranCoreError):
    """Raised when a SourceVersion collides with an existing version or digest."""


class FoundationImportError(QuranCoreError):
    """Raised when staging, parsing, or importing QUL foundation data fails."""
