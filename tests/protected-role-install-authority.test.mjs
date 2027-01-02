import assert from 'node:assert/strict';
import test from 'node:test';
import {parentStarttime,exclusiveInheritedLockEvidence} from '../src/runtime/protectedRoleInstallAuthority.ts';
const state=(s,n='123456')=>'1234 (fixed parent (with parens)) '+[s,...Array(18).fill('0'),n,...Array(10).fill('0')].join(' ');
const good='pos:\t0\nflags:\t02000002\nmnt_id:\t11\nino:\t47\nlock:\t1: FLOCK  ADVISORY  WRITE 1234 00:27:47 0 EOF\n';
test('protected role installer requires ongoing responsive parent and exact inherited exclusive flock',()=>{
 assert.equal(parentStarttime(state('S')),'123456');assert.equal(parentStarttime(state('R')),'123456');assert.equal(parentStarttime(state('S','654321')),'654321');
 for(const x of ['D','Z','T','t','X'])assert.throws(()=>parentStarttime(state(x)),/authority unavailable/);
 assert.equal(exclusiveInheritedLockEvidence(good,1234,47n),'00:27:47');
 for(const x of [good.replace('WRITE','READ'),good.replace('FLOCK','POSIX'),good.replace('1234','1235'),good.replace('00:27:47','00:27:48'),good.replace('ino:\t47','ino:\t48'),good+good,good.replace('lock:\t1: FLOCK  ADVISORY  WRITE 1234 00:27:47 0 EOF\n','')])assert.throws(()=>exclusiveInheritedLockEvidence(x,1234,47n),/authority unavailable/);
});
