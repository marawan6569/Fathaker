/**
 * Pinned Ed25519 public trust roots for Fathaker V2 (Phase 6C).
 *
 * Security invariants:
 * - Strictly separates `production` and `private_development` trust domains.
 * - NEVER contains private keys.
 * - Untrusted channel/manifest metadata CANNOT introduce or override trust roots.
 * - ZERO query-string, localStorage, or runtime-window override mechanism.
 * - `PRODUCTION_TRUST_ROOTS` remains empty until separate owner authorization provisions
 *   offline production signing keys (fail-closed by default in production builds).
 */

import type { ClientMode } from "./integrity.ts";
import type { TrustRootKey } from "./signing.ts";

declare const __FATHAKER_CLIENT_MODE__: string | undefined;
declare const __FATHAKER_V2_TRUST_ROOTS__: TrustRootKey[] | undefined;

/**
 * Production trust roots.
 * Intentionally EMPTY until separate owner authorization provisions real offline production keys.
 * A default production build therefore FAILS CLOSED on unsigned, dev-signed, or untrusted releases.
 */
export const PRODUCTION_TRUST_ROOTS: readonly TrustRootKey[] = Object.freeze([]);

/**
 * Private development trust roots (public keys ONLY; private PEMs live strictly outside Git
 * in the private local workstation directory and are never committed or bundled).
 * Compile-time stripped out of `production` bundles when `__FATHAKER_CLIENT_MODE__ === "production"`.
 */
export const PRIVATE_DEV_TRUST_ROOTS: readonly TrustRootKey[] =
  typeof __FATHAKER_CLIENT_MODE__ !== "undefined" && __FATHAKER_CLIENT_MODE__ === "production"
    ? Object.freeze([])
    : Object.freeze([
        Object.freeze({
          keyId: "fathaker-dev-2026-k1",
          algorithm: "Ed25519" as const,
          trustDomain: "private_development" as const,
          publicKeyBase64: "3JH3wUXn+fSDkfTJWdX593cNYm/QHe547jPHpVVVLTg=",
          status: "active" as const,
        }),
        Object.freeze({
          keyId: "fathaker-dev-2026-k2",
          algorithm: "Ed25519" as const,
          trustDomain: "private_development" as const,
          publicKeyBase64: "rtd5Hie0EdacUFLprTAIHrQm655WSOfcsfsVBhNA+M0=",
          status: "active" as const,
        }),
      ]);

/**
 * Return the compile-time pinned public trust roots strictly scoped to `clientMode`.
 * Build-time `__FATHAKER_V2_TRUST_ROOTS__` (if injected during isolated synthetic qualification)
 * is strictly filtered so a `production` client can NEVER load a `private_development` key.
 */
export function getPinnedTrustRoots(clientMode: ClientMode): readonly TrustRootKey[] {
  const buildInjected =
    typeof __FATHAKER_V2_TRUST_ROOTS__ !== "undefined" && Array.isArray(__FATHAKER_V2_TRUST_ROOTS__)
      ? __FATHAKER_V2_TRUST_ROOTS__.filter(
          (k) =>
            k &&
            k.algorithm === "Ed25519" &&
            k.trustDomain === clientMode &&
            typeof k.keyId === "string" &&
            typeof k.publicKeyBase64 === "string",
        )
      : [];

  if (buildInjected.length > 0) {
    return Object.freeze(buildInjected.map((k) => Object.freeze({ ...k })));
  }

  return clientMode === "production" ? PRODUCTION_TRUST_ROOTS : PRIVATE_DEV_TRUST_ROOTS;
}
