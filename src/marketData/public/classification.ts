import type {Listed,Product,ProductKind} from "./catalogue.js";

export type AssetClass="crypto"|"equity"|"index"|"etf"|"metal"|"energy"|"forex"|"other"|"unknown";

// Verified security-master fields for providers with distinct listing and underlying venues.
// Cash shares and ETF units use spot. Option strikes and lot sizes remain exact decimal text.
export type InstrumentClassification=Readonly<{
    provider:string;environment:string;exchange:string|null;contractType:ProductKind;
    assetClass:AssetClass;exposureClass:AssetClass;underlying:string|null;underlyingAssetId:string|null;
    referenceAsset:string|null;isin:string|null;quoteCurrency:string|null;settlementCurrency:string|null;
    calendar:string;expiry:string|null;lotSize:string|null;strike:string|null;optionType:"call"|"put"|null;
}>;

// Only verified underlying_asset.symbol codes on Delta India TESTNET. Never parse a contract symbol.
const linked=new Map<string,readonly [AssetClass,string]>([
    ["NVDAX",["equity","NVDA"]],["SNDKB",["equity","SNDK"]],
    ["SPYX",["etf","SPY"]],["QQQX",["etf","QQQ"]],
]);
const backed=new Set(["PAXG","XAUT"]);
const categories={crypto:"crypto",metals:"metal",oil:"energy",sp500:"index",sensex:"index",
    "equity-index":"index",equity:"equity",unclassified:"unknown"} as const;

// Extensions belong to the verified adapter projection, outside the historical revision input.
export type ReferenceTerms=Pick<InstrumentClassification,"exchange"|"calendar"|"assetClass"|"isin"|"strike"|"optionType">;
type Listing=Pick<Product,"provider"|"environment"|"kind"|"market"|"underlying"|"underlyingAssetId"|
    "quoteCurrency"|"settlementCurrency"|"calendar"|"expiry"|"lotStep">;
export function classify(product:Listing,terms?:ReferenceTerms):InstrumentClassification {
    const delta=product.provider==="delta-india"&&["india-testnet","india-production"].includes(product.environment);
    const bybit=product.provider==="bybit"&&product.environment==="bybit-testnet";
    const code=product.underlying;
    const token=code&&delta&&product.environment==="india-testnet"&&product.kind!=="index"
        ?backed.has(code)?["metal","XAU"] as const:linked.get(code)
        :undefined;
    // Legacy Delta groups gold-backed tokens with metals. Do not inherit that
    // grouping as a physical commodity classification outside verified mappings.
    const base=delta&&code&&backed.has(code)?"unknown":categories[product.market]??"unknown";
    const assetClass=product.kind==="index"?"index":token?"crypto":terms?.assetClass??base;
    return {
        provider:product.provider,environment:product.environment,exchange:delta?"Delta India":bybit?"Bybit":terms?.exchange??null,
        contractType:product.kind,assetClass,exposureClass:token?.[0]??assetClass,referenceAsset:token?.[1]??null,
        underlying:code,underlyingAssetId:product.underlyingAssetId??null,
        quoteCurrency:product.quoteCurrency,settlementCurrency:product.settlementCurrency,
        calendar:terms?.calendar??product.calendar,expiry:product.expiry,lotSize:product.lotStep,
        isin:terms?.isin??null,strike:product.kind==="option"?terms?.strike??null:null,
        optionType:product.kind==="option"?terms?.optionType??null:null
    };
}

export function newsIdentity(product:Listed){
    const c=classify(product);
    const kind=c.exposureClass==="metal"||c.exposureClass==="energy"?"commodity":
        c.exposureClass==="unknown"||c.exposureClass==="other"?undefined:c.exposureClass;
    return {kind,code:c.referenceAsset??c.underlying,
        scope:["underlying.1",c.provider,c.environment,c.exchange,c.assetClass,c.underlying,c.underlyingAssetId,
            c.exposureClass,c.referenceAsset,c.isin]} as const;
}

export function syntheticClassification(p:{market:keyof typeof categories;kind:ProductKind;
    product:string;lot:string;settlementCurrency:string;expiry?:number}):InstrumentClassification {
    const assetClass=categories[p.market];
    return {provider:"fixture",environment:"simulation",exchange:null,contractType:p.kind,
        assetClass,exposureClass:assetClass,underlying:p.product,underlyingAssetId:null,referenceAsset:null,
        quoteCurrency:null,settlementCurrency:p.settlementCurrency,calendar:"unverified",
        expiry:p.expiry===undefined?null:new Date(p.expiry).toISOString(),lotSize:p.lot,
        isin:null,strike:null,optionType:null};
}
