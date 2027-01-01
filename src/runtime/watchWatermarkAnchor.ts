// Staged canonical PAPER-watch anchor resolution. Trusted composition supplies
// verified legacy/directory/invitation bindings; account grants alone are not
// identity bindings. No production caller or database access lives here.
import type {Session} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {mergeBindings,type Binding,type StoredBinding} from "./config.js";

export function canonicalPaperAnchor(
    session:Pick<Session,"tenantId"|"userId">,
    legacy:Binding[],stored:StoredBinding[],guests:StoredBinding[]=[]
):string|null {
    if(!validateContract("Id",session.tenantId)||!validateContract("Id",session.userId))return null;
    const same=(binding:Binding)=>binding.tenantId===session.tenantId&&binding.memberId===session.userId;
    if([legacy,stored,guests].some(source=>source.filter(same).length>1))throw Error("Conflicting runtime identity");
    const own=mergeBindings(legacy,stored,guests).filter(same);
    if(own.length!==1)return null;
    const binding=own[0]!;
    // The existing merge returns legacy mappings without a state and stored
    // ready mappings with one. Reject unexpected runtime states defensively.
    if("state" in binding&&binding.state!=="ready")return null;
    return validateContract("Id",binding.accounts?.PAPER)?binding.accounts.PAPER:null;
}
