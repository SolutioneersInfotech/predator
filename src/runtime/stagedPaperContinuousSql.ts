// Reviewed staged contract only. No bootstrap, production DDL or registration.
// The worker's dedicated LOGIN can call these bounded synthetic PAPER wrappers,
// never the mixed underlying control/execution procedures. The private helper
// is owned by a separate NOLOGIN definer and cannot be called by the LOGIN.
export const continuousWorkerOwner="ta_paper_worker_continuous_definer";
export const continuousWorkerTargetRole="ta_paper_worker_linear";
export const continuousWorkerTargets=Object.freeze([
 "ta.runtime_bindings(text,text,uuid,uuid)","ta.continuous_control(text,uuid,uuid,jsonb)","ta.continuous_fence(uuid,bigint)","ta.paper_broker_read()",
 "ta.linear_run_start(uuid,jsonb,integer)","ta.linear_run_action(uuid,text,uuid,jsonb)","ta.linear_run_finish(uuid,jsonb,jsonb,jsonb)"
]);
const wrapper=(name:string,args:readonly [string,string][],returns:"void"|"jsonb",body:string,exposed=true)=>Object.freeze({name,
 signature:`ta.${name}(${args.map(x=>x[1]).join(",")})`,argnames:Object.freeze(args.map(x=>x[0])),
 arguments:args.map(x=>x.join(" ")).join(","),returns,body,exposed});
