import {test} from 'node:test';import assert from 'node:assert/strict';import {execFileSync,spawnSync} from 'node:child_process';import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('operator policy is explicit, bounded and validates without database or user provisioning',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ta-policy-')),file=join(dir,'policy.json');
 const valid={issuer:'https://auth.solutioneers.in',enabled:true,expiresAt:new Date(Date.now()+3600000).toISOString(),maxUsers:10};
 try{
  writeFileSync(file,JSON.stringify(valid));const env={...process.env,TA_ONBOARDING_POLICY_FILE:file,TA_ONBOARDING_APPROVAL:undefined};
  assert.match(execFileSync(process.execPath,['db/scripts/configure-onboarding.mjs'],{env,encoding:'utf8'}),/no writes/);
  assert.notEqual(spawnSync(process.execPath,['db/scripts/configure-onboarding.mjs','--apply'],{env}).status,0);
  for(const patch of [{issuer:'http://auth.solutioneers.in'},{maxUsers:0},{maxUsers:10001},{enabled:'true'},{expiresAt:'invalid'},{expiresAt:new Date(Date.now()+31*86400000).toISOString()},{extra:'unapproved'}]){
   writeFileSync(file,JSON.stringify({...valid,...patch}));assert.notEqual(spawnSync(process.execPath,['db/scripts/configure-onboarding.mjs'],{env}).status,0);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
