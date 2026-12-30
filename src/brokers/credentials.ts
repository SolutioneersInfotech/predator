import {open} from "node:fs/promises";
import {constants} from "node:fs";
import {externalTradingAllowlist} from "../security/executionContainment.js";

export type TestnetCredential=Readonly<{key:string;secret:string;account:string;generation:number}>;
export function testnetCredential(raw:unknown):TestnetCredential {
    if(!raw||typeof raw!=="object") throw Error("credential_unavailable");
    const c=raw as Record<string,unknown>;
    if(Object.keys(c).sort().join(",")!=="account,generation,key,secret"||
        typeof c.key!=="string"||!/^[A-Za-z0-9_-]{16,128}$/.test(c.key)||
        typeof c.secret!=="string"||!/^[A-Za-z0-9_+\/=-]{24,256}$/.test(c.secret)||
        typeof c.account!=="string"||!/^\d{1,20}$/.test(c.account)||
        !Number.isSafeInteger(c.generation)||Number(c.generation)<1) throw Error("credential_unavailable");
    return Object.freeze({key:c.key,secret:c.secret,account:c.account,generation:Number(c.generation)});
}

export function containmentAttestation(raw:unknown,now:number) {
    const data=raw as Record<string,unknown>|null;
    if(externalTradingAllowlist.length!==0||!data||data.environment!=="india-testnet"||
        data.issuerRevoked!==true||data.exposedWorkersDisabled!==true||data.liveEgressDenied!==true||
        data.freshReadOnlyKey!==true||typeof data.reference!=="string"||!/^[a-zA-Z0-9._-]{6,80}$/.test(data.reference)||
        typeof data.verifiedAt!=="string") throw Error("owner_containment_unverified");
    const observed=Date.parse(data.verifiedAt);
    if(!Number.isFinite(observed)||observed>now||now-observed>86_400_000) throw Error("owner_containment_unverified");
    return observed+86_400_000;
}

async function protectedJSON(path:string) {
    if(process.platform==="win32"||typeof process.getuid!=="function") throw Error("local_protected_input_required");
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
        const stat=await file.stat();
        if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||stat.size>4096) throw Error();
        const data=Buffer.alloc(4097);
        const {bytesRead}=await file.read(data,0,data.length,0);
        if(bytesRead>4096) throw Error();
        try {return JSON.parse(data.subarray(0,bytesRead).toString("utf8"));} finally {data.fill(0);}
    } finally {await file.close();}
}
export async function ownerGate(env:NodeJS.ProcessEnv,now=Date.now(),injected?:unknown) {
    if(env.B13_DELTA_TESTNET_READONLY!=="1") throw Error("owner_containment_unverified");
    try {
        if(env.B13_ATTESTATION_STDIN==="1"&&!env.B13_CONTAINMENT_FILE)
            return containmentAttestation(injected,now);
        if(env.B13_CONTAINMENT_FILE) return containmentAttestation(await protectedJSON(env.B13_CONTAINMENT_FILE),now);
        throw Error();
    }catch{throw Error("owner_containment_unverified");}
}
export async function protectedCredential(path:string) {
    try{return testnetCredential(await protectedJSON(path));}catch{throw Error("credential_unavailable");}
}

export function credentialSlot() {
    let current:TestnetCredential|null=null, latest=0, lease=new AbortController();
    const revoke=()=>{lease.abort();current=null;};
    return {
        replace(value:TestnetCredential) {
            if(value.generation<=latest)throw Error("credential_generation_regressed");
            revoke();current=value;latest=value.generation;lease=new AbortController();
        },
        take(){
            if(!current)throw Error("credential_unavailable");
            return {credential:current,signal:lease.signal};
        },
        revoke
    };
}
