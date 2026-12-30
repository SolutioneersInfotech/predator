import {deltaPublic} from "../../marketData/delta/public.js";
import {discoverDeltaTerms,paperAdmission} from "./qualification.js";

async function main(){
    if(process.env.B132B2_PUBLIC_METADATA!=="1"||process.argv[2]!=="inspect")
        throw Error("PAPER metadata inspection disabled");
    const provider=deltaPublic("india-testnet");
    try{
        const product=(await provider.discover()).find(value=>value.symbol==="BTCUSD"&&value.kind==="perpetual");
        if(!product)throw Error("Delta BTCUSD not discovered");
        const terms=discoverDeltaTerms(product,await provider.productTerms(product));
        process.stdout.write(JSON.stringify({terms,...paperAdmission(terms,null,Date.now())})+"\n");
    }finally{provider.close();}
}
main().catch(()=>{console.error("Market PAPER metadata unavailable");process.exitCode=1;});
