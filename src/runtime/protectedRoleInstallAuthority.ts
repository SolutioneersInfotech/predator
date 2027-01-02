// Narrow Linux process custody evidence for a short-lived root role installer.
// Pure parsers have no DB, provider, runtime or host mutation operations.
const refused=()=>{throw Error("Protected role installer authority unavailable");};
function check(ok:unknown):asserts ok {if(!ok)refused();}
export function parentStarttime(raw:string):string{
 const end=raw.lastIndexOf(")");check(end>0);const fields=raw.slice(end+2).trim().split(/\s+/);
 check(fields.length>19&&(fields[0]==="R"||fields[0]==="S")&&/^\d+$/.test(fields[19]!));return fields[19]!;
}
export function exclusiveInheritedLockEvidence(raw:string,pid:number,ino:bigint):string{
 check(Number.isSafeInteger(pid)&&pid>1&&ino>0n);
 const lines=raw.split("\n"),inode=lines.filter(l=>/^ino:\s/.test(l)),locks=lines.filter(l=>/^lock:\s/.test(l));
 check(inode.length===1&&inode[0]!.trim().split(/\s+/).at(-1)===ino.toString()&&locks.length===1);
 const match=/^lock:\s*\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+(\d+)\s+([0-9a-f]+:[0-9a-f]+:\d+)\s+0\s+EOF\s*$/i.exec(locks[0]!);
 check(match&&Number(match[1])===pid&&match[2]!.split(":").at(-1)===ino.toString());return match[2]!.toLowerCase();
}
