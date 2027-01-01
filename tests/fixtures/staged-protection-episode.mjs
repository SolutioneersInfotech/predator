// Synthetic receipt construction through actual capture and snapshot seal.
// No external API, broker, credentials or runtime paths.
import {randomUUID} from "node:crypto";
import {captureOpenOrders,captureReconciliation} from "../../src/testnet/orderEvidenceCapture.ts";
import {captureStagedProductPosition} from "../../src/testnet/stagedProtectionEpisode.ts";
import {sealResumeSnapshot} from "../../src/testnet/resume.ts";
const iso=m=>new Date(m).toISOString();

export function scenario({totalLots=2,initialLots=1,lateLots=[1],closePartialLots=1}={}){
 const base=Date.now()-10000,scope={tenantId:randomUUID(),memberId:randomUUID(),venueUserId:"12345678",generation:"1"};
 const bot={...scope,id:randomUUID(),revision:1,state:"running",instrumentId:"84",symbol:"BTCUSD",strategyId:"trend",frame:"5m",
   positionSize:String(totalLots),maxPositionSize:String(totalLots),maxDailyLoss:"100",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
 const product={id:"84",symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",
   notional_type:"vanilla",settling_asset:{symbol:"USD"},quoting_asset:{symbol:"USD"},underlying_asset:{symbol:"BTC"},contract_unit_currency:"BTC"};
 const entryClientId=randomUUID().replaceAll("-",""),entryVenueId="11111",closeClientId=randomUUID().replaceAll("-",""),closeVenueId="22222";
 const fillIds=Array.from({length:lateLots.length+3},()=>randomUUID());
 const makeFill=(id,order,side,size,created,price)=>({id,order_id:order,product_id:"84",product_symbol:"BTCUSD",side,size,
   price,created_at:iso(created),user_id:scope.venueUserId,fill_type:"normal",product,settling_asset_symbol:"USD",
   meta_data:{total_commission_in_settling_asset:"0"}});
 const entry1=makeFill(fillIds[0],entryVenueId,"buy",String(initialLots),base+1000,"100");
 const lateFills=lateLots.map((n,i)=>makeFill(fillIds[i+1],entryVenueId,"buy",String(n),base+4000+i*100,"100"));
 const terminalLots=initialLots+lateLots.reduce((a,b)=>a+b,0);
 const close1=makeFill(fillIds[lateLots.length+1],closeVenueId,"sell",String(closePartialLots),base+6000,"98"),
   close2=makeFill(fillIds[lateLots.length+2],closeVenueId,"sell",String(terminalLots-closePartialLots),base+7000,"98");
 function cut(stage,overrides={}){
   const {step=stage==="partial"?2000:stage==="recovered"?3000:stage==="entry-terminal"?5000:stage==="close-working"?6500:8000,
     mark=stage==="partial"?"98":"101",firstPrice="100",secondPrice="100",firstClosePrice="98",positionLots,productPositionLots,productPositionEntryPrice,foreignPosition=false,...changes}=overrides;
   const asOf=base+step,stamp=iso(asOf),entryTerminal=!["partial","recovered"].includes(stage);
   const first={...entry1,price:firstPrice},late=lateFills.map((f,i)=>i===0?{...f,price:secondPrice}:f);
   const entryFills=stage==="entry-canceled-zero"?[]:stage==="entry-canceled-partial"?[first]:entryTerminal?[first,...late]:[first];
   const filledLots=entryFills.reduce((n,f)=>n+Number(f.size),0);
   const entryRemaining=totalLots-filledLots;
   const order=(id,client,side,size,remaining,state,reduceOnly)=>({id,client_order_id:client,product_id:"84",product_symbol:"BTCUSD",
     side,size,unfilled_size:remaining,state,reduce_only:reduceOnly,order_type:"market_order",user_id:scope.venueUserId});
   const entryOrder=order(entryVenueId,entryClientId,"buy",String(totalLots),String(entryRemaining),entryTerminal?(entryRemaining===0?"filled":"canceled"):"open",false);
   const intent=(raw,fills,admittedAt,flatGenesis)=>{
     const identity={...scope,botId:bot.id,product:bot.instrumentId,clientId:raw.client_order_id};
     const terms={action:raw.reduce_only?"close":"open",product:"84",side:raw.side,size:Number(raw.size),limit:null,
       riskBasis:{currency:"USD",multiplier:"0.001",venueUserId:scope.venueUserId,generation:scope.generation,admittedAt,flatGenesis}};
     const capture=captureReconciliation(identity,{started:asOf-10,ended:asOf-5},raw,fills);
     if(!capture)throw Error("invalid synthetic reconciliation capture");
     return {clientId:raw.client_order_id,venueOrderId:raw.id,state:raw.state==="filled"?"observed_filled":raw.state==="canceled"?"observed_canceled":"observed_working",
       terms,submitting:terms,observed:{venueId:raw.id,rawState:raw.state,remaining:Number(raw.unfilled_size),riskVenueUserId:scope.venueUserId,orderEvidence:capture}};
   };
   const intents=[intent(entryOrder,entryFills,base,true)],rawOrders=entryTerminal?[]:[entryOrder];
   let remaining=filledLots;
   const journalFills=entryFills.map(f=>({venueId:f.id,clientId:entryClientId,facts:f}));
   if(["close-working","close-terminal","close-partial-terminal","close-terminal-zero"].includes(stage)){
     const full=stage==="close-terminal",part=stage==="close-partial-terminal"||stage==="close-terminal-zero",zero=stage==="close-terminal-zero";
     const closeOrder=order(closeVenueId,closeClientId,"sell",String(terminalLots),String(full?0:zero?terminalLots:terminalLots-closePartialLots),full?"filled":part?"canceled":"open",true);
     const firstClose={...close1,price:firstClosePrice};const fs=full?[firstClose,close2]:zero?[]:[firstClose];intents.push(intent(closeOrder,fs,base+5200,false));
     if(!full&&!part)rawOrders.push(closeOrder);
     journalFills.push(...fs.map(f=>({venueId:f.id,clientId:closeClientId,facts:f})));remaining-=fs.reduce((n,f)=>n+Number(f.size),0);
   }
   const journal={intents,fills:journalFills};
   const observedLots=positionLots??remaining;
   const positions=observedLots?[{productId:"84",symbol:"BTCUSD",size:String(observedLots),entryPrice:"100",markPrice:mark,
     margin:null,liquidationPrice:null,unrealizedPnl:null}]:[];
   if(foreignPosition)positions.push({productId:"85",symbol:"ETHUSD",size:"1",entryPrice:"1000",markPrice:"1000",
     margin:null,liquidationPrice:null,unrealizedPnl:null});
   const orders=rawOrders.map(r=>({id:r.id,productId:r.product_id,symbol:"BTCUSD",side:r.side,size:r.size,remaining:r.unfilled_size,
     limitPrice:null,state:r.state,reduceOnly:r.reduce_only}));
   const fills=journalFills.map(({facts:f})=>({id:f.id,productId:f.product_id,symbol:"BTCUSD",side:f.side,size:f.size,price:f.price,createdAt:f.created_at,fee:"0"}));
   const projection={positions,orders,fills};
   const open=captureOpenOrders(scope,{started:asOf-4,ended:asOf},stamp,rawOrders,projection);
   if(!open)throw Error("invalid synthetic open capture");
   const snapshot={provider:"delta-india",environment:"india-testnet",mode:"TESTNET",state:"connected",enrolled:true,
     accountHint:"synthetic",lastVerifiedAt:stamp,lastError:null,balances:[],...projection,
     instruments:[{id:"84",symbol:"BTCUSD",kind:"perpetual_futures",tick:"0.5",lot:"0.001",settlementCurrency:"USD",markPrice:mark,maxLeverage:"10"}],
     pnl:{unrealized:null,realized:null,currency:null},
     sync:{riskVenueUserId:scope.venueUserId,riskProducts:{"84":{currency:"USD",multiplier:"0.001"}},metadataAt:asOf,retryAt:0,failures:0,attemptedAt:asOf,
       resumeProof:sealResumeSnapshot(projection,stamp,scope.venueUserId,true),orderEvidence:open}};
   const productLots=productPositionLots??remaining;
   const productPosition=captureStagedProductPosition(scope,"84",{started:asOf+1,ended:asOf+2},
     {size:String(productLots),entry_price:productPositionEntryPrice??(productLots?"100":null)});
   return structuredClone({scope,authenticatedScope:scope,bot,snapshot,accountStamp:stamp,accountConnected:true,accountError:false,productPosition,
     journal,index:intents.map(i=>({...scope,botId:bot.id,product:"84",clientId:i.clientId,state:i.state})),
     authorized:true,ownerCurrent:true,policyAuthorized:true,gateOpen:true,quotaAdmitted:true,peerExists:false,now:asOf+3,...changes});
 }
 return {cut,scope,bot,entryClientId,entryVenueId,closeClientId,episodeId:randomUUID()};
}
