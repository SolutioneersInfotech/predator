import {pathToFileURL} from "node:url";
import {credentialSlot,ownerGate,protectedCredential,testnetCredential} from "./credentials.js";
import {openDeltaReadBroker,testnetPublicMarketData,testnetTransport,deltaTestnetProfile} from "./deltaRead.js";
import {connection} from "./connection.js";

async function fromStdin(){
    let total=0;
    const parts:Buffer[]=[];
    try{
        for await(const chunk of process.stdin){
            const bytes=Buffer.from(chunk);
            total+=bytes.length;
            if(total>8192){bytes.fill(0);throw Error("credential_unavailable");}
            parts.push(bytes);
        }
        const data=Buffer.concat(parts);
        try{return JSON.parse(data.toString("utf8"));}finally{data.fill(0);}
    }catch{throw Error("credential_unavailable");}
    finally {for(const part of parts)part.fill(0);}
}

async function main(env:NodeJS.ProcessEnv){
    if(env.B13_DELTA_TESTNET_READONLY!=="1")throw Error("owner_containment_unverified");
    const injected=env.B13_ATTESTATION_STDIN==="1"?await fromStdin() as {attestation?:unknown;credential?:unknown}:null;
    if(injected&&(env.B13_TESTNET_SECRET_FILE||env.B13_CONTAINMENT_FILE))throw Error("credential_unavailable");
    const expiresAt=await ownerGate(env,Date.now(),injected?.attestation);
    const slot=credentialSlot();
    const credential=injected?testnetCredential(injected.credential):env.B13_TESTNET_SECRET_FILE?
        await protectedCredential(env.B13_TESTNET_SECRET_FILE):testnetCredential(await fromStdin());
    slot.replace(credential);
    let phase="connect";
    const entry={capability:deltaTestnetProfile,open:async()=>{
        const current=slot.take();
        return openDeltaReadBroker(current.credential,testnetPublicMarketData(),testnetTransport(expiresAt,current.signal),
            env.B13_DIAGNOSTICS==="1"?diagnostic=>{
                process.stderr.write(JSON.stringify({event:"delta_snapshot_diagnostic",phase,...diagnostic})+"\n");
            }:undefined);
    }};
    const session=connection(entry,{tenantId:"offline",memberId:"owner",accountId:"testnet"},"testnet");
    try{
        const first=await session.connect();
        if(env.B13_WAIT_PRIVATE_STREAM==="1")await new Promise(resolve=>setTimeout(resolve,2500));
        await ownerGate(env,Date.now(),injected?.attestation);
        phase="refresh";
        const status=await session.refresh();
        const s=status.projection!;
        process.stdout.write(JSON.stringify({environment:"india-testnet",state:status.state,
            balances:s.balances.length,positions:s.positions.length,openOrders:s.orders.length,windowFills:s.fills.length,
            checkedProductTerms:s.terms.length,streamState:status.streamState,streamObservation:status.lastObservation!==null,initialSnapshot:first.state,
            execution:false})+"\n");
    }finally{slot.revoke();session.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
    main(process.env).catch(error=>{
        const reason=error instanceof Error&&["owner_containment_unverified","credential_unavailable",
            "broker_snapshot_unavailable","broker_session_changed"].includes(error.message)?error.message:"broker_testnet_unavailable";
        process.stderr.write("Read-only smoke blocked ("+reason+")\n");
        process.exitCode=1;
    });
}
