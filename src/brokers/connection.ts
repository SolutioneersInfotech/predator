import type {BrokerFactory,PrivateObservation,Scope,Snapshot} from "./registry.js";
import type {ReadBroker} from "./registry.js";

export type ConnectionStatus = {state:"disconnected"|"ready"|"stale"|"unknown";source:"fixture"|"testnet";
    projection:Snapshot|null;lastObservation:number|null;streamState:"idle"|"connecting"|"connected"|"gap"};

export function connection(factory:BrokerFactory,scope:Scope,source:ConnectionStatus["source"],now=Date.now) {
    let adapter:ReadBroker|null=null, unsubscribe:(()=>void)|null=null, snapshot:Snapshot|null=null;
    let streamState:ConnectionStatus["streamState"]="idle";
    let streamVersion=0, generation=0, active=false, observed:number|null=null, dirty=false, opened:number|null=null;
    const status=():ConnectionStatus=>({
        state:!adapter?"disconnected":!snapshot||dirty||snapshot.state==="unknown"?"unknown":
            now()-snapshot.asOf>30000?"stale":"ready",
        source,projection:snapshot,lastObservation:observed,streamState
    });
    function invalidate(event:PrivateObservation) {
        if(event.kind==="connected"){streamState="connected";return;}
        dirty=true;streamVersion++;
        if(event.kind==="gap"){opened=now();streamState="gap";}
        else observed=now();
    }
    async function refresh(signal?:AbortSignal) {
        const current=adapter;
        if(!current)throw Error("broker_disconnected");
        const version=streamVersion, before=generation;
        let next:Snapshot;
        try{next=await current.snapshot(signal);}catch{
            if(before===generation)dirty=true;
            throw Error("broker_snapshot_unavailable");
        }
        if(before!==generation)throw Error("broker_session_changed");
        snapshot=next;
        dirty=version!==streamVersion||Boolean(opened!==null&&next.asOf<opened);
        return status();
    }
    function close(){
        generation++;active=false;
        unsubscribe?.();unsubscribe=null;
        adapter?.close();adapter=null;snapshot=null;observed=null;dirty=false;opened=null;streamState="idle";
    }
    return {
        status,close,refresh,
        async connect(signal?:AbortSignal){
            if(active)throw Error("broker_connection_busy");
            if(adapter)return status();
            active=true;
            const own=++generation;
            try{
                const next=await factory.open(scope);
                if(own!==generation){next.close();throw Error("broker_session_changed");}
                adapter=next;
                await refresh(signal);
                streamState="connecting";unsubscribe=adapter.stream(invalidate);
                return status();
            }catch(error){if(own===generation)close();throw error;}
            finally{if(own===generation)active=false;}
        }
    };
}
