import {decimal,SCALE} from "../../quantitative/decimal.js";

export type Family="TA-002"|"TA-003"|"TA-004";
type Market="crypto"|"metals"|"oil"|"sp500"|"sensex";
type Kind="spot"|"future"|"equity";
export type Evidence="BAR"|"MICRO"|"COST"|"SESSION"|"DERIV"|"RAW"|"ROLL"|"ACTION"|"MEMBERSHIP"|"CIRCUIT"|"CASH_YIELD"|"BENCHMARK";
type Overlay={family:Family;market:Market;kind:Kind;unit:"base"|"contract"|"share";
    allowShort:boolean;domain:"positive"|"signed";annual:number;requirements:readonly Evidence[]};
const common=["BAR","MICRO","COST","SESSION"] as const;
const overlays={
    "CR-04@1":{family:"TA-002",market:"crypto",kind:"spot",unit:"base",allowShort:false,domain:"positive",annual:365,requirements:common},
    "CR-08@1":{family:"TA-004",market:"crypto",kind:"spot",unit:"base",allowShort:false,domain:"positive",annual:365,requirements:common},
    "MT-02@1":{family:"TA-002",market:"metals",kind:"future",unit:"contract",allowShort:true,domain:"positive",annual:252,requirements:[...common,"DERIV","RAW","ROLL"]},
    "MT-09@1":{family:"TA-004",market:"metals",kind:"future",unit:"contract",allowShort:true,domain:"positive",annual:252,requirements:[...common,"DERIV","RAW","ROLL"]},
    "OI-05@1":{family:"TA-002",market:"oil",kind:"future",unit:"contract",allowShort:true,domain:"signed",annual:252,requirements:[...common,"DERIV","RAW","ROLL"]},
    "SP-02@1":{family:"TA-003",market:"sp500",kind:"equity",unit:"share",allowShort:false,domain:"positive",annual:252,requirements:[...common,"ACTION","CASH_YIELD","BENCHMARK"]},
    "IN-05@1":{family:"TA-002",market:"sensex",kind:"equity",unit:"share",allowShort:false,domain:"positive",annual:252,requirements:[...common,"ACTION","MEMBERSHIP","CIRCUIT"]}
} as const satisfies Record<string,Overlay>;

export function candidate(version:string):Readonly<Overlay> {
    if(!Object.hasOwn(overlays,version)) throw Error("Unsupported research candidate");
    const row=overlays[version as keyof typeof overlays];
    return Object.freeze({...row,requirements:Object.freeze([...row.requirements])});
}

export type Params=Readonly<{capWeight:string;lossFraction:string;initialATR:string;trailingATR:string;maxAgeBars:number;
    ttlMs:number;atrPeriod:number;entryWindow:number;exitWindow?:number;targetVol?:string;entryZ?:string;exitZ?:string}>;
export function parameters(family:Family,input:unknown):Params {
    if(!input||Object.getPrototypeOf(input)!==Object.prototype) throw Error("Invalid research parameters");
    const record=input as Record<string,unknown>;
    const extra=family==="TA-002"?["exitWindow"]:family==="TA-003"?["targetVol"]:["entryZ","exitZ"];
    const keys=["capWeight","lossFraction","initialATR","trailingATR","maxAgeBars","ttlMs","atrPeriod","entryWindow",...extra];
    if(Object.keys(record).length!==keys.length||keys.some(key=>!Object.hasOwn(record,key))) throw Error("Invalid research parameter fields");
    const integer=(key:string,min:number,max:number)=>{
        const value=record[key];
        if(typeof value!=="number"||!Number.isInteger(value)||value<min||value>max) throw Error("Invalid research period");
        return value;
    };
    const value=(key:string,min:bigint,max:bigint)=>{
        const raw=record[key];
        if(typeof raw!=="string") throw Error("Invalid research decimal");
        const number=decimal(raw);
        if(number<min||number>max) throw Error("Invalid research bound");
        return raw;
    };
    const base={capWeight:value("capWeight",1n,SCALE),lossFraction:value("lossFraction",1n,decimal("0.02")),
        initialATR:value("initialATR",SCALE,5n*SCALE),trailingATR:value("trailingATR",SCALE,8n*SCALE),
        maxAgeBars:integer("maxAgeBars",1,250),ttlMs:integer("ttlMs",1,86_400_000),atrPeriod:integer("atrPeriod",2,100),
        entryWindow:integer("entryWindow",20,family==="TA-003"?60:100)};
    if(family==="TA-002") return Object.freeze({...base,exitWindow:integer("exitWindow",10,Math.min(50,base.entryWindow-1))});
    if(family==="TA-003") return Object.freeze({...base,targetVol:value("targetVol",decimal("0.05"),decimal("0.15"))});
    return Object.freeze({...base,entryZ:value("entryZ",decimal("1.5"),decimal("2.5")),exitZ:value("exitZ",0n,decimal("0.5"))});
}
