import test from "node:test";
import assert from "node:assert/strict";
import {installedLocalHealthConfiguration} from "../src/runtime/stagedApiComposition.ts";
test("installed local health legacy capability is configuration only and absent without pinned ready peers",()=>{
 const configured={configured:true,requestedArmed:true};
 assert.deepEqual(installedLocalHealthConfiguration(configured,true),{execution:"PAPER and Delta India TESTNET",capabilities:{paper:true,backtest:true,testnet:{configured:true,armed:true,environment:"india-testnet"}}});
 assert.deepEqual(installedLocalHealthConfiguration({...configured,requestedArmed:false},true),{execution:"synthetic PAPER only",capabilities:{paper:true,backtest:true,testnet:{configured:true,armed:false,environment:"india-testnet"}}});
 assert.deepEqual(installedLocalHealthConfiguration(configured,false),{});
 assert.deepEqual(installedLocalHealthConfiguration({...configured,requestedArmed:"1"},true),{});
 assert.deepEqual(installedLocalHealthConfiguration({...configured,configured:false},true),{});
});
