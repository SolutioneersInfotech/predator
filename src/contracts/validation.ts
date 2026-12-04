import {readFileSync} from "node:fs";
import {Ajv2020} from "ajv/dist/2020.js";
import formats from "ajv-formats";

const root = new URL("../../contracts/v1/", import.meta.url);
export const contractDigest = readFileSync(new URL("sha256", root), "utf8").trim();
export const contractVersion = "1.0.0";
const schema = JSON.parse(readFileSync(new URL("D03-contracts-v1.schema.json",root),"utf8"));
const validator = new Ajv2020({strictRequired:false,strictTypes:false,addUsedSchema:false});
formats.default(validator);
validator.addSchema(schema,"urn:tradeastra:contracts:v1");

export function validateContract(name: string, value: unknown): boolean {
    if (!Object.hasOwn(schema.$defs,name)) throw new Error("Unknown contract");
    return validator.getSchema("urn:tradeastra:contracts:v1#/$defs/"+name)!(value) === true;
}

// Structural compatibility only. Callers must separately authorize tenant, wallet and entitlement.
export function matchesMarketDataCapability(scope: {mode: string}, capability: unknown): boolean {
    if (!validateContract("Scope", scope) || !validateContract("Capability", capability)) return false;
    const profile = capability as {mode:string; dataEligible:boolean; evidence:string};
    return profile.mode === scope.mode && profile.dataEligible &&
        (profile.evidence === "verified" || profile.evidence === "simulated");
}
