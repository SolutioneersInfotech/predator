"""Owned temporary Linux flock fixture, no actual deployment paths."""
import fcntl,os,subprocess,tempfile
from pathlib import Path
assert os.name=='posix' and Path('/proc/self/fdinfo').is_dir()
root=Path(__file__).resolve().parents[1]
code='''import assert from 'node:assert/strict';import fs from 'node:fs';import {exclusiveInheritedLockEvidence,parentStarttime} from './src/runtime/protectedRoleInstallAuthority.ts';const [fdRaw,pRaw,mode]=process.argv.slice(1),fd=Number(fdRaw),p=Number(pRaw),ino=fs.fstatSync(fd,{bigint:true}).ino;assert.equal(process.ppid,p);const own=fs.readFileSync('/proc/self/fdinfo/'+fd,'utf8'),other=fs.readFileSync('/proc/'+p+'/fdinfo/'+fd,'utf8');assert.match(parentStarttime(fs.readFileSync('/proc/'+p+'/stat','utf8')),/^\\d+$/);if(mode==='held'){assert.equal(exclusiveInheritedLockEvidence(own,p,ino),exclusiveInheritedLockEvidence(other,p,ino));}else{assert.throws(()=>exclusiveInheritedLockEvidence(own,p,ino),/authority unavailable/);}'''
with tempfile.TemporaryDirectory(prefix='b29-owned-flock-') as tmp:
 with open(Path(tmp)/'lock','w+b') as f:
  fd=f.fileno();fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
  for mode in ('held','released'):
   if mode=='released':fcntl.flock(f,fcntl.LOCK_UN)
   r=subprocess.run(['node','--import','tsx','--input-type=module','-e',code,str(fd),str(os.getpid()),mode],cwd=root,pass_fds=(fd,),capture_output=True,timeout=20)
   assert r.returncode==0,'owned child lock fixture failed: '+mode
print('PASS owned temporary physical inherited FLOCK and withdrawal')
