import type {BrokerOffering,BrokerOperation} from "../registry.js";
import type {Venue} from "./master.js";
const common:BrokerOperation[]=["balances","positions","holdings","orders","fills","history"];
function profile(provider:string,label:string,environment:Venue):BrokerOffering{
    const sandbox=environment==="dhan-sandbox";
    return {provider,label,environment,mode:sandbox?"SANDBOX":"READ_ONLY",synthetic:false,execution:false,
        markets:["NSE","BSE","MCX"],instruments:[],access:sandbox?"sandbox":"production-read",
        authentication:sandbox?"sandbox-token":provider==="kite"?"request-token":provider==="fyers"?"oauth-code":"access-token",
        documented:sandbox?[...common,"place","modify","cancel"]:[...common,"search","quotes","marketStream","portfolioStream"],
        enabled:[],restriction:sandbox?"Fund-limit identity only. No profile, live quotes, streams or execution. Local approved catalogue and calendar.":
        "Read only. Approved daily catalogue and session windows required. Stream invalidations require REST verification."};
}
export const additional=[profile("kite","Zerodha Kite Connect","kite-read"),profile("dhan","DhanHQ","dhan-read"),
    profile("dhan","DhanHQ Sandbox","dhan-sandbox"),profile("angel","Angel One SmartAPI","angel-read"),
    profile("fyers","FYERS","fyers-read")] as const;
export function frames(venue:Venue,id:string,account:string,token:string){
    const [segment,security]=id.split("|");
    if(venue==="kite-read")return id?[{a:"subscribe",v:[Number(security)]}]:[];
    if(venue==="dhan-sandbox")return [];
    return id?[{RequestCode:15,InstrumentCount:1,InstrumentList:[{ExchangeSegment:segment,SecurityId:security}]}]:
        [{LoginReq:{MsgCode:42,ClientId:account,Token:token},UserType:"SELF"}];
}
