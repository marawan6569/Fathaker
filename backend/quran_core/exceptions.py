"""Domain exceptions for Fathaker V2 Quran Core."""


class QuranCoreError(Exception):
    """Base error for Quran Core domain and workflow operations."""


class UnsafeDatabaseTargetError(QuranCoreError):
    """Raised when a mutating or research command targets a protected database."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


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


class ScriptImportError(QuranCoreError):
    """Raised when staging, parsing, or importing Quran script representations fails."""


class ScriptIntegrityError(QuranCoreError):
    """Raised when imported Quran script representations fail exhaustive integrity checks."""


class FontCompatibilityError(QuranCoreError):
    """Raised when script/font compatibility verification fails or detects missing glyphs."""


class SearchProfileError(QuranCoreError):
    """Raised when building, querying, or verifying Quran search profiles fails."""


class MutashabihatImportError(QuranCoreError):
    """Raised when staging, parsing, or importing Mutashabihat source datasets fails."""


class MutashabihatIntegrityError(QuranCoreError):
    """Raised when canonical Mutashabihat range, token, or cross-corpus invariants fail."""


class EditorialWorkflowError(QuranCoreError):
    """Raised on invalid editorial review transitions or unauthorized approvals."""


class MushafLayoutImportError(QuranCoreError):
    """Raised when staging, deduplicating, or importing Mushaf page/line layouts fails."""


class MushafLayoutIntegrityError(QuranCoreError):
    """Raised when exhaustive Mushaf layout page, line, or token coverage checks fail."""


class RenderProfileError(QuranCoreError):
    """Raised on incompatible RenderProfile script/font/layout/header bindings or rights violations."""


class ContentPublishError(QuranCoreError):
    """Raised when schema-v2 content release publishing fails validation, rights, or immutability gates."""


class SignatureVerificationError(QuranCoreError):
    """Raised when detached Ed25519 signature creation, parsing, or verification fails."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
