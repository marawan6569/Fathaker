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
    library.stations.map(({ slug, name }) => ({ slug, name })),
  );
  // Adapter-static empties its destination. Always allocate a new private directory.
  const privateRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "fathaker-preview-"),
  );
  env.FATHAKER_BUILD_DIR = path.join(privateRoot, "site");
}
const identity = createHash("sha256").update(env.FATHAKER_STATION_ENTRIES);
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
execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], {
  env,
  stdio: "inherit",
});
if (info) {
  const dest = path.join(env.FATHAKER_BUILD_DIR, "content");
  fs.writeFileSync(path.join(dest, info.sha256 + ".json"), data, {
    mode: 0o600,
  });
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(info));
}
execFileSync(process.execPath, ["scripts/shell.mjs", env.FATHAKER_BUILD_DIR], {
  stdio: "inherit",
});
console.log(path.resolve(env.FATHAKER_BUILD_DIR));
