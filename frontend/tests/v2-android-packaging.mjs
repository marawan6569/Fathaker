#!/usr/bin/env node
/**
 * Phase 6E.0B-R1: client mode and content identity of finished sites and Android packages (H6.2, H6.6).
 *
 * Every rejection is asserted by its exact code and by the detail that names the culprit, and has a
 * valid twin that differs in one respect only. Fixtures are neutral synthetic releases signed with
 * ephemeral keys.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { BUILD_METADATA_FILE, verifyProductSite } from "../scripts/v2-product-site.mjs";
import { assertSameContentIdentity, verifyStagedContentDirectory } from "../scripts/verify-v2-bundle.mjs";
import {
  assertBuilt,
  buildSite,
  cleanCheckout,
  packageAndroid,
  run,
  syntheticEnv,
} from "./support/disposable-build.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import {
  buildSyntheticRepo,
  makeEd25519Key,
  rejectionCode,
  rejects,
  snapshotTree,
  verifySynthetic,
} from "./support/synthetic-release.mjs";

let tmp;
before(() => {
  tmp = createDisposableDir("fathaker-r1-");
});
after(() => removeDisposableDir(tmp));

const scratch = (name) => fs.mkdtempSync(path.join(tmp, `${name}-`));

describe("H6.2 and H6.6: finished sites and Android packaging", { concurrency: 4 }, () => {
  let frontend;
  let roots;
  let privateSite;
  let productionSite;
  let shellSite;
  let v1Site;
  const synthetic = () => syntheticEnv(roots);

  before(async () => {
    frontend = cleanCheckout(tmp);
    const dir = scratch("sites");
    const privateKey = makeEd25519Key("syn-private-k1", "private_development");
    const productionKey = makeEd25519Key("syn-prod-k9");
    roots = [privateKey.trustRoot, productionKey.trustRoot];
    const privateRepo = buildSyntheticRepo(tmp, { trustDomain: "private_development", publicationMode: "private_development", channelName: "private-dev", signingKeys: [privateKey] });
    const productionRepo = buildSyntheticRepo(tmp, { signingKeys: [productionKey] });
    privateSite = path.join(dir, "private");
    productionSite = path.join(dir, "production");
    shellSite = path.join(dir, "shell");
    const v1Checkout = cleanCheckout(tmp);
    v1Site = path.join(v1Checkout, "build");
    const [v1, ...built] = await Promise.all([
      run(process.execPath, ["scripts/build.mjs"], { cwd: v1Checkout }),
      buildSite(frontend, { out: privateSite, repo: privateRepo.repoDir, mode: "private_development", roots }),
      buildSite(cleanCheckout(tmp), { out: productionSite, repo: productionRepo.repoDir, roots }),
      buildSite(cleanCheckout(tmp), { out: shellSite, repo: dir, bundle: false }),
    ]);
    assert.equal(v1.status, 0, v1.stderr.slice(-2000));
    built.forEach(assertBuilt);
  });

  const copyOf = (site, change = () => {}) => {
    const copy = path.join(scratch("copy"), "site");
    fs.cpSync(site, copy, { recursive: true });
    change(copy);
    return copy;
  };
  const editMetadata = (change) => (site) => {
    const file = path.join(site, BUILD_METADATA_FILE);
    const meta = JSON.parse(fs.readFileSync(file, "utf8"));
    change(meta);
    fs.writeFileSync(file, JSON.stringify(meta));
  };
  const dropMetadata = (site) => fs.rmSync(path.join(site, BUILD_METADATA_FILE));
  const addPackAs = (rel) => (site) => {
    fs.mkdirSync(path.dirname(path.join(site, rel)), { recursive: true });
    fs.writeFileSync(path.join(site, rel), '{"packId":"radio-catalog"}');
  };
  // The path policy has to allow this name, because Vite chooses the names of its scripts.
  const addPackAsScript = addPackAs("_app/immutable/x.js");
  const check = (site, options = {}) =>
    verifyProductSite(site, { overrideTrustRoots: roots, syntheticPackagingTest: true, ...options });

  test("mode comes from the build metadata and every contradiction has its own reason", async () => {
    for (const [site, mode, release] of [[privateSite, "private_development", "syn-2026-r1"], [productionSite, "production", "syn-2026-r1"], [shellSite, "production", undefined]]) {
      for (const requestedMode of [undefined, mode]) {
        const result = await check(site, { requestedMode, allowRemoteContent: site === shellSite });
        assert.deepEqual([result.clientMode, result.bundledContent?.releaseId], [mode, release]);
      }
    }
    // Sites built before the metadata existed: private development only, and only when asked for.
    const oldPrivate = copyOf(privateSite, dropMetadata);
    assert.equal((await check(oldPrivate, { requestedMode: "private_development" })).clientMode, "private_development");
    await rejects(check(oldPrivate), "CLIENT_MODE_UNSPECIFIED", /FATHAKER_CLIENT_MODE=private_development/);
    await rejects(check(copyOf(productionSite, dropMetadata), { requestedMode: "production" }), "BUILD_METADATA_REQUIRED", /fathaker-build\.json/);
    // The audited case: an explicit private mode must not override a production shell.
    await rejects(check(copyOf(shellSite, dropMetadata), { requestedMode: "private_development", allowRemoteContent: true }), "SHELL_MODE_MISMATCH", /not built as private_development/);

    await rejects(check(productionSite, { requestedMode: "private_development" }), "CLIENT_MODE_CONFLICT", /built as production/);
    await rejects(check(privateSite, { requestedMode: "production" }), "CLIENT_MODE_CONFLICT", /built as private_development/);
    await rejects(check(privateSite, { requestedMode: "debug" }), "INVALID_CLIENT_MODE", /'debug'/);
    await rejects(check(copyOf(shellSite, editMetadata((m) => { m.clientMode = "private_development"; })), { allowRemoteContent: true }), "SHELL_MODE_MISMATCH", /private_development/);
    await rejects(check(copyOf(productionSite, editMetadata((m) => { m.clientMode = "private_development"; }))), "BUILD_METADATA_CONFLICT", /production\/public_eligible/);
    await rejects(check(copyOf(productionSite, editMetadata((m) => { m.clientMode = "staging"; }))), "BUILD_METADATA_INVALID", /does not describe/);
    await rejects(check(copyOf(productionSite, editMetadata((m) => { m.shellFiles = null; }))), "BUILD_METADATA_INVALID", /does not describe/);
    await rejects(check(productionSite, { syntheticPackagingTest: false, overrideTrustRoots: undefined }), "SYNTHETIC_BUILD_REFUSED", /synthetic test trust roots/);
    await rejects(check(shellSite), "NO_BUNDLED_CONTENT", /FATHAKER_ALLOW_REMOTE_CONTENT=1/);
  });

  test("a site is refused if any file was changed, removed or added after the build", async () => {
    await check(copyOf(privateSite));
    for (const [change, code, detail] of [
      [(site) => fs.appendFileSync(path.join(site, "tone.wav"), "x"), "SITE_CHANGED_SINCE_BUILD", /'tone\.wav' is not as it was built/],
      [(site) => fs.rmSync(path.join(site, "brand/icons.css")), "SITE_CHANGED_SINCE_BUILD", /'brand\/icons\.css' is not as it was built/],
      [addPackAsScript, "SITE_CHANGED_SINCE_BUILD", /'_app\/immutable\/x\.js' is not as it was built/],
      // Station pages have no data file of their own, so the path policy refuses the name itself.
      [addPackAs("radio/x/__data.json"), "UNEXPECTED_SITE_FILE", /'radio\/x\/__data\.json'/],
    ]) {
      await rejects(check(copyOf(privateSite, change)), code, detail);
    }
    // A site from before the metadata existed has no record to compare with. Its data still shows.
    const oldSite = (change) => check(copyOf(privateSite, (site) => { dropMetadata(site); change(site); }), { requestedMode: "private_development" });
    await oldSite(() => {});
    await rejects(oldSite(addPackAsScript), "UNEXPECTED_SITE_FILE", /'_app\/immutable\/x\.js' holds JSON data/);
    await rejects(oldSite(addPackAs("local-media/catalog.json")), "UNEXPECTED_SITE_FILE", /'local-media\/catalog\.json' is not a media catalog/);
  });

  test("another valid release in place of the bundled one is detected", async () => {
    const productionKey = makeEd25519Key("syn-prod-k10");
    const trusted = [...roots, productionKey.trustRoot];
    const other = buildSyntheticRepo(tmp, { signingKeys: [productionKey], releaseId: "syn-other" });
    const swapped = copyOf(productionSite, (site) => {
      fs.renameSync(path.join(site, "content-v2"), path.join(scratch("replaced"), "content-v2"));
      fs.cpSync(other.repoDir, path.join(site, "content-v2"), { recursive: true });
    });
    // The replacement is a complete, trusted release. Only its identity is wrong.
    await verifyStagedContentDirectory(path.join(swapped, "content-v2"), { clientMode: "production", overrideTrustRoots: trusted, syntheticPackagingTest: true });
    await rejects(check(swapped, { overrideTrustRoots: trusted }), "CONTENT_IDENTITY_MISMATCH", /'channel' changed since verification/);

    const { identity } = await verifySynthetic(other, other.channelRel, trusted);
    assertSameContentIdentity(identity, structuredClone(identity), "control");
    const altered = structuredClone(identity);
    altered.files[0].bytes += 1;
    assert.throws(() => assertSameContentIdentity(identity, altered, "copy"), (err) => rejectionCode(err) === "CONTENT_IDENTITY_MISMATCH" && /'files'/.test(err.message));
  });

  test("Android packages exactly the verified site", async () => {
    const result = await packageAndroid(frontend, tmp, privateSite, synthetic());
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /SITE_VERIFIED product=fathaker-v2 mode=private_development .*release=syn-2026-r1 .*contentFiles=14/);
    assert.match(result.stdout, /APK_ASSETS_VERIFIED files=\d+ contentFiles=14/);
    assert.equal(result.containerRuns, 2);
    const stage = path.join(result.builder, result.leftovers[0]);
    const inventory = JSON.parse(fs.readFileSync(path.join(stage, "site-inventory.json")));
    assert.deepEqual(Object.fromEntries(inventory.files.map((file) => [file.path, file.sha256])), snapshotTree(privateSite));

    const shell = await packageAndroid(frontend, tmp, shellSite, { FATHAKER_ALLOW_REMOTE_CONTENT: "1" });
    assert.equal(shell.status, 0, shell.stderr);
    assert.match(shell.stdout, /mode=production .*release=none manifest=none contentFiles=0/);
  });

  test("a schema-v1 site still packages without naming a mode", async () => {
    const result = await packageAndroid(frontend, tmp, v1Site);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /SITE_VERIFIED product=fathaker-v1 mode=null .*contentFiles=0/);
    assert.match(result.stdout, /APK_ASSETS_VERIFIED files=\d+ contentFiles=0/);
    // Release content makes it a V2 site, and those have to say what they are.
    await rejects(check(copyOf(v1Site, (dir) => fs.mkdirSync(path.join(dir, "content-v2")))), "CLIENT_MODE_UNSPECIFIED", /fathaker-build\.json/);
    await rejects(check(copyOf(v1Site, (dir) => fs.rmSync(path.join(dir, "content/manifest.json")))), "NO_BUNDLED_CONTENT", /bundles no library/);
  });

  test("each Android gate stops the build for its own reason, before any container starts", async () => {
    const leak = (site) => {
      const chunk = fs.readdirSync(path.join(site, "_app"), { recursive: true }).find((rel) => rel.endsWith(".js"));
      fs.appendFileSync(path.join(site, "_app", chunk), "\n//fathaker-dev-2026-k1");
    };
    const corruptPack = (site) => {
      const pack = fs.readdirSync(path.join(site, "content-v2/packs"))[0];
      fs.appendFileSync(path.join(site, "content-v2/packs", pack), " ");
    };
    for (const [code, detail, site, env] of [
      ["CLIENT_MODE_CONFLICT", /Requested production/, privateSite, { ...synthetic(), FATHAKER_CLIENT_MODE: "production" }],
      ["CLIENT_MODE_UNSPECIFIED", /fathaker-build\.json/, copyOf(privateSite, dropMetadata), synthetic()],
      ["SHELL_MODE_MISMATCH", /not built as private_development/, copyOf(shellSite, dropMetadata), { FATHAKER_ALLOW_REMOTE_CONTENT: "1", FATHAKER_CLIENT_MODE: "private_development" }],
      ["PRODUCTION_BUNDLE_LEAK", /'fathaker-dev-2026-k1' in '_app\//, copyOf(shellSite, leak), { FATHAKER_ALLOW_REMOTE_CONTENT: "1" }],
      ["SYNTHETIC_BUILD_REFUSED", /synthetic/, productionSite, {}],
      ["NO_BUNDLED_CONTENT", /FATHAKER_ALLOW_REMOTE_CONTENT=1/, shellSite, {}],
      ["UNEXPECTED_CONTENT_IN_SHELL", /content-v2/, copyOf(shellSite, (dir) => fs.mkdirSync(path.join(dir, "content-v2"))), { FATHAKER_ALLOW_REMOTE_CONTENT: "1" }],
      ["UNEXPECTED_UNLISTED_FILE", /packs\/sentinel\.json/, copyOf(privateSite, (dir) => fs.writeFileSync(path.join(dir, "content-v2/packs/sentinel.json"), "{}")), synthetic()],
      ["LENGTH_MISMATCH", /Artifact 'packs\/.+' byte length mismatch/, copyOf(privateSite, corruptPack), synthetic()],
      ["MISSING_SITE", /index\.html/, copyOf(privateSite, (dir) => fs.rmSync(path.join(dir, "index.html"))), synthetic()],
      ["SITE_CHANGED_SINCE_BUILD", /'_app\/immutable\/x\.js'/, copyOf(shellSite, addPackAsScript), { FATHAKER_ALLOW_REMOTE_CONTENT: "1" }],
    ]) {
      const result = await packageAndroid(frontend, tmp, site, env);
      assert.equal(result.status, 1, code);
      assert.match(result.stderr, new RegExp(`^${code}: `), result.stderr);
      assert.match(result.stderr, detail);
      assert.deepEqual([result.containerRuns, result.leftovers], [0, []], code);
    }
  });

  test("a finished APK that differs from the verified site is discarded", async () => {
    for (const [tamper, code, detail] of [
      ["change", "APK_ASSET_CHANGED", /'index\.html'/],
      ["extra", "APK_ASSET_UNEXPECTED", /'content-v2\/packs\/extra\.json'/],
      ["missing", "APK_ASSET_MISSING", /'tone\.wav'/],
      // The stand-in adds the same file empty, as Capacitor does. Only that is accepted.
      ["cordova", "APK_ASSET_UNEXPECTED", /'cordova\.js' was not in the verified site/],
      ["truncate", "APK_UNREADABLE", /app-debug\.apk' has no ZIP directory/],
      ["damage", "APK_UNREADABLE", /Damaged ZIP directory/],
    ]) {
      const result = await packageAndroid(frontend, tmp, privateSite, { ...synthetic(), STUB_TAMPER: tamper });
      assert.equal(result.status, 1, tamper);
      assert.match(result.stdout, /SITE_VERIFIED/);
      assert.match(result.stderr, new RegExp(`^${code}: `, "m"), result.stderr);
      assert.match(result.stderr, detail);
      assert.deepEqual([result.containerRuns, result.leftovers], [2, []], tamper);
    }
  });

  test("a failed build deletes its own staging directory and nothing that took its place", async () => {
    const keep = scratch("keep");
    fs.writeFileSync(path.join(keep, "keep.txt"), "keep");
    for (const replacement of ["link", "directory"]) {
      const result = await packageAndroid(frontend, tmp, privateSite, { ...synthetic(), STUB_REPLACE_STAGE: replacement, STUB_KEEP: keep });
      assert.equal(result.status, 9, result.stderr);
      assert.match(result.stderr, /^UNSAFE_CLEANUP: '.*\/project\.\w{8}' is not the directory this build created/m);
      const stage = result.leftovers.find((name) => !name.endsWith(".moved"));
      assert.deepEqual(result.leftovers.sort(), [stage, `${stage}.moved`], "neither directory may be deleted");
      assert.equal(fs.readFileSync(path.join(result.builder, stage, "keep.txt"), "utf8"), "keep");
    }
    // The control fails at the same point without a replacement, and cleans up after itself.
    const control = await packageAndroid(frontend, tmp, privateSite, { ...synthetic(), STUB_REPLACE_STAGE: "none" });
    assert.deepEqual([control.status, control.leftovers, /UNSAFE_CLEANUP/.test(control.stderr)], [9, [], false]);
  });
});
