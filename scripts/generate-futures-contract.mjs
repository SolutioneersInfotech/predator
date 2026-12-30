import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import openapiTS, { astToString } from "openapi-typescript";

const root=new URL("../contracts/futures-v1/",import.meta.url);
const src=await readFile(new URL("openapi.json",root),"utf8");
const digest=createHash("sha256").update(src).digest("hex");
if(digest!==(await readFile(new URL("sha256",root),"utf8")).trim()) throw Error("Futures extension specification digest mismatch");
const types=astToString(await openapiTS(JSON.parse(src)));
const generated=`// Generated from Predator futures-v1 OpenAPI. Edit the specification and regenerate.
import createClient, {type ClientOptions} from "openapi-fetch";
export const futuresContractVersion = "1.0.0" as const;
export const futuresContractDigest = "${digest}" as const;
export function createFuturesClient(transport: NonNullable<ClientOptions["fetch"]>) {
    if (typeof transport !== "function") throw new TypeError("Explicit transport required");
    return createClient<paths>({baseUrl:"/api/v1",fetch:transport});
}
${types}`;
const [out,expected]=process.argv.slice(2);
if(!out) throw Error("Supply generated file output path");
await writeFile(out,generated);
if(expected && (await readFile(expected,"utf8"))!==generated) throw Error("Futures generated-client drift");
