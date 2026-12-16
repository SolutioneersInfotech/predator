import {test} from 'node:test';
import assert from 'node:assert/strict';
import {brokerRegistry,capabilityRegistry} from '../src/brokers/registry.ts';
import {deltaTestnetProfile} from '../src/brokers/deltaRead.ts';
import {paperProfiles,paperAccounts,paperSelection,qualifiedPaperSelection} from '../src/brokers/paper.ts';
import {enrollment} from '../src/derivatives/api/bots.ts';
const scope={tenantId:'00000000-0000-4000-8000-000000000001',memberId:'00000000-0000-4000-8000-000000000002',accountId:'b1100000-0000-4000-8000-000000000001'};
const input={action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200'};
test('provider registry retains read-only Delta and denies external execution',()=>{
 const factory={capability:deltaTestnetProfile,open:()=>{throw Error('must not construct');}};
 const registry=brokerRegistry([factory],paperProfiles);
 assert.equal(registry.resolve('delta-india','india-testnet'),factory);
 assert.equal(registry.profile('delta-india','india-testnet').execution,false);
 assert.equal(registry.profiles().length,3);
 for(const override of [{synthetic:false},{mode:'LIVE'},{environment:'india-testnet'}])
  assert.throws(()=>capabilityRegistry([{...paperProfiles[0],...override}]),/broker_profile_denied/);
 assert.throws(()=>capabilityRegistry([paperProfiles[0],paperProfiles[0]]));
 const mutable={...paperProfiles[0],markets:[...paperProfiles[0].markets]};
 const frozen=capabilityRegistry([mutable]).profiles()[0];mutable.markets.length=0;
 assert.ok(frozen.markets.length);assert.throws(()=>frozen.instruments.push('unqualified'));
});
test('PAPER accounts are scoped and provider eligibility does not alter legacy enrollment',()=>{
 const accounts=paperAccounts(scope);assert.equal(accounts.length,2);
 assert.equal(accounts[0].instruments.length,9);assert.equal(accounts[1].instruments.length,4);
 assert.equal(accounts[0].accounts[0].id,scope.accountId);
 const brokerSelection=qualifiedPaperSelection(scope,input.instrument);
 assert.equal(enrollment(input,true).manifest.initialRevision,input.instrument);assert.equal(brokerSelection.provider,'synthetic-primary');
 assert.throws(()=>paperSelection(scope,{...brokerSelection,accountId:scope.memberId}));
 assert.throws(()=>paperSelection(scope,{...brokerSelection,environment:'LIVE'}));
 assert.throws(()=>qualifiedPaperSelection(scope,'synthetic.wti.1',
  {...brokerSelection,provider:'synthetic-secondary'}));
 assert.throws(()=>qualifiedPaperSelection(scope,'reference.sp500',brokerSelection));
});
test('broker opt-in contracts reject unscoped or extra execution authority',async()=>{
 const {futuresValid}=await import('../src/derivatives/api/validation.ts');
 const brokerSelection={provider:'synthetic-secondary',environment:'PAPER',accountId:scope.accountId};
 assert.ok(futuresValid('BrokerBotCommand',{...input,brokerSelection}));
 assert.equal(futuresValid('BotCommand',{...input,brokerSelection}),false);
 for(const change of [{accountId:undefined},{environment:'SANDBOX'},{token:'forbidden'},{accountId:null}])
  assert.equal(futuresValid('BrokerBotCommand',{...input,brokerSelection:{...brokerSelection,...change}}),false);
});
