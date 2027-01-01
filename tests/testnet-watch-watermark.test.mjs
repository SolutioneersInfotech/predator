import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {AsyncLocalStorage} from "node:async_hooks";
import {createControlReadDispatcher,encodeControlRead,decodeControlRead,readProtocol} from "../src/runtime/testnetControlReadV2.ts";
import {canonicalPaperAnchor} from "../src/runtime/watchWatermarkAnchor.ts";
const origin="https://workspace.invalid",token="A".repeat(43),csrf="B".repeat(43),
  scope={tenantId:randomUUID(),memberId:randomUUID()},wallet=randomUUID(),other=randomUUID(),digest="a".repeat(64);
const grants=["stream.read","account.read","bot.manage","audit.read"];
const raw=value=>Buffer.from(JSON.stringify(value));

function fixture(){
  const tx=new AsyncLocalStorage();
  let clock=1_800_000_000_000,active=0,anchor=wallet,grant=true,readCount=0,
    fenceGranted=true,readWork=async()=>{},beforeFence=async()=>{},afterFence=async()=>{},duringAuthorize=async()=>{},result=digest;
  const calls=[];
  const initial={tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(clock+60_000).toISOString(),csrfToken:csrf,permissions:[...grants]};
  let principal=structuredClone(initial);
  const now=()=>clock;
  const auth={
    readPassive:async incoming=>{assert.notEqual(tx.getStore(),true,"no nested passive read in shared identity transaction");readCount++;return incoming===token?structuredClone(principal):null;},
    withSession:async(incoming,expected,work,account)=>{
      assert.equal(incoming,token);assert.equal(account,wallet);
      await beforeFence();
      if(!principal||principal.sessionRevision!==expected.sessionRevision||principal.tenantId!==expected.tenantId||
        principal.userId!==expected.userId||expected.permissions.some(p=>!principal.permissions.includes(p))||!fenceGranted)throw Error("unauthorized");
      active++;
      try{return await tx.run(true,work);}finally{active--;await afterFence();}
    }
  };
  const store={watermark:async scoped=>{assert.equal(tx.getStore(),true);assert.deepEqual(scoped,scope);calls.push(scoped);await readWork();return result;},
    botCount:()=>assert.fail("unexpected"),proof:()=>assert.fail("unexpected")};
  const watch={
    canonicalPaperAnchor:async identity=>{assert.notEqual(tx.getStore(),true,"no nested directory call");assert.deepEqual(identity,{tenantId:scope.tenantId,userId:scope.memberId});return anchor;},
    authorize:async(incoming,expected)=>{assert.notEqual(tx.getStore(),true,"no nested account-grant read");assert.equal(incoming,token);
      assert.deepEqual(expected,{tenantId:scope.tenantId,mode:"PAPER",accountId:wallet});await duringAuthorize();return grant;}
  };
  const normal=createControlReadDispatcher({},store,auth,origin,now,watch);
  const absent=createControlReadDispatcher({},store,auth,origin,now);
  const make=(extra={})=>({protocol:readProtocol,requestId:randomUUID(),sentAt:now(),token,sessionRevision:"1",origin:null,csrf:null,fetchSite:null,
    operation:"watch-watermark",paperAccountId:wallet,...extra});
  const call=async(extra={},dispatch=normal)=>{const req=make(extra),response=await dispatch(encodeControlRead(req));return JSON.parse(response);};
  return {initial,normal,absent,make,call,now,calls,readCount:()=>readCount,active:()=>active,
    principal:v=>principal=v,anchor:v=>anchor=v,grant:v=>grant=v,fenceGranted:v=>fenceGranted=v,
    readWork:v=>readWork=v,beforeFence:v=>beforeFence=v,afterFence:v=>afterFence=v,duringAuthorize:v=>duringAuthorize=v,
    result:v=>result=v,advance:ms=>clock+=ms};
}

test("watch digest only for exact canonical PAPER anchor; token-derived scope, fenced grant and no nested authority calls",async()=>{
  const f=fixture(),req=f.make({origin,csrf,fetchSite:"same-origin"});
  assert.deepEqual(decodeControlRead(await f.normal(encodeControlRead(req)),req,f.now),{ok:true,value:digest});
  assert.equal(f.readCount(),2);assert.deepEqual(f.calls,[scope]);assert.equal(f.active(),0);
  assert.equal((await f.call({},f.absent)).code,"unavailable");
  assert.equal((await f.call({paperAccountId:other})).code,"forbidden");
  f.anchor(null);assert.equal((await f.call()).code,"forbidden");
  f.anchor(wallet);f.grant(false);assert.equal((await f.call()).code,"forbidden");
  f.grant(true);f.fenceGranted(false);assert.equal((await f.call()).code,"forbidden");
  assert.deepEqual(f.calls,[scope]);
});

