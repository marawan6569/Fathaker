#!/usr/bin/env node
/**
 * Phase 6E.0B-R2: where a build may write, what it may replace, and what it may delete.
 *
 * These tests use small stand-in sites with a real build record. `v2-release-builds.mjs` covers the
 * same rules through the builder. Everything happens in disposable directories.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { inspectOutput, openStage, resolveOutputDir } from "../scripts/output-dir.mjs";
import { BUILD_METADATA_FILE } from "../scripts/v2-product-site.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { sha256Hex } from "./support/synthetic-release.mjs";

let tmp;
before(() => {
  tmp = createDisposableDir("fathaker-output-");
});
after(() => removeDisposableDir(tmp));

const scratch = (name) => fs.mkdtempSync(path.join(tmp, `${name}-`));
const throws = (fn, code, detail) =>
  assert.throws(fn, (err) => {
    assert.ok(err.message.startsWith(`${code}: `), err.message);
    assert.match(err.message, detail);
    return true;
  });

/** Everything below a directory, including empty directories and links. */
const listing = (dir) =>
  Object.fromEntries(
    fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const value = entry.isFile() ? fs.readFileSync(file, "utf8") : entry.isSymbolicLink() ? `-> ${fs.readlinkSync(file)}` : "other";
      return [path.relative(dir, file), value];
    }).sort(([a], [b]) => (a < b ? -1 : 1)),
  );

function writeSite(dir, marker) {
  const shell = { "index.html": marker, "sw.js": "v2DbName=", "_app/immutable/app.js": `app ${marker}` };
  const pack = `{"pack":"${marker}"}`;
  const files = { ...shell, "content-v2/packs/a.json": pack };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  fs.writeFileSync(path.join(dir, BUILD_METADATA_FILE), JSON.stringify({
    schema: 1,
    product: "fathaker-v2",
    clientMode: "production",
    syntheticTrustRoots: false,
    bundledContent: {
      trustDomain: "production",
      publicationMode: "public_eligible",
      files: [{ path: "packs/a.json", sha256: sha256Hex(Buffer.from(pack)), bytes: pack.length }],
    },
    shellFiles: Object.fromEntries(Object.entries(shell).map(([rel, text]) => [rel, sha256Hex(Buffer.from(text))])),
  }));
  return dir;
}

function build(outDir, marker, during = () => {}) {
  const stage = openStage(outDir);
  writeSite(stage.siteDir, marker);
  during(stage);
  return stage;
}

/** Make one call of a file operation fail, as a disk error would. */
function failing(t, method, matches) {
  const original = fs[method];
  t.mock.method(fs, method, (...args) => {
    if (matches(...args)) throw Object.assign(new Error(`EIO: injected ${method} fault`), { code: "EIO" });
    return original(...args);
  });
}

test("the output is resolved through links in its parent", () => {
  const dir = scratch("resolve");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, "sub"), { recursive: true });
  fs.symlinkSync(path.join(repo, "sub"), path.join(dir, "into-repo"));
  fs.mkdirSync(path.join(dir, "real"));
  fs.symlinkSync(path.join(dir, "real"), path.join(dir, "link"));
  const shared = path.join(dir, "shared");
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(dir, "file"), "");

  for (const [target, detail] of [
    ["/", /cannot be a build output/],
    [repo, /inside the Git repository/],
    [path.join(repo, "site"), /inside the Git repository/],
    [path.join(dir, "into-repo/new/site"), /inside the Git repository: '.*\/repo\/sub\/new\/site'/],
    [path.join(dir, "file/site"), /file' is not a directory/],
  ]) throws(() => resolveOutputDir(target, repo), "UNSAFE_OUTPUT_DIRECTORY", detail);

  fs.chmodSync(shared, 0o777);
  throws(() => resolveOutputDir(path.join(shared, "site"), repo), "UNSAFE_OUTPUT_DIRECTORY", /Another user could replace files in '.*\/shared'/);
  fs.chmodSync(shared, 0o1777); // like /tmp: others cannot replace an entry that they do not own
  assert.equal(resolveOutputDir(path.join(shared, "site"), repo), path.join(shared, "site"));

  assert.equal(resolveOutputDir(path.join(dir, "link/new/site"), repo), path.join(dir, "real/new/site"));
  assert.equal(resolveOutputDir(path.join(dir, "repository"), repo), path.join(dir, "repository"));
  assert.deepEqual(fs.readdirSync(path.join(dir, "real")), [], "resolving must not create anything");
});

