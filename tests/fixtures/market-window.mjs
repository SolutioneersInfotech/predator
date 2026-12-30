const step=60000,start=1800000000000;
const product={provider:"delta-india",environment:"india-testnet",instrumentKey:"a".repeat(64),revision:"b".repeat(64),
 symbol:"BTCUSD",kind:"perpetual",market:"crypto",calendar:"utc-24x7",priceDomain:"positive",historyEligible:true,
 quoteCurrency:"USD",settlementCurrency:"USD",tick:"0.5",lotStep:"1",multiplier:"0.001"};
const terms={instrumentKey:product.instrumentKey,revision:product.revision,strategy:"TA-002.futures@1",resolution:"1m",
 environment:product.environment,linear:true,strategyUse:true,publication:true,permanentRetention:true,reference:"fixture",
 minPrice:"1",maxPrice:"100000",maxLots:5,equityUSD:"100000",feeCeilingPerLot:"1"};
const job={id:"b1100000-0000-4000-8000-000000000001",terms,until:start+20*step,checkpoint:{}};
const now=n=>start+n*step+2500;
function bars(n){
 return Array.from({length:192},(_,i)=>{
  const k=i+n,opensAt=start+(k-192)*step,price=1000+Math.min(k,192)+(k>=192?5:0);
  return {product,resolution:"1m",basis:"traded",finality:"closed_at_retrieval",opensAt,closesAt:opensAt+step,
   availableAt:now(n),receivedAt:now(n),open:String(price),low:String(price-1),high:String(price+1),close:String(price)};
 });
}
export {bars,job,now,step};
