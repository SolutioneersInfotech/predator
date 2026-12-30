import test from "node:test";
import assert from "node:assert/strict";
import {cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";

test("generator rejects a breaking change before producing client output", () => {
    const dir=mkdtempSync(join(tmpdir(),"contract-break-"));
    try {
        cpSync("contracts",join(dir,"contracts"),{recursive:true});
        mkdirSync(join(dir,"scripts"));
        cpSync("scripts/generate-contract.mjs",join(dir,"scripts/generate-contract.mjs"));
        symlinkSync(resolve("node_modules"),join(dir,"node_modules"),"dir");
        const file=join(dir,"contracts/v1/D03-contracts-v1.schema.json");
        const schema=JSON.parse(readFileSync(file));
        schema.$defs.Decimal={type:"number"};
        writeFileSync(file,JSON.stringify(schema));
        assert.throws(()=>execFileSync(process.execPath,["scripts/generate-contract.mjs","result.ts"],{cwd:dir,stdio:"pipe"}),
            error=>error.status===1 && error.stderr.toString().includes("Frozen v1 specification changed"));
    } finally {rmSync(dir,{recursive:true,force:true});}
});