test("only an empty directory or a complete, unchanged site may be replaced", () => {
  const dir = scratch("inspect");
  let count = 0;
  const site = (change) => {
    const out = writeSite(path.join(dir, `site-${++count}`), "old");
    change?.(out);
    return out;
  };
  const write = (rel, text = "mine") => (out) => {
    fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    fs.writeFileSync(path.join(out, rel), text);
  };
  const elsewhere = path.join(dir, "elsewhere");
  fs.writeFileSync(elsewhere, "old");

  for (const [change, detail] of [
    [write("notes.txt"), /contains 'notes\.txt', which its build did not write/],
    [write("_app/immutable/notes.txt"), /contains '_app\/immutable\/notes\.txt', which its build did not write/],
    [write("content-v2/packs/b.json"), /contains 'content-v2\/packs\/b\.json', which its build did not write/],
    [write("documents/2026/letter.txt"), /contains 'documents\/2026\/letter\.txt', which its build did not write/],
    [write("index.html"), /contains 'index\.html', which was changed/],
    [write("content-v2/packs/a.json"), /contains 'content-v2\/packs\/a\.json', which was changed/],
    [(out) => fs.mkdirSync(path.join(out, "photos")), /has an empty directory 'photos'/],
    [(out) => fs.symlinkSync(elsewhere, path.join(out, "link")), /contains 'link', which its build did not write/],
    [(out) => { fs.unlinkSync(path.join(out, "index.html")); fs.symlinkSync(elsewhere, path.join(out, "index.html")); }, /contains 'index\.html', which was changed/],
    [(out) => execFileSync("mkfifo", [path.join(out, "pipe")]), /contains 'pipe', which its build did not write/],
    [write(BUILD_METADATA_FILE, "{"), /unusable build record \(BUILD_METADATA_INVALID/],
    [write(BUILD_METADATA_FILE, '{"product":"fathaker-v2"}'), /unusable build record \(BUILD_METADATA_INVALID/],
    [(out) => fs.unlinkSync(path.join(out, BUILD_METADATA_FILE)), /is neither empty nor a site with a build record/], // the audited marker alone
  ]) {
    const out = site(change);
    const before = listing(out);
    throws(() => inspectOutput(out), "OUTPUT_NOT_REPLACEABLE", detail);
    assert.deepEqual(listing(out), before);
  }
  const link = path.join(dir, "link");
  fs.symlinkSync(site(), link);
  throws(() => inspectOutput(link), "OUTPUT_NOT_REPLACEABLE", /exists and is not a directory/);
  throws(() => inspectOutput(elsewhere), "OUTPUT_NOT_REPLACEABLE", /exists and is not a directory/);

  assert.equal(inspectOutput(path.join(dir, "new")), null);
  const empty = path.join(dir, "empty");
  fs.mkdirSync(empty);
  assert.equal(inspectOutput(empty).files.size, 0);
  assert.equal(inspectOutput(site()).files.size, 5);
  const incomplete = site((out) => fs.unlinkSync(path.join(out, "index.html")));
  assert.equal(inspectOutput(incomplete).files.size, 4, "a missing file is nothing that could be lost");
});

test("another user's directory is refused", (t) => {
  const out = writeSite(path.join(scratch("owner"), "site"), "old");
  const uid = process.getuid();
  t.mock.method(process, "getuid", () => uid + 1);
  throws(() => inspectOutput(out), "OUTPUT_NOT_REPLACEABLE", /belongs to another user/);
  throws(() => resolveOutputDir(out, import.meta.dirname), "UNSAFE_OUTPUT_DIRECTORY", /Another user could replace files/);
});

test("each build has its own private directory, which is gone afterwards", () => {
  const dir = scratch("stage");
  const out = path.join(dir, "site");
  const [first, second] = [build(out, "first"), build(out, "second")];
  assert.notEqual(first.siteDir, second.siteDir);
  for (const stage of [first, second]) {
    const workspace = path.dirname(stage.siteDir);
    assert.match(path.basename(workspace), /^\.site\.build-[A-Za-z0-9]{6}$/);
    assert.equal(path.dirname(workspace), dir);
    assert.equal(fs.statSync(workspace).mode & 0o777, 0o700);
  }
  assert.equal(first.discard(), null);
  assert.equal(second.activate(), null);
  assert.deepEqual(fs.readdirSync(dir), ["site"]);
  assert.equal(listing(out)["index.html"], "second");

  assert.equal(build(out, "third").activate(), null);
  assert.deepEqual(fs.readdirSync(dir), ["site"]);
  assert.equal(listing(out)["index.html"], "third");
});

test("files that appear during the build stop the replacement", () => {
  const dir = scratch("during");
  const out = writeSite(path.join(dir, "site"), "old");
  const stage = build(out, "new", () => fs.writeFileSync(path.join(out, "notes.txt"), "mine"));
  const before = listing(out);
  throws(() => stage.activate(), "OUTPUT_NOT_REPLACEABLE", /notes\.txt/);
  assert.equal(stage.discard(), null);
  assert.deepEqual([fs.readdirSync(dir), listing(out)], [["site"], before]);
});

test("files that appear during the replacement are kept", (t) => {
  const dir = scratch("race");
  const out = writeSite(path.join(dir, "site"), "old");
  const stage = build(out, "new");
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (from === out) { // after the last inspection
      fs.writeFileSync(path.join(out, "_app/notes.txt"), "mine");
      fs.writeFileSync(path.join(out, "index.html"), "edited");
    }
    return rename(from, to);
  });
  const warning = stage.activate();
  const previous = path.join(path.dirname(stage.siteDir), "previous");
  assert.match(warning, /could not be deleted completely\. The rest is in '.*\.site\.build-/);
  assert.equal(listing(out)["index.html"], "new");
  assert.equal(listing(previous)["_app/notes.txt"], "mine");
  assert.equal(listing(previous)["index.html"], "edited");
});

test("a different directory that takes the place of the output is put back", (t) => {
  const dir = scratch("exchange");
  const out = writeSite(path.join(dir, "site"), "old");
  const stage = build(out, "new");
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (from === out) {
      rename(out, path.join(dir, "moved"));
      fs.mkdirSync(out);
      fs.writeFileSync(path.join(out, "keep.txt"), "mine");
    }
    return rename(from, to);
  });
  throws(() => stage.activate(), "OUTPUT_NOT_REPLACEABLE", /was exchanged during the build/);
  assert.equal(stage.discard(), null);
  assert.deepEqual(listing(out), { "keep.txt": "mine" });
  assert.deepEqual(fs.readdirSync(dir).sort(), ["moved", "site"]);
});

