// Staged split-UID filesystem custody; no runtime activation or credentials.
// ACL absence and exact group membership are external root attestations.
import {lstatSync,realpathSync,type BigIntStats} from "node:fs";
import {dirname} from "node:path";
export const crossUidRoot="/run/tradeastra-control",crossUidDirectory=crossUidRoot+"/sockets";
export const crossUidSocketNames=["control.sock","command.sock","retirement.sock","refresh.sock","admission.sock","reveal.sock","enroll.sock","disconnect.sock"] as const;
export type CrossUidSocketName=typeof crossUidSocketNames[number];
export type CrossUidCustody=Readonly<{version:"testnet-cross-uid-path.1";kernelUid:number;apiUid:number;socketGid:number}>;
export type CrossUidRole="kernel"|"api";
export type CrossUidPhase="directory"|"bound"|"ready";
export type CustodyIdentity=Readonly<{uid:number;euid:number;gid:number;egid:number;groups:readonly number[];umask:number}>;
export type CustodyEntry=Readonly<{kind:"dir"|"socket"|"other";uid:number;gid:number;mode:number;dev:bigint;ino:bigint;nlink:bigint}>;
export type CustodySnapshot=Readonly<{ancestors:readonly CustodyEntry[];socket:CustodyEntry|null}>;
const unavailable=()=>Error("testnet_control_unavailable");
const pins=/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/;
const id=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=1000&&n<=0xfffffffe;
const must=(ok:unknown)=>{if(!ok)throw unavailable();};
const exactKeys=(x:object,keys:readonly string[])=>JSON.stringify(Object.keys(x).sort())===JSON.stringify([...keys].sort());
export function crossUidPath(name:CrossUidSocketName){must(crossUidSocketNames.includes(name));return `${crossUidDirectory}/${name}`;}
// Pure observation verifier; production wrapper always uses actual FS and identity.
export function verifyCrossUidCustody(config:CrossUidCustody,role:CrossUidRole,path:string,name:CrossUidSocketName,pin:string,phase:CrossUidPhase,identity:CustodyIdentity,snapshot:CustodySnapshot):CustodySnapshot{
    try{
        must(config&&exactKeys(config,["version","kernelUid","apiUid","socketGid"])&&config.version==="testnet-cross-uid-path.1"&&id(config.kernelUid)&&id(config.apiUid)&&id(config.socketGid)&&config.kernelUid!==config.apiUid);
        must(role==="kernel"||role==="api");const uid=role==="kernel"?config.kernelUid:config.apiUid;
        must(identity.uid===uid&&identity.euid===uid&&identity.gid===config.socketGid&&identity.egid===config.socketGid&&identity.groups.length===1&&identity.groups[0]===config.socketGid);
        must(role!=="kernel"||identity.umask===0o077);
        must(path===crossUidPath(name)&&Buffer.byteLength(path)<=100&&pins.test(pin)&&["directory","bound","ready"].includes(phase));
        // Leaf parent, root-owned control directory, /run, /. No sticky /tmp.
        must(snapshot.ancestors.length===4);
        for(const [i,x] of snapshot.ancestors.entries()){
            must(x.kind==="dir"&&x.ino>0n&&x.dev>=0n&&x.nlink>0n&&x.uid===(i===0?config.kernelUid:0));
            if(i<=1)must(x.gid===config.socketGid&&x.mode===0o750);else must((x.mode&0o7022)===0);
        }
        if(phase==="directory")must(snapshot.socket===null);
        else{const x=snapshot.socket;must(x&&x.kind==="socket"&&x.uid===config.kernelUid&&x.gid===config.socketGid&&x.nlink===1n&&x.ino>0n&&x.dev>=0n);must(x?.mode===(phase==="bound"?0o700:0o660));}
        return snapshot;
    }catch{throw unavailable();}
}
const entry=(s:BigIntStats):CustodyEntry=>({kind:s.isDirectory()?"dir":s.isSocket()?"socket":"other",uid:Number(s.uid),gid:Number(s.gid),mode:Number(s.mode&0o7777n),dev:s.dev,ino:s.ino,nlink:s.nlink});
function effectiveIdentity():CustodyIdentity{
    if(process.platform!=="linux"||!process.getuid||!process.geteuid||!process.getgid||!process.getegid||!process.getgroups)throw unavailable();
    return {uid:process.getuid(),euid:process.geteuid(),gid:process.getgid(),egid:process.getegid(),groups:process.getgroups(),umask:process.umask()};
}
export function observeCrossUidCustody(config:CrossUidCustody,role:CrossUidRole,path:string,name:CrossUidSocketName,pin:string,phase:CrossUidPhase):CustodySnapshot{
    try{
        must(path===crossUidPath(name));const dir=dirname(path);must(realpathSync(dir)===dir);
        const ancestors=[dir,crossUidRoot,"/run","/"].map(x=>entry(lstatSync(x,{bigint:true})));
        let socket:CustodyEntry|null=null;try{socket=entry(lstatSync(path,{bigint:true}));}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw unavailable();}
        return verifyCrossUidCustody(config,role,path,name,pin,phase,effectiveIdentity(),{ancestors,socket});
    }catch{throw unavailable();}
}
const same=(a:CustodyEntry,b:CustodyEntry)=>a.dev===b.dev&&a.ino===b.ino&&a.kind===b.kind&&a.uid===b.uid&&a.gid===b.gid;
export function sameCrossUidAncestors(a:CustodySnapshot,b:CustodySnapshot):boolean{return a.ancestors.length===b.ancestors.length&&a.ancestors.every((x,i)=>same(x,b.ancestors[i]!)&&x.mode===b.ancestors[i]!.mode);}
// Bound-to-ready chmod changes mode and ctime; independent observations verify
// phase-specific mode, while exact device/inode/ownership and ancestors persist.
export function sameCrossUidSocket(a:CustodySnapshot,b:CustodySnapshot):boolean{return sameCrossUidAncestors(a,b)&&a.socket!==null&&b.socket!==null&&same(a.socket,b.socket);}
