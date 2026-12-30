import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

const temp=mkdtempSync(join(tmpdir(),"futures-contract-"));
try {
    const out=join(temp,"futures.ts");
    const expected=readFileSync(new URL("../contracts/futures-v1/client.sha256",import.meta.url),"utf8").trim();
    for(let attempt=0;attempt<2;attempt++){
        execFileSync(process.execPath,["scripts/generate-futures-contract.mjs",out,...process.argv.slice(2)]);
        if(createHash("sha256").update(readFileSync(out)).digest("hex")!==expected) throw Error("Futures client digest mismatch");
    }
} finally {rmSync(temp,{recursive:true,force:true});}
