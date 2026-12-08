import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import formats from "ajv-formats";

const dir=new URL("../../../contracts/futures-v1/",import.meta.url);
const bytes=readFileSync(new URL("openapi.json",dir));
if(createHash("sha256").update(bytes).digest("hex")!==readFileSync(new URL("sha256",dir),"utf8").trim())
    throw Error("Futures API contract digest mismatch");
const components=JSON.parse(bytes.toString("utf8")).components;
const schemaId="urn:tradeastra:contracts:futures:1";
const ajv=new Ajv2020({strict:false});
formats.default(ajv);
ajv.addSchema({$id:schemaId,components});
export function futuresValid(name:string,value:unknown) {
    return ajv.getSchema(schemaId+"#/components/schemas/"+name)?.(value)===true;
}
