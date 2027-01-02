// Distinct actual staged API source/builds for a disposable no-network PG fixture.
// Same UID fixture custody only: not trusted root/systemd or real approval.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {cpSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,readdirSync,lstatSync,chmodSync,symlinkSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
const changed="src/runtime/stagedApiComposition.ts",compiled="dist/runtime/stagedApiComposition.js";
const knownPriorBlob="5a13a2d4499d7bca71b916d0cbf4d53753745f44";
const priorModule="tests/fixtures/b29-prior-staged-api-composition.ts.fixture"; // reviewed exact 5792443 API module, not a reconstructed whole release
const hash=data=>createHash("sha256").update(data).digest("hex");
function gitBlob(data){return createHash("sha1").update("blob "+data.length+"\0").update(data).digest("hex");}
function files(dir,rel=""){
 return readdirSync(join(dir,rel)).sort().flatMap(name=>{
  const p=rel?rel+"/"+name:name,st=lstatSync(join(dir,p));assert.ok(!st.isSymbolicLink());
  return st.isDirectory()?files(dir,p):[p];
 });
}
function receipt(home){
 const names=files(home,"dist").filter(p=>p.endsWith(".js"));
 names.push("package.json","tests/fixtures/b29-combined-service-child.mjs");
 return Object.fromEntries(names.sort().map(p=>[p,hash(readFileSync(join(home,p)))]));
}
export function buildCombinedApiArtifacts(root){
 assert.equal(process.env.B29_PG_ROLE_DISPOSABLE,"1");
 const temporary=mkdtempSync(join(tmpdir(),"b29-api-artifacts-"));
 try{
  const current=readFileSync(join(root,changed),"utf8"),prior=readFileSync(join(root,priorModule),"utf8");
  assert.equal(gitBlob(Buffer.from(prior)),knownPriorBlob);assert.notEqual(prior,current);
  const child=readFileSync(join(root,"tests/fixtures/b29-combined-service-child.mjs"),"utf8").replace(/\.\.\/\.\.\/src\/([^"\n]+)\.ts"/g,'../../dist/$1.js"');
  assert.ok(!child.includes('../../src/'));assert.ok(child.includes('../../dist/runtime/stagedApiComposition.js'));
  const artifacts=[];
  for(const [label,source] of [["prior",prior],["candidate",current]]){
   const home=join(temporary,label);mkdirSync(home);
   for(const p of ["src","contracts","db","deploy","docs/runtime","package.json","tsconfig.json"]){
    mkdirSync(join(home,p.split("/").slice(0,-1).join("/")),{recursive:true});
    cpSync(join(root,p),join(home,p),{recursive:true,errorOnExist:true,force:false});
   }
   writeFileSync(join(home,changed),source);
   symlinkSync(join(root,"node_modules"),join(home,"node_modules"),"dir");
   mkdirSync(join(home,"tests/fixtures"),{recursive:true});
   const entry=join(home,"tests/fixtures/b29-combined-service-child.mjs");writeFileSync(entry,child);
   const built=spawnSync(process.execPath,["--max-old-space-size=512",join(root,"node_modules/typescript/bin/tsc"),"-p",join(home,"tsconfig.json"),"--noCheck","--sourceMap","false","--declaration","false","--declarationMap","false"],{cwd:home,env:{PATH:process.env.PATH,LANG:"C",HOME:"/tmp",TMPDIR:"/tmp"},stdio:["ignore","pipe","pipe"],encoding:"utf8",maxBuffer:1024*1024,timeout:120000,killSignal:"SIGKILL"});
   if(built.error||built.signal!==null||built.status!==0){
    const diagnostic=String(built.stdout??"")+"\n"+String(built.stderr??"");
    // Only compiler error codes and finite process metadata, no raw diagnostic,
    // environment values, source excerpts or protected configuration.
    const codes=[...new Set(diagnostic.match(/\bTS\d{4}\b/g)??[])].slice(0,20);
    const memory=/heap out of memory|allocation failure/i.test(diagnostic);
    const failure={status:built.status,signal:built.signal,errorCode:built.error?.code??null,codes,heapExhausted:memory};
    throw Error("Disposable "+label+" API compilation "+JSON.stringify(failure));
   }
   const measured=receipt(home);
   for(const p of Object.keys(measured))chmodSync(join(home,p),0o444);
   artifacts.push({home,entry,measured});
  }
  const [priorArtifact,candidate]=artifacts;
  assert.deepEqual(Object.keys(priorArtifact.measured),Object.keys(candidate.measured));
  assert.deepEqual(Object.keys(priorArtifact.measured).filter(p=>priorArtifact.measured[p]!==candidate.measured[p]),[compiled]);
  return {prior:priorArtifact,candidate,verify(a){assert.deepEqual(receipt(a.home),a.measured);},
   close(){rmSync(temporary,{recursive:true,force:true});}};
 }catch(e){rmSync(temporary,{recursive:true,force:true});throw e;}
}
