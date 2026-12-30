import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {test} from "node:test";

const bytes=path=>readFileSync(path);
const sha256=value=>createHash("sha256").update(value).digest("hex");

test("all raw-byte contract specifications match their frozen digests",()=>{
    const v1Api=bytes("contracts/v1/D03-openapi.yaml");
    const v1Schema=bytes("contracts/v1/D03-contracts-v1.schema.json");
    const v1Digest=sha256(Buffer.concat([v1Api,Buffer.from([0]),v1Schema]));
    assert.equal(v1Digest,bytes("contracts/v1/sha256").toString("utf8").trim());

    const futuresApi=bytes("contracts/futures-v1/openapi.json");
    assert.equal(sha256(futuresApi),bytes("contracts/futures-v1/sha256").toString("utf8").trim());
});

test("runtime validators load both pinned contracts",async()=>{
    const standard=await import("../src/contracts/validation.ts");
    const futures=await import("../src/derivatives/api/validation.ts");
    assert.equal(standard.contractDigest,bytes("contracts/v1/sha256").toString("utf8").trim());
    assert.equal(typeof futures.futuresValid,"function");
    assert.equal(futures.futuresValid("Selection",{
        contractId:"synthetic.gold.1",strategy:"TA-002.futures@1",scenario:"up"
    }),true);
});
