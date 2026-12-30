import {admin,provision,migrate,migrations,modes} from '../../db/scripts/admin.mjs';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export async function bootstrap(path){
 const env=process.env;
 if(env.TA_BOOTSTRAP!=='fresh-dedicated-pg16'||env.B03_HOST!=='127.0.0.1'||!env.B03_ADMIN_USER)
   throw Error('Explicit fresh cluster approval required');
 const db=await admin('postgres');
 try{
  await db.query('select pg_advisory_lock(171701)');
  const check=await db.query(`select current_setting('server_version_num')::int between 160000 and 169999
    and not exists(select from pg_database where datname not in ('postgres','template0','template1'))
    and not exists(select from pg_roles where rolname !~ '^pg_' and rolname<>current_user)
    and not exists(select from pg_namespace where nspname !~ '^pg_' and nspname not in ('information_schema','public'))
    and not exists(select from pg_class where relnamespace='public'::regnamespace)
    and not exists(select from pg_proc where pronamespace='public'::regnamespace)
    and not exists(select from pg_type where typnamespace='public'::regnamespace)
    and not exists(select from pg_extension where extname<>'plpgsql') as fresh`);
  if(!check.rows[0].fresh)throw Error('Cluster not fresh');
  const roles=['B03_PAPER','B03_BACKTEST','B04_PAPER','B04_BACKTEST','B07_PAPER','B07_BACKTEST','B08_PAPER','B08_BACKTEST','B09_BACKTEST','B10_OPERATOR','B10_FORWARD','B12_LINEAR_PAPER','B12_LINEAR_BACKTEST','B15_PAPER_ONBOARDING','B15_BACKTEST_ONBOARDING'];
  const keys=roles.map(r=>r+'_PASSWORD');
  if(keys.some(k=>env[k]))throw Error('Existing credentials supplied');
  for(const k of keys)env[k]=randomBytes(32).toString('hex');
  const save=(file,names)=>writeFileSync(file,names.map(k=>k+'='+env[k]+'\n').join(''),{flag:'wx',mode:0o600});
  save(path+'.vault',keys);
  await provision();
  const files=await migrations();
  for(const mode of modes)await migrate(mode,files);
  for(const name of ['identity','risk','execution','replay','forward','linear','onboarding']){
   if(spawnSync(process.execPath,['db/scripts/provision-'+name+'.mjs'],{stdio:'ignore'}).status!==0)throw Error('Role activation failed');
  }
  save(path+".onboarding",keys.filter(k=>k.startsWith("B15_")));
  save(path,keys.filter(k=>!/^B0[378]_|^B15_/.test(k)));
 }finally{await db.end();}
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 bootstrap('/etc/tradeastra/roles.env').catch(()=>{console.error('Bootstrap rejected or incomplete. Check dedicated cluster, vault and role state before recovery.');process.exitCode=1;});
}
