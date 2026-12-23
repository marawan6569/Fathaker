#!/usr/bin/env node
/**
 * Phase 6E.0B-R1: one consistent release (H6.2), publication eligibility (H6.3) and direct manifests
 * (H6.4) in the packaging verifier.
 *
 * Every rejection is asserted by its exact code and by the detail that names the culprit, and has a
 * valid twin that differs in one respect only. Fixtures are neutral synthetic releases signed with
 * ephemeral keys.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { PUBLICATION_POLICY } from "../scripts/v2-publication-policy.mjs";
import { verifyStagedContentDirectory, verifyV2BundleForPackaging } from "../scripts/verify-v2-bundle.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import {
  approvedMutashabihat,
  buildSyntheticRepo,
  makeEd25519Key,
  rejects,
  verifySynthetic,
} from "./support/synthetic-release.mjs";

let tmp;
before(() => {
  tmp = createDisposableDir("fathaker-r1-");
});
after(() => removeDisposableDir(tmp));

describe("H6.2 every file belongs to the one selected release", () => {
  const verifyStaged = (fx, dir = fx.repoDir) =>
    verifyStagedContentDirectory(dir, { clientMode: "production", overrideTrustRoots: fx.trustRoots, syntheticPackagingTest: true });
  const extraAsset = (rel = "assets/extra.bin") => ({
    extraOptionalPack: { id: "extra", kind: "cache-assets", mediaType: "application/octet-stream", path: rel, distributionEligible: true },
  });

  test("valid twins: an extra binary asset and a declared sidecar", async () => {
    await verifySynthetic(buildSyntheticRepo(tmp, extraAsset()));
    await verifySynthetic(buildSyntheticRepo(tmp, { withGzipSidecar: true }));
  });

  for (const [label, options, code, detail] of [
    ["two different files declared at one path", { ...extraAsset(), manifestMutator: (m) => { m.packs.at(-1).artifacts[0].path = m.packs.find((pack) => pack.id === "font-assets").artifacts[0].path; } }, "CONFLICTING_ARTIFACT_PATH", /'assets\/syn-font-/],
    ["restricted asset name", extraAsset("assets/qcf-page.bin"), "UNSAFE_ARTIFACT_PATH", /'assets\/qcf-page\.bin' in pack 'extra'/],
    ["restricted channel name", { channelName: "qcf" }, "EXCLUDED_ASSET", /'channels\/qcf\.json'/],
    ["script pack that holds another script", { packMutator: (packs) => { packs["quran-script-qpc-hafs"].packId = "quran-script-digital-khatt-v2"; } }, "PACK_ID_MISMATCH", /'quran-script-qpc-hafs' .*'quran-script-digital-khatt-v2'/],
    ["sidecar that the manifest does not declare", { manifestMutator: (m, dir) => fs.writeFileSync(path.join(dir, `${m.packs[0].artifacts[0].path}.gz`), "x") }, "UNDECLARED_SIDECAR", /'packs\/quran-core\..*\.gz'/],
  ]) {
    test(`rejects: ${label}`, () => rejects(verifySynthetic(buildSyntheticRepo(tmp, options)), code, detail, label));
  }

  test("rejects: a channel that is not JSON, and a missing repository", async () => {
    const fx = buildSyntheticRepo(tmp);
    await verifySynthetic(fx);
    await rejects(verifySynthetic({ ...fx, repoDir: path.join(tmp, "absent") }), "MISSING_REPO_DIR", /\/absent'/);
    fs.writeFileSync(path.join(fx.repoDir, fx.channelRel), "{");
    await rejects(verifySynthetic(fx), "INVALID_JSON", /channel pointer \(public\.json\)/);
  });

  test("a staged directory holds one channel, or one release without a channel", async () => {
    const staged = (change = () => {}) => {
      const fx = buildSyntheticRepo(tmp);
      return verifyStaged(fx, change(fx.repoDir) ?? fx.repoDir);
    };
    const without = (...names) => (dir) => {
      for (const name of names) fs.renameSync(path.join(dir, name), path.join(tmp, `${path.basename(dir)}-${name}`));
    };
    assert.equal((await staged()).entryType, "channel");
    assert.equal((await staged(without("channels"))).entryType, "manifest");
    await rejects(staged((dir) => fs.copyFileSync(path.join(dir, "channels/public.json"), path.join(dir, "channels/other.json"))), "AMBIGUOUS_CHANNEL_INVENTORY", /found 2/);
    await rejects(staged((dir) => { without("channels")(dir); fs.mkdirSync(path.join(dir, "releases/other")); }), "AMBIGUOUS_RELEASE_INVENTORY", /found 2/);
    await rejects(staged(without("channels", "releases")), "MISSING_ENTRY_POINT", /neither channels\/ nor releases\//);
    await rejects(staged((dir) => path.join(dir, "absent")), "MISSING_STAGED_DIR", /\/absent'/);
  });

  test("links and special files are refused, even if they lead to the right content", async () => {
    const replaceByLink = (dir, rel) => {
      const original = path.join(tmp, `${path.basename(dir)}-original`);
      fs.renameSync(path.join(dir, rel), original);
      fs.symlinkSync(original, path.join(dir, rel));
    };
    const corePack = (dir) => `packs/${fs.readdirSync(path.join(dir, "packs")).find((name) => name.startsWith("quran-core."))}`;
    const extra = (dir) => path.join(dir, "packs/extra.json");
    for (const [change, detail, checks] of [
      [(dir) => replaceByLink(dir, corePack(dir)), /must be a regular non-symlink file: 'packs\/quran-core\./, [verifySynthetic, verifyStaged]],
      [(dir) => replaceByLink(dir, "packs"), /realpath escapes content repository root: 'packs\//, [verifySynthetic, verifyStaged]],
      [(dir) => fs.symlinkSync("elsewhere.json", extra(dir)), /Symbolic link forbidden .*'packs\/extra\.json'/, [verifyStaged]],
      [(dir) => execFileSync("mkfifo", [extra(dir)]), /Non-regular file forbidden .*'packs\/extra\.json'/, [verifyStaged]],
    ]) {
      for (const verify of checks) {
        const fx = buildSyntheticRepo(tmp);
        await verify(fx);
        change(fx.repoDir);
        await rejects(verify(fx), "UNSAFE_PATH", detail);
      }
    }
  });
});

describe("H6.3 publication eligibility comes from the records", () => {
  const resource = (index, change) => ({ attributionMutator: (pack) => change(pack.resources[index]) });
  const phrases = (change) => ({ mutashabihatMutator: approvedMutashabihat(change) });
  const occurrence = (change) => phrases((list) => change(list[1].occs[1]));
  const approvedThen = (change) => ({
    mutashabihatMutator: (pack) => {
      approvedMutashabihat()(pack);
      change(pack);
    },
  });
  const mutashabihatPack = (manifest) => manifest.packs.find((pack) => pack.id === "mutashabihat");

  test("valid twins: empty and approved datasets, and every cleared rights status", async () => {
    assert.equal((await verifySynthetic(buildSyntheticRepo(tmp))).identity.mutashabihatStatus, "empty_pending_scholarly_approval");
    assert.equal((await verifySynthetic(buildSyntheticRepo(tmp, phrases()))).identity.mutashabihatStatus, "approved_complete");
    for (const status of PUBLICATION_POLICY.clearedRightsStatuses) {
      await verifySynthetic(buildSyntheticRepo(tmp, resource(0, (res) => { res.rightsStatus = status; })));
    }
  });

  for (const [label, options, code, detail] of [
    // Rights and attribution. The second resource is not first-party.
    ...["blocked_do_not_ship", "unresolved_gate", "cleared_synthetic_test", "Cleared_With_Attribution", "cleared"].map((status) => [
      `eligible resource with rights status '${status}'`,
      resource(1, (res) => { res.rightsStatus = status; }),
      "CONTRADICTORY_RIGHTS_METADATA",
      new RegExp(`'synthetic-mutashabihat'.*'${status}'`),
    ]),
    ["cleared resource that is not eligible", resource(1, (res) => { res.distributionEligible = false; }), "INELIGIBLE_RIGHTS_SOURCE", /'synthetic-mutashabihat'/],
    ["uncleared resource that no artifact cites", { attributionMutator: (pack) => { pack.resources.push({ ...pack.resources[1], id: "synthetic-uncited", distributionEligible: false, rightsStatus: "unresolved_gate" }); } }, "INELIGIBLE_RIGHTS_SOURCE", /'synthetic-uncited'/],
    ["duplicate resource", { attributionMutator: (pack) => { pack.resources.push({ ...pack.resources[1] }); } }, "DUPLICATE_ATTRIBUTION_ID", /'synthetic-mutashabihat'/],
    ["blank attribution text", resource(1, (res) => { res.requiredAttribution = " "; }), "INCOMPLETE_ATTRIBUTION", /'synthetic-mutashabihat'/],
    ["third-party resource without a licence URL", resource(1, (res) => { res.licenseUrl = ""; }), "INCOMPLETE_ATTRIBUTION_URLS", /'synthetic-mutashabihat'/],

    // Scholarly review of each phrase and occurrence, with totals and digest still consistent.
    ["unapproved phrase", phrases((list) => { list[1].status = "pending"; list[1].isApproved = false; }), "UNAPPROVED_MUTASHABIHAT_PHRASE", /Phrase 2 has status='pending'/],
    ["phrase flagged unapproved", phrases((list) => { list[1].isApproved = false; }), "UNAPPROVED_MUTASHABIHAT_PHRASE", /Phrase 2 .*isApproved=false/],
    ["phrase without approved provenance", phrases((list) => { list[1].approval = "unverified"; }), "UNAPPROVED_MUTASHABIHAT_PHRASE", /Phrase 2 .*approval='unverified'/],
    ["phrase with a blocked source range", phrases((list) => { list[1].srcBlocked = true; }), "UNAPPROVED_MUTASHABIHAT_PHRASE", /Phrase 2 .*srcBlocked=true/],
    ["phrase without a valid source range", phrases((list) => { list[1].srcValid = false; }), "UNAPPROVED_MUTASHABIHAT_PHRASE", /Phrase 2 .*srcValid=false/],
    ["pending occurrence", occurrence((occ) => { occ[6] = "pending"; }), "UNAPPROVED_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*status='pending'/],
    ["occurrence without approved provenance", occurrence((occ) => { occ[7] = "unverified"; }), "UNAPPROVED_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*approval='unverified'/],
    ["occurrence without a token range", occurrence((occ) => { occ[4] = null; }), "INVALID_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*tokens null\.\.7 are not words/],

    // Canonical ranges. Both ayahs have words 1..3 and an end marker in position 4.
    ["phrase source that runs backwards", phrases((list) => { list[1].srcFrom = 3; list[1].srcTo = 2; }), "INVALID_MUTASHABIHAT_SOURCE_RANGE", /Phrase 2 .*range 3\.\.2 runs backwards/],
    ["phrase source that includes the end marker", phrases((list) => { list[1].srcTo = 4; }), "INVALID_MUTASHABIHAT_SOURCE_RANGE", /Phrase 2 .*range 2\.\.4 exceeds the 3 words of ayah 1/],
    ["phrase source outside the corpus", phrases((list) => { list[1].srcAyahIdx = 3; }), "INVALID_MUTASHABIHAT_SOURCE_RANGE", /Phrase 2 .*ayah 3 is not one of the 2 ayahs/],
    ["occurrence that runs backwards", occurrence((occ) => { [occ[2], occ[3], occ[4], occ[5]] = [3, 2, 7, 6]; }), "INVALID_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*range 3\.\.2 runs backwards/],
    ["occurrence that includes the end marker", occurrence((occ) => { occ[3] = 4; occ[5] = 8; }), "INVALID_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*range 2\.\.4 exceeds the 3 words of ayah 2/],
    ["occurrence outside the corpus", occurrence((occ) => { [occ[1], occ[4], occ[5]] = [3, 10, 11]; }), "INVALID_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*ayah 3 is not one of/],
    ["occurrence whose start token is another word", occurrence((occ) => { occ[4] = 5; }), "INVALID_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*tokens 5\.\.7 are not words 2\.\.3 of ayah 2/],
    ["occurrence whose tokens are in another ayah", occurrence((occ) => { occ[4] = 2; occ[5] = 3; }), "INVALID_MUTASHABIHAT_OCCURRENCE", /'syn:2:2' .*tokens 2\.\.3 are not words/],
    ["source ayah not marked as such", phrases((list) => { list[1].occs[0][9] = false; }), "CONTRADICTORY_MUTASHABIHAT_SOURCE", /'syn:2:1' in ayah 1 declares isSourceAyah=false/],
    ["other ayah marked as the source", occurrence((occ) => { occ[9] = true; }), "CONTRADICTORY_MUTASHABIHAT_SOURCE", /'syn:2:2' in ayah 2 .*source of phrase 2 is ayah 1/],
    ["token table with a gap", { ...phrases(), packMutator: (packs) => { const ayah = packs["quran-core"].ayahs[1]; ayah[3] += 1; ayah[4] += 1; } }, "INVALID_CANONICAL_TOKENS", /Ayah 1:2 spans tokens 6\.\.9, expected 5\.\.8/],
    ["token table shorter than declared", { ...phrases(), packMutator: (packs) => { packs["quran-core"].corpus.tokenCount = 9; } }, "INVALID_CANONICAL_TOKENS", /declares 2 ayahs \/ 9 tokens, found 2 \/ 8/],
    ["duplicate occurrence range", phrases((list) => { list[1].occs[1] = ["syn:2:3", ...list[1].occs[0].slice(1)]; }), "DUPLICATE_MUTASHABIHAT_RECORD", /'syn:2:3'/],
    ["duplicate phrase", phrases((list) => { list[1].id = 1; }), "DUPLICATE_MUTASHABIHAT_RECORD", /Phrase 1 appears twice/],
    ["phrase with a single occurrence", phrases((list) => { list[1].occs.pop(); }), "INSUFFICIENT_MUTASHABIHAT_OCCURRENCES", /Phrase 2 has 1/],

    // Summary fields must agree with the records.
    ["overstated phrase total", approvedThen((pack) => { pack.includedPhraseCount += 1; }), "MUTASHABIHAT_TOTALS_MISMATCH", /Declared 3 phrases .*found 2 \/ 4/],
    ["overstated approved occurrence total", approvedThen((pack) => { pack.approvedOccurrenceCount += 1; }), "MUTASHABIHAT_TOTALS_MISMATCH", /5 approved occurrences, found 2 \/ 4/],
    ["stale relationship digest", approvedThen((pack) => { pack.relationshipSha256 = "a".repeat(64); }), "MUTASHABIHAT_DIGEST_MISMATCH", /relationshipSha256/],
    ["approved status on an empty dataset", { mutashabihatMutator: (pack) => { pack.datasetStatus = "approved_complete"; } }, "CONTRADICTORY_MUTASHABIHAT_PACK", /does not fit 0 phrases/],
    ["quarantined entries in a public dataset", approvedThen((pack) => { pack.quarantined = [[1, 9, 1, 1, "blocked", "exact", false, []]]; }), "CONTRADICTORY_MUTASHABIHAT_PACK", /1 quarantined/],
    ["manifest status that differs from the dataset", { ...phrases(), manifestMutator: (m) => { m.mutashabihatStatus = "empty_pending_scholarly_approval"; } }, "MUTASHABIHAT_STATUS_MISMATCH", /'approved_complete'/],
    ["private visibility in a public release", approvedThen((pack) => { pack.visibility = "private_preview"; }), "INELIGIBLE_MUTASHABIHAT_PACK", /visibility='private_preview'/],
    ["artifact that cites no source at all", { manifestMutator: (m) => { mutashabihatPack(m).artifacts[0].attributionRefs = []; } }, "PRIVATE_MANIFEST_REJECTED", /pack 'mutashabihat' with empty attributionRefs/],
    ["approved phrases that cite no Mutashabihat source", { ...phrases(), manifestMutator: (m) => { mutashabihatPack(m).artifacts[0].attributionRefs = ["synthetic-first-party"]; } }, "MISSING_MUTASHABIHAT_PROVENANCE", /mutashabihat source/],

    // Pack identity and kind.
    ["core JSON pack relabelled as binary assets", { manifestMutator: (m) => { mutashabihatPack(m).kind = "cache-assets"; } }, "PACK_KIND_MISMATCH", /'mutashabihat' must be a required 'indexeddb-json'/],
    ["core pack made optional", { manifestMutator: (m) => { mutashabihatPack(m).required = false; } }, "PACK_KIND_MISMATCH", /'mutashabihat' .*required=false/],
    ["JSON artifact declared in a binary pack", { extraOptionalPack: { id: "extra", kind: "cache-assets", payload: { a: 1 }, distributionEligible: true } }, "PACK_KIND_MISMATCH", /'extra' artifacts do not match/],
    ["JSON bytes disguised as a binary asset", { extraOptionalPack: { id: "extra", kind: "cache-assets", mediaType: "application/octet-stream", path: "assets/extra.bin", payload: { a: 1 }, distributionEligible: true } }, "CACHE_ASSET_CONTAINS_JSON", /assets\/extra\.bin/],
    ["missing radio catalog", { manifestMutator: (m) => { m.packs = m.packs.filter((pack) => pack.id !== "radio-catalog"); } }, "MISSING_CORE_PACK", /'radio-catalog'/],
    ["attribution of another release", { packMutator: (packs) => { packs["source-attribution"].releaseId = "syn-other"; } }, "PACK_RELEASE_ID_MISMATCH", /'syn-other'/],
    ["pack of another corpus", { packMutator: (packs) => { packs["quran-search"].corpusCode = "OTHER"; } }, "PACK_CORPUS_MISMATCH", /'quran-search' .*'OTHER'/],
    ["ineligible render profile", { packMutator: (packs) => { packs["render-profiles"].profiles[0].distributionEligible = false; } }, "INELIGIBLE_RENDER_PROFILE", /'syn-printed'/],
    ["research-only render profile", { packMutator: (packs) => { packs["render-profiles"].profiles[0].isPrivateResearchOnly = true; } }, "INELIGIBLE_RENDER_PROFILE", /'syn-printed'/],
  ]) {
    test(`rejects: ${label}`, async () => {
      const fx = buildSyntheticRepo(tmp, options);
      for (const entry of [fx.channelRel, fx.manifestRel]) {
        await rejects(verifySynthetic(fx, entry), code, detail, `${label} through ${entry}`);
      }
    });
  }

  test("valid source ranges: one word, several words, a whole ayah, and none in an empty dataset", async () => {
    for (const [change, ranges] of [
      [null, ["1:1-1", "1:2-3"]],
      [(list) => { list[1].srcFrom = 1; }, ["1:1-1", "1:1-3"]],
      [(list) => { list[1].srcFrom = 3; }, ["1:1-1", "1:3-3"]],
    ]) {
      const fx = buildSyntheticRepo(tmp, phrases(change));
      const pack = JSON.parse(fs.readFileSync(path.join(fx.repoDir, "packs", fs.readdirSync(path.join(fx.repoDir, "packs")).find((name) => name.startsWith("mutashabihat."))), "utf8"));
      assert.deepEqual(pack.phrases.map((p) => `${p.srcAyahIdx}:${p.srcFrom}-${p.srcTo}`), ranges);
      for (const entry of [fx.channelRel, fx.manifestRel]) await verifySynthetic(fx, entry);
    }
    const empty = buildSyntheticRepo(tmp);
    for (const entry of [empty.channelRel, empty.manifestRel]) await verifySynthetic(empty, entry);
  });

  test("private development keeps unapproved data but still checks its totals", async () => {
    const key = makeEd25519Key("syn-private-k1", "private_development");
    const preview = (change = () => {}) => ({
      trustDomain: "private_development",
      publicationMode: "private_development",
      channelName: "private-dev",
      signingKeys: [key],
      attributionMutator: (pack) => {
        pack.resources[1].rightsStatus = "unresolved_gate";
        pack.resources[1].distributionEligible = false;
      },
      mutashabihatMutator: (pack) => {
        approvedMutashabihat((list) => { list[1].occs[1][6] = "pending"; list[1].occs[1][7] = "unverified"; })(pack);
        Object.assign(pack, { datasetStatus: "private_preview_unapproved", visibility: "private_preview", containsPrivatePreviewData: true, approvedPhraseCount: 0, approvedOccurrenceCount: 0 });
        change(pack);
      },
      manifestMutator: (m) => { m.containsPrivatePreviewData = true; },
    });
    const check = (options) => {
      const fx = buildSyntheticRepo(tmp, options);
      return verifyV2BundleForPackaging(fx.repoDir, fx.channelRel, {
        clientMode: "private_development",
        overrideTrustRoots: [key.trustRoot],
        syntheticPackagingTest: true,
      });
    };
    assert.equal((await check(preview())).identity.containsPrivatePreviewData, true);
    await rejects(check(preview((pack) => { pack.includedPhraseCount = 9; })), "MUTASHABIHAT_TOTALS_MISMATCH", /Declared 9 phrases/);
    await rejects(
      check({ ...preview(), manifestMutator: (m) => { m.containsPrivatePreviewData = true; mutashabihatPack(m).kind = "cache-assets"; } }),
      "PACK_KIND_MISMATCH",
      /'mutashabihat'/,
    );
  });
});

describe("H6.4 direct manifests have no channel sequence", () => {
  const releaseSignedBy = (window, channelSequence = 5) => {
    const key = makeEd25519Key("syn-window-k1", "production", "active", window);
    const fx = buildSyntheticRepo(tmp, { signingKeys: [key], channelSequence });
    return { ...fx, trustRoots: [key.trustRoot] };
  };

  test("a key without a sequence window authenticates both entry types", async () => {
    const fx = releaseSignedBy({});
    const viaChannel = await verifySynthetic(fx);
    const direct = await verifySynthetic(fx, fx.manifestRel);
    assert.equal(viaChannel.identity.channel.sequence, 5);
    assert.equal(direct.identity.channel, null);
    assert.equal(direct.identity.entryType, "manifest");
    assert.equal(direct.identity.manifestSha256, viaChannel.identity.manifestSha256);
  });

  // releaseSequence is also 5 here, inside every window. It must not stand in for channelSequence.
  for (const window of [{ minChannelSequence: 3 }, { maxChannelSequence: 9 }, { minChannelSequence: 5, maxChannelSequence: 5 }]) {
    test(`key window ${JSON.stringify(window)} needs a signed channel`, async () => {
      const fx = releaseSignedBy(window);
      assert.equal((await verifySynthetic(fx)).identity.channel.sequence, 5);
      await rejects(verifySynthetic(fx, fx.manifestRel), "CHANNEL_SEQUENCE_REQUIRED", /releases\/syn-2026-r1\/manifest\.json/);
    });
  }

  test("windows and revocation keep their meaning on a channel", async () => {
    await rejects(verifySynthetic(releaseSignedBy({ minChannelSequence: 6 })), "KEY_NOT_YET_VALID", /syn-window-k1/);
    await rejects(verifySynthetic(releaseSignedBy({ maxChannelSequence: 4 })), "RETIRED_KEY", /channels\/public\.json/);
    const revoked = releaseSignedBy({ revokedAtSequence: 9 });
    await verifySynthetic(revoked);
    await rejects(verifySynthetic(revoked, revoked.manifestRel), "REVOKED_KEY", /syn-window-k1/);
  });

  test("a second key without a window still authenticates a direct manifest", async () => {
    const windowed = makeEd25519Key("syn-window-k1", "production", "active", { maxChannelSequence: 9 });
    const open = makeEd25519Key("syn-open-k1");
    const fx = buildSyntheticRepo(tmp, { signingKeys: [windowed, open] });
    const result = await verifySynthetic(fx, fx.manifestRel, [windowed.trustRoot, open.trustRoot]);
    assert.deepEqual(result.verifiedManifestKeyIds, ["syn-open-k1"]);
  });
});