test("watch request/reply exact allowlist denies claims, missing permissions, malformed digest and replay",async()=>{
  const f=fixture(),r=f.make();
  for(const value of [{...r,paperAccountId:undefined},{...r,paperAccountId:"fixture"},{...r,tenantId:scope.tenantId},
    {...r,memberId:scope.memberId},{...r,scope},{...r,mode:"PAPER"},{...r,permissions:grants},{...r,accountId:wallet}]){
    assert.throws(()=>encodeControlRead(value));
    assert.equal(JSON.parse(await f.normal(raw(value))).code,"invalid_request");
  }
  assert.equal(f.readCount(),0);
  for(const p of grants){f.principal({...f.initial,permissions:grants.filter(x=>x!==p)});assert.equal((await f.call()).code,"forbidden");}
  f.principal(f.initial);
  for(const invalid of [{token:"Z".repeat(43)},{sessionRevision:"2"},{origin:"https://foreign.invalid"},{fetchSite:"cross-site"},{csrf:"Z".repeat(43)}])
    assert.equal((await f.call(invalid)).code,"forbidden");
  assert.deepEqual(f.calls,[]);
  for(const value of [null,"A".repeat(64),digest+"f",{rawCredential:"fixture-private"}]){
    f.result(value);const reply=await f.call();assert.equal(reply.code,"unavailable");assert.equal(JSON.stringify(reply).includes("fixture-private"),false);
  }
  const reply={protocol:readProtocol,requestId:r.requestId,ok:true,operation:"watch-watermark",value:digest};
  for(const bad of [{...reply,requestId:randomUUID()},{...reply,operation:"watermark"},{...reply,value:digest.toUpperCase()},{...reply,scope}])
    assert.throws(()=>decodeControlRead(raw(bad),r,f.now));
  f.advance(15001);assert.throws(()=>decodeControlRead(raw(reply),r,f.now),/expired/);
});

test("watch rechecks current membership, revision, rights, account grant and canonical mapping after the read; errors hidden",async()=>{
  for(const change of [
    f=>f.principal(null),
    f=>f.principal({...f.initial,sessionRevision:"2"}),
    f=>f.principal({...f.initial,userId:randomUUID()}),
    f=>f.principal({...f.initial,tenantId:randomUUID()}),
    f=>f.principal({...f.initial,permissions:grants.filter(x=>x!=="stream.read")}),
    f=>f.anchor(other),
    f=>f.grant(false)
  ]){
    const f=fixture();f.readWork(async()=>change(f));const reply=await f.call();
    assert.equal(reply.code,"forbidden");assert.deepEqual(f.calls,[scope]);assert.equal(reply.value,undefined);
  }
  const f=fixture();f.readWork(async()=>{throw Error("fixture-private");});const reply=await f.call();
  assert.equal(reply.code,"unavailable");assert.equal(JSON.stringify(reply).includes("fixture-private"),false);
  const late=fixture();late.readWork(async()=>late.advance(15001));assert.equal((await late.call()).code,"expired");
  const post=fixture();let count=0;post.duringAuthorize(async()=>{if(++count===2)post.advance(15001);});assert.equal((await post.call()).code,"expired");
});

test("four admitted watches are bounded and the fifth is busy",async()=>{
  const f=fixture();let release;const gate=new Promise(r=>release=r);
  f.beforeFence(()=>gate);
  const calls=Array.from({length:4},()=>f.call());
  assert.equal((await f.call()).code,"busy");release();
  const replies=await Promise.all(calls);
  assert.equal(replies.length,4);assert.ok(replies.every(r=>r.ok&&r.value===digest));
  assert.equal(f.active(),0);assert.equal(f.calls.length,4);
});

test("canonical binding resolver recognizes legacy/ready/guest mappings, not unrelated or revoked/ambiguous bindings",()=>{
  const identity={tenantId:scope.tenantId,userId:scope.memberId},binding={issuer:"https://issuer.invalid",subject:"fixture",...scope,
    accounts:{PAPER:wallet,BACKTEST:randomUUID()},permissions:["bot.manage","audit.read"]};
  const ready={...binding,state:"ready"};
  assert.equal(canonicalPaperAnchor(identity,[binding],[]),wallet);
  assert.equal(canonicalPaperAnchor(identity,[binding],[ready]),wallet);
  assert.equal(canonicalPaperAnchor(identity,[],[],[ready]),wallet);
  assert.equal(canonicalPaperAnchor(identity,[],[ready]),wallet);
  assert.equal(canonicalPaperAnchor(identity,[binding],[{...ready,state:"revoked"}]),null);
  assert.equal(canonicalPaperAnchor(identity,[],[{...ready,state:"pending"}]),null);
  assert.equal(canonicalPaperAnchor(identity,[],[{...ready,memberId:randomUUID()}]),null);
  assert.equal(canonicalPaperAnchor(identity,[],[]),null);
  assert.throws(()=>canonicalPaperAnchor(identity,[binding,{...binding,accounts:{...binding.accounts,PAPER:other}}],[]),/Conflicting/);
  assert.throws(()=>canonicalPaperAnchor(identity,[binding],[{...ready,accounts:{...binding.accounts,PAPER:other}}]),/Conflicting/);
  assert.throws(()=>canonicalPaperAnchor(identity,[binding],[],[ready]),/Conflicting/);
});
