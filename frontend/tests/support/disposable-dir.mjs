/**
 * Temporary directories for the packaging suites, and the only way those suites delete a tree.
 *
 * `removeDisposableDir` deletes a directory only if this process created it here and it is still that
 * same real directory. Otherwise, including for an unset variable, it throws and deletes nothing.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const created = new Map();

export function createDisposableDir(prefix) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  created.set(dir, fs.lstatSync(dir));
  return dir;
}

export function removeDisposableDir(dir) {
  const made = created.get(dir);
  const now = made && fs.lstatSync(dir, { throwIfNoEntry: false });
  const same = now?.isDirectory() && now.dev === made.dev && now.ino === made.ino && now.uid === made.uid;
  if (!same || fs.realpathSync(dir) !== dir) {
    throw new Error(`UNSAFE_CLEANUP: '${dir}' is not a directory this suite created, so nothing was deleted.`);
  }
  fs.rmSync(dir, { recursive: true });
  created.delete(dir);
}
