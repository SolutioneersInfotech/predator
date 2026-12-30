import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";

const dir = mkdtempSync(join(tmpdir(),"contract-"));
try {
    const file = join(dir,"client.ts");
    const digest = () => createHash("sha256").update(readFileSync(file)).digest("hex");
    const pin = readFileSync("contracts/v1/client.sha256","utf8").trim();
    for (let run=0; run<2; run++) {
        execFileSync(process.execPath,["scripts/generate-contract.mjs",file]);
        if (digest() !== pin) throw new Error("Generated client drift");
    }
    if (process.argv[2] && !readFileSync(file).equals(readFileSync(process.argv[2]))) throw new Error("Consumer drift");
} finally { rmSync(dir,{recursive:true,force:true}); }
