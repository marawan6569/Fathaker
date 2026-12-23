import fs from "node:fs";
import { createHash } from "node:crypto";
import Ajv from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";

// Other processes may import these files while a build regenerates them. Replace a file only
// when its content changes, and never expose a partial write.
function write(file, content) {
  const next = Buffer.from(content);
  if (fs.existsSync(file) && fs.readFileSync(file).equals(next)) return;
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, next);
  fs.renameSync(temp, file);
}

const contracts = "../shared/contracts/v1/";
const schema = (name) =>
  JSON.parse(fs.readFileSync(contracts + name + ".schema.json"));
const library = schema("library");
const manifest = schema("manifest");
const ajv = new Ajv({ code: { source: true, esm: true } });
ajv.addSchema(library, "library").addSchema(manifest, "manifest");
write(
  "src/lib/validate.generated.js",
  standalone(ajv, { validLibrary: "library", validManifest: "manifest" }),
);

function type(node, root = node) {
  if (!node) return "unknown";
  if (node.$ref && node.$ref.startsWith("#/$defs/")) {
    const defName = node.$ref.slice("#/$defs/".length);
    return type(root.$defs?.[defName], root);
  }
  if (node.const !== undefined) return JSON.stringify(node.const);
  if (node.enum) return node.enum.map((x) => JSON.stringify(x)).join(" | ");
  if (Array.isArray(node.type)) {
    return node.type
      .map((t) =>
        t === "object"
          ? type({ ...node, type: "object" }, root)
          : t === "integer"
            ? "number"
            : t,
      )
      .join(" | ");
  }
  if (node.type === "object") {
    if (node.properties) {
      const req = new Set(node.required || []);
      return (
        "{" +
        Object.entries(node.properties)
          .map(([k, v]) => k + (req.has(k) ? ": " : "?: ") + type(v, root))
          .join("; ") +
        "}"
      );
    }
    if (node.additionalProperties && typeof node.additionalProperties === "object") {
      return "Record<string, " + type(node.additionalProperties, root) + ">";
    }
    return "Record<string, unknown>";
  }
  if (node.type === "array") {
    if (Array.isArray(node.prefixItems)) {
      return "[" + node.prefixItems.map((it) => type(it, root)).join(", ") + "]";
    }
    return "Array<" + type(node.items, root) + ">";
  }
  return node.type === "integer" ? "number" : node.type;
}
write(
  "src/lib/contracts.generated.ts",
  "export type Library = " +
    type(library) +
    "\nexport type Manifest = " +
    type(manifest) +
    "\n",
);

// Generate Schema-V2 validators and TypeScript types from shared/contracts/v2/.
const contractsV2 = "../shared/contracts/v2/";
const v2Entries = [
  ["ManifestV2", "validManifestV2", "manifest"],
  ["ChannelPointerV2", "validChannelV2", "channel"],
  ["DetachedSignatureEnvelopeV2", "validDetachedSignatureV2", "signature"],
  ["QuranCorePackV2", "validQuranCorePackV2", "quran-core"],
  ["QuranScriptPackV2", "validQuranScriptPackV2", "quran-script"],
  ["MushafLayoutPackV2", "validMushafLayoutPackV2", "mushaf-layout"],
  ["QuranSearchPackV2", "validQuranSearchPackV2", "quran-search"],
  ["MutashabihatPackV2", "validMutashabihatPackV2", "mutashabihat"],
  ["RenderProfilesPackV2", "validRenderProfilesPackV2", "render-profiles"],
  ["RadioCatalogPackV2", "validRadioCatalogPackV2", "radio-catalog"],
  ["SourceAttributionPackV2", "validSourceAttributionPackV2", "source-attribution"],
  ["RadioLiveCatalog", "validRadioLiveCatalog", "../live/radio-catalog"],
  ["RadioEventsResult", "validRadioEventsResult", "../live/radio-events-result"],
];
const ajvV2 = new Ajv({ code: { source: true, esm: true } });
const v2ExportMap = {};
const v2Types = [];
for (const [tsName, fnName, fileBase] of v2Entries) {
  const s = JSON.parse(fs.readFileSync(contractsV2 + fileBase + ".schema.json", "utf8"));
  ajvV2.addSchema(s, fileBase);
  v2ExportMap[fnName] = fileBase;
  v2Types.push(`export type ${tsName} = ${type(s, s)};`);
}
const rawV2Validator = standalone(ajvV2, v2ExportMap).replace(
  /const (\w+) = require\("ajv\/dist\/runtime\/ucs2length"\)\.default;/g,
  'const $1 = (s) => Array.from(s).length;',
);
write("src/lib/validate.v2.generated.js", rawV2Validator);
write(
  "src/lib/validate.v2.generated.d.ts",
  Object.keys(v2ExportMap)
    .map((fnName) => `export declare function ${fnName}(data: unknown): boolean;`)
    .join("\n") + "\n",
);
// The backend publisher tests assert the same policy file, so both sides share one pack table.
const { corePacks } = JSON.parse(fs.readFileSync(contractsV2 + "publication-policy.json", "utf8"));
write(
  "src/lib/contracts.v2.generated.ts",
  v2Types.join("\n") +
    "\nexport const CORE_PACK_KINDS_V2: Readonly<Record<string, string>> = " +
    JSON.stringify(corePacks) +
    ";\n",
);

// Static builds always contain only the neutral CI corpus.
const bytes = fs.readFileSync(contracts + "neutral.json");
const data = JSON.parse(bytes);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const info = {
  schema: 1,
  sha256,
  bytes: bytes.length,
  verses: data.verses.length,
  source: "neutral-fixture",
};
if (!ajv.validate("library", data) || !ajv.validate("manifest", info))
  throw Error(ajv.errorsText());
fs.mkdirSync("static/content", { recursive: true });
write("static/content/" + sha256 + ".json", bytes);
write("static/content/manifest.json", JSON.stringify(info));
