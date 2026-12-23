/**
 * Where a product build is written, how it replaces an earlier one, and everything it may delete.
 *
 * A build works in a new private directory beside its output, `.<name>.build-XXXXXX`, which holds the
 * unfinished `site` and, during a replacement, the `previous` output. Both moves are renames within
 * one parent directory.
 *
 * An existing output is replaced only if it is empty or if every entry in it is a file that its build
 * recorded, unchanged. One extra, edited or linked file is enough to refuse.
 *
 * A replaced output is never deleted. It stays in `.<name>.build-XXXXXX/previous` until someone
 * removes it by hand. Node has no call that deletes a file relative to an open directory, so a path
 * that was just checked can lead somewhere else when it is deleted, and equal bytes do not show whose
 * file it is. An empty output is replaced by the rename itself, which fails if it is not empty.
 *
 * What is deleted: the unfinished `site`, from inside the private directory, and that directory
 * itself once it is empty.
 *
 * An ordinary error leaves the previous output in place. A crash between the two renames does not:
 * the previous output is then also in `previous`, and has to be renamed back by hand.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { recordedSiteFiles } from "./v2-product-site.mjs";

function reject(code, message, cause) {
  throw new Error(`${code}: ${message}`, { cause });
}

const lstat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const owned = (stat, ...others) => !process.getuid || [process.getuid(), ...others].includes(stat.uid);
const sameDirectory = (a, b) => Boolean(b?.isDirectory()) && a.dev === b.dev && a.ino === b.ino && a.uid === b.uid;
const holds = (file, sha256) =>
  Boolean(lstat(file)?.isFile()) && createHash("sha256").update(fs.readFileSync(file)).digest("hex") === sha256;

/** Resolve links in the parent, which must be safe to work in. Creates nothing. */
export function resolveOutputDir(target, forbiddenRoot) {
  const requested = path.resolve(target);
  const name = path.basename(requested);
  if (!name) reject("UNSAFE_OUTPUT_DIRECTORY", `'${requested}' cannot be a build output.`);
  let existing = path.dirname(requested);
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const base = fs.realpathSync(existing);
  const outDir = path.join(base, path.relative(existing, requested));

  const root = fs.realpathSync(forbiddenRoot);
  if (outDir === root || outDir.startsWith(root + path.sep)) {
    reject("UNSAFE_OUTPUT_DIRECTORY", `Refusing to build a private V2 product inside the Git repository: '${outDir}'.`);
  }
  const parent = fs.statSync(base);
  const anyoneCanReplaceEntries = (parent.mode & 0o002) !== 0 && (parent.mode & 0o1000) === 0;
  if (!parent.isDirectory()) reject("UNSAFE_OUTPUT_DIRECTORY", `'${base}' is not a directory.`);
  if (!owned(parent, 0) || anyoneCanReplaceEntries) {
    reject("UNSAFE_OUTPUT_DIRECTORY", `Another user could replace files in '${base}'. Choose a directory of your own.`);
  }
  return outDir;
}

/**
 * Null if there is no output yet. Otherwise its identity and the files in it, if all of it may be
 * replaced. Reads the build record first, so that an unrelated directory is never searched.
 */
export function inspectOutput(outDir) {
  const refuse = (why, cause) =>
    reject("OUTPUT_NOT_REPLACEABLE", `'${outDir}' ${why}. Nothing in it was changed. Choose another directory.`, cause);
  const stat = lstat(outDir);
  if (!stat) return null;
  if (!stat.isDirectory()) refuse("exists and is not a directory");
  if (!owned(stat)) refuse("belongs to another user");
  const files = new Set();
  if (fs.readdirSync(outDir).length === 0) return { stat, files };

  let recorded;
  try {
    recorded = recordedSiteFiles(outDir);
  } catch (err) {
    refuse(`has an unusable build record (${err.message})`, err);
  }
  if (!recorded) refuse("is neither empty nor a site with a build record");
  const walk = (dir) => {
    const entries = fs.readdirSync(path.join(outDir, dir), { withFileTypes: true });
    if (entries.length === 0) refuse(`has an empty directory '${dir}' that is not part of the recorded site`);
    for (const entry of entries) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(rel);
      } else if (!recorded.has(rel)) {
        refuse(`contains '${rel}', which its build did not write`);
      } else if (!holds(path.join(outDir, rel), recorded.get(rel))) {
        refuse(`contains '${rel}', which was changed after the build`);
      } else {
        files.add(rel);
      }
    }
  };
  walk("");
  return { stat, files };
}

/** Create the private directory for one build. Write the site to `siteDir`, then activate or discard. */
export function openStage(outDir) {
  const parent = path.dirname(outDir);
  fs.mkdirSync(parent, { recursive: true });
  if (fs.realpathSync(parent) !== parent) reject("UNSAFE_OUTPUT_DIRECTORY", `'${parent}' was replaced by a link.`);
  const workspace = fs.mkdtempSync(path.join(parent, `.${path.basename(outDir)}.build-`));
  const created = fs.lstatSync(workspace);
  const siteDir = path.join(workspace, "site");
  const previousDir = path.join(workspace, "previous");
  const assertWorkspace = () => {
    if (!sameDirectory(created, lstat(workspace)) || fs.realpathSync(workspace) !== workspace) {
      reject("UNSAFE_CLEANUP", `'${workspace}' is no longer the directory that this build created.`);
    }
  };
  /** Returns null, or why it was left. Can only ever remove an empty directory, and no link. */
  const removeEmptyWorkspace = () => {
    try {
      fs.rmdirSync(workspace);
      return null;
    } catch (err) {
      return `'${workspace}' was not deleted: ${err.message}`;
    }
  };

  return {
    siteDir,

    /**
     * Put the site in place. Returns where the replaced output was kept, or null if there was nothing
     * to keep, and a message about anything that was left beside the output.
     */
    activate() {
      const current = inspectOutput(outDir);
      assertWorkspace();
      if (!current?.files.size) {
        fs.renameSync(siteDir, outDir);
        return { previousOutput: null, warning: removeEmptyWorkspace() };
      }
      fs.renameSync(outDir, previousDir);
      try {
        if (!sameDirectory(current.stat, lstat(previousDir))) {
          reject("OUTPUT_NOT_REPLACEABLE", `'${outDir}' was exchanged during the build.`);
        }
        fs.renameSync(siteDir, outDir);
      } catch (err) {
        try {
          fs.renameSync(previousDir, outDir);
        } catch (restoreErr) {
          reject("OUTPUT_NOT_RESTORED", `The previous output is in '${previousDir}'. ${restoreErr.message}. First error: ${err.message}`, err);
        }
        throw err;
      }
      return {
        previousOutput: previousDir,
        warning: `The replaced output was kept in '${previousDir}'. No build deletes it. Remove it by hand when you no longer need it.`,
      };
    },

    /** Delete the unfinished site. Returns null, or why something was left. Never deletes `previous`. */
    discard() {
      const cwd = process.cwd();
      try {
        assertWorkspace();
        // A relative path stays in this directory even if its name now leads to another one. Below
        // `site`, Node deletes through open directories and follows no links.
        process.chdir(workspace);
        if (!sameDirectory(created, lstat("."))) reject("UNSAFE_CLEANUP", `'${workspace}' was exchanged.`);
        fs.rmSync("site", { recursive: true, force: true });
      } catch (err) {
        return `'${workspace}' was not deleted: ${err.message}`;
      } finally {
        process.chdir(cwd);
      }
      return removeEmptyWorkspace();
    },
  };
}
