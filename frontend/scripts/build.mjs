import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import "./prepare.mjs";
const { validManifest, validLibrary } = await import(
  "../src/lib/validate.generated.js"
);

const env = {
  ...process.env,
  FATHAKER_STATION_ENTRIES: "[]",
  FATHAKER_BUILD_DIR: "build",
  FATHAKER_NAVIGATION: "[]",
};
let data, info;
if (process.argv[2]) {
  const dir = path.resolve(process.argv[2]);
  info = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json")));
  if (!validManifest(info) || info.source !== "local-snapshot")
    throw Error("Expected a local export manifest");
  data = fs.readFileSync(path.join(dir, info.sha256 + ".json"));
  if (
    data.length !== info.bytes ||
    createHash("sha256").update(data).digest("hex") !== info.sha256
  )
    throw Error("Invalid private export");
  const library = JSON.parse(data);
  if (!validLibrary(library) || library.verses.length !== info.verses)
    throw Error("Invalid library schema");
  env.FATHAKER_STATION_ENTRIES = JSON.stringify(
    [...library.stations].sort((a, b) => a.rank - b.rank).map(({ slug, name }) => ({ slug, name })),
  );
  if (process.argv[3]) {
    const catalog = JSON.parse(fs.readFileSync(path.join(process.argv[3], "catalog.json")));
    if (catalog.revision !== info.sha256) throw Error("Media/library mismatch");
    env.FATHAKER_NAVIGATION = JSON.stringify(library.navigation.map(link => ({
      name: link.display_name, type: link.link_type, href: catalog.navigation?.[link.id]
    })).filter(link => link.href));
  }
  // Adapter-static empties its destination. Always allocate a new private directory.
  const privateRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "fathaker-preview-"),
  );
  env.FATHAKER_BUILD_DIR = path.join(privateRoot, "site");
}
const identity = createHash("sha256").update(env.FATHAKER_STATION_ENTRIES).update(env.FATHAKER_NAVIGATION);
for (const root of ["src", "scripts", "static", "../shared/contracts/v1"]) {
  for (const file of fs.readdirSync(root, { recursive: true }).sort()) {
    const name = path.join(root, file);
    if (fs.statSync(name).isFile())
      identity.update(name).update(fs.readFileSync(name));
  }
}
for (const file of ["vite.config.js", "package-lock.json", "tsconfig.json"])
  identity.update(fs.readFileSync(file));
env.FATHAKER_APP_VERSION = identity.digest("hex");
// Schema-v2 releases ship only through build-v2-product.mjs, which verifies them. Vite copies all of
// static/, so look there first, which leaves an earlier output alone, and then at the result.
function refuseReleaseContent(dir) {
  if (fs.existsSync(path.join(dir, "content-v2")))
    throw Error(`UNEXPECTED_CONTENT_IN_SHELL: '${dir}/content-v2' does not belong in a schema-v1 site.`);
}
refuseReleaseContent("static");
execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], {
  env,
  stdio: "inherit",
});
refuseReleaseContent(env.FATHAKER_BUILD_DIR);
if (info) {
  const dest = path.join(env.FATHAKER_BUILD_DIR, "content");
  fs.writeFileSync(path.join(dest, info.sha256 + ".json"), data, {
    mode: 0o600,
  });
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(info));
}
// The core export stays byte-identical. Only explicit private builds may mount
// the read-only preview_media.py output. Never copy arbitrary directory entries.
const localMedia = path.join(env.FATHAKER_BUILD_DIR, "local-media");
fs.mkdirSync(localMedia);
if (process.argv[3]) {
  if (!info) throw Error("Media requires a private library build");
  const from = path.resolve(process.argv[3]);
  const catalog = fs.readFileSync(path.join(from, "catalog.json"));
  if (JSON.parse(catalog).revision !== info.sha256)
    throw Error("Media/library mismatch");
  fs.writeFileSync(path.join(localMedia, "catalog.json"), catalog);
  for (const file of fs.readdirSync(from, { withFileTypes: true }))
    if (file.isFile() && /^\d+-(thumb|artwork)\.webp$/.test(file.name))
      fs.copyFileSync(
        path.join(from, file.name),
        path.join(localMedia, file.name),
      );
} else {
  fs.writeFileSync(
    path.join(localMedia, "catalog.json"),
    JSON.stringify({ revision: null, stations: {}, audio: {} }),
  );
}
execFileSync(process.execPath, ["scripts/shell.mjs", env.FATHAKER_BUILD_DIR], {
  stdio: "inherit",
});
console.log(path.resolve(env.FATHAKER_BUILD_DIR));
