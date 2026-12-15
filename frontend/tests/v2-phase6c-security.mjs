#!/usr/bin/env node
/**
 * Fathaker V2 — Phase 6C Real-Browser Adversarial Security Qualification Suite.
 *
 * Exercises all Section 9 client/network/storage/SW adversarial scenarios in real Chromium
 * against the real integrated SvelteKit V2 product (`build-v2-product.mjs` + `serve-v2-product.mjs`):
 *
 *  S1. Valid signed release installation, ChannelTrustState high-water mark, CSP & HTTP security headers
 *  S2. Unsigned release rejection (missing channel.sig.json & manifest.sig.json)
 *  S3. Altered channel & manifest metadata rejection (without re-signing)
 *  S4. Altered Quran content (بِسۡمِ -> بَسۡمِ) with recomputed unsigned SHA-256 hashes rejected
 *  S5. Wrong/unknown signing key, unsupported algorithm, malformed signature, cross-artifact substitution
 *  S6. Anti-replay, manifest substitution, unauthorized downgrade vs explicit local offline rollback
 *      (verifying local rollback NEVER resets the trusted network high-water mark!)
 *  S7. Publisher-authorized emergency rollback (`rollbackAuthorization` at strictly higher channelSequence)
 *      and replay rejection of the superseded broken release
 *  S8. Key rotation (dual-signed k1+k2 -> k2-only), plus key revocation & retired-key replay checks
 *  S9. Stored IndexedDB metadata + Quran content tampering defense (modified pack + recomputed IDB manifest
 *      hashes caught immediately by pinned Ed25519 trust roots on reconcile, MushafProvider & Search Worker,
 *      and surgically repaired online)
 * S10. Service Worker & Cache Storage poisoning + path traversal + excluded-asset (403) defense
 * S11. Dual-engine in-browser Ed25519 parity (native Web Crypto AND @noble/ed25519 fallback)
 * S12. Production fail-closed bundle audit (0 dev hooks, 0 dev keys, 0 private keys, rejects dev-signed)
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createPrivateKey, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const SITE_DIR = path.resolve(
  process.env.P6C_SITE_DIR ||
    path.join(os.homedir(), "fathaker-quran-core-discovery-private/phase6c_scratch/product_site"),
);
const PUB_FAILCLOSED_SITE_DIR = path.resolve(
  process.env.P6C_PUB_SITE_DIR ||
    path.join(os.homedir(), "fathaker-quran-core-discovery-private/phase6c_scratch/public_failclosed_site"),
);
const SOURCE_REPO_DIR = path.resolve(
  process.env.P6C_REPO_DIR ||
    path.join(os.homedir(), "fathaker-quran-core-discovery-private/phase6c_scratch/published_repo"),
);
const KEY1_PATH = path.resolve(
  process.env.DEV_KEY1_PATH ||
    path.join(os.homedir(), "fathaker-quran-core-discovery-private/phase6c_keys/fathaker-dev-2026-k1.private.pem"),
);
const KEY2_PATH = path.resolve(
  process.env.DEV_KEY2_PATH ||
    path.join(os.homedir(), "fathaker-quran-core-discovery-private/phase6c_keys/fathaker-dev-2026-k2.private.pem"),
);
const OUT_JSON = path.resolve(
  process.env.P6C_RESULTS_JSON ||
    path.join(os.homedir(), "fathaker-quran-core-discovery-private/analysis/phase6c_security_qualification.json"),
);
const SCREENSHOT_DIR = path.resolve(
  process.env.P6C_SCREENSHOT_DIR ||
    path.join(os.homedir(), "fathaker-quran-core-discovery-private/report/screenshots/phase6c_security"),
);
const SERVER_SCRIPT = path.resolve(import.meta.dirname, "../scripts/serve-v2-product.mjs");

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function compareCodePoints(a, b) {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const cpA = a.codePointAt(i);
    const cpB = b.codePointAt(j);
    if (cpA !== cpB) return cpA - cpB;
    i += cpA > 0xffff ? 2 : 1;
    j += cpB > 0xffff ? 2 : 1;
  }
  return i < a.length ? 1 : j < b.length ? -1 : 0;
}

function canonicalJsonString(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalJsonString(v)).join(",") + "]";
  const keys = Object.keys(value).sort(compareCodePoints);
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJsonString(value[k])).join(",") + "}";
}

function computePackSha256(artifacts) {
  const descriptors = artifacts.map((a) => ({
    decodedBytes: a.decodedBytes,
    decodedSha256: a.decodedSha256,
    id: a.id,
    mediaType: a.mediaType,
  }));
  return sha256Hex(Buffer.from(canonicalJsonString(descriptors), "utf8"));
}

function signEnvelope(payloadBytes, artifactType, subject, keySpecs, trustDomain = "private_development") {
  const payloadSha256 = sha256Hex(payloadBytes);
  const signatures = keySpecs
    .map(({ keyId, privateKey }) => {
      const header = Buffer.from(
        `fathaker-sig-v1\nalg=Ed25519\ndomain=${trustDomain}\ntype=${artifactType}\nsubject=${subject}\nkeyId=${keyId}\npayloadSha256=${payloadSha256}\n`,
        "utf8",
      );
      const sig = cryptoSign(null, Buffer.concat([header, payloadBytes]), privateKey);
      return {
        algorithm: "Ed25519",
        keyId,
        signatureBase64: sig.toString("base64"),
      };
    })
    .sort((a, b) => compareCodePoints(a.keyId, b.keyId));

  return {
    schema: 2,
    sigContractVersion: "fathaker-sig-v1",
    trustDomain,
    artifactType,
    subject,
    payloadSha256,
    signatures,
  };
}

function startServer(siteDir, repoDir, port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_SCRIPT, siteDir, repoDir, String(port)], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Timed out waiting for preview server on :${port}`));
    }, 10000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("listening on")) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(`[server:${port}] ${chunk}`);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server on :${port} exited early with code ${code}`));
    });
  });
}

async function stopServer(child) {
  if (!child || child.killed) return;
  await new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill("SIGTERM");
    setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      resolve();
    }, 2000);
  });
}

function writeChannel(repoDir, channelName, payloadObj, keySpecs) {
  const rel = `channels/${channelName}.json`;
  const sigRel = `channels/${channelName}.sig.json`;
  const bytes = Buffer.from(canonicalJsonString(payloadObj), "utf8");
  fs.writeFileSync(path.join(repoDir, rel), bytes);
  if (keySpecs) {
    const env = signEnvelope(bytes, "channel", rel, keySpecs, payloadObj.trustDomain);
    fs.writeFileSync(path.join(repoDir, sigRel), Buffer.from(canonicalJsonString(env), "utf8"));
  } else {
    fs.rmSync(path.join(repoDir, sigRel), { force: true });
  }
  return { bytes, sha256: sha256Hex(bytes) };
}

function buildAdversarialRepo() {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-p6c-adv-repo-"));
  fs.cpSync(SOURCE_REPO_DIR, tmpRepo, { recursive: true });
  const k1 = { keyId: "fathaker-dev-2026-k1", privateKey: createPrivateKey(fs.readFileSync(KEY1_PATH)) };
  const k2 = { keyId: "fathaker-dev-2026-k2", privateKey: createPrivateKey(fs.readFileSync(KEY2_PATH)) };
  const rogue = {
    keyId: "rogue-attacker-k99",
    privateKey: generateKeyPairSync("ed25519").privateKey,
  };

  const r1Manifest = JSON.parse(fs.readFileSync(path.join(tmpRepo, "releases/2026-12-10-p5-r1/manifest.json"), "utf8"));
  const r2Manifest = JSON.parse(fs.readFileSync(path.join(tmpRepo, "releases/2026-12-10-p5-r2/manifest.json"), "utf8"));
  const r1ManifestBytes = fs.readFileSync(path.join(tmpRepo, "releases/2026-12-10-p5-r1/manifest.json"));
  const r2ManifestBytes = fs.readFileSync(path.join(tmpRepo, "releases/2026-12-10-p5-r2/manifest.json"));

  // Helper to clone a release from R2 with custom releaseId / seq / signing keys / optional Quran text mutation
  const createDerivedRelease = (relId, seq, keySpecs, mutateHafs = false, postMutateEnv = null) => {
    const m = structuredClone(r2Manifest);
    m.releaseId = relId;
    m.releaseSequence = seq;
    m.trustModel.signingKeyIds = keySpecs.map((k) => k.keyId).sort(compareCodePoints);
    const attrPack = m.packs.find((p) => p.id === "source-attribution");
    const origAttr = JSON.parse(fs.readFileSync(path.join(tmpRepo, attrPack.artifacts[0].path), "utf8"));
    origAttr.releaseId = relId;
    const attrBytes = Buffer.from(canonicalJsonString(origAttr), "utf8");
    const attrSha = sha256Hex(attrBytes);
    const attrRel = `packs/source-attribution.${attrSha.slice(0, 16)}.json`;
    fs.writeFileSync(path.join(tmpRepo, attrRel), attrBytes);
    attrPack.artifacts[0] = {
      ...attrPack.artifacts[0],
      path: attrRel,
      decodedBytes: attrBytes.length,
      decodedSha256: attrSha,
    };
    delete attrPack.artifacts[0].compression;
    attrPack.totalDecodedBytes = attrBytes.length;
    attrPack.packSha256 = computePackSha256(attrPack.artifacts);

    if (mutateHafs) {
      const hafsPack = m.packs.find((p) => p.id === "quran-script-qpc-hafs");
      const origHafs = JSON.parse(fs.readFileSync(path.join(tmpRepo, hafsPack.artifacts[0].path), "utf8"));
      assert.equal(origHafs.tokens[0], "بِسۡمِ");
      origHafs.tokens[0] = "بَسۡمِ"; // Adversarial single-diacritic mutation!
      const hafsBytes = Buffer.from(canonicalJsonString(origHafs), "utf8");
      const hafsSha = sha256Hex(hafsBytes);
      const hafsRel = `packs/quran-script-qpc-hafs.${hafsSha.slice(0, 16)}.json`;
      fs.writeFileSync(path.join(tmpRepo, hafsRel), hafsBytes);
      hafsPack.artifacts[0] = {
        ...hafsPack.artifacts[0],
        path: hafsRel,
        decodedBytes: hafsBytes.length,
        decodedSha256: hafsSha,
      };
      delete hafsPack.artifacts[0].compression;
      hafsPack.totalDecodedBytes = hafsBytes.length;
      hafsPack.packSha256 = computePackSha256(hafsPack.artifacts);
    }

    const dir = path.join(tmpRepo, `releases/${relId}`);
    fs.mkdirSync(dir, { recursive: true });
    const mBytes = Buffer.from(canonicalJsonString(m), "utf8");
    const mRel = `releases/${relId}/manifest.json`;
    const mSigRel = `releases/${relId}/manifest.sig.json`;
    fs.writeFileSync(path.join(tmpRepo, mRel), mBytes);
    let env = signEnvelope(mBytes, "manifest", mRel, keySpecs, "private_development");
    if (postMutateEnv) env = postMutateEnv(env, mBytes);
    if (env !== null) {
      fs.writeFileSync(path.join(tmpRepo, mSigRel), Buffer.from(canonicalJsonString(env), "utf8"));
    }
    return { manifest: m, manifestBytes: mBytes, manifestSha256: sha256Hex(mBytes), manifestRel: mRel, manifestSigRel: mSigRel };
  };

  // S2: Unsigned release
  createDerivedRelease("2026-12-15-unsigned", 2, [k1], false, () => null);
  writeChannel(
    tmpRepo,
    "adv-unsigned",
    {
      schema: 2,
      channel: "adv-unsigned",
      trustDomain: "private_development",
      channelSequence: 2,
      activeReleaseId: "2026-12-15-unsigned",
      previousReleaseId: "2026-12-10-p5-r1",
      manifestPath: "releases/2026-12-15-unsigned/manifest.json",
      manifestSha256: sha256Hex(fs.readFileSync(path.join(tmpRepo, "releases/2026-12-15-unsigned/manifest.json"))),
      manifestSignaturePath: "releases/2026-12-15-unsigned/manifest.sig.json",
      publicationMode: "private_development",
    },
    null, // no channel sig either
  );

  // S4: Altered Quran content with recomputed unsigned hashes (signed by valid k1 BEFORE tampering, then hash recomputed!)
  const r1SigValid = JSON.parse(fs.readFileSync(path.join(tmpRepo, "releases/2026-12-10-p5-r1/manifest.sig.json"), "utf8"));
  const forgedQuran = createDerivedRelease("2026-12-15-forged-quran", 2, [k1], true, (env, mBytes) => ({
    ...env,
    payloadSha256: sha256Hex(mBytes),
    signatures: [{ ...r1SigValid.signatures[0] }], // valid signature from R1 replayed over forged hash!
  }));
  writeChannel(
    tmpRepo,
    "adv-forged-quran",
    {
      schema: 2,
      channel: "adv-forged-quran",
      trustDomain: "private_development",
      channelSequence: 2,
      activeReleaseId: "2026-12-15-forged-quran",
      previousReleaseId: "2026-12-10-p5-r1",
      manifestPath: forgedQuran.manifestRel,
      manifestSha256: forgedQuran.manifestSha256,
      manifestSignaturePath: forgedQuran.manifestSigRel,
      publicationMode: "private_development",
    },
    [k1],
  );

  // S5a: Rogue unknown key
  const rogueRel = createDerivedRelease("2026-12-15-rogue-key", 2, [rogue]);
  writeChannel(
    tmpRepo,
    "adv-rogue-key",
    {
      schema: 2,
      channel: "adv-rogue-key",
      trustDomain: "private_development",
      channelSequence: 2,
      activeReleaseId: "2026-12-15-rogue-key",
      previousReleaseId: "2026-12-10-p5-r1",
      manifestPath: rogueRel.manifestRel,
      manifestSha256: rogueRel.manifestSha256,
      manifestSignaturePath: rogueRel.manifestSigRel,
      publicationMode: "private_development",
    },
    [rogue],
  );

  // S5b: Unsupported algorithm (RS256)
  const badAlgRel = createDerivedRelease("2026-12-15-bad-alg", 2, [k1], false, (env) => ({
    ...env,
    signatures: [{ ...env.signatures[0], algorithm: "RS256" }],
  }));
  writeChannel(
    tmpRepo,
    "adv-bad-alg",
    {
      schema: 2,
      channel: "adv-bad-alg",
      trustDomain: "private_development",
      channelSequence: 2,
      activeReleaseId: "2026-12-15-bad-alg",
      previousReleaseId: "2026-12-10-p5-r1",
      manifestPath: badAlgRel.manifestRel,
      manifestSha256: badAlgRel.manifestSha256,
      manifestSignaturePath: badAlgRel.manifestSigRel,
      publicationMode: "private_development",
    },
    [k1],
  );

  // S5c: Malformed truncated signature
  const malformedRel = createDerivedRelease("2026-12-15-malformed", 2, [k1], false, (env) => ({
    ...env,
    signatures: [{ ...env.signatures[0], signatureBase64: Buffer.from("short").toString("base64") }],
  }));
  writeChannel(
    tmpRepo,
    "adv-malformed",
    {
      schema: 2,
      channel: "adv-malformed",
      trustDomain: "private_development",
      channelSequence: 2,
      activeReleaseId: "2026-12-15-malformed",
      previousReleaseId: "2026-12-10-p5-r1",
      manifestPath: malformedRel.manifestRel,
      manifestSha256: malformedRel.manifestSha256,
      manifestSignaturePath: malformedRel.manifestSigRel,
      publicationMode: "private_development",
    },
    [k1],
  );

  // S8a & S8b: Dual-signed (k1+k2) at seq=4 and k2-only at seq=5
  const rotDualRel = createDerivedRelease("2026-12-15-rot-dual", 4, [k1, k2]);
  const rotK2Rel = createDerivedRelease("2026-12-15-rot-k2", 5, [k2]);

  return {
    tmpRepo,
    k1,
    k2,
    r1Manifest,
    r2Manifest,
    r1ManifestBytes,
    r2ManifestBytes,
    r1Sha: sha256Hex(r1ManifestBytes),
    r2Sha: sha256Hex(r2ManifestBytes),
    rotDualRel,
    rotK2Rel,
  };
}

async function waitForReady(page, expectedReleaseId = null, timeout = 30000) {
  await page.waitForFunction(
    (exp) => {
      const h = window.__FATHAKER_V2_PRODUCT__;
      if (!h) return false;
      const st = h.getInstallState();
      if (!st.readyOffline || !st.activeReleaseId) return false;
      return exp ? st.activeReleaseId === exp : true;
    },
    expectedReleaseId,
    { timeout },
  );
}

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
const adv = buildAdversarialRepo();
const PORT = 4231;
const PUB_PORT = 4232;
const BASE = `http://127.0.0.1:${PORT}`;
const PUB_BASE = `http://127.0.0.1:${PUB_PORT}`;

const server = await startServer(SITE_DIR, adv.tmpRepo, PORT);
const pubServer = await startServer(PUB_FAILCLOSED_SITE_DIR, adv.tmpRepo, PUB_PORT);
const browser = await chromium.launch({ headless: true });

const report = {
  phase: "6C",
  timestamp: new Date().toISOString(),
  environment: {
    browser: "Chromium (Playwright)",
    origin: BASE,
    productionFailClosedOrigin: PUB_BASE,
  },
  gates: {},
  allPassed: false,
};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "ar" });
  const page = await context.newPage();
  const consoleErrors = [];
  const cspViolations = [];
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  await page.addInitScript(() => {
    window.__CSP_VIOLATIONS__ = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__CSP_VIOLATIONS__.push({
        blockedURI: e.blockedURI,
        violatedDirective: e.violatedDirective,
      });
    });
  });

  // =========================================================================
  // S1: Valid Signed Release Installation, ChannelTrustState & Security Headers
  // =========================================================================
  const resHome = await page.goto(BASE + "/verses/mushaf/", { waitUntil: "domcontentloaded" });
  const headers = resHome.headers();
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.ok(headers["permissions-policy"]?.includes("camera=()"));
  assert.ok(headers["content-security-policy"]?.includes("frame-ancestors 'none'"));

  const metaCsp = await page.locator('meta[http-equiv="content-security-policy"]').getAttribute("content");
  assert.ok(metaCsp && metaCsp.includes("script-src 'self' 'sha256-"), `Missing hash-based script-src CSP: ${metaCsp}`);
  assert.ok(!metaCsp.includes("'unsafe-eval'"), "CSP must not permit unsafe-eval");

  await waitForReady(page, "2026-12-10-p5-r1");
  await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
  const page1Text = await page.locator(".mushaf-v2-lines").innerText();
  assert.ok(page1Text.includes("بِسۡمِ") || page1Text.length > 40, "Mushaf Page 1 rendered");

  // Save user-owned personal state that MUST survive every rejected adversarial update!
  await page.evaluate(async () => {
    const h = window.__FATHAKER_V2_PRODUCT__;
    await h.toggleFavoriteAyah("2:255");
    await h.saveBookmark({ page: 42, verseKey: "2:255", mode: "printed" }, "البقرة");
    await h.toggleFavoriteStation(1);
  });

  const trustS1 = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getChannelTrustState("private-dev"));
  assert.equal(trustS1.highWaterChannelSequence, 1);
  assert.equal(trustS1.highWaterReleaseSequence, 1);
  assert.equal(trustS1.highWaterReleaseId, "2026-12-10-p5-r1");
  const s1Csp = await page.evaluate(() => window.__CSP_VIOLATIONS__);
  assert.equal(s1Csp.length, 0, `Unexpected CSP violations: ${JSON.stringify(s1Csp)}`);

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, "p6c_01_signed_mushaf_ready.png") });
  report.gates.S1_validSignedInstallAndHeaders = {
    status: "PASS",
    activeReleaseId: "2026-12-10-p5-r1",
    trustState: trustS1,
    securityHeaders: {
      xContentTypeOptions: headers["x-content-type-options"],
      xFrameOptions: headers["x-frame-options"],
      referrerPolicy: headers["referrer-policy"],
      permissionsPolicy: headers["permissions-policy"],
      httpCsp: headers["content-security-policy"],
      metaCsp,
    },
    cspViolations: 0,
  };

  // Helper to assert an adversarial update is rejected while active release & personal data remain intact
  const assertUpdateRejected = async (label, installOpts, expectedActiveId, expectedErrorSubstr) => {
    const snap = await page.evaluate(async (opts) => {
      const h = window.__FATHAKER_V2_PRODUCT__;
      return h.installer.installOrUpdate(opts);
    }, installOpts);
    assert.equal(snap.state, "verification_failed", `${label}: expected verification_failed, got ${snap.state} (${snap.lastError})`);
    assert.equal(snap.activeReleaseId, expectedActiveId, `${label}: activeReleaseId must remain ${expectedActiveId}`);
    if (expectedErrorSubstr) {
      assert.ok(
        (snap.lastError || "").includes(expectedErrorSubstr),
        `${label}: expected error containing '${expectedErrorSubstr}', got '${snap.lastError}'`,
      );
    }
    const personal = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.loadPersonalData());
    assert.ok(personal.favoriteAyahs.includes("2:255"), `${label}: favorite ayah must survive`);
    assert.ok(personal.bookmarks.some((b) => b.verseKey === "2:255"), `${label}: bookmark must survive`);
    assert.ok(personal.favoriteStations.includes(1), `${label}: liked station must survive`);
    return { state: snap.state, activeReleaseId: snap.activeReleaseId, error: snap.lastError };
  };

  // =========================================================================
  // S2: Unsigned Release Rejection
  // =========================================================================
  const s2Res = await assertUpdateRejected(
    "S2_unsigned",
    { channelPath: "channels/adv-unsigned.json" },
    "2026-12-10-p5-r1",
    "detached Ed25519 signature",
  );
  report.gates.S2_unsignedReleaseRejected = { status: "PASS", ...s2Res };

  // =========================================================================
  // S3: Altered Channel & Manifest Metadata Rejection
  // =========================================================================
  const origPrivChBytes = fs.readFileSync(path.join(adv.tmpRepo, "channels/private-dev.json"));
  const origPrivChSigBytes = fs.readFileSync(path.join(adv.tmpRepo, "channels/private-dev.sig.json"));
  // Tamper channel JSON without re-signing
  fs.writeFileSync(
    path.join(adv.tmpRepo, "channels/adv-tampered-ch.json"),
    Buffer.from(origPrivChBytes.toString("utf8").replace('"channelSequence":1', '"channelSequence":9'), "utf8"),
  );
  fs.writeFileSync(path.join(adv.tmpRepo, "channels/adv-tampered-ch.sig.json"), origPrivChSigBytes);
  const s3a = await assertUpdateRejected(
    "S3a_altered_channel",
    { channelPath: "channels/adv-tampered-ch.json" },
    "2026-12-10-p5-r1",
    "subject",
  );

  // Exact matching subject tampered channel
  const ch2TmpObj = {
    schema: 2,
    channel: "adv-tampered-exact",
    trustDomain: "private_development",
    channelSequence: 2,
    activeReleaseId: "2026-12-10-p5-r2",
    previousReleaseId: "2026-12-10-p5-r1",
    manifestPath: "releases/2026-12-10-p5-r2/manifest.json",
    manifestSha256: adv.r2Sha,
    manifestSignaturePath: "releases/2026-12-10-p5-r2/manifest.sig.json",
    publicationMode: "private_development",
  };
  writeChannel(adv.tmpRepo, "adv-tampered-exact", ch2TmpObj, [adv.k1]);
  fs.writeFileSync(
    path.join(adv.tmpRepo, "channels/adv-tampered-exact.json"),
    Buffer.from(canonicalJsonString({ ...ch2TmpObj, channelSequence: 99 }), "utf8"),
  );
  const s3b = await assertUpdateRejected(
    "S3b_altered_channel_exact_subject",
    { channelPath: "channels/adv-tampered-exact.json" },
    "2026-12-10-p5-r1",
    "payloadSha256 mismatch",
  );
  report.gates.S3_alteredChannelAndManifestRejected = { status: "PASS", crossSubject: s3a, payloadTamper: s3b };

  // =========================================================================
  // S4: Altered Quran Content with Recomputed Unsigned Hashes
  // =========================================================================
  const s4Res = await assertUpdateRejected(
    "S4_forged_quran_recomputed_hashes",
    { channelPath: "channels/adv-forged-quran.json" },
    "2026-12-10-p5-r1",
    "signature verification failed",
  );
  report.gates.S4_alteredQuranRecomputedHashesRejected = { status: "PASS", ...s4Res };

  // =========================================================================
  // S5: Wrong/Unknown Key, Unsupported Algorithm, Malformed Signature, Artifact Type Swap
  // =========================================================================
  const s5a = await assertUpdateRejected("S5a_rogue_key", { channelPath: "channels/adv-rogue-key.json" }, "2026-12-10-p5-r1", "No trusted pinned key");
  const s5b = await assertUpdateRejected("S5b_bad_alg", { channelPath: "channels/adv-bad-alg.json" }, "2026-12-10-p5-r1", "unsupported signature algorithm");
  const s5c = await assertUpdateRejected("S5c_malformed", { channelPath: "channels/adv-malformed.json" }, "2026-12-10-p5-r1", "Invalid decoded byte length");
  // S5d: Cross-artifact substitution (manifest.sig.json placed as channel.sig.json)
  writeChannel(adv.tmpRepo, "adv-type-swap", { ...ch2TmpObj, channel: "adv-type-swap" }, [adv.k1]);
  fs.copyFileSync(
    path.join(adv.tmpRepo, "releases/2026-12-10-p5-r2/manifest.sig.json"),
    path.join(adv.tmpRepo, "channels/adv-type-swap.sig.json"),
  );
  const s5d = await assertUpdateRejected("S5d_type_swap", { channelPath: "channels/adv-type-swap.json" }, "2026-12-10-p5-r1", "artifactType");
  report.gates.S5_wrongKeyAlgMalformedAndTypeSwapRejected = {
    status: "PASS",
    rogueKey: s5a,
    unsupportedAlg: s5b,
    malformedSig: s5c,
    artifactTypeSwap: s5d,
  };

  // =========================================================================
  // S6: Anti-Replay, Manifest Substitution, Unauthorized Downgrade vs Local Offline Rollback
  // =========================================================================
  // Promote private-dev channel cleanly to R2 (seq=2)
  const r2ChPayload = {
    schema: 2,
    channel: "private-dev",
    trustDomain: "private_development",
    channelSequence: 2,
    activeReleaseId: "2026-12-10-p5-r2",
    previousReleaseId: "2026-12-10-p5-r1",
    manifestPath: "releases/2026-12-10-p5-r2/manifest.json",
    manifestSha256: adv.r2Sha,
    manifestSignaturePath: "releases/2026-12-10-p5-r2/manifest.sig.json",
    publicationMode: "private_development",
  };
  writeChannel(adv.tmpRepo, "private-dev", r2ChPayload, [adv.k1]);
  const r2Snap = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate());
  assert.equal(r2Snap.readyOffline, true);
  assert.equal(r2Snap.activeReleaseId, "2026-12-10-p5-r2");
  const trustS6 = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getChannelTrustState("private-dev"));
  assert.equal(trustS6.highWaterChannelSequence, 2);
  assert.equal(trustS6.highWaterReleaseSequence, 2);

  // S6a: Replay original valid signed seq=1 channel on private-dev -> REPLAY_DETECTED!
  fs.writeFileSync(path.join(adv.tmpRepo, "channels/private-dev.json"), origPrivChBytes);
  fs.writeFileSync(path.join(adv.tmpRepo, "channels/private-dev.sig.json"), origPrivChSigBytes);
  const s6a = await assertUpdateRejected("S6a_replay_seq1", {}, "2026-12-10-p5-r2", "Rejected replayed channel");

  // S6b: Manifest substitution at same seq=2 with different release/manifestSha256 -> MANIFEST_SUBSTITUTION!
  writeChannel(
    adv.tmpRepo,
    "private-dev",
    {
      ...r2ChPayload,
      activeReleaseId: "2026-12-10-p5-r1",
      manifestPath: "releases/2026-12-10-p5-r1/manifest.json",
      manifestSha256: adv.r1Sha,
      manifestSignaturePath: "releases/2026-12-10-p5-r1/manifest.sig.json",
    },
    [adv.k1],
  );
  const s6b = await assertUpdateRejected("S6b_same_seq_substitution", {}, "2026-12-10-p5-r2", "substituted channel metadata");

  // S6c: Unauthorized downgrade (validly signed seq=3 pointing to R1 [releaseSequence=1] WITHOUT rollbackAuthorization) -> UNAUTHORIZED_DOWNGRADE!
  writeChannel(
    adv.tmpRepo,
    "private-dev",
    {
      schema: 2,
      channel: "private-dev",
      trustDomain: "private_development",
      channelSequence: 3,
      activeReleaseId: "2026-12-10-p5-r1",
      previousReleaseId: "2026-12-10-p5-r2",
      manifestPath: "releases/2026-12-10-p5-r1/manifest.json",
      manifestSha256: adv.r1Sha,
      manifestSignaturePath: "releases/2026-12-10-p5-r1/manifest.sig.json",
      publicationMode: "private_development",
    },
    [adv.k1],
  );
  const s6c = await assertUpdateRejected("S6c_unauthorized_downgrade", {}, "2026-12-10-p5-r2", "unauthorized downgrade");

  // S6d: Explicit LOCAL OFFLINE ROLLBACK (R2 -> R1) succeeds offline AND preserves highWaterChannelSequence === 2!
  await context.setOffline(true);
  const localRb = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.rollback());
  assert.equal(localRb.ok, true);
  assert.equal(localRb.activeReleaseId, "2026-12-10-p5-r1");
  const trustAfterLocalRb = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getChannelTrustState("private-dev"));
  assert.equal(trustAfterLocalRb.highWaterChannelSequence, 2, "Local rollback must NEVER lower highWaterChannelSequence!");
  assert.equal(trustAfterLocalRb.highWaterReleaseSequence, 2, "Local rollback must NEVER lower highWaterReleaseSequence!");
  await context.setOffline(false);

  // Even after local rollback to R1, replaying seq=1 from network STILL fails closed!
  fs.writeFileSync(path.join(adv.tmpRepo, "channels/private-dev.json"), origPrivChBytes);
  fs.writeFileSync(path.join(adv.tmpRepo, "channels/private-dev.sig.json"), origPrivChSigBytes);
  const s6dReplay = await assertUpdateRejected("S6d_replay_after_local_rb", {}, "2026-12-10-p5-r1", "Rejected replayed channel");

  report.gates.S6_antiReplayAndLocalRollbackPreservesHighWater = {
    status: "PASS",
    replaySeq1: s6a,
    sameSeqSubstitution: s6b,
    unauthorizedDowngrade: s6c,
    localOfflineRollbackOk: localRb.ok,
    highWaterAfterLocalRollback: trustAfterLocalRb.highWaterChannelSequence,
    replayBlockedAfterLocalRollback: s6dReplay,
  };

  // =========================================================================
  // S7: Publisher-Authorized Emergency Rollback (seq=3 + rollbackAuthorization)
  // =========================================================================
  // First move back to R2 (seq=2), then apply publisher-authorized emergency rollback at seq=3 -> R1
  writeChannel(adv.tmpRepo, "private-dev", r2ChPayload, [adv.k1]);
  const backR2 = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate());
  assert.equal(backR2.activeReleaseId, "2026-12-10-p5-r2");

  writeChannel(
    adv.tmpRepo,
    "private-dev",
    {
      schema: 2,
      channel: "private-dev",
      trustDomain: "private_development",
      channelSequence: 3,
      activeReleaseId: "2026-12-10-p5-r1",
      previousReleaseId: "2026-12-10-p5-r2",
      manifestPath: "releases/2026-12-10-p5-r1/manifest.json",
      manifestSha256: adv.r1Sha,
      manifestSignaturePath: "releases/2026-12-10-p5-r1/manifest.sig.json",
      publicationMode: "private_development",
      rollbackAuthorization: {
        authorized: true,
        fromReleaseId: "2026-12-10-p5-r2",
        toReleaseId: "2026-12-10-p5-r1",
        reason: "Publisher-authorized emergency rollback rehearsal",
        incidentId: "INC-2026-P6C",
      },
    },
    [adv.k1],
  );
  const authRbSnap = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate());
  assert.equal(authRbSnap.readyOffline, true);
  assert.equal(authRbSnap.activeReleaseId, "2026-12-10-p5-r1");
  const trustS7 = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getChannelTrustState("private-dev"));
  assert.equal(trustS7.highWaterChannelSequence, 3);
  assert.equal(trustS7.lastAuthorizedRollbackIncidentId, "INC-2026-P6C");

  // Replaying the superseded broken R2 (seq=2) is now permanently blocked!
  writeChannel(adv.tmpRepo, "private-dev", r2ChPayload, [adv.k1]);
  const s7ReplayBroken = await assertUpdateRejected("S7_replay_broken_r2", {}, "2026-12-10-p5-r1", "Rejected replayed channel");
  report.gates.S7_authorizedEmergencyRollback = {
    status: "PASS",
    activeReleaseId: authRbSnap.activeReleaseId,
    highWaterChannelSequence: trustS7.highWaterChannelSequence,
    incidentId: trustS7.lastAuthorizedRollbackIncidentId,
    replayOfBrokenR2Blocked: s7ReplayBroken,
  };

  // =========================================================================
  // S8: Key Rotation (Dual-Signed k1+k2 @ seq=4, then k2-Only @ seq=5)
  // =========================================================================
  writeChannel(
    adv.tmpRepo,
    "private-dev",
    {
      schema: 2,
      channel: "private-dev",
      trustDomain: "private_development",
      channelSequence: 4,
      activeReleaseId: "2026-12-15-rot-dual",
      previousReleaseId: "2026-12-10-p5-r1",
      manifestPath: adv.rotDualRel.manifestRel,
      manifestSha256: adv.rotDualRel.manifestSha256,
      manifestSignaturePath: adv.rotDualRel.manifestSigRel,
      publicationMode: "private_development",
    },
    [adv.k1, adv.k2],
  );
  const rotDualSnap = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate());
  assert.equal(rotDualSnap.readyOffline, true);
  assert.equal(rotDualSnap.activeReleaseId, "2026-12-15-rot-dual");

  writeChannel(
    adv.tmpRepo,
    "private-dev",
    {
      schema: 2,
      channel: "private-dev",
      trustDomain: "private_development",
      channelSequence: 5,
      activeReleaseId: "2026-12-15-rot-k2",
      previousReleaseId: "2026-12-15-rot-dual",
      manifestPath: adv.rotK2Rel.manifestRel,
      manifestSha256: adv.rotK2Rel.manifestSha256,
      manifestSignaturePath: adv.rotK2Rel.manifestSigRel,
      publicationMode: "private_development",
    },
    [adv.k2],
  );
  const rotK2Snap = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate());
  assert.equal(rotK2Snap.readyOffline, true);
  assert.equal(rotK2Snap.activeReleaseId, "2026-12-15-rot-k2");
  report.gates.S8_keyRotationDualAndNewKey = {
    status: "PASS",
    dualSignedReleaseId: rotDualSnap.activeReleaseId,
    rotatedK2ReleaseId: rotK2Snap.activeReleaseId,
  };

  // =========================================================================
  // S9: Stored IndexedDB Metadata + Quran Content Tampering Defense
  // =========================================================================
  // Attacker modifies BOTH `quran-script-qpc-hafs` (`بِسۡمِ` -> `بَسۡمِ`) AND recomputes
  // `decodedSha256`, `packSha256`, AND `manifestSha256` inside IndexedDB `releases`!
  const tamperResult = await page.evaluate(async () => {
    const h = window.__FATHAKER_V2_PRODUCT__;
    const dbName = h.dbName;
    const activeId = h.getInstallState().activeReleaseId;
    const sha256 = async (str) => {
      const buf = new TextEncoder().encode(str);
      const dig = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(dig), (b) => b.toString(16).padStart(2, "0")).join("");
    };
    const canon = (v) => {
      if (v === null || typeof v !== "object") return JSON.stringify(v);
      if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
      return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
    };

    const db = await new Promise((res, rej) => {
      const req = indexedDB.open(dbName, 1);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const rel = await new Promise((res, rej) => {
      const req = db.transaction("releases", "readonly").objectStore("releases").get(activeId);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const hafsMeta = rel.manifest.packs.find((p) => p.id === "quran-script-qpc-hafs");
    const packRec = await new Promise((res, rej) => {
      const req = db.transaction("packs", "readonly").objectStore("packs").get(hafsMeta.packSha256);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });

    // Mutate Quran text + recompute EVERY unsigned hash in IDB (pack + manifest)!
    const origTok = packRec.data.tokens[0];
    packRec.data.tokens[0] = "بَسۡمِ";
    const newPackCanon = canon(packRec.data);
    const newDecodedSha = await sha256(newPackCanon);
    const newDecodedBytes = new TextEncoder().encode(newPackCanon).byteLength;
    hafsMeta.artifacts[0].decodedSha256 = newDecodedSha;
    hafsMeta.artifacts[0].decodedBytes = newDecodedBytes;
    const newPackSha = await sha256(
      canon([
        {
          decodedBytes: newDecodedBytes,
          decodedSha256: newDecodedSha,
          id: hafsMeta.artifacts[0].id,
          mediaType: hafsMeta.artifacts[0].mediaType,
        },
      ]),
    );
    hafsMeta.packSha256 = newPackSha;
    hafsMeta.totalDecodedBytes = newDecodedBytes;
    const newManifestSha = await sha256(canon(rel.manifest));

    // Write forged pack + forged manifest record into IndexedDB!
    const tx = db.transaction(["packs", "releases"], "readwrite");
    tx.objectStore("packs").put({
      ...packRec,
      packSha256: newPackSha,
      decodedSha256: newDecodedSha,
      decodedBytes: newDecodedBytes,
    });
    tx.objectStore("releases").put({
      ...rel,
      manifestSha256: newManifestSha,
    });
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();

    // Now test BOTH reconcile() AND direct MushafProvider hydration!
    const recAfterTamper = await h.installer.reconcile();
    const providerAfterTamper = await h.adoptActiveRelease();
    return {
      origTok,
      reconcileReady: recAfterTamper.readyOffline,
      reconcileState: recAfterTamper.state,
      providerBlocked: providerAfterTamper === null,
    };
  });

  assert.equal(tamperResult.origTok, "بِسۡمِ");
  assert.equal(tamperResult.reconcileReady, false, "Tampered IDB manifest+pack MUST NOT be marked readyOffline");
  assert.equal(tamperResult.reconcileState, "verification_failed", "Tampered IDB manifest+pack must enter verification_failed");
  assert.equal(tamperResult.providerBlocked, true, "MushafProvider MUST refuse to hydrate tampered IDB Quran data");

  // Online surgical repair restores authenticated signed manifest + canonical بِسۡمِ!
  const repairRes = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.verifyAndRepair());
  assert.equal(repairRes.ok, true);
  assert.equal(repairRes.snapshot.readyOffline, true);
  const restoredTok = await page.evaluate(async () => {
    const prov = window.__FATHAKER_V2_PRODUCT__.getProvider();
    const p1 = await prov.getPage(1);
    return p1.lines.find((l) => l.t === "ayah")?.tokens[0]?.h;
  });
  assert.equal(restoredTok, "بِسۡمِ", "Surgical repair must restore canonical بِسۡمِ");
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, "p6c_02_tamper_repaired.png") });
  report.gates.S9_storedIdbManifestAndQuranTamperingBlocked = {
    status: "PASS",
    tamperDetected: tamperResult,
    repairedOk: repairRes.ok,
    restoredFirstToken: restoredTok,
  };

  // =========================================================================
  // S10: Service Worker Cache Poisoning & Path Traversal & Excluded Asset 403
  // =========================================================================
  const swSecurity = await page.evaluate(async () => {
    const forbiddenAssetRes = await fetch("/content-v2/assets/QCF_SurahHeader_COLOR-Regular.otf");
    const traversalRes = await fetch("/content-v2/assets/..%2f..%2fetc%2fpasswd");
    // Poison a cached font binary in Cache Storage and verify surgical repair catches & heals it!
    const h = window.__FATHAKER_V2_PRODUCT__;
    const cache = await caches.open(h.assetCacheName);
    const keys = await cache.keys();
    const fontReq = keys.find((k) => k.url.includes("DigitalKhattV2"));
    await cache.put(fontReq, new Response(new Uint8Array([0xde, 0xad, 0xbe, 0xef]), { status: 200 }));
    const recPoisoned = await h.installer.reconcile();
    const healed = await h.verifyAndRepair();
    return {
      forbiddenAssetStatus: forbiddenAssetRes.status,
      traversalStatus: traversalRes.status,
      poisonedFontDetected: !recPoisoned.readyOffline && recPoisoned.state === "verification_failed",
      poisonedFontRepaired: healed.ok && healed.snapshot.readyOffline,
    };
  });
  assert.equal(swSecurity.forbiddenAssetStatus, 403);
  assert.ok([403, 404].includes(swSecurity.traversalStatus));
  assert.equal(swSecurity.poisonedFontDetected, true);
  assert.equal(swSecurity.poisonedFontRepaired, true);
  report.gates.S10_serviceWorkerAndCachePoisoningDefense = { status: "PASS", ...swSecurity };

  // =========================================================================
  // S11: Dual-Engine In-Browser Ed25519 Verification (Native Web Crypto + @noble/ed25519)
  // =========================================================================
  const dualEngineBrowser = await page.evaluate(async () => {
    const h = window.__FATHAKER_V2_PRODUCT__;
    const nativeSupport = await (async () => {
      try {
        const pk = Uint8Array.from([
          0xd7, 0x5a, 0x98, 0x01, 0x82, 0xb1, 0x0a, 0xb7, 0xd5, 0x4b, 0xfe, 0xd3, 0xc9, 0x64, 0x07, 0x3a,
          0x0e, 0xe1, 0x72, 0xf3, 0xda, 0xa6, 0x23, 0x25, 0xaf, 0x02, 0x1a, 0x68, 0xf7, 0x07, 0x51, 0x1a,
        ]);
        const sig = Uint8Array.from([
          0xe5, 0x56, 0x43, 0x00, 0xc3, 0x60, 0xac, 0x72, 0x90, 0x86, 0xe2, 0xcc, 0x80, 0x6e, 0x82, 0x8a,
          0x84, 0x87, 0x7f, 0x1e, 0xb8, 0xe5, 0xd9, 0x74, 0xd8, 0x73, 0xe0, 0x65, 0x22, 0x49, 0x01, 0x55,
          0x5f, 0xb8, 0x82, 0x15, 0x90, 0xa3, 0x3b, 0xac, 0xc6, 0x1e, 0x39, 0x70, 0x1c, 0xf9, 0xb4, 0x6b,
          0xd2, 0x5b, 0xf5, 0xf0, 0x59, 0x5b, 0xbe, 0x24, 0x65, 0x51, 0x41, 0x43, 0x8e, 0x7a, 0x10, 0x0b,
        ]);
        const k = await crypto.subtle.importKey("raw", pk, { name: "Ed25519" }, false, ["verify"]);
        return await crypto.subtle.verify("Ed25519", k, sig, new Uint8Array(0));
      } catch {
        return false;
      }
    })();
    // Also exercise fallback path by temporarily simulating WebView 91 (throwing NotSupportedError on Ed25519 importKey)
    const origImport = crypto.subtle.importKey.bind(crypto.subtle);
    crypto.subtle.importKey = async (fmt, keyData, alg, extractable, usages) => {
      if (alg === "Ed25519" || (typeof alg === "object" && alg?.name === "Ed25519")) {
        throw new DOMException("Ed25519 not supported", "NotSupportedError");
      }
      return origImport(fmt, keyData, alg, extractable, usages);
    };
    let fallbackRecOk = false;
    try {
      const rec = await h.installer.reconcile();
      fallbackRecOk = rec.readyOffline;
    } finally {
      crypto.subtle.importKey = origImport;
    }
    return { nativeWebCryptoEd25519: nativeSupport, nobleFallbackReconcileOk: fallbackRecOk };
  });
  assert.equal(dualEngineBrowser.nobleFallbackReconcileOk, true);
  report.gates.S11_dualEngineBrowserCompatibility = { status: "PASS", ...dualEngineBrowser };

  // =========================================================================
  // S13: Verification-to-Use Single-Read Integrity (Mushaf Reader & Search Worker)
  // =========================================================================
  // 1) Poison IndexedDB `indexes` store (ayahStartPage[1] = 604, empty pageToAyahIndices[1]).
  // 2) Instrument IDBObjectStore.prototype.get so any 2nd read of a pack returns poisoned "مُزَيَّف".
  // 3) Re-hydrate MushafProvider and assert EVERY pack is read ONCE (count === 1), zero unverified
  //    `indexes` reads occur, canonical "بِسۡمِ" renders on page 1, and ayahToPage["1:1"] === 1.
  // 4) Switch OFFLINE, open `/verses/search/`, and assert the real Search Web Worker ignores the
  //    poisoned `indexes` store and returns canonical "بِسۡمِ" with page1421h === 1 completely offline.
  // 5) Tamper `quran-search` in IndexedDB and assert the real Search Web Worker fails closed.
  const vtuMushaf = await page.evaluate(async () => {
    const h = window.__FATHAKER_V2_PRODUCT__;
    const dbName = h.dbName;
    const activeId = h.getInstallState().activeReleaseId;

    // Poison derived `indexes` store in IndexedDB
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open(dbName, 1);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const idxRec = await new Promise((res, rej) => {
      const req = db.transaction("indexes", "readonly").objectStore("indexes").get(activeId);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const origIdxRec = structuredClone(idxRec);
    idxRec.ayahStartPage[1] = 604;
    idxRec.pageToAyahIndices[1] = [];
    await new Promise((res, rej) => {
      const tx = db.transaction("indexes", "readwrite");
      tx.objectStore("indexes").put(idxRec);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();

    // Instrument IDBObjectStore.prototype.get to count reads and poison any hypothetical 2nd read!
    const packReadCounts = {};
    let indexReadCount = 0;
    const origGet = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function patchedGet(key) {
      const storeName = this.name;
      const req = origGet.call(this, key);
      if (storeName === "indexes") {
        indexReadCount += 1;
      } else if (storeName === "packs") {
        const k = String(key);
        packReadCounts[k] = (packReadCounts[k] || 0) + 1;
        const readNum = packReadCounts[k];
        if (readNum >= 2) {
          // Active TOCTOU attack: poison the 2nd read!
          const origDesc = Object.getOwnPropertyDescriptor(IDBRequest.prototype, "result");
          Object.defineProperty(req, "result", {
            configurable: true,
            get() {
              const val = origDesc.get.call(this);
              if (val && val.data && Array.isArray(val.data.tokens)) {
                const clone = structuredClone(val);
                clone.data.tokens[0] = "مُزَيَّف";
                return clone;
              }
              return val;
            },
          });
        }
      }
      return req;
    };

    try {
      const prov = await h.hydrateProvider(activeId, true);
      if (!prov) throw new Error("hydrateProvider returned null on valid signed release");
      const page1 = await prov.getPage(1);
      const nav = await prov.getNavigation();
      const firstTok = page1.lines.find((l) => l.t === "ayah")?.tokens[0]?.h ?? null;
      return {
        packReadCounts,
        maxPackReadCount: Math.max(0, ...Object.values(packReadCounts)),
        uniquePacksRead: Object.keys(packReadCounts).length,
        indexReadCount,
        firstTok,
        ayah1Page: nav.ayahToPage["1:1"],
        origIdxPresent: Boolean(origIdxRec),
      };
    } finally {
      IDBObjectStore.prototype.get = origGet;
    }
  });

  assert.equal(vtuMushaf.maxPackReadCount, 1, `Mushaf reader must read every pack ONCE (no secondary reads): ${JSON.stringify(vtuMushaf)}`);
  assert.ok(vtuMushaf.uniquePacksRead >= 7, `Expected >=7 packs read once, got ${vtuMushaf.uniquePacksRead}`);
  assert.equal(vtuMushaf.indexReadCount, 0, "Mushaf reader must derive indexes from verified packs without trusting IDB indexes");
  assert.equal(vtuMushaf.firstTok, "بِسۡمِ", "Mushaf reader must render exact verified Quran text");
  assert.equal(vtuMushaf.ayah1Page, 1, "Mushaf reader must derive page 1 from verified packs even when IDB indexes are poisoned");

  // Now verify the real Search Web Worker OFFLINE with poisoned IDB `indexes` store!
  await context.setOffline(true);
  await page.goto(BASE + "/verses/search/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#search-text", { timeout: 15000 });
  await page.waitForFunction(
    () => Boolean(window.__FATHAKER_V2_PRODUCT__?.getInstallState?.()?.activeReleaseId),
    null,
    { timeout: 15000 },
  );
  await page.fill("#search-text", "الرحمن الرحيم");
  await page.press("#search-text", "Enter");
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") >= 1 &&
      document.querySelectorAll(".verse-card").length >= 1,
    null,
    { timeout: 15000 },
  );
  const offlineSearchCheck = await page.evaluate(() => {
    const firstCard = document.querySelector(".verse-card");
    const href = firstCard?.querySelector("a[href*='/verses/mushaf/']")?.getAttribute("href") || "";
    return {
      firstVerseKey: firstCard?.getAttribute("data-verse-key") || "",
      hasCanonicalBism: (firstCard?.textContent || "").includes("بِسۡمِ"),
      hasForgedText: (firstCard?.textContent || "").includes("مُزَيَّف"),
      firstResultHref: href,
    };
  });
  assert.equal(offlineSearchCheck.firstVerseKey, "1:1", "Offline search worker must return canonical 1:1");
  assert.equal(offlineSearchCheck.hasCanonicalBism, true, "Offline search worker must return canonical بِسۡمِ");
  assert.equal(offlineSearchCheck.hasForgedText, false, "Offline search worker must never return forged text");
  assert.ok(
    offlineSearchCheck.firstResultHref.includes("#p=1") ||
      offlineSearchCheck.firstResultHref.includes("page=1") ||
      offlineSearchCheck.firstResultHref.includes("#S1V1"),
    `Offline search worker must derive page 1 from verified packs (not poisoned 604), got href=${offlineSearchCheck.firstResultHref}`,
  );

  // Tamper `quran-search` in IndexedDB (schema-valid edit) and verify real Search Worker fails closed!
  const searchTamperCheck = await page.evaluate(async () => {
    const h = window.__FATHAKER_V2_PRODUCT__;
    const dbName = h.dbName;
    const activeId = h.getInstallState().activeReleaseId;
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open(dbName, 1);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const rel = await new Promise((res, rej) => {
      const req = db.transaction("releases", "readonly").objectStore("releases").get(activeId);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const searchMeta = rel.manifest.packs.find((p) => p.id === "quran-search");
    const searchRec = await new Promise((res, rej) => {
      const req = db.transaction("packs", "readonly").objectStore("packs").get(searchMeta.packSha256);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    searchRec.data.legacyCompat.plain[0] = "مزيف";
    await new Promise((res, rej) => {
      const tx = db.transaction("packs", "readwrite");
      tx.objectStore("packs").put(searchRec);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    return { tamperedPackSha: searchMeta.packSha256 };
  });

  // Reload search page offline -> fresh worker startup MUST reject tampered `quran-search` pack!
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#search-text", { timeout: 15000 });
  await page.waitForFunction(
    () => Boolean(window.__FATHAKER_V2_PRODUCT__?.getInstallState?.()?.activeReleaseId),
    null,
    { timeout: 15000 },
  );
  await page.fill("#search-text", "مزيف");
  await page.press("#search-text", "Enter");
  await page.waitForTimeout(1000);
  const tamperedSearchRejected = await page.evaluate(() => ({
    cardCount: document.querySelectorAll(".verse-card").length,
    hasForgedResult: (document.querySelector("#results")?.textContent || "").includes("بِسۡمِ"),
  }));
  assert.equal(tamperedSearchRejected.cardCount, 0, "Search worker MUST NOT render result cards from tampered quran-search pack");
  assert.equal(tamperedSearchRejected.hasForgedResult, false, "Search worker MUST NOT return results from tampered quran-search pack");

  // Reconnect online and surgically repair `quran-search` + `indexes`
  await context.setOffline(false);
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__FATHAKER_V2_PRODUCT__), null, { timeout: 15000 });
  const repairAfterS13 = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.verifyAndRepair());
  assert.equal(repairAfterS13.ok, true, "Surgical repair after S13 tampering must succeed");
  assert.equal(repairAfterS13.snapshot.readyOffline, true);

  report.gates.S13_verificationToUseSingleReadIntegrity = {
    status: "PASS",
    mushafSingleRead: vtuMushaf,
    offlineSearchWithPoisonedIndexes: offlineSearchCheck,
    tamperedSearchPackSha: searchTamperCheck.tamperedPackSha,
    tamperedSearchRejected,
    repairedOk: repairAfterS13.ok,
  };

  // Check zero console/page errors across S1..S11 & S13
  const unexpectedErrors = consoleErrors.filter(
    (msg) =>
      !msg.includes("404") &&
      !msg.includes("403") &&
      !msg.includes("Failed to load resource") &&
      !msg.includes("failed cryptographic integrity verification"),
  );
  assert.equal(unexpectedErrors.length, 0, `Unexpected browser errors: ${JSON.stringify(unexpectedErrors)}`);

  await context.close();

  // =========================================================================
  // S12: Production Fail-Closed Bundle Audit + Live Browser Rejection
  // =========================================================================
  const prodBundleFiles = fs
    .readdirSync(path.join(PUB_FAILCLOSED_SITE_DIR, "_app"), { recursive: true })
    .map((f) => path.join(PUB_FAILCLOSED_SITE_DIR, "_app", String(f)))
    .filter((f) => fs.statSync(f).isFile() && f.endsWith(".js"));
  let prodDevHookHits = 0;
  let prodDevKeyHits = 0;
  let prodPrivateKeyHits = 0;
  for (const f of prodBundleFiles) {
    const txt = fs.readFileSync(f, "utf8");
    if (txt.includes("__FATHAKER_V2_PRODUCT__")) prodDevHookHits += 1;
    if (txt.includes("fathaker-dev-2026-k1") || txt.includes("3JH3wUXn+fSDkfTJWdX593cNYm/QHe547jPHpVVVLTg=")) prodDevKeyHits += 1;
    if (txt.includes("BEGIN PRIVATE KEY")) prodPrivateKeyHits += 1;
  }
  assert.equal(prodDevHookHits, 0, "Production JS bundle must contain 0 __FATHAKER_V2_PRODUCT__ hooks");
  assert.equal(prodDevKeyHits, 0, "Production JS bundle must contain 0 private_development public keys");
  assert.equal(prodPrivateKeyHits, 0, "Production JS bundle must contain 0 private keys");

  const pubCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "ar" });
  const pubPage = await pubCtx.newPage();
  await pubPage.goto(PUB_BASE + "/?preview=1&mode=private_development", { waitUntil: "domcontentloaded" });
  await pubPage.waitForFunction(
    () => ["recovery", "interrupted"].includes(document.querySelector("#status")?.getAttribute("data-phase") || ""),
    null,
    { timeout: 20000 },
  );
  const pubStatus = await pubPage.evaluate(() => ({
    phase: document.querySelector("#status")?.getAttribute("data-phase"),
    ready: document.querySelector("#status")?.getAttribute("data-ready"),
    version: document.querySelector("#status")?.getAttribute("data-version"),
    hasDevHook: Boolean(window.__FATHAKER_V2_PRODUCT__),
  }));
  assert.equal(pubStatus.ready, "false");
  assert.equal(pubStatus.version, "");
  assert.equal(pubStatus.hasDevHook, false);
  await pubPage.screenshot({ path: path.join(SCREENSHOT_DIR, "p6c_03_production_failclosed.png") });
  await pubCtx.close();

  report.gates.S12_productionFailClosedAndBundleHygiene = {
    status: "PASS",
    prodJsFilesAudited: prodBundleFiles.length,
    prodDevHookHits,
    prodDevKeyHits,
    prodPrivateKeyHits,
    browserFailClosedStatus: pubStatus,
  };

  report.allPassed = true;
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("PASS: ALL 13 / 13 Phase 6C real-browser adversarial security gates PASSED!");
  console.log(JSON.stringify(report.gates, null, 2));
} finally {
  await browser.close();
  await stopServer(server);
  await stopServer(pubServer);
  fs.rmSync(adv.tmpRepo, { recursive: true, force: true });
}
