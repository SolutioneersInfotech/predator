// Staged only: existing Ask Astra projection through a fixed read.2 client.
// No API wiring, raw read capability export, local fallback, provider or LLM.
import {randomUUID,timingSafeEqual} from "node:crypto";
import {performance as monotonic} from "node:perf_hooks";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import type {Session,createSessionAuthority} from "../session/authority.js";
import type {TestnetScope} from "../testnet/service.js";
import {testnetAnswer} from "./astra.js";
import {localIntent,type Question,type Topic} from "./astra-intent.js";
import {readProtocol,readMaxAge,type ReadRequest} from "./testnetControlReadV2.js";
import type {createPrivateReadClient} from "./testnetControlUds.js";

type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type ReadClient=ReturnType<typeof createPrivateReadClient>;
type Context={token:string;session:Session;origin:string|null;csrf:string|null;fetchSite:ReadRequest["fetchSite"]};
type Projection=Awaited<ReturnType<typeof testnetAnswer>>;
type Timing={now:()=>number;monotonic:()=>number};
const permissions=["account.read","bot.manage","audit.read"];
const accountTopics=new Set<Topic>(["portfolio","bots","running","attention","orders","archive","reconcile","margin","exposure","activity"]);
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const unavailable=():Projection=>({summary:"I can't verify a current broker snapshot. Check the connection in Integrations and ask again after verification.",destination:"integrations",rows:[],observedAt:null});
const authError=()=>Error("unauthorized");
const deadlineError=()=>Error("astra_read_deadline");
const transportError=()=>Error("astra_read_unavailable");
const same=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));

