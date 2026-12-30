import {qualifyDeltaLinear} from "../../src/picks/intelligence/linear.ts";
// Deliberate mock-only product/detail fixture; never from a real provider.
export const mockProduct=product=>({...product,provider:"delta-india",segment:"products",executionEligible:false,
 venueId:"84",underlying:"BTC",contractUnit:"BTC",quantityUnit:"contract"});
export const mockRaw=p=>({id:p.venueId,symbol:p.symbol,state:"live",contract_type:"perpetual_futures",notional_type:"vanilla",
 is_inverse:false,is_quanto:false,contract_unit_currency:p.contractUnit,underlying_asset:{symbol:p.underlying},
 quoting_asset:{symbol:"USD"},settling_asset:{symbol:"USD"},tick_size:p.tick,contract_value:p.multiplier,lot_size:p.lotStep});
export const mockProof=p=>qualifyDeltaLinear(p,mockRaw(p));
