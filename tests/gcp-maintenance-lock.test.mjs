import test from 'node:test';
import assert from 'node:assert/strict';
import {retryRefreshLock} from '../deploy/gcp/lock-retry.mjs';
import {TestnetBusyError} from '../src/testnet/store.ts';

const isBusy=error=>error instanceof TestnetBusyError;
test('post-start maintenance retries only typed refresh-lock contention',async()=>{
 let attempts=0;const delays=[];
 const result=await retryRefreshLock(async()=>{
  if(++attempts<3)throw new TestnetBusyError();
  return {state:'connected',fresh:true};
 },isBusy,async ms=>delays.push(ms));
 assert.deepEqual(result,{state:'connected',fresh:true});
 assert.equal(attempts,3);assert.deepEqual(delays,[200,500]);
});
test('persistent lock contention fails closed within a fixed total delay',async()=>{
 const delays=[];let attempts=0;
 await assert.rejects(retryRefreshLock(async()=>{attempts++;throw new TestnetBusyError();},isBusy,async ms=>delays.push(ms)),TestnetBusyError);
 assert.equal(attempts,6);assert.deepEqual(delays,[200,500,1000,2000,4000]);
 assert.equal(delays.reduce((a,b)=>a+b),7700);
});
test('provider or validation errors and unsuccessful snapshots are never retried',async()=>{
 for(const error of [Error('transport'),Error('FRESH_READS_REQUIRED'),Object.assign(Error('busy'),{code:'55P03'})]){
  let calls=0;
  await assert.rejects(retryRefreshLock(async()=>{calls++;throw error;},isBusy,async()=>assert.fail('unexpected retry')),e=>e===error);
  assert.equal(calls,1);
 }
 const unsafe={state:'error',fresh:false};
 assert.equal(await retryRefreshLock(async()=>unsafe,isBusy,async()=>assert.fail('unexpected retry')),unsafe);
});
