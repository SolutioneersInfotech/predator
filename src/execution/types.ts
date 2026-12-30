import type {Checkpoint, Decision} from "../strategy/runner.js";
import type {RunScope} from "../strategy/types.js";
import type {AccountScope, SimulationMode} from "../storage/operationalStore.js";

export type Lease = Readonly<{orderId:string; holder:string; epoch:string}>;
export type Terms = Readonly<{mode:SimulationMode; clientId:string;specId:string;specRevision:1;
    lots:string;cashUSD:string;until:number;pauseEpoch:string;accountVersion:string} & (
    {profile:"b08.synthetic-buy.1";side:"buy";entryCeiling:string;buyCostPerLot:string} |
    {profile:"b08.synthetic-sell.1";side:"sell"}
)>;
type Correlation = Pick<Terms,"mode"|"clientId"|"specId"> & {eventId:string};
export type Observation = Correlation & (
    {kind:"ack"|"definitive_rejection"|"inconclusive"} |
    {kind:"execution"; executionId:string; occurredAt:number; price:string; lots:string;feesComplete?:boolean;fees?:readonly {ccy:string;charge:string}[]} |
    {kind:"terminal";state:"filled"|"canceled";cumulativeLots:string;executionIds:readonly string[];feesComplete:true;quiesced:true}
);
export interface ExecutionPort {
    submit(terms:Terms):Promise<Observation>;
    lookup(terms:Terms):Promise<Observation>;
}
export interface ExecutionTransaction {
    strategyClaim(scope:RunScope,holder:string):Promise<string|null>;
    strategyRead(scope:RunScope,holder:string,epoch:string,cut:number):Promise<{prior:Checkpoint|null;committed:Decision|null}>;
    strategyConflict(scope:RunScope,holder:string,epoch:string,cut:number,inputHash:string,configHash:string):Promise<void>;
    strategyAppend(scope:RunScope,holder:string,epoch:string,expected:string|null,d:Decision,c:Checkpoint):Promise<"committed"|"conflict">;
    claim(orderId:string|null,holder:string):Promise<Lease|null>;
    prepare(lease:Lease,cut:number):Promise<{action:"none"|"lookup"|"send";state:string;terms:Terms}>;
    projection(mark:Readonly<{specId:string;price:string;availableAt:number;validUntil:number;provenance:"synthetic"}>|null,cut:number):Promise<Readonly<{
        mode:"BACKTEST"|"PAPER";accountVersion:string;asOf:number;valuation:"fresh"|"stale"|"missing"|"incomplete";
        cashUSD:string;reservedUSD:string;lots:string;basisUSD:string;realizedGrossUSD:string;feesUSD:string;unrealizedUSD:string|null;equityUSD:string|null;
    }>>;
    observe(orderId:string,event:Observation):Promise<string>;
}
export interface ExecutionStore {
    readonly mode:SimulationMode;
    transaction<T>(principal:AccountScope,work:(tx:ExecutionTransaction)=>Promise<T>):Promise<T>;
    close():Promise<void>;
}
