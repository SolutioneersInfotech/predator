import {test} from 'node:test';import assert from 'node:assert/strict';
import {configuration,credentialNames} from '../src/runtime/config.ts';
const id='10000000-0000-4000-8000-000000000001';
const binding={issuer:'normal-test',subject:'enrolled',tenantId:id,memberId:id,accounts:{PAPER:id,BACKTEST:id},permissions:['bot.manage']};
const env={...Object.fromEntries(credentialNames.map(k=>[k,'synthetic-test-password-'+ 'x'.repeat(32)])),B03_HOST:'127.0.0.1',B03_PORT:'5432',PORT:'3011',TA_ORIGIN:'http://127.0.0.1:3011',TA_BINDINGS:JSON.stringify([binding])};
test('normal runtime requires explicit scoped local configuration; fixture and LIVE cannot be enabled',()=>{
 assert.equal(configuration(env).bindings[0].issuer,'normal-test');
 for(const patch of [{TA_BINDINGS:''},{TA_BINDINGS:JSON.stringify([{...binding,issuer:'fixture'}])},{TA_EXECUTION_MODE:'LIVE'},{B11_OFFLINE_DEMO:'1'},{TA_ORIGIN:'http://example.com'},{TA_BINDINGS:JSON.stringify([{...binding,permissions:['trade.live']}])},{B03_HOST:'remote'},{B03_PORT:'0'},{TA_BINDINGS:JSON.stringify([{...binding,permissions:['bot.manage','bot.manage']}])}])assert.throws(()=>configuration({...env,...patch}));
});
test('runtime configuration never admits an issuer named fixture even with valid account UUIDs',()=>{assert.throws(()=>configuration({...env,TA_BINDINGS:JSON.stringify([{...binding,issuer:'fixture'}])}));});

test('separate public HTTPS origin requires explicit local proxy opt-in; host and Origin guards remain intact',()=>{
 const publicOrigin='https://127.0.0.1:3443';assert.throws(()=>configuration({...env,TA_ORIGIN:publicOrigin}));
 assert.equal(configuration({...env,TA_ORIGIN:publicOrigin,TA_LOCAL_HTTPS_PROXY:'1'}).origin,publicOrigin);
 for(const origin of ['http://127.0.0.1:3443','https://example.com:3443','https://127.0.0.1:1'])assert.throws(()=>configuration({...env,TA_ORIGIN:origin,TA_LOCAL_HTTPS_PROXY:'1'}));
});

test('database identity store removes per-user bindings only with explicit opt-in',()=>{
 assert.throws(()=>configuration({...env,TA_BINDINGS:undefined}));
 assert.deepEqual(configuration({...env,TA_BINDINGS:undefined,TA_IDENTITY_STORE:'database'}).bindings,[]);
 assert.throws(()=>configuration({...env,TA_IDENTITY_STORE:'unverified'}));
});

import {mergeBindings} from '../src/runtime/config.ts';
test('import overlap is processed once and conflicting persisted authority fails closed',()=>{
 assert.equal(mergeBindings([binding],[{...structuredClone(binding),state:'ready'}]).length,1);
 for(const patch of [{accounts:{...binding.accounts,PAPER:'20000000-0000-4000-8000-000000000001'}},{permissions:[]}])assert.throws(()=>mergeBindings([binding],[{...binding,...patch,state:'ready'}]));
});

test('persisted revoked mapping defeats legacy authority; absence preserves existing user',()=>{
 assert.deepEqual(mergeBindings([binding],[]),[binding]);
 assert.deepEqual(mergeBindings([binding],[{...binding,state:'revoked'}]),[]);
 assert.throws(()=>mergeBindings([binding],[{...binding,tenantId:'20000000-0000-4000-8000-000000000001',state:'ready'}]),/Conflicting runtime identity/);
 assert.throws(()=>mergeBindings([binding],[{...binding,issuer:'another-issuer',state:'revoked'}]),/Conflicting runtime identity/);
});
