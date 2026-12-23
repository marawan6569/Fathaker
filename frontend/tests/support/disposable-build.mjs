/**
 * Disposable source checkouts and a stand-in Android toolchain for the packaging suites.
 *
 * Builds run in a copy of the sources, so a test can plant files, change the build configuration or
 * start from a checkout with nothing generated, without touching the real working tree.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { snapshotTree } from "./synthetic-release.mjs";

const FRONTEND = path.resolve(import.meta.dirname, "../..");

export const GENERATED_FILES = [
  "src/lib/contracts.generated.ts",
  "src/lib/contracts.v2.generated.ts",
  "src/lib/validate.generated.js",
  "src/lib/validate.v2.generated.js",
  "src/lib/validate.v2.generated.d.ts",
  "static/content",
];
const NOT_SOURCE = new Set([
  ...GENERATED_FILES,
  ".svelte-kit",
  "android/.gradle",
  "android/app/build",
  "android/build",
  "build",
  "node_modules",
]);

/** Copy the sources without anything generated or built. Dependencies are linked, as after `npm ci`. */
export function cleanCheckout(tmpRoot) {
  const root = fs.mkdtempSync(path.join(tmpRoot, "checkout-"));
  const frontend = path.join(root, "frontend");
  fs.cpSync(FRONTEND, frontend, {
    recursive: true,
    filter: (src) => !NOT_SOURCE.has(path.relative(FRONTEND, src)),
  });
  fs.cpSync(path.resolve(FRONTEND, "../shared"), path.join(root, "shared"), { recursive: true });
  fs.symlinkSync(path.join(FRONTEND, "node_modules"), path.join(frontend, "node_modules"));
  return frontend;
}

export function run(command, args, { cwd, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/** Trust options for ephemeral keys. Omit `roots` for an ordinary, non-synthetic run. */
export const syntheticEnv = (roots) => ({
  FATHAKER_SYNTHETIC_PACKAGING_TEST: roots ? "1" : "0",
  FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: roots ? JSON.stringify(roots) : "",
  FATHAKER_V2_TRUST_ROOTS_JSON: "",
});

export function buildSite(frontend, { out, repo, media = "", mode = "production", entry = "", bundle = true, roots, env = {} }) {
  return run(
    process.execPath,
    [path.join(frontend, "scripts/build-v2-product.mjs"), out, repo, media, mode, ...(entry ? [entry] : [])],
    { cwd: frontend, env: { FATHAKER_BUNDLE_V2_CONTENT: bundle ? "1" : "0", ...syntheticEnv(roots), ...env } },
  );
}

export function assertBuilt(result) {
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  return JSON.parse(result.stdout.slice(result.stdout.lastIndexOf('{\n  "status"')));
}

/** The builder must fail with this code, keep its previous output and leave nothing else behind. */
export function assertBuildRejected(result, code, detail, out, before) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, new RegExp(`Error: ${code}: |code: '${code}'`), result.stderr.slice(-1500));
  assert.match(result.stderr, detail);
  if (before) assert.deepEqual(snapshotTree(out), before, "the previous output must be untouched");
  else assert.equal(fs.existsSync(out), false, "a failed build must not create its output");
  assert.deepEqual(
    fs.readdirSync(path.dirname(out)).filter((name) => /\.(?:stage|bak)-/.test(name)),
    [],
  );
}

