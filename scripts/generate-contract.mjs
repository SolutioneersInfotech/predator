import {readFile, writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import openapiTS, {astToString} from "openapi-typescript";
import {parse} from "yaml";

const root = new URL("../contracts/v1/", import.meta.url);
const api = await readFile(new URL("D03-openapi.yaml", root), "utf8");
const schema = await readFile(new URL("D03-contracts-v1.schema.json", root), "utf8");
const digest = createHash("sha256").update(api).update("\0").update(schema).digest("hex");
const frozen = (await readFile(new URL("sha256", root), "utf8")).trim();
if (digest !== frozen) throw new Error("Frozen v1 specification changed; introduce a new contract version");
const document = parse(api);
document.components.schemas = JSON.parse(schema).$defs;
// Resolve external/local definition references into one OpenAPI components registry.
const bundled = JSON.parse(JSON.stringify(document), (key,value) => key === "$ref"
  ? value.replace(/^(?:D03-contracts-v1\.schema\.json)?#\/\$defs\//,"#/components/schemas/") : value);
const types = astToString(await openapiTS(bundled));
const client = `// Generated from Predator. Edit the canonical specification and regenerate.
import createClient, {type ClientOptions} from "openapi-fetch";
export const contractVersion = "1.0.0" as const;
export const contractDigest = "${digest}" as const;

// Transport is supplied by the integration owner. Importing this module performs no I/O.
export function createCanonicalClient(transport: NonNullable<ClientOptions["fetch"]>) {
  if (typeof transport !== "function") throw new TypeError("Explicit transport required");
  return createClient<paths>({baseUrl: "/api/v1", fetch: transport});
}
${types}`;
if (!process.argv[2]) throw new Error("Supply the client output path");
await writeFile(process.argv[2], client);
