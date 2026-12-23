#!/usr/bin/env node
/**
 * Phase 6E.0B — H6 Authenticated Production Content Packaging & Atomic Staging Suite.
 *
 * Strictly uses neutral synthetic schema-v2 fixtures + ephemeral Ed25519 keys in an isolated
 * temp directory outside Git. Never copies real restricted Quran resources into public-mode
 * artifacts. Verifies actual files emitted on disk (zero mocks).
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  verifyChannelBundle,
  verifyDirectManifestBundle,
  verifyStagedContentDirectory,
  verifyV2BundleForPackaging,
} from "../scripts/verify-v2-bundle.mjs";
import { PRODUCTION_TRUST_ROOTS } from "../src/lib/v2/trustRoots.ts";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { buildSyntheticRepo, makeEd25519Key, rejectionCode, snapshotTree } from "./support/synthetic-release.mjs";

const FRONTEND_ROOT = path.resolve(import.meta.dirname, "..");
const VERIFY_SCRIPT = path.join(FRONTEND_ROOT, "scripts/verify-v2-bundle.mjs");
const BUILD_SCRIPT = path.join(FRONTEND_ROOT, "scripts/build-v2-product.mjs");

test("H6: PRODUCTION_TRUST_ROOTS remains strictly empty and CLI fails closed", () => {
  assert.deepEqual(PRODUCTION_TRUST_ROOTS, []);
  const tmp = createDisposableDir("fathaker-h6-empty-");
  try {
    const fx = buildSyntheticRepo(tmp);
    const res = spawnSync(process.execPath, [VERIFY_SCRIPT, fx.repoDir, fx.channelRel, "production"], {
      encoding: "utf8",
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /EMPTY_TRUST_ROOTS/);
  } finally {
    removeDisposableDir(tmp);
  }
});

test("H6: custom production trust roots rejected outside explicit synthetic packaging test mode", async () => {
  const tmp = createDisposableDir("fathaker-h6-override-");
  try {
    const fx = buildSyntheticRepo(tmp);
    await assert.rejects(
      verifyChannelBundle(fx.repoDir, fx.channelRel, {
        clientMode: "production",
        overrideTrustRoots: fx.trustRoots,
        syntheticPackagingTest: false,
      }),
      /UNTRUSTED_OVERRIDE_REJECTED/,
    );
  } finally {
    removeDisposableDir(tmp);
  }
});

test("H6: authorized synthetic channel and direct-manifest verification pass cleanly", async () => {
  const tmp = createDisposableDir("fathaker-h6-ok-");
  try {
    const fx = buildSyntheticRepo(tmp, { withGzipSidecar: true });
    const chanRes = await verifyV2BundleForPackaging(fx.repoDir, fx.channelRel, {
      clientMode: "production",
      overrideTrustRoots: fx.trustRoots,
      syntheticPackagingTest: true,
      verifyExactDirectoryInventory: true,
    });
    assert.equal(chanRes.entryType, "channel");
    assert.equal(chanRes.verifiedPackIds.length, 10);
    assert.equal(chanRes.verifiedSidecarPaths.length, 1);

    const dirRes = await verifyDirectManifestBundle(fx.repoDir, fx.manifestRel, {
      clientMode: "production",
      overrideTrustRoots: fx.trustRoots,
      syntheticPackagingTest: true,
    });
    assert.equal(dirRes.entryType, "manifest");
    assert.equal(dirRes.manifest.releaseId, "syn-2026-r1");
  } finally {
    removeDisposableDir(tmp);
  }
});

test("H6: adversarial rejection matrix (signatures, keys, domains, eligibility, rights, sidecars, paths)", async () => {
  const tmp = createDisposableDir("fathaker-h6-adv-");
  try {
    const wrongKey = makeEd25519Key("syn-wrong-k1", "production");
    const devKey = makeEd25519Key("syn-dev-k1", "private_development");
    const revokedKey = makeEd25519Key("syn-revoked-k1", "production", "revoked");
    const seqRevokedKey = makeEd25519Key("syn-seqrev-k1", "production", "active", { revokedAtSequence: 2 });
    const eligibleOptionalPack = {
      kind: "cache-assets",
      mediaType: "application/octet-stream",
      distributionEligible: true,
      artifactEligible: true,
    };

    // Valid controls. Each case below differs from one of these in a single respect.
    const controls = [
      ["plain release", {}],
      ["key before its revocation sequence", { channelSequence: 1, signingKeys: [seqRevokedKey] }, (fx) => [fx.prodKey.trustRoot, seqRevokedKey.trustRoot]],
      ["eligible optional pack", { extraOptionalPack: { ...eligibleOptionalPack, id: "sentinel-optional", path: "assets/sentinel-optional.bin" } }],
      ["intact gzip sidecar", { withGzipSidecar: true }],
    ];
    for (const [label, opts, rootsFn] of controls) {
      const fx = buildSyntheticRepo(tmp, opts);
      const result = await verifyV2BundleForPackaging(fx.repoDir, fx.channelRel, {
        clientMode: "production",
        overrideTrustRoots: rootsFn ? rootsFn(fx) : fx.trustRoots,
        syntheticPackagingTest: true,
        verifyExactDirectoryInventory: true,
      });
      assert.equal(result.identity.releaseId, "syn-2026-r1", `Control '${label}' must verify`);
    }

    const cases = [
      ["missing_channel_sig", { omitChannelSig: true }, "MISSING_FILE", /channels\/public\.sig\.json/],
      ["missing_manifest_sig", { omitManifestSig: true }, "MISSING_FILE", /releases\/syn-2026-r1\/manifest\.sig\.json/],
      ["tampered_channel_sig", { tamperChannelSig: true }, "INVALID_SIGNATURE", /channels\/public\.json/],
      ["tampered_manifest_sig", { tamperManifestSig: true }, "INVALID_SIGNATURE", /releases\/syn-2026-r1\/manifest\.json/],
      ["untrusted_signing_key", { signingKeys: [wrongKey] }, "UNKNOWN_KEY", /No trusted pinned key.*channels\/public\.json/],
      ["dev_key_rejected_in_prod", { trustDomain: "private_development", signingKeys: [devKey] }, "EMPTY_TRUST_ROOTS", /production/, () => [devKey.trustRoot]],
      ["revoked_key_rejected", { signingKeys: [revokedKey] }, "REVOKED_KEY", /syn-revoked-k1/, (fx) => [fx.prodKey.trustRoot, revokedKey.trustRoot]],
      ["revoked_at_sequence_rejected", { channelSequence: 2, signingKeys: [seqRevokedKey] }, "REVOKED_KEY", /syn-seqrev-k1.*sequence 2/, (fx) => [fx.prodKey.trustRoot, seqRevokedKey.trustRoot]],
      ["private_dev_manifest_in_prod", { publicationMode: "private_development", trustDomain: "private_development" }, "TRUST_DOMAIN_MISMATCH", /private_development/, () => [makeEd25519Key("syn-prod-other", "production").trustRoot]],
      ["private_pub_mode_with_prod_key", { publicationMode: "private_development", trustDomain: "production" }, "PRIVATE_MANIFEST_REJECTED", /channel/i],
      ["contradictory_private_preview_flag", { manifestMutator: (m) => { m.containsPrivatePreviewData = true; } }, "PRIVATE_MANIFEST_REJECTED", /private or non-public-eligible release/],
      ["contradictory_distribution_eligible_false", { manifestMutator: (m) => { m.distributionEligible = false; } }, "PRIVATE_MANIFEST_REJECTED", /private or non-public-eligible release/],
      ["contradictory_mutashabihat_status", { manifestMutator: (m) => { m.mutashabihatStatus = "private_preview_unapproved"; } }, "PRIVATE_MANIFEST_REJECTED", /private or non-public-eligible release/],
      ["signing_key_ids_mismatch", { manifestMutator: (m) => { m.trustModel.signingKeyIds = ["different-key-id"]; } }, "SIGNING_KEY_METADATA_MISMATCH", /syn-prod-k1/],
      ["ineligible_optional_sentinel_pack", {
        extraOptionalPack: {
          id: "sentinel-optional",
          kind: "cache-assets",
          mediaType: "application/octet-stream",
          path: "assets/sentinel-optional.bin",
          distributionEligible: false,
          artifactEligible: false,
        },
      }, "PRIVATE_MANIFEST_REJECTED", /ineligible pack 'sentinel-optional'/],
      ["ineligible_optional_artifact_only", {
        extraOptionalPack: {
          id: "sentinel-optional-art",
          kind: "cache-assets",
          mediaType: "application/octet-stream",
          path: "assets/sentinel-optional-art.bin",
          distributionEligible: true,
          artifactEligible: false,
        },
      }, "PRIVATE_MANIFEST_REJECTED", /ineligible artifact 'assets\/sentinel-optional-art\.bin'/],
      ["missing_attribution_ref", {
        extraOptionalPack: {
          id: "sentinel-no-ref",
          kind: "cache-assets",
          mediaType: "application/octet-stream",
          path: "assets/sentinel-no-ref.bin",
          distributionEligible: true,
          artifactEligible: true,
          attributionRefs: ["nonexistent-source-id"],
        },
      }, "MISSING_ATTRIBUTION_REF", /nonexistent-source-id/],
      ["unresolved_rights_gate", {
        attributionMutator: (a) => { a.resources[0].rightsStatus = "unresolved_gate"; },
      }, "CONTRADICTORY_RIGHTS_METADATA", /unresolved_gate/],
      ["non_synthetic_provider_blocked_under_synthetic_guard", {
        attributionMutator: (a) => { a.resources[0].provider = "QUL Tarteel"; a.resources[0].isFirstParty = false; },
      }, "SYNTHETIC_TEST_GUARD", /QUL Tarteel/],
      ["truncated_gzip_sidecar", { withGzipSidecar: true, tamperGzipSidecar: "length" }, "SIDECAR_LENGTH_MISMATCH", /quran-core/],
      ["corrupted_gzip_sidecar", { withGzipSidecar: true, tamperGzipSidecar: "hash" }, "SIDECAR_HASH_MISMATCH", /quran-core/],
      ["unlisted_extra_file_in_directory", { writeUnlistedFile: true }, "UNEXPECTED_UNLISTED_FILE", /packs\/unlisted-extra\.json/],
      ["channel_manifest_sha_mismatch", { channelMutator: (c) => { c.manifestSha256 = "f".repeat(64); } }, "MANIFEST_SHA_MISMATCH", /ffffffff/],
    ];

    for (const [label, opts, code, detail, rootsFn] of cases) {
      const fx = buildSyntheticRepo(tmp, opts);
      const roots = rootsFn ? rootsFn(fx) : fx.trustRoots;
      await assert.rejects(
        verifyV2BundleForPackaging(fx.repoDir, fx.channelRel, {
          clientMode: "production",
          overrideTrustRoots: roots,
          syntheticPackagingTest: true,
          verifyExactDirectoryInventory: true,
        }),
        (err) => {
          assert.equal(rejectionCode(err), code, `Case '${label}' threw '${err?.message}'`);
          assert.match(err.message, detail, `Case '${label}'`);
          return true;
        },
        `Case '${label}' unexpectedly resolved`,
      );
    }

    // Invalid direct-manifest path mismatch & traversal
    const fxGood = buildSyntheticRepo(tmp);
    await assert.rejects(
      verifyDirectManifestBundle(fxGood.repoDir, fxGood.manifestRel, {
        clientMode: "production",
        expectedReleaseId: "wrong-release-id",
        overrideTrustRoots: fxGood.trustRoots,
        syntheticPackagingTest: true,
      }),
      (err) => rejectionCode(err) === "MANIFEST_SUBSTITUTION",
    );
    await assert.rejects(
      verifyV2BundleForPackaging(fxGood.repoDir, "../releases/syn-2026-r1/manifest.json", {
        clientMode: "production",
        overrideTrustRoots: fxGood.trustRoots,
        syntheticPackagingTest: true,
      }),
      (err) => rejectionCode(err) === "UNSAFE_ENTRY_PATH",
    );
    // Same directory, same trust roots: valid until an unlisted file appears in it.
    const stagedOptions = {
      clientMode: "production",
      overrideTrustRoots: fxGood.trustRoots,
      syntheticPackagingTest: true,
    };
    assert.equal((await verifyStagedContentDirectory(fxGood.repoDir, stagedOptions)).entryType, "channel");
    fs.writeFileSync(path.join(fxGood.repoDir, "packs/unlisted-extra.json"), "{}");
    await assert.rejects(
      verifyStagedContentDirectory(fxGood.repoDir, stagedOptions),
      (err) => rejectionCode(err) === "UNEXPECTED_UNLISTED_FILE",
    );
  } finally {
    removeDisposableDir(tmp);
  }
});

test("H6: real build-v2-product.mjs atomic staging, stale cleanup, rollback preservation, and prod leak check", () => {
  const tmp = createDisposableDir("fathaker-h6-build-");
  try {
    const fxGood = buildSyntheticRepo(tmp, { releaseId: "syn-prod-build-1" });
    const fxBad = buildSyntheticRepo(tmp, {
      releaseId: "syn-prod-build-bad",
      extraOptionalPack: {
        id: "sentinel-optional",
        kind: "cache-assets",
        mediaType: "application/octet-stream",
        path: "assets/sentinel-optional.bin",
        distributionEligible: false,
      },
    });
    const outDir = path.join(tmp, "site_prod");
    const synthEnv = {
      ...process.env,
      FATHAKER_BUNDLE_V2_CONTENT: "1",
      FATHAKER_SYNTHETIC_PACKAGING_TEST: "1",
      FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: JSON.stringify(fxGood.trustRoots),
    };

    // 1. Failing build targeting brand-new outDir emits 0 files and no .build-* directory
    const failNew = spawnSync(
      process.execPath,
      [BUILD_SCRIPT, outDir, fxBad.repoDir, "", "production", fxBad.channelRel],
      {
        encoding: "utf8",
        env: { ...synthEnv, FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: JSON.stringify(fxBad.trustRoots) },
      },
    );
    assert.notEqual(failNew.status, 0);
    assert.match(failNew.stderr, /ineligible pack 'sentinel-optional'[^]*code: 'PRIVATE_MANIFEST_REJECTED'/);
    assert.equal(fs.existsSync(outDir), false, "Failed build must not create outDir");
    assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.includes(".build-")), []);

    // 2. Authorized synthetic production-like build via channel pointer succeeds cleanly
    const okOut = execFileSync(
      process.execPath,
      [BUILD_SCRIPT, outDir, fxGood.repoDir, "", "production", fxGood.channelRel],
      { encoding: "utf8", env: synthEnv },
    );
    const summary = JSON.parse(okOut.slice(okOut.indexOf("{")));
    assert.equal(summary.status, "PASS");
    assert.equal(summary.bundledContent.releaseId, "syn-prod-build-1");
    assert.equal(fs.existsSync(path.join(outDir, "content-v2", fxGood.channelRel)), true);
    assert.equal(fs.existsSync(path.join(outDir, "sw.js")), true);

    // 3. A rebuild replaces the site, including a file that the new build does not write
    const rebuild = [BUILD_SCRIPT, outDir, fxGood.repoDir, "", "production", fxGood.channelRel];
    execFileSync(process.execPath, rebuild, { encoding: "utf8", env: { ...synthEnv, FATHAKER_BUNDLE_V2_CONTENT: "0" } });
    assert.equal(fs.existsSync(path.join(outDir, "content-v2")), false);
    execFileSync(process.execPath, rebuild, { encoding: "utf8", env: synthEnv });
    assert.equal(fs.existsSync(path.join(outDir, "content-v2", fxGood.channelRel)), true);

    // 4. Failing replacement build preserves prior valid outDir byte-for-byte
    const beforeSnap = snapshotTree(outDir);
    const failReplace = spawnSync(
      process.execPath,
      [BUILD_SCRIPT, outDir, fxBad.repoDir, "", "production", fxBad.channelRel],
      {
        encoding: "utf8",
        env: { ...synthEnv, FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: JSON.stringify(fxBad.trustRoots) },
      },
    );
    assert.notEqual(failReplace.status, 0);
    assert.match(failReplace.stderr, /ineligible pack 'sentinel-optional'[^]*code: 'PRIVATE_MANIFEST_REJECTED'/);
    const afterSnap = snapshotTree(outDir);
    assert.deepEqual(afterSnap, beforeSnap, "Prior valid build must remain byte-for-byte intact after failed rebuild");

    // 5. Real production fail-closed shell build (no channels/public.json, empty PRODUCTION_TRUST_ROOTS)
    const emptyRepo = path.join(tmp, "empty_repo");
    fs.mkdirSync(emptyRepo, { recursive: true });
    const shellDir = path.join(tmp, "site_prod_shell");
    const shellOut = execFileSync(
      process.execPath,
      [BUILD_SCRIPT, shellDir, emptyRepo, "", "production", "channels/public.json"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FATHAKER_BUNDLE_V2_CONTENT: "0",
          FATHAKER_SYNTHETIC_PACKAGING_TEST: "0",
          FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: "",
          FATHAKER_V2_TRUST_ROOTS_JSON: "",
        },
      },
    );
    const shellSummary = JSON.parse(shellOut.slice(shellOut.indexOf("{")));
    assert.equal(shellSummary.status, "PASS");
    assert.equal(shellSummary.bundledContent, null);
    assert.equal(fs.existsSync(path.join(shellDir, "content-v2")), false);

    // 6. Real production build with bundled content & empty PRODUCTION_TRUST_ROOTS MUST fail closed
    const realProdFail = spawnSync(
      process.execPath,
      [BUILD_SCRIPT, path.join(tmp, "site_real_prod_fail"), fxGood.repoDir, "", "production", fxGood.channelRel],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FATHAKER_BUNDLE_V2_CONTENT: "1",
          FATHAKER_SYNTHETIC_PACKAGING_TEST: "0",
          FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: "",
          FATHAKER_V2_TRUST_ROOTS_JSON: "",
        },
      },
    );
    assert.notEqual(realProdFail.status, 0);
    assert.match(realProdFail.stderr + realProdFail.stdout, /EMPTY_TRUST_ROOTS/);
    assert.equal(fs.existsSync(path.join(tmp, "site_real_prod_fail")), false);
  } finally {
    removeDisposableDir(tmp);
  }
});