const scopeBody=`declare
 t uuid:=nullif(current_setting('ta.tenant_id',true),'')::uuid;
 u uuid:=nullif(current_setting('ta.member_id',true),'')::uuid;
 a uuid:=nullif(current_setting('ta.account_id',true),'')::uuid;
 anchors uuid[]; canonical uuid; jobs jsonb;
begin
 if current_database()<>'ta_paper' or t is null or u is null or a is null then raise insufficient_privilege; end if;
 select array_agg(b.paper_id) into anchors from ta.runtime_bindings(NULL,NULL,t,u) b
  where b.state='ready' and array['bot.manage','audit.read']::text[] <@ b.permissions;
 if coalesce(cardinality(anchors),0)<>1 or anchors[1] is null then raise insufficient_privilege; end if;
 canonical:=anchors[1];
 if (child is null and a is distinct from canonical) or (child is not null and a is distinct from child) then raise insufficient_privilege; end if;
 perform set_config('ta.account_id',canonical::text,true);
 jobs:=ta.continuous_control('list',NULL,NULL,'{}'::jsonb);
 -- Existing list locks the parent and authorizing binding/member/grant.
 -- Re-read the canonical direct permission evidence under that same lock.
 select array_agg(b.paper_id) into anchors from ta.runtime_bindings(NULL,NULL,t,u) b
  where b.state='ready' and array['bot.manage','audit.read']::text[] <@ b.permissions;
 if coalesce(cardinality(anchors),0)<>1 or anchors[1] is distinct from canonical or jsonb_typeof(jobs) is distinct from 'array' then raise insufficient_privilege; end if;
 if child is not null and not exists(select 1 from jsonb_array_elements(jobs) j where j->>'id'=child::text) then raise insufficient_privilege; end if;
 perform set_config('ta.account_id',a::text,true);
 return jobs;
end`;
const controlBody=`begin
 if op is null or jsonb_typeof(p) is distinct from 'object' or op not in ('list','status','claim','heartbeat','done') then raise insufficient_privilege; end if;
 if op='list' then
  if rid is not null or worker_ is not null or p<>'{}'::jsonb then raise insufficient_privilege; end if;
  return ta.worker_continuous_scope(NULL);
 end if;
 if rid is null then raise insufficient_privilege; end if;
 perform ta.worker_continuous_scope(rid);
 if op='status' then
  if worker_ is not null or p<>'{}'::jsonb then raise insufficient_privilege; end if;
 elsif op='claim' then
  if worker_ is null or p<>'{}'::jsonb then raise insufficient_privilege; end if;
 else
  if worker_ is null or jsonb_typeof(p->'epoch') is distinct from 'string' or coalesce(p->>'epoch','') !~ '^[1-9][0-9]{0,18}$' then raise insufficient_privilege; end if;
  if (p->>'epoch')::numeric>9223372036854775807 then raise insufficient_privilege; end if;
  if op='heartbeat' and p-'epoch'<>'{}'::jsonb or op='done' and (p-'epoch'-'failed'<>'{}'::jsonb or jsonb_typeof(p->'failed') is distinct from 'boolean') then raise insufficient_privilege; end if;
 end if;
 return ta.continuous_control(op,rid,worker_,p);
end`;
const fenceBody=`declare child uuid:=nullif(current_setting('ta.account_id',true),'')::uuid;
begin
 if child is null or worker_ is null or epoch_ is null or epoch_<=0 then raise insufficient_privilege; end if;
 perform ta.worker_continuous_scope(child);
 perform ta.continuous_fence(worker_,epoch_);
end`;
const checkLease=`perform ta.worker_continuous_fence(nullif(current_setting('ta.continuous_worker',true),'')::uuid,nullif(current_setting('ta.continuous_epoch',true),'')::bigint);`;
export const continuousWorkerWrappers=Object.freeze([
 wrapper("worker_continuous_scope",[["child","uuid"]],"jsonb",scopeBody,false),
 wrapper("worker_continuous_control",[["op","text"],["rid","uuid"],["worker_","uuid"],["p","jsonb"]],"jsonb",controlBody),
 wrapper("worker_continuous_fence",[["worker_","uuid"],["epoch_","bigint"]],"void",fenceBody),
 wrapper("worker_continuous_broker",[["worker_","uuid"],["epoch_","bigint"]],"jsonb",`begin
 perform ta.worker_continuous_fence(worker_,epoch_);
 return ta.paper_broker_read();
end`),
 wrapper("worker_continuous_run_start",[["eid","uuid"],["e","jsonb"],["expected","integer"]],"jsonb",`begin
 ${checkLease}
 return ta.linear_run_start(eid,e,expected);
end`),
 wrapper("worker_continuous_run_action",[["eid","uuid"],["op","text"],["cid","uuid"],["p","jsonb"]],"jsonb",`begin
 ${checkLease}
 if op is null or op not in ('read','roll','reserve','prepare','fill','terminal','cancel','mark','perpObserve','perpMonitor','perpFixing','perpFund','perpLiquidate','expire') then raise insufficient_privilege; end if;
 return ta.linear_run_action(eid,op,cid,p);
end`),
 wrapper("worker_continuous_run_finish",[["eid","uuid"],["next_state","jsonb"],["decision_","jsonb"],["result_","jsonb"]],"jsonb",`begin
 ${checkLease}
 return ta.linear_run_finish(eid,next_state,decision_,result_);
end`)
]);
export const continuousWorkerSignatures=Object.freeze(continuousWorkerWrappers.filter(w=>w.exposed).map(w=>w.signature));

