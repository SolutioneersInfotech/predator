import type {BrokerOffering,BrokerOperation} from "../registry.js";

export const venues={
    "bybit-testnet":{provider:"bybit",label:"Bybit V5 TESTNET",origin:"https://api-testnet.bybit.com",schema:"BybitTestnet"},
    "binance-spot-testnet":{provider:"binance",label:"Binance Spot Test Network",origin:"https://testnet.binance.vision",schema:"BinanceSpotTestnet"},
    "binance-usdm-demo":{provider:"binance",label:"Binance USD-M Futures Demo",origin:"https://demo-fapi.binance.com",schema:"BinanceUsdmDemo"}
} as const;
export type Venue=keyof typeof venues;
export const cryptoProfiles:BrokerOffering[]=(Object.keys(venues) as Venue[]).map(environment=>{
    const {provider,label}=venues[environment],spot=environment==="binance-spot-testnet";
    const documented:BrokerOperation[]=["search","quotes","history","balances","orders","fills","portfolioStream"];
    if(!spot)documented.push("positions");
    return {provider,label,environment,mode:"SANDBOX",synthetic:false,execution:false,markets:["crypto"],
        instruments:[],access:"testnet",authentication:"sandbox-token",documented,enabled:[],
        restriction:"Read-only "+(spot?"spot":"linear perpetual")+" observations. Recent symbol history only. No execution or margin qualification."};
});
