export type Priority='poll'|'entry'|'reconcile'|'emergency';
export type Admit=(kind:Priority,cooldown:number)=>Promise<boolean>;

export function retrySeconds(header:string|null,now:number){
 const seconds=header && /^\d+$/.test(header)?Number(header):Math.ceil((Date.parse(header??'')-now)/1000);
 return Number.isFinite(seconds)?Math.max(1,Math.min(86400,seconds)):60;
}

// Local mode is restricted to injected single-process test transports.
export function localQuota(now:()=>number):Admit{
 let recent:number[]=[],blocked=0;
 return async(kind,cooldown)=>{
  const t=now();
  if(cooldown){blocked=Math.max(blocked,t+cooldown*1000);return false;}
  recent=recent.filter(at=>at>t-1000);
  if(t<blocked||recent.length>={poll:32,entry:36,reconcile:44,emergency:48}[kind])return false;
  recent.push(t);
  return true;
 };
}
