import path from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte";

const outDir = process.env.FATHAKER_OFFLINE_PREVIEW_OUT_DIR;
if (!outDir) {
  throw new Error(
    "FATHAKER_OFFLINE_PREVIEW_OUT_DIR must point to a private directory outside the Git repository.",
  );
}

const resolvedOut = path.resolve(outDir);
const repoRoot = path.resolve(import.meta.dirname, "../..");
if (resolvedOut.startsWith(repoRoot + path.sep) || resolvedOut === repoRoot) {
  throw new Error(
    `Refusing to build private offline preview inside repository path: ${resolvedOut}`,
  );
}

export default {
  root: path.resolve(import.meta.dirname),
  base: "/",
  build: {
    outDir: resolvedOut,
    emptyOutDir: true,
    cssTarget: "chrome91",
    target: "es2020",
  },
  worker: {
    format: "es",
  },
  plugins: [svelte()],
};
