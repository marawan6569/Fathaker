#!/usr/bin/env node
/**
 * Phase 6E.0B-R1: real product builds from clean checkouts (H6.1, H6.2, H6.4, H6.5, H6.6).
 *
 * Every rejection is asserted by its exact code and by the detail that names the culprit, and has a
 * valid twin that differs in one respect only. Fixtures are neutral synthetic releases signed with
 * ephemeral keys.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";

import { assertStaticSources } from "../scripts/static-sources.mjs";
import { BUILD_METADATA_FILE } from "../scripts/v2-product-site.mjs";
import { verifyStagedContentDirectory } from "../scripts/verify-v2-bundle.mjs";
import {
  assertBuilt,
  assertBuildRejected,
  buildSite,
  cleanCheckout,
  GENERATED_FILES,
  run,
  syntheticEnv,
} from "./support/disposable-build.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import {
  buildSyntheticRepo,
  makeEd25519Key,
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

describe("H6.1, H6.2 and H6.5: real builds", { concurrency: 5 }, () => {
  test("clean checkout: shell-only build is content-free, and replaces a build that had content", async () => {
    const frontend = cleanCheckout(tmp);
    for (const rel of GENERATED_FILES) assert.equal(fs.existsSync(path.join(frontend, rel)), false, rel);
    const out = path.join(scratch("shell"), "site");
    const fx = buildSyntheticRepo(tmp);

    const full = assertBuilt(await buildSite(frontend, { out, repo: fx.repoDir, roots: fx.trustRoots }));
    const { identity } = await verifySynthetic(fx);
    const shipped = fs.readdirSync(path.join(out, "content-v2"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    assert.equal(full.bundledContent.releaseId, "syn-2026-r1");
    assert.equal(shipped.length, identity.files.length);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, BUILD_METADATA_FILE))).bundledContent, identity);
    assert.equal(fs.existsSync(path.join(out, "content")), false, "the neutral v1 corpus is not part of V2");

    const shell = assertBuilt(await buildSite(frontend, { out, repo: scratch("empty"), bundle: false }));
    assert.equal(shell.bundledContent, null);
    const inventory = Object.keys(snapshotTree(out));
    assert.deepEqual(inventory.filter((rel) => /content|packs\/|releases\/|channels\/|manifest\.json/.test(rel)), []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, BUILD_METADATA_FILE))).bundledContent, null);
    // The worker's routing code names content paths. Its precache list must not.
    const [, precached] = /^const hashes=(\{.*?\}), shell=/.exec(fs.readFileSync(path.join(out, "sw.js"), "utf8"));
    assert.deepEqual(Object.keys(JSON.parse(precached)).filter((url) => /content|fathaker-build/.test(url)), []);
  });

  test("clean checkout: standalone verification generates what it imports", async () => {
    const frontend = cleanCheckout(tmp);
    for (const rel of GENERATED_FILES) assert.equal(fs.existsSync(path.join(frontend, rel)), false, rel);
    const fx = buildSyntheticRepo(tmp);
    // From another directory, as a release script would call it.
    const verifyCli = (entry) =>
      run(process.execPath, [path.join(frontend, "scripts/verify-v2-bundle.mjs"), fx.repoDir, entry, "production"], { cwd: tmp, env: syntheticEnv(fx.trustRoots) });
    const ok = await verifyCli(fx.channelRel);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).status, "PASS");
    const bad = await verifyCli("channels/other.json");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^MISSING_FILE: .*channels\/other\.json/);
  });

  // A file under static/ is copied into the output by Vite itself, whatever the builder bundles.
  for (const [label, bundle, planted, data, code, detail] of [
    ["content-v2/ in a shell-only build", false, "content-v2/packs/sentinel.json", "{}", "UNEXPECTED_CONTENT_IN_SHELL", /content-v2/],
    ["an unlisted pack in a content build", true, "content-v2/packs/sentinel.json", "{}", "UNEXPECTED_UNLISTED_FILE", /packs\/sentinel\.json/],
    ["an unknown file in a shell-only build", false, "library/sentinel.json", "{}", "UNEXPECTED_SITE_FILE", /'library\/sentinel\.json' is not part of/],
    // Neither the name nor the content gives this one away in the finished site. Only its origin does.
    ["a file under the name of a generated one", false, "_app/immutable/x.js", "export {};", "UNEXPECTED_STATIC_FILE", /'static\/_app\/immutable\/x\.js' is not one of/],
  ]) {
    test(`planted static file: ${label}`, async () => {
      const frontend = cleanCheckout(tmp);
      const fx = buildSyntheticRepo(tmp);
      const out = path.join(scratch("planted"), "site");
      const build = () =>
        buildSite(frontend, { out, repo: bundle ? fx.repoDir : scratch("empty"), bundle, roots: bundle ? fx.trustRoots : undefined });
      assertBuilt(await build());
      const before = snapshotTree(out);
      const file = path.join(frontend, "static", planted);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
      assertBuildRejected(await build(), code, detail, out, before);
    });
  }

  // The media directory is the other place that files are copied from.
  test("a media directory ships only images and its own catalog", async () => {
    const frontend = cleanCheckout(tmp);
    const media = scratch("media");
    const out = path.join(scratch("with-media"), "site");
    const build = () => buildSite(frontend, { out, repo: scratch("empty"), bundle: false, media });
    const pack = '{"packId":"radio-catalog"}';
    const good = {
      "catalog.json": JSON.stringify({ revision: "a".repeat(64), navigation: {}, stations: { 1: { url: null } }, audio: {} }),
      "1-artwork.webp": "RIFF\0\0\0\0WEBP",
    };
    const write = (files) => Object.entries(files).forEach(([name, data]) => fs.writeFileSync(path.join(media, name), data));
    write({ ...good, "pack.json": pack });
    assertBuilt(await build());
    const before = snapshotTree(out);
    assert.deepEqual(fs.readdirSync(path.join(out, "local-media")).sort(), ["1-artwork.webp", "catalog.json"]);
    assert.equal(fs.readFileSync(path.join(out, "local-media/catalog.json"), "utf8"), good["catalog.json"]);

    write({ "1-artwork.webp": pack });
    assertBuildRejected(await build(), "UNEXPECTED_SITE_FILE", /'local-media\/1-artwork\.webp' holds JSON data/, out, before);
    write({ ...good, "catalog.json": pack });
    assertBuildRejected(await build(), "UNEXPECTED_SITE_FILE", /'local-media\/catalog\.json' is not a media catalog/, out, before);
  });

  test("static/ holds only the app's own assets, by name and by content", async () => {
    const frontend = cleanCheckout(tmp);
    const dir = path.join(frontend, "static");
    const check = async () => assertStaticSources(dir);
    const pack = '{"packId":"radio-catalog"}';
    await check();
    assert.equal((await run(process.execPath, ["scripts/prepare.mjs"], { cwd: frontend })).status, 0);
    assert.equal(fs.readdirSync(path.join(dir, "content")).length, 2, "the neutral library and its manifest");
    await check();
    for (const [rel, detail] of [
      ["_app/immutable/pack.js", /'static\/_app\/immutable\/pack\.js' is not one of/],
      ["local-media/1-artwork.webp", /'static\/local-media\/1-artwork\.webp' is not one of/],
      ["content/pack.json", /'static\/content\/pack\.json' is not one of/],
      [`content/${"a".repeat(64)}.json`, /'static\/content\/a{64}\.json' is not one of/],
      ["sw.js", /'static\/sw\.js' is not one of/],
      ["brand/notes.txt", /'static\/brand\/notes\.txt' holds JSON data/],
    ]) {
      const file = path.join(dir, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, pack);
      await rejects(check(), "UNEXPECTED_STATIC_FILE", detail, rel);
      fs.rmSync(file);
    }
    fs.writeFileSync(path.join(dir, "brand/notes.txt"), "a licence text");
    await check();
    fs.symlinkSync("notes.txt", path.join(dir, "brand/link.txt"));
    await rejects(check(), "UNEXPECTED_STATIC_FILE", /'static\/brand\/link\.txt' is not one of/);
  });

  test("the schema-v1 build refuses release content from static/", async () => {
    const frontend = cleanCheckout(tmp);
    const out = path.join(frontend, "build");
    const build = (env = {}) => run(process.execPath, ["scripts/build.mjs"], { cwd: frontend, env });
    // Vite reads its configuration after the first check, so this plants the file behind it.
    fs.appendFileSync(
      path.join(frontend, "vite.config.js"),
      `\nimport { mkdirSync, writeFileSync } from "node:fs";
if (process.env.PLANT_DURING_BUILD) {
  mkdirSync("static/content-v2/packs", { recursive: true });
  writeFileSync("static/content-v2/packs/sentinel.json", "{}");
}\n`,
    );
    const ok = await build();
    assert.equal(ok.status, 0, ok.stderr.slice(-2000));
    const site = snapshotTree(out);
    assert.ok(site["sw.js"] && site["content/manifest.json"]);
    assert.deepEqual(Object.keys(site).filter((rel) => rel.startsWith("content-v2")), []);

    // A library that an earlier version left behind has a valid name, but it is not the neutral one.
    const leftover = path.join(frontend, "static/content", `${"a".repeat(64)}.json`);
    fs.writeFileSync(leftover, "{}");
    assertBuildRejected(await build(), "UNEXPECTED_STATIC_FILE", /'static\/content\/a{64}\.json' is not one of/, out, site);
    fs.rmSync(leftover);

    const during = await build({ PLANT_DURING_BUILD: "1" });
    assert.notEqual(during.status, 0);
    assert.match(during.stderr, /Error: UNEXPECTED_CONTENT_IN_SHELL: 'build\/content-v2' does not belong/);
    assert.equal(fs.existsSync(path.join(out, "sw.js")), false, "the refused site must stay unfinished");

    // The file is still in static/, so the next build stops before it touches the output.
    assertBuildRejected(await build(), "UNEXPECTED_STATIC_FILE", /'static\/content-v2\/packs\/sentinel\.json' is not one of/, out, snapshotTree(out));
  });

  test("a failed replacement restores the previous site, and a successful one keeps it beside the new one", async () => {
    const frontend = cleanCheckout(tmp);
    const dir = scratch("replacement");
    const out = path.join(dir, "site");
    // Fails one file operation of the builder itself, as a disk error would. The paths identify it.
    const hook = path.join(frontend, "fault.mjs");
    fs.writeFileSync(
      hook,
      `import fs from "node:fs";
const [method, source, target] = JSON.parse(process.env.FAULT);
const original = fs[method];
fs[method] = (from, ...rest) => {
  if (new RegExp(source).test(from) && (!target || rest[0] === target)) {
    throw Object.assign(new Error(\`EIO: injected \${method} fault: \${from}\`), { code: "EIO" });
  }
  return original(from, ...rest);
};\n`,
    );
    const build = (...fault) =>
      buildSite(frontend, {
        out,
        repo: scratch("empty"),
        bundle: false,
        env: fault.length ? { FAULT: JSON.stringify(fault), NODE_OPTIONS: `--import=${pathToFileURL(hook)}` } : {},
      });
    assertBuilt(await build());
    const previous = snapshotTree(out);

    // The second rename fails, when the previous site has already been moved aside.
    assertBuildRejected(await build("renameSync", "/\\.site\\.build-\\w+/site$", out), "EIO", /injected renameSync fault: .*\/site$/m, out, previous);

    // Every deletion of an old file would fail, but none is attempted. Then an ordinary repeated build.
    const kept = new Set();
    for (const fault of [["unlinkSync", "/previous/"], []]) {
      const { ino } = fs.statSync(out);
      const result = await build(...fault);
      const { previousOutput } = assertBuilt(result);
      assert.match(path.relative(dir, previousOutput), /^\.site\.build-\w{6}\/previous$/);
      assert.ok(result.stderr.includes(`The replaced output was kept in '${previousOutput}'.`), result.stderr);
      assert.notEqual(fs.statSync(out).ino, ino, "the new site must be in place");
      assert.equal(fs.statSync(previousOutput).ino, ino);
      kept.add(previousOutput);
      for (const site of [out, ...kept]) assert.deepEqual(snapshotTree(site), previous); // same sources, same site
    }
    assert.deepEqual(fs.readdirSync(dir).sort(), [...[...kept].map((site) => path.basename(path.dirname(site))), "site"].sort());
  });

  test("a repository swapped during the build cannot change what is shipped", async () => {
    const frontend = cleanCheckout(tmp);
    const key = makeEd25519Key("syn-swap-k1");
    const roots = [key.trustRoot];
    // Same signer, release ID and paths. Only the sequence, and with it the manifest digest, differs.
    const newer = buildSyntheticRepo(tmp, { signingKeys: [key], channelSequence: 2 });
    const older = buildSyntheticRepo(tmp, { signingKeys: [key], channelSequence: 1 });
    const identityOf = async (fx) => (await verifySynthetic(fx, fx.channelRel, roots)).identity;
    const [identity, olderIdentity] = [await identityOf(newer), await identityOf(older)];
    assert.deepEqual(olderIdentity.files.map((file) => file.path), identity.files.map((file) => file.path));
    assert.notEqual(olderIdentity.manifestSha256, identity.manifestSha256);
    // Vite starts after verification, so this swaps in another valid release at the audited moment.
    fs.appendFileSync(
      path.join(frontend, "vite.config.js"),
      `\nimport { cpSync, existsSync, renameSync } from "node:fs";
const [target, older, aside] = ${JSON.stringify([newer.repoDir, older.repoDir, `${newer.repoDir}-before-swap`])};
if (!existsSync(aside)) { // Vite loads this file more than once
  renameSync(target, aside);
  cpSync(older, target, { recursive: true });
}\n`,
    );
    const out = path.join(scratch("swap"), "site");
    const summary = assertBuilt(await buildSite(frontend, { out, repo: newer.repoDir, roots }));

    assert.deepEqual(await identityOf(newer), olderIdentity, "the swap must have happened");
    assert.equal(summary.bundledContent.channelSequence, 2);
    const staged = await verifyStagedContentDirectory(path.join(out, "content-v2"), {
      clientMode: "production",
      overrideTrustRoots: roots,
      syntheticPackagingTest: true,
    });
    assert.deepEqual(staged.identity, identity);
  });

  test("direct-manifest builds install through the manifest, channel builds through the channel", async () => {
    const fx = buildSyntheticRepo(tmp);
    const dir = scratch("entry");
    const [direct, channel] = (await Promise.all([["direct", fx.manifestRel], ["channel", fx.channelRel]].map(([name, entry]) =>
      buildSite(cleanCheckout(tmp), { out: path.join(dir, name), repo: fx.repoDir, entry, roots: fx.trustRoots }),
    ))).map(assertBuilt);
    assert.deepEqual([direct.entryType, direct.manifestPath, direct.channelPath], ["manifest", fx.manifestRel, "channels/public.json"]);
    assert.equal(direct.bundledContent.channelSequence, null);
    assert.equal(fs.existsSync(path.join(dir, "direct/content-v2/channels")), false);
    assert.deepEqual([channel.entryType, channel.manifestPath, channel.channelPath], ["channel", null, fx.channelRel]);
  });

  test("a build refuses a direct manifest signed only by a sequence-limited key", async () => {
    const frontend = cleanCheckout(tmp);
    const windowed = makeEd25519Key("syn-window-k1", "production", "active", { maxChannelSequence: 9 });
    const limited = buildSyntheticRepo(tmp, { signingKeys: [windowed] });
    const out = path.join(scratch("limited"), "site");
    const build = (entry) => buildSite(frontend, { out, repo: limited.repoDir, entry, roots: [windowed.trustRoot] });
    assertBuildRejected(await build(limited.manifestRel), "CHANNEL_SEQUENCE_REQUIRED", /signed channel pointer/, out);
    assertBuilt(await build(limited.channelRel));
  });

  test("an existing directory is replaced only if everything in it came from an earlier build", async () => {
    const frontend = cleanCheckout(tmp);
    const dir = scratch("replace");
    const build = (out) => buildSite(frontend, { out, repo: dir, bundle: false });
    const documents = path.join(dir, "documents");
    fs.mkdirSync(path.join(documents, "nested"), { recursive: true });
    fs.writeFileSync(path.join(documents, "nested/keep.txt"), "keep");
    fs.writeFileSync(path.join(documents, "sw.js"), "const v2DbName=1; // a marker proves nothing");
    const before = snapshotTree(documents);
    assertBuildRejected(await build(documents), "OUTPUT_NOT_REPLACEABLE", /documents' is neither empty nor a site with a build record/, documents, before);

    // Controls: an empty directory, then the site that was built there, reached through a link or not.
    const site = path.join(dir, "site");
    fs.mkdirSync(site);
    assert.equal(assertBuilt(await build(site)).previousOutput, null);
    const link = path.join(dir, "link");
    fs.symlinkSync(site, link);
    assertBuildRejected(await build(link), "OUTPUT_NOT_REPLACEABLE", /link' exists/, link, snapshotTree(site));
    const notes = path.join(site, "notes.txt");
    fs.writeFileSync(notes, "added by hand");
    assertBuildRejected(await build(site), "OUTPUT_NOT_REPLACEABLE", /contains 'notes\.txt', which its build did not write/, site, snapshotTree(site));
    fs.unlinkSync(notes);
    assertBuilt(await build(site));

    // A link in the parent must not hide that the output is inside the repository.
    const inside = path.join(dir, "inside");
    fs.symlinkSync(frontend, inside);
    assertBuildRejected(await build(path.join(inside, "site")), "UNSAFE_OUTPUT_DIRECTORY", /inside the Git repository/, path.join(inside, "site"));
  });

  test("an unknown client mode and trust roots from the caller are refused", async () => {
    const frontend = cleanCheckout(tmp);
    const dir = scratch("configuration");
    const out = path.join(dir, "site");
    const build = (options) => buildSite(frontend, { out, repo: dir, bundle: false, ...options });
    assertBuildRejected(await build({ mode: "prod" }), "INVALID_CLIENT_MODE", /got 'prod'/, out);
    // An ordinary build would compile these keys into the shell although the verifier never used them.
    const { trustRoot } = makeEd25519Key("syn-extra-k1", "private_development");
    const env = { FATHAKER_V2_TRUST_ROOTS_JSON: JSON.stringify([trustRoot]) };
    for (const mode of ["private_development", "production"]) {
      assertBuildRejected(await build({ mode, env }), "TRUST_ROOT_OVERRIDE_FORBIDDEN", /FATHAKER_V2_TRUST_ROOTS_JSON/, out);
    }
    assertBuilt(await build({ mode: "private_development" }));
  });
});
