import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

const host=new URL('../deploy/gcp/worker-host.mjs',import.meta.url).href;
const fixture=`
const fs=require('node:fs');
const id=require('node:path').basename(process.cwd())[0];
const log=event=>fs.appendFileSync('../trace',id+event+' ');
if(process.env.TA_WORKER_HOST!=='1')process.exit(3);
log('prepared');
if(id==='c')process.exit(2);
process.on('disconnect',()=>process.exit(0));
process.on('SIGTERM',()=>setTimeout(()=>{log('done');process.exit(process.env.FAIL_OLD?2:0)},120));
process.on('message',msg=>{
 if(msg!=='acquire')process.exit(4);
 log('acquired');
 process.send('ready');
});
process.send('prepared');
`;

async function setup(t,fail=false){
 const root=mkdtempSync(join(tmpdir(),'b29-'));
 const trace=join(root,'trace');
 writeFileSync(trace,'');
 function select(id){
  const name=id.repeat(40);
  mkdirSync(join(root,name,'dist/runtime'),{recursive:true});
  writeFileSync(join(root,name,'dist/runtime/worker.js'),fixture);
  symlinkSync(name,join(root,'next'));
  renameSync(join(root,'next'),join(root,'current'));
 }
 select('a');
 const proc=spawn(process.execPath,['--input-type=module','-e',
  'import {supervise} from '+JSON.stringify(host)+';supervise(process.cwd(),5000)'],
  {cwd:root,env:fail?{FAIL_OLD:'1'}:{}});
 let log='';
 for(const stream of [proc.stdout,proc.stderr])stream.on('data',b=>{log+=b;});
 const closed=once(proc,'close');
 t.after(async()=>{
  if(proc.exitCode===null)proc.kill('SIGTERM');
  await closed;
  rmSync(root,{recursive:true,force:true});
 });
 async function until(line){
  for(let n=0;n<200;n++){
   if(log.includes(line))return;
   await delay(25);
  }
  assert.fail('Missing worker lifecycle receipt '+line);
 }
 await until('tradeastra_worker_owner '+'a'.repeat(40));
 return {closed,until,trace:()=>readFileSync(trace,'utf8').trim(),reload(id){select(id);proc.kill('SIGUSR2');}};
}

test('standby failure retains owner and repeated transfers wait for clean exit',
 {skip:process.platform==='win32',timeout:20000},async t=>{
 const h=await setup(t);
 h.reload('c');
 await h.until('tradeastra_standby_failed');
 assert.equal(h.trace(),'aprepared aacquired cprepared');
 h.reload('b');
 await h.until('tradeastra_worker_owner '+'b'.repeat(40));
 assert.equal(h.trace(),'aprepared aacquired cprepared bprepared adone bacquired');
 h.reload('a');
 await h.until('tradeastra_worker_owner '+'a'.repeat(40)); // first owner was also a
 for(let i=0;i<200&&!h.trace().endsWith('bdone aacquired');i++)await delay(25);
 assert.ok(h.trace().endsWith('aprepared bdone aacquired'));
});

test('abnormal predecessor exit never grants the waiting candidate',
 {skip:process.platform==='win32',timeout:12000},async t=>{
 const h=await setup(t,true);
 h.reload('b');
 assert.deepEqual(await h.closed,[1,null]);
 assert.equal(h.trace(),'aprepared aacquired bprepared adone');
});
