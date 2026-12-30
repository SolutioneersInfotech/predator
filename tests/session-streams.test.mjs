import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import WebSocket from "ws";
import {createStreamFoundation} from "../src/session/streams.ts";

const decision=JSON.parse(readFileSync(new URL("../contracts/v1/D03-fixtures-v1.json",import.meta.url))).find(f=>f.case==="risk_denial").instance;
const now=()=>new Date().toISOString();
test("socket tickets, scoped snapshot, duplicate suppression, cursor resume and scoped cleanup",{timeout:15000},async t=>{
    const scope={tenantId:randomUUID(),accountId:randomUUID(),mode:"PAPER"};
    const user={tenantId:scope.tenantId,userId:randomUUID(),sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:"fixture",permissions:["stream.read","account.read"]};
    const subscription={scope,topic:"risk.decision"};
    const token=randomUUID();
    const rows=[];
    let granted=true, retained=true;
    const source={snapshot:async()=>({scope,items:[],asOf:now(),highWater:"0"}),
        after:async(_,sequence)=>retained ? rows.filter(row=>BigInt(row.sequence)>BigInt(sequence)) : null};
    const origin="http://localhost";
    const streams=createStreamFoundation({origin,source,readSession:async value=>value===token?user:null,
        authorize:async(_,s)=>granted && s.mode===scope.mode && s.accountId===scope.accountId});
    const server=createServer(); streams.attach(server);server.listen(0,"127.0.0.1");await once(server,"listening");
    t.after(async()=>{streams.close();await new Promise(resolve=>server.close(resolve));});
    await assert.rejects(streams.issueTicket("invalid"),{status:401});
    await assert.rejects(streams.createSnapshot(token,{subscription:{...subscription,scope:{...scope,mode:"BACKTEST"}}}),{status:403});
    const snap=await streams.createSnapshot(token,{subscription});
    await assert.rejects(streams.getSnapshotPage("other",snap.snapshotId),{status:410});
    assert.deepEqual((await streams.getSnapshotPage(token,snap.snapshotId)).items,[]);
    const url="ws://127.0.0.1:"+server.address().port+"/ws/v1";
    async function connect(ticket,cookie=token) {
        const ws=new WebSocket(url,"tradeastra.v1",{origin,headers:{Cookie:"__Host-ta_session="+cookie}});
        await once(ws,"open");
        ws.send(JSON.stringify({type:"authenticate",ticket:ticket.ticket}));
        return ws;
    }
    const read=async ws=>JSON.parse(String((await once(ws,"message"))[0]));
    const issue=()=>streams.issueTicket(token);
    const sub=(ws,afterCursor)=>ws.send(JSON.stringify({type:"subscribe",requestId:randomUUID(),subscription,afterCursor}));
    const disabled=createStreamFoundation({origin,readSession:async()=>user,authorize:async()=>true});
    await assert.rejects(disabled.issueTicket(token),{status:403});
    for (const [site,headers] of [[origin,{}],["https://other.invalid",{Cookie:"__Host-ta_session="+token}]]) {
        const unauthorized=new WebSocket(url,"tradeastra.v1",{origin:site,headers});
        await once(unauthorized,"error");
    }
    const mismatch=await connect(await issue(),randomUUID());
    await once(mismatch,"close");
    const ticket=await issue(), ws=await connect(ticket);
    assert.equal((await read(ws)).type,"authenticated");
    const replay=await connect(ticket);await once(replay,"close");
    sub(ws,snap.cursor);const subscribed=await read(ws);assert.equal(subscribed.type,"subscribed");
    const fact=seq=>({eventId:randomUUID(),scope,correlationId:randomUUID(),sequence:seq,occurredAt:now(),recordedAt:now(),payload:decision});
    const first=fact("1");rows.push(first,first,fact("2"));
    const data=[];const drained=new Promise(resolve=>{ws.on("message",m=>{
        const frame=JSON.parse(String(m));if(frame.type==="event"){data.push(frame);if(data.length===2)resolve();}
    });});await drained;
    assert.deepEqual(data.map(v=>v.sequence),["1","2"]);assert.equal(data[1].previousCursor,data[0].cursor);
    ws.close();await once(ws,"close");
    const resumed=await connect(await issue());await read(resumed);
    sub(resumed,data[1].cursor);const live=await read(resumed);assert.equal(live.type,"subscribed");
    rows.push(fact("3"));assert.equal((await read(resumed)).sequence,"3");
    resumed.send(JSON.stringify({type:"unsubscribe",subscriptionId:live.subscriptionId}));
    assert.equal((await read(resumed)).type,"unsubscribed");
    sub(resumed,data[1].cursor);assert.equal((await read(resumed)).type,"subscribed");
    retained=false;
    assert.equal((await read(resumed)).type,"resync_required");
    retained=true;
    const replacement=await streams.createSnapshot(token,{subscription});
    sub(resumed,replacement.cursor);assert.equal((await read(resumed)).type,"subscribed");
    granted=false;await once(resumed,"close");
    await assert.rejects(streams.getSnapshotPage(token,snap.snapshotId),{status:403});
});