// Exact heterogeneous wrapper inventory. No provisioning is performed here.
export const continuousWorkerDefinerReadySql=`
with owner as (select oid from pg_roles where rolname=$1),
 expected as (select to_regprocedure(x) oid from unnest($2::text[]) x),
 targets as (select to_regprocedure(x) oid from unnest($3::text[]) x),
 definitions as (select to_regprocedure(x.signature) oid,x.body,x.argnames,x.returns,x.exposed from jsonb_to_recordset($4::jsonb) x(signature text,body text,argnames text[],returns text,exposed boolean))
select current_database()='ta_paper'
 and exists(select from pg_roles where rolname=$1 and not rolcanlogin and not rolsuper and not rolbypassrls and not rolcreatedb and not rolcreaterole and not rolinherit and not rolreplication)
 and not exists(select from pg_auth_members a join owner o on a.member=o.oid or a.roleid=o.oid)
 and not exists(select from owner o cross join pg_database d where d.datallowconn and has_database_privilege(o.oid,d.oid,'CONNECT,CREATE,TEMPORARY'))
 and has_schema_privilege($1,'ta','USAGE') and not exists(select from owner o cross join pg_namespace n
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and (has_schema_privilege(o.oid,n.oid,'CREATE') or (n.nspname not in ('ta','public') and has_schema_privilege(o.oid,n.oid,'USAGE'))))
 and not exists(select from owner o join pg_class c on c.relowner=o.oid)
 and not exists(select from owner o join pg_namespace n on n.nspowner=o.oid)
 and not exists(select from owner o join pg_type t on t.typowner=o.oid)
 and not exists(select from owner o join pg_database d on d.datdba=o.oid)
 and not exists(select from owner o join pg_proc p on p.proowner=o.oid where not exists(select from expected e where e.oid=p.oid))
 and (select count(*) from definitions d join pg_proc p on p.oid=d.oid join owner o on p.proowner=o.oid join pg_language l on l.oid=p.prolang
 where p.prosecdef and p.provolatile='v' and l.lanname='plpgsql' and p.prorettype=to_regtype(d.returns) and not p.proretset and p.prokind='f' and not p.proisstrict and not p.proleakproof and p.pronargdefaults=0 and p.provariadic=0
 and p.proargnames=d.argnames and p.proconfig=array['search_path=pg_catalog, pg_temp']::text[] and p.prosrc=d.body)=cardinality($2::text[])
 and not exists(select from definitions d join pg_proc p on p.oid=d.oid cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 where a.grantee<>p.proowner and (not d.exposed or a.grantee<>(select oid from pg_roles where rolname='ta_paper_worker_linear') or a.privilege_type<>'EXECUTE' or a.is_grantable))
 and (select count(*) from definitions d join pg_proc p on p.oid=d.oid cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where d.exposed and a.grantee=(select oid from pg_roles where rolname='ta_paper_worker_linear') and a.privilege_type='EXECUTE' and not a.is_grantable)=6
 and not exists(select from owner o cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and case when c.relkind='S' then has_sequence_privilege(o.oid,c.oid,'SELECT,UPDATE,USAGE')
 when c.relkind in ('r','p','v','m','f') then has_table_privilege(o.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege(o.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') else false end)
 and (select count(*) from targets t join pg_proc p on p.oid=t.oid cross join lateral aclexplode(p.proacl) x join owner o on o.oid=x.grantee where p.prosecdef and x.privilege_type='EXECUTE' and not x.is_grantable)=cardinality($3::text[])
 and not exists(select from owner o cross join pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and has_schema_privilege(o.oid,n.oid,'USAGE') and has_function_privilege(o.oid,p.oid,'EXECUTE')
 and not exists(select from expected e where e.oid=p.oid) and not exists(select from targets t where t.oid=p.oid)
 and not (n.nspname='ta' and ((p.proname='intelligence_step' and p.proargtypes='25'::oidvector)
 or (p.proname in ('intelligence_grant_guard','linear_journal_boundary','onchain_spot_quality_guard','onchain_spot_grant_guard') and p.pronargs=0))))
 and not exists(select from owner o cross join pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee=o.oid and
 (a.is_grantable and p.proowner<>o.oid or not exists(select from expected e where e.oid=p.oid) and not exists(select from targets t where t.oid=p.oid)))
 and exists(select from pg_default_acl d join owner o on o.oid=d.defaclrole where d.defaclnamespace=0 and d.defaclobjtype='f')
 and not exists(select from owner o cross join pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where (a.grantee=o.oid and d.defaclrole<>o.oid) or (d.defaclrole=o.oid and a.grantee<>o.oid))
 as ready`;

export const continuousWorkerStatementMap=Object.freeze({
 "select ta.continuous_control($1,$2,$3,$4) as value":"select ta.worker_continuous_control($1,$2,$3,$4) as value",
 "select ta.continuous_fence($1,$2)":"select ta.worker_continuous_fence($1,$2)",
 "select ta.worker_continuous_broker($1,$2) as value":"select ta.worker_continuous_broker($1,$2) as value",
 "select ta.linear_run_start($1,$2,$3) as value":"select ta.worker_continuous_run_start($1,$2,$3) as value",
 "select ta.linear_run_action($1,$2,$3,$4) as value":"select ta.worker_continuous_run_action($1,$2,$3,$4) as value",
 "select ta.linear_run_finish($1,$2,$3,$4) as value":"select ta.worker_continuous_run_finish($1,$2,$3,$4) as value"
});
