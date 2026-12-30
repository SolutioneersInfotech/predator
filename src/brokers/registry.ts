import type { MarketDataProvider } from "../marketData/public/provider.js";

export type Scope = Readonly<{tenantId:string;memberId:string;accountId:string}>;
export type Capability = Readonly<{
    provider:string; label:string; environment:"india-testnet"; privateRead:true; publicDiscovery:true;
    privateStream:true; execution:false; leverageChanges:false;
}>;
export type Balance = {asset:string;balance:string|null;available:string|null;blockedMargin:string|null};
export type Position = {productId:string;size:string;entryPrice:string|null;margin:string|null;liquidationPrice:string|null};
export type Order = {id:string;productId:string;side:"buy"|"sell"|null;size:string|null;remaining:string|null;
    state:"open"|"pending"|"filled"|"canceled"|"rejected"|"unknown";limit:string|null};
export type Fill = {id:string;orderId:string|null;productId:string;side:"buy"|"sell"|null;size:string;price:string;fee:string|null};
export type Terms = {productId:string;symbol:string;kind:string;payoff:string|null;tick:string|null;contractValue:string|null;
    contractUnit:string|null;lot:string|null;settlementCurrency:string|null;initialMargin:string|null;
    maintenanceMargin:string|null;fundingMethod:string|null;fundingInterval:string|null;defaultLeverage:string|null;
    observedLeverage:string|null; evidence:string;executionEligible:false};
export type Snapshot = {asOf:number;state:"ready"|"unknown";balances:Balance[];positions:Position[];orders:Order[];fills:Fill[];
    terms:Terms[];preferences:{marginMode:string|null;autoTopup:boolean|null};unknownOrderIds:string[];
    boundedHistory:boolean;qualification:"read-only-evidence"};
export type PrivateObservation = {channel:"orders"|"positions"|"user_trades"|"margins"; symbol:string|null;sequence:string|null;
    kind:"snapshot"|"update"|"gap"|"connected";order?:Order;positions?:Position[];fill?:Fill;balance?:Balance};
export interface ReadBroker {
    readonly capability:Capability;
    readonly publicMarketData:MarketDataProvider;
    snapshot(signal?:AbortSignal):Promise<Snapshot>;
    stream(onEvent:(event:PrivateObservation)=>void):()=>void;
    close():void;
}
export type BrokerFactory = Readonly<{capability:Capability;open(scope:Scope):Promise<ReadBroker>}>;
export function brokerRegistry(entries:readonly BrokerFactory[],additionalProfiles:readonly BrokerProfile[]=[]) {
    const byId=new Map<string,BrokerFactory>();
    for(const entry of entries) {
        const {capability:c}=entry;
        if(c.environment!=="india-testnet"||c.execution!==false||c.leverageChanges!==false||byId.has(c.provider))
            throw Error("broker_profile_denied");
        byId.set(c.provider,entry);
    }
    const discovery=capabilityRegistry([
        ...entries.map(entry=>({provider:entry.capability.provider,label:entry.capability.label,
            environment:entry.capability.environment,mode:"SANDBOX" as const,synthetic:false,
            execution:false,markets:[],instruments:[]})),...additionalProfiles]);
    return Object.freeze({
        profiles:discovery.profiles,profile:discovery.profile,
        capabilities:()=>[...byId.values()].map(entry=>entry.capability),
        resolve(provider:string,environment:string) {
            const entry=byId.get(provider);
            if(!entry||environment!==entry.capability.environment) throw Error("broker_profile_denied");
            return entry;
        }
    });
}

// Execution capabilities are separate from the existing credential-backed read factories.
export type BrokerProfile=Readonly<{
    provider:string;label:string;environment:string;mode:"BACKTEST"|"PAPER"|"SANDBOX"|"LIVE"|"READ_ONLY";
    synthetic:boolean;execution:boolean;markets:readonly string[];instruments:readonly string[];
}>;
export function capabilityRegistry(entries:readonly BrokerProfile[]) {
    const profiles=new Map<string,BrokerProfile>();
    for(const input of entries){
        const profile=Object.freeze({...input,markets:Object.freeze([...input.markets]),instruments:Object.freeze([...input.instruments])});
        const key=JSON.stringify([profile.provider,profile.environment]);
        if(profiles.has(key)||profile.execution&&(!profile.synthetic||profile.mode!=="PAPER"||profile.environment!=="PAPER"))
            throw Error("broker_profile_denied");
        profiles.set(key,profile);
    }
    return Object.freeze({
        profiles:()=>[...profiles.values()],
        profile(provider:string,environment:string){
            const value=profiles.get(JSON.stringify([provider,environment]));
            if(!value)throw Error("broker_profile_denied");
            return value;
        }
    });
}

// Advertised venue features never constitute an account grant or execution admission.
export type BrokerAccess="synthetic-paper"|"market-paper"|"sandbox"|"uat"|"testnet"|"production-read"|"production-execution";
export type BrokerOperation="search"|"calendar"|"quotes"|"history"|"balances"|"holdings"|"positions"|"orders"|"fills"|
    "marketStream"|"portfolioStream"|"place"|"modify"|"cancel";
export type BrokerOffering=BrokerProfile & Readonly<{
    access:BrokerAccess;authentication:"oauth-code"|"sandbox-token"|"request-token"|"access-token";documented:readonly BrokerOperation[];
    enabled:readonly BrokerOperation[];restriction:string;
}>;
