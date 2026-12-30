import {brokerRegistry,type BrokerProfile,type Scope} from "./registry.js";
import {catalogue} from "../derivatives/futuresProfiles.js";
import {btc} from "../derivatives/marketPaper/fixture.js";

export const defaultPaperBroker="synthetic-primary";
const instruments=[{id:btc.revision,market:"crypto"},...catalogue.filter(p=>p.revision.endsWith(".1")).map(p=>({id:p.revision,market:p.market}))];
function profile(provider:string,label:string,markets:string[]):BrokerProfile {
    return {provider,label,environment:"PAPER",mode:"PAPER",synthetic:true,execution:true,markets,
        instruments:instruments.filter(i=>markets.includes(i.market)).map(i=>i.id)};
}
export const paperProfiles=[
    profile(defaultPaperBroker,"Synthetic PAPER broker",["crypto","metals","oil","equity-index","equity"]),
    profile("synthetic-secondary","Independent mock PAPER broker",["crypto","metals"])
] as const;
export const paperRegistry=brokerRegistry([],paperProfiles);
export type PaperSelection={provider:string;environment:"PAPER";accountId:string};
export function paperAccounts(scope:Scope){
    return paperRegistry.profiles().map(p=>({...p,accounts:[{id:scope.accountId,label:"Authorized virtual PAPER anchor",virtual:true}]}));
}
export function paperSelection(scope:Scope,requested?:PaperSelection):PaperSelection {
    const value=requested??{provider:defaultPaperBroker,environment:"PAPER",accountId:scope.accountId};
    const profile=paperRegistry.profile(value.provider,value.environment);
    if(!profile.synthetic||!profile.execution||profile.mode!=="PAPER"||value.accountId!==scope.accountId)
        throw Error("broker_account_denied");
    return {...value};
}
export function qualifiedPaperSelection(scope:Scope,instrument:string,requested?:PaperSelection){
    const selection=paperSelection(scope,requested);
    if(!paperRegistry.profile(selection.provider,selection.environment).instruments.includes(instrument))
        throw Error("broker_instrument_denied");
    return selection;
}