// Stands in for the two container runs. The second packs the staged site into a real ZIP archive,
// as Capacitor and Gradle do. STUB_TAMPER changes that archive to exercise the final APK check.
// STUB_REPLACE_STAGE fails the first run, after putting something else at the staging path.
const STUB_DOCKER = `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_DOCKER_LOG, JSON.stringify(args) + "\\n");
const stage = args.find((arg) => arg.endsWith(":/app")).slice(0, -":/app".length);
const replacement = process.env.STUB_REPLACE_STAGE;
if (replacement) {
  if (replacement !== "none") fs.renameSync(stage, stage + ".moved");
  if (replacement === "link") fs.symlinkSync(process.env.STUB_KEEP, stage);
  if (replacement === "directory") fs.cpSync(process.env.STUB_KEEP, stage, { recursive: true });
  process.exit(9);
}
if (!args.join(" ").includes("capacitor sync")) process.exit(0);

const site = path.join(stage, "build");
const entries = new Map([["classes.dex", Buffer.from("dex")], ["assets/public/cordova.js", Buffer.alloc(0)]]);
for (const rel of fs.readdirSync(site, { recursive: true })) {
  if (fs.statSync(path.join(site, rel)).isFile()) entries.set("assets/public/" + rel, fs.readFileSync(path.join(site, rel)));
}
const tamper = process.env.STUB_TAMPER;
if (tamper === "change") entries.set("assets/public/index.html", Buffer.from("changed"));
if (tamper === "extra") entries.set("assets/public/content-v2/packs/extra.json", Buffer.from("{}"));
if (tamper === "missing") entries.delete("assets/public/tone.wav");
if (tamper === "cordova") entries.set("assets/public/cordova.js", Buffer.from("{}"));

const locals = [];
const directory = [];
let offset = 0;
for (const [name, bytes] of entries) {
  const encoded = Buffer.from(name);
  const packed = deflateRawSync(bytes);
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(0x0800, 2);
  common.writeUInt16LE(8, 4);
  common.writeUInt32LE(crc32(bytes), 10);
  common.writeUInt32LE(packed.length, 14);
  common.writeUInt32LE(bytes.length, 18);
  common.writeUInt16LE(encoded.length, 22);
  const local = [Buffer.from("PK\\x03\\x04"), common, encoded, packed];
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(offset, 10);
  directory.push(Buffer.from("PK\\x01\\x02\\x14\\x00"), common, tail, encoded);
  locals.push(...local);
  offset += local.reduce((sum, part) => sum + part.length, 0);
}
const index = Buffer.concat(directory);
if (tamper === "damage") index[0] = 0;
const end = Buffer.alloc(22);
end.write("PK\\x05\\x06", 0, "latin1");
end.writeUInt16LE(entries.size, 8);
end.writeUInt16LE(entries.size, 10);
end.writeUInt32LE(index.length, 12);
end.writeUInt32LE(offset, 16);
const out = path.join(stage, "android/app/build/outputs/apk/debug");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "app-debug.apk"), Buffer.concat([...locals, index, ...(tamper === "truncate" ? [] : [end])]));
`;

/**
 * Run the real `build-debug.sh` from `frontend` on `site` with the stand-in toolchain.
 * Returns its output, how often a container was started and what was left in the builder directory.
 */
export async function packageAndroid(frontend, tmpRoot, site, env = {}) {
  const work = fs.mkdtempSync(path.join(tmpRoot, "android-"));
  const builder = path.join(work, "builder");
  const bin = path.join(work, "bin");
  const empty = path.join(work, "empty");
  const log = path.join(work, "docker.log");
  fs.mkdirSync(path.join(builder, "gradle/caches/modules-2"), { recursive: true });
  fs.mkdirSync(path.join(empty, "build-tools"), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "package.json"), '{"type":"module"}');
  fs.writeFileSync(path.join(bin, "docker"), STUB_DOCKER, { mode: 0o755 });
  const result = await run("bash", [path.join(frontend, "android-toolchain/build-debug.sh"), site, builder], {
    env: {
      ...syntheticEnv(null),
      FATHAKER_JDK: empty,
      FATHAKER_SDK: empty,
      FATHAKER_GRADLE: empty,
      FATHAKER_NPM: empty,
      FATHAKER_NODE: process.execPath,
      FATHAKER_CLIENT_MODE: "",
      FATHAKER_ALLOW_REMOTE_CONTENT: "0",
      FATHAKER_DEBUG_KEYSTORE: "",
      FATHAKER_EXPECTED_SIGNING_SHA256: "",
      STUB_DOCKER_LOG: log,
      STUB_TAMPER: "",
      STUB_REPLACE_STAGE: "",
      PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
      ...env,
    },
  });
  return {
    ...result,
    containerRuns: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").length : 0,
    leftovers: fs.readdirSync(builder).filter((name) => /^(?:project|inventory)\./.test(name)),
    builder,
  };
}
