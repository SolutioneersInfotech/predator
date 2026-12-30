import {readFile,readdir} from "node:fs/promises";
import {hash} from "./manifest.js";

// Pin the implementation and financial migrations used by replay. Paths and
// bytes are stable across source checkouts and generated dist builds.
export async function replayCodeHash() {
    const root=new URL("../../",import.meta.url);
    const files:string[]=[];
    for (const directory of ["backtest","quantitative","strategy","risk","marketData","execution","storage"]) {
        for (const name of (await readdir(new URL("src/"+directory+"/",root))).sort())
            if (name.endsWith(".ts")) files.push("src/"+directory+"/"+name);
    }
    for (const name of (await readdir(new URL("db/migrations/",root))).sort()) files.push("db/migrations/"+name);
    return hash(await Promise.all(files.map(async path=>[path,(await readFile(new URL(path,root))).toString("utf8")])));
}
