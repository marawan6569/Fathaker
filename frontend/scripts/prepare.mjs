import fs from "node:fs";
import { createHash } from "node:crypto";
import Ajv from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";

const contracts = "../shared/contracts/v1/";
const schema = (name) =>
  JSON.parse(fs.readFileSync(contracts + name + ".schema.json"));
const library = schema("library");
const manifest = schema("manifest");
const ajv = new Ajv({ code: { source: true, esm: true } });
ajv.addSchema(library, "library").addSchema(manifest, "manifest");
fs.writeFileSync(
  "src/lib/validate.generated.js",
  standalone(ajv, { validLibrary: "library", validManifest: "manifest" }),
);

function type(node) {
  if (node.const !== undefined) return JSON.stringify(node.const);
  if (node.enum) return node.enum.map((x) => JSON.stringify(x)).join(" | ");
  if (Array.isArray(node.type)) return node.type.join(" | ");
  if (node.type === "object")
    return (
      "{" +
      Object.entries(node.properties)
        .map(([k, v]) => k + ": " + type(v))
        .join("; ") +
      "}"
    );
  if (node.type === "array") return "Array<" + type(node.items) + ">";
  return node.type === "integer" ? "number" : node.type;
}
fs.writeFileSync(
  "src/lib/contracts.generated.ts",
  "export type Library = " +
    type(library) +
    "\nexport type Manifest = " +
    type(manifest) +
    "\n",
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
fs.writeFileSync("static/content/" + sha256 + ".json", bytes);
fs.writeFileSync("static/content/manifest.json", JSON.stringify(info));