export function createStagedAstraTestnetPort(read:ReadClient,auth:Authority,expectedOrigin:string,
  timing:Timing={now:Date.now,monotonic:()=>monotonic.now()}){
  // Trusted configured origin, never derived from a caller request header.
  const origin=new URL(expectedOrigin);
  if(origin.protocol!=="https:"||origin.origin!==expectedOrigin)throw Error("invalid configured origin");
  return async(input:Context,question:Question,topic:Topic):Promise<Projection>=>{
    // Immutable request/session copy. No user-supplied scope crosses the
    // port, only the original token and current expected session revision.
    let context:Context,q:Question;
    try{context=structuredClone(input);q=structuredClone(question);}catch{throw authError();}
    const {session,token,csrf,fetchSite}=context;
    if(!validateContract("Session",session)||!tokenPattern.test(token)||typeof csrf!=="string"||
      !tokenPattern.test(csrf)||!tokenPattern.test(session.csrfToken)||!same(csrf,session.csrfToken)||
      context.origin!==expectedOrigin||![null,"same-origin","same-site","none"].includes(fetchSite)||
      !permissions.every(p=>session.permissions.includes(p)))throw authError();
    if(!futuresValid("AstraQuestion",q)||q.mode!=="testnet"||q.accountId||q.provider||
      !q.question.trim()||/[\p{Cc}\p{Cf}]/u.test(q.question))return unavailable();
    q.question=q.question.trim();
    const routed=localIntent(q),symbols=[...new Set(q.question.toUpperCase().match(/\b[A-Z0-9]{2,26}(?:USDT|USD|INR)\b/g)??(q.symbol?[q.symbol.toUpperCase()]:[]))];
    // Only locally routed account topics, never instructions or model-selected
    // operations. Other Ask Astra paths remain with their existing owners.
    if(!accountTopics.has(topic)||routed!==topic||symbols.length>1)return unavailable();
    const started=timing.now(),startMono=timing.monotonic(),expiry=Date.parse(session.expiresAt);
    if(!Number.isSafeInteger(started)||!Number.isFinite(startMono)||!Number.isFinite(expiry)||expiry<=started)throw authError();
    let expired=false,requests=0;
    const check=()=>{
      const wall=timing.now(),mono=timing.monotonic();
      if(expired||!Number.isSafeInteger(wall)||!Number.isFinite(mono)||wall<started||mono<startMono||
        wall-started>=readMaxAge||mono-startMono>=readMaxAge||wall>=expiry){expired=true;throw deadlineError();}
    };
    const scope={tenantId:session.tenantId,memberId:session.userId};
    const scopeCheck=(s:TestnetScope)=>{if(s.tenantId!==scope.tenantId||s.memberId!==scope.memberId)throw authError();};
    const currentMatches=(current:Session|null)=>!!current&&validateContract("Session",current)&&
      current.tenantId===session.tenantId&&current.userId===session.userId&&current.sessionRevision===session.sessionRevision&&
      current.csrfToken===session.csrfToken&&session.permissions.every(p=>current.permissions.includes(p))&&
      Date.parse(current.expiresAt)>timing.now();
    const authority=async()=>{
      check();
      let ok=false;
      try{ok=currentMatches(await auth.readPassive(token));}catch{throw authError();}
      check();if(!ok)throw authError();
      // Empty synchronous work under the current identity fence. Never
      // invoke IPC (or another identity lookup) while this transaction lives.
      try{await auth.withSession(token,session,async()=>{check();});}catch(e){if(expired)throw deadlineError();throw authError();}
      check();
    };
    const base={protocol:readProtocol,sentAt:started,token,sessionRevision:session.sessionRevision,
      origin:context.origin,csrf,fetchSite};
    const call=async<T>(s:TestnetScope,invoke:()=>Promise<{ok:true;value:T}|{ok:false;code:string}>):Promise<T>=>{
      scopeCheck(s);check();
      if(++requests>8)throw transportError();
      // The typed private client validates the exact operation response and
      // uses sentAt + the protocol maximum age for its socket timeout.
      const response=await invoke();
      check();
      if("code" in response){if(response.code==="forbidden")throw authError();throw transportError();}
      return response.value;
    };
    let count:number|undefined;
    const bounded=<T extends {id:string;revision:string}>(items:T[])=>{
      if(count===undefined||items.length!==count||items.length>32||new Set(items.map(i=>i.id)).size!==items.length)throw transportError();
    };
    const reads:Parameters<typeof testnetAnswer>[0]={
      store:{
        watermark:s=>call(s,()=>read<"watermark">({...base,requestId:randomUUID(),operation:"watermark"})),
        proof:s=>call(s,()=>read<"account-proof">({...base,requestId:randomUUID(),operation:"account-proof"})),
        botCount:async s=>count=await call(s,()=>read<"bot-count">({...base,requestId:randomUUID(),operation:"bot-count"}))
      },
      service:{
        getStatus:s=>call(s,()=>read<"broker">({...base,requestId:randomUUID(),operation:"broker",positionPnlEvidence:false})),
        board:async s=>{const board=await call(s,()=>read<"board">({...base,requestId:randomUUID(),operation:"board"}));bounded(board.items);return board;},
        performance:async s=>{const pnl=await call(s,()=>read<"performance">({...base,requestId:randomUUID(),operation:"performance",accountPnlEvidence:false}));bounded(pnl.bots);return pnl;},
        retirement:{list:async(s,filter)=>{
          if(filter!=="active")throw transportError();
          const life=await call(s,()=>read<"lifecycle">({...base,requestId:randomUUID(),operation:"lifecycle",filter:"active"}));
          bounded(life.items);return life;
        }}
      }
    };
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      // Sticky deadline also bounds a caller waiting on an unresponsive
      // injected read or authority. An already-admitted read can finish;
      // the check after that await prevents another operation/disclosure.
      const limit=new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>{expired=true;reject(deadlineError());},Math.max(0,Math.min(readMaxAge,expiry-started)));
      });
      const work=async()=>{
        await authority();
        let result:Projection;
        try{result=await testnetAnswer(reads,scope,q,topic,timing.now);}catch(e){
          if(e instanceof Error&&e.message==="unauthorized")throw authError();
          check();result=unavailable();
        }
        await authority();
        check();
        if(result.observedAt&&(timing.now()<Date.parse(result.observedAt)||timing.now()-Date.parse(result.observedAt)>=readMaxAge))return unavailable();
        if(!futuresValid("AstraAnswer",{topic,routing:"local",mode:"testnet",source:"testnet",...result}))return unavailable();
        return result;
      };
      return await Promise.race([work(),limit]);
    }catch(e){
      if(e instanceof Error&&e.message==="unauthorized"&&!expired)throw authError();
      return unavailable();
    }finally{if(timer!==undefined)clearTimeout(timer);}
  };
}
