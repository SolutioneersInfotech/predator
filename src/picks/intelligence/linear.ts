import {createHash} from "node:crypto";
import type {Listed} from "../../marketData/public/catalogue.js";
import {object,numeric} from "../../marketData/delta/wire.js";
import {decimal} from "../../quantitative/decimal.js";

export type LinearProof=Readonly<{provider:string;environment:string;instrumentKey:string;revision:string;symbol:string;
 venueId:string;underlying:string;contractUnit:string;quoteCurrency:"USD";settlementCurrency:"USD";tick:string;
 lotStep:string;multiplier:string;payoff:"linear";evidence:string}>;
function require(condition:unknown):asserts condition{if(!condition)throw Error("Unqualified linear product");}
// Narrow independent proof from current Delta detail, not just normalized
// quotation currency. Raw exact vanilla and explicitly noninverse/nonquanto,
// unit, lot, tick and multiplier are required. No leverage/order endpoint.
export function qualifyDeltaLinear(p:Listed,raw:Record<string,unknown>):LinearProof{
 require(p.provider==="delta-india"&&p.kind==="perpetual"&&p.market==="crypto"&&p.segment==="products"&&
  p.contractUnit&&p.underlying&&p.contractUnit===p.underlying&&p.quoteCurrency==="USD"&&p.settlementCurrency==="USD"&&
  p.quantityUnit==="contract"&&p.tick&&p.lotStep&&p.multiplier&&raw.id===p.venueId&&raw.symbol===p.symbol&&raw.state==="live"&&
  raw.contract_type==="perpetual_futures"&&raw.notional_type==="vanilla"&&raw.is_inverse===false&&raw.is_quanto===false&&
  raw.contract_unit_currency===p.contractUnit&&object(raw.underlying_asset).symbol===p.underlying&&
  object(raw.quoting_asset).symbol==="USD"&&object(raw.settling_asset).symbol==="USD");
 require(decimal(numeric(raw.tick_size))===decimal(p.tick)&&decimal(numeric(raw.contract_value))===decimal(p.multiplier)&&
  decimal(numeric(raw.lot_size))===decimal(p.lotStep));
 const product={provider:p.provider,environment:p.environment,instrumentKey:p.instrumentKey,revision:p.revision,symbol:p.symbol,
  venueId:p.venueId,underlying:p.underlying,contractUnit:p.contractUnit,quoteCurrency:"USD" as const,settlementCurrency:"USD" as const,
  tick:p.tick,lotStep:p.lotStep,multiplier:p.multiplier,payoff:"linear" as const};
 // The digest binds exact reviewed source/product units and explicit payoff
 // classification, not a generic assertion by a browser or broker connector.
 const evidence=createHash("sha256").update(JSON.stringify(["delta-linear-terms.1",product,"vanilla",false,false])).digest("hex");
 return Object.freeze({...product,evidence});
}