test("a failed activation restores the previous output, or says where it is", (t) => {
  for (const restorable of [true, false]) {
    const dir = scratch("restore");
    const out = writeSite(path.join(dir, "site"), "old");
    const before = listing(out);
    const stage = build(out, "new");
    const previous = path.join(path.dirname(stage.siteDir), "previous");
    failing(t, "renameSync", (from, to) => to === out && (from === stage.siteDir || !restorable));
    if (restorable) {
      assert.throws(() => stage.activate(), /^Error: EIO: injected renameSync fault$/);
      assert.equal(stage.discard(), null);
      assert.deepEqual([fs.readdirSync(dir), listing(out)], [["site"], before]);
    } else {
      throws(() => stage.activate(), "OUTPUT_NOT_RESTORED", /The previous output is in '.*\/previous'/);
      assert.match(stage.discard(), /was not deleted: ENOTEMPTY/);
      assert.deepEqual([fs.existsSync(stage.siteDir), listing(previous)], [false, before]);
    }
    t.mock.restoreAll();
  }
});

test("a build deletes nothing if its directory is no longer the one it created", () => {
  for (const replacement of ["directory", "link", "nothing"]) {
    const dir = scratch("identity");
    const out = writeSite(path.join(dir, "site"), "old");
    const before = listing(out);
    const stage = build(out, "new");
    const workspace = path.dirname(stage.siteDir);
    const precious = path.join(dir, "precious");
    fs.mkdirSync(path.join(precious, "site"), { recursive: true });
    fs.writeFileSync(path.join(precious, "site/keep.txt"), "mine");
    fs.renameSync(workspace, path.join(dir, "moved"));
    if (replacement === "directory") fs.cpSync(precious, workspace, { recursive: true });
    if (replacement === "link") fs.symlinkSync(precious, workspace);

    throws(() => stage.activate(), "UNSAFE_CLEANUP", /is no longer the directory that this build created/);
    assert.match(stage.discard(), /was not deleted: UNSAFE_CLEANUP/);
    assert.deepEqual(listing(out), before);
    assert.equal(fs.readFileSync(path.join(precious, "site/keep.txt"), "utf8"), "mine");
    if (replacement !== "nothing") assert.equal(fs.readFileSync(path.join(workspace, "site/keep.txt"), "utf8"), "mine");
  }
});
