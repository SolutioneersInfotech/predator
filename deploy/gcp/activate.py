#!/usr/bin/python3 -I
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

BASE=Path('/opt/tradeastra')
CURRENT=BASE/'current'
ETC=Path('/etc/tradeastra')
BACKUPS=Path('/var/backups/tradeastra')
HOLD=BASE/'maintenance.hold'
UNITS=['tradeastra@api.service','tradeastra@worker.service']
DATABASES=('ta_backtest','ta_paper')

def require(ok):
    if not ok:
        raise RuntimeError('deployment check failed')

def run(*args, cwd=BASE, env=None, output=subprocess.PIPE, timeout=120):
    result=subprocess.run(args,check=True,timeout=timeout,cwd=cwd,env=env,
                          stdout=output,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL)
    return (result.stdout or b'').decode().strip()

def admin():
    path=ETC/'deploy-password'
    require(path.is_file() and not path.is_symlink() and path.stat().st_uid==0 and not path.stat().st_mode&0o077)
    password=path.read_text().rstrip('\n')
    require(len(password)>=24 and '\n' not in password)
    return dict(PATH=os.environ['PATH'],PGHOST='127.0.0.1',PGPORT='5432',PGUSER='tradeastra_admin',
                PGPASSWORD=password,PGCONNECT_TIMEOUT='5')

def query(database,sql):
    return run('psql','-XAtq','-v','ON_ERROR_STOP=1','-d',database,'-c',sql,env=admin())

def schema():
    return [query(db,"select version||':'||name||':'||digest from b03_admin.migrations order by version") for db in DATABASES]

def manifest(release):
    files=sorted(p for d in ('migrations','derivative-migrations') for p in (release/'db'/d).glob('*.sql'))
    files.sort(key=lambda p:p.name)
    require(files)
    return '\n'.join(f'{i}:{p.name}:{hashlib.sha256(p.read_bytes()).hexdigest()}' for i,p in enumerate(files,1))

def reconcile(release,runner):
    run('systemd-run','--wait','--quiet','--collect','--pipe','-p','User=tradeastra',
        '-p','RuntimeMaxSec=100','-p','NoNewPrivileges=yes','-p','MemoryMax=220M',
        '-p','EnvironmentFile=/etc/tradeastra/runtime.env','-p','EnvironmentFile=/etc/tradeastra/roles.env',
        '-p','EnvironmentFile=-/etc/tradeastra/worker.env','--working-directory='+str(release),
        '/usr/bin/node',runner/'deploy/gcp/maintenance.mjs')

def backup(dest):
    dest.mkdir(mode=0o700)
    for db in DATABASES:
        path=dest/(db+'.dump')
        run('pg_dump','-Fc','-f',path,db,env=admin(),timeout=300)
        run('pg_restore','-f','/dev/null',path,timeout=300)
    run('pg_dumpall','--globals-only','-f',dest/'globals.sql',env=admin())
    require((dest/'globals.sql').stat().st_size>0)
    run('tar','-cf',dest/'config.tar','-C',ETC,'.')
    run('tar','-df',dest/'config.tar','-C',ETC)
    files=sorted(p.name for p in dest.iterdir())
    (dest/'SHA256SUMS').write_text(run('sha256sum',*files,cwd=dest)+'\n')
    run('sha256sum','-c','SHA256SUMS',cwd=dest)

def migrate(release):
    db=admin()
    env=dict(PATH=db['PATH'],B03_HOST=db['PGHOST'],B03_PORT=db['PGPORT'],
             B03_ADMIN_USER=db['PGUSER'],B03_ADMIN_PASSWORD=db['PGPASSWORD'])
    run('node','db/scripts/admin.mjs','migrate',cwd=release,env=env,timeout=300)
    require(schema()==[manifest(release)]*2)

def doctor(release):
    for name in ['api','worker']:
        files=[ETC/'runtime.env',ETC/'roles.env']
        if (ETC/(name+'.env')).exists():
            files.append(ETC/(name+'.env'))
        value=json.loads(run('node','deploy/gcp/doctor.mjs',*(['--worker'] if name=='worker' else []),*files,cwd=release))
        require(value['ready'] and value['testnetArmed'] and value['live'] is False)

def switch(release):
    link=BASE/('.next-'+str(os.getpid()))
    link.symlink_to(release)
    link.replace(CURRENT)

def stop():
    HOLD.touch()
    run('systemctl','stop',*UNITS)
    for unit in UNITS:
        require(run('systemctl','show','-p','ActiveState','--value',unit)=='inactive')

def health(release,legacy=False):
    for unit in UNITS:
        require(run('systemctl','is-active',unit)=='active')
        pid=run('systemctl','show','-p','MainPID','--value',unit)
        require((Path('/proc')/pid/'cwd').resolve()==release)
    invocation=run('systemctl','show','-p','InvocationID','--value',UNITS[1])
    require(re.fullmatch('[a-f0-9]{32}',invocation))
    if legacy:
        # Explicit owner recovery only. Process stability is not scan readiness.
        time.sleep(15)
        require(invocation==run('systemctl','show','-p','InvocationID','--value',UNITS[1]))
        require(run('systemctl','is-active',UNITS[1])=='active')
    else:
        lines=run('journalctl','--namespace=tradeastra','--no-pager','-o','cat',
                  '_SYSTEMD_INVOCATION_ID='+invocation,'--grep=^tradeastra_worker_ready$')
        require('tradeastra_worker_ready' in lines.splitlines())
    local=json.loads(run('curl','-fsS','--max-time','5','-H','Host: tradeastra.solutioneers.in',
                         '-H','X-Forwarded-Proto: https','http://127.0.0.1:3000/health'))
    require(local['status']=='ready' and local['live'] is False and local['capabilities']['testnet']['armed'])
    public=run('curl','-sS','--max-time','8','-o','/dev/null','-w','%{http_code} %{content_type}',
               'https://tradeastra.solutioneers.in/api/v1/session')
    require(public.startswith('401 application/json'))

def start(release,runner=None,legacy=False):
    switch(release)
    HOLD.unlink()
    run('systemctl','start',*UNITS)
    for attempt in range(12):
        try:
            health(release,legacy)
            break
        except Exception:
            if attempt==11:
                raise
            time.sleep(3)
    require(schema()==[manifest(release)]*2)
    reconcile(release,runner or release)

def prune(parent,pattern,keep,protected):
    entries=sorted((p for p in parent.iterdir() if re.fullmatch(pattern,p.name) and
                    not p.is_symlink() and p.is_dir() and (p/'cd-success').is_file()),
                   key=lambda p:p.stat().st_mtime,reverse=True)
    for p in entries[keep:]:
        if p not in protected:
            shutil.rmtree(p)

def record(sha,stage):
    run('logger','-t','tradeastra-cd','--',sha+' '+stage)

def deploy(target):
    old=CURRENT.resolve(strict=True)
    require(CURRENT.is_symlink() and old.parent==BASE and target.parent==BASE)
    require(not HOLD.exists())
    if target==old:
        health(old)
        require(schema()==[manifest(old)]*2)
        reconcile(old,target)
        record(target.name,'already-active')
        return
    BACKUPS.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(not BACKUPS.stat().st_mode&0o077)
    # Preserve failed recovery evidence. Require operator review instead of
    # filling the disk or silently deleting a potentially required backup.
    require(sum(1 for p in BACKUPS.iterdir() if p.is_dir() and not (p/'cd-success').exists())<3)
    dest=BACKUPS/(str(time.time_ns())+'-'+target.name)
    size=sum(int(query(db,'select pg_database_size(current_database())')) for db in DATABASES)
    require(shutil.disk_usage(BACKUPS).free>2*size+1024**3)
    require(shutil.disk_usage(BASE).free>1024**3)
    require(run('node','-p','process.versions.node.split(".")[0]')=='24')
    require(run('docker','port','tradeastra-postgres','5432/tcp')=='127.0.0.1:5432')
    require(shutil.which('node')=='/usr/bin/node')
    for cmd in ['pg_dump','pg_restore','pg_dumpall','tar','curl','systemd-run','journalctl']:
        require(shutil.which(cmd))
    for unit in UNITS:
        require('ConditionPathExists=!/opt/tradeastra/maintenance.hold' in run('systemctl','cat',unit))
    before=schema()
    require(before==[manifest(old)]*2)
    require(all((manifest(target)+'\n').startswith(s+'\n') for s in before))
    record(target.name,'preflight')
    require((target/'deploy/gcp/maintenance.mjs').is_file())
    require('tradeastra_worker_ready' in (target/'dist/runtime/worker.js').read_text())
    reconcile(old,target)
    # Keep the pair independent of the potentially already switched symlink.
    pending=BASE/'.recovery.tmp'
    pending.write_text(json.dumps([old.name,target.name,dest.name,
        hashlib.sha256(before[0].encode()).hexdigest(),hashlib.sha256(manifest(target).encode()).hexdigest()]))
    pending.replace(BASE/'.recovery')
    stage='stop'
    try:
        stop()
        stage='maintenance'
        reconcile(old,target)
        stage='backup'
        backup(dest)
        stage='migration'
        migrate(target)
        stage='doctor'
        doctor(target)
        stage='health'
        start(target)
    except BaseException:
        stop()
        record(target.name,stage+'-failed-held')
        if (stage in ('migration','doctor','health') and schema()==before and manifest(old)==before[0]
                and (old/'deploy/gcp/maintenance.mjs').is_file()
                and 'tradeastra_worker_ready' in (old/'dist/runtime/worker.js').read_text()):
            try:
                reconcile(old,target)
                doctor(old)
                start(old)
                record(target.name,'rolled-back')
                (BASE/'.recovery').unlink()
            except BaseException:
                stop()
                record(target.name,'rollback-failed-held')
        raise
    (BASE/'.recovery').unlink()
    record(target.name,'success')
    (dest/'cd-success').touch()
    (target/'cd-success').touch()
    prune(BASE,r'[a-f0-9]{40}',3,{target,old})
    prune(BACKUPS,r'[0-9]+-[a-f0-9]{40}',5,{dest})

def recover(choice):
    require(choice in ('previous','target') and HOLD.is_file())
    for unit in UNITS:
        require(run('systemctl','show','-p','ActiveState','--value',unit)=='inactive')
    previous,attempt,backup_name,digest,expected=json.loads((BASE/'.recovery').read_text())
    old,target=BASE/previous,BASE/attempt
    for path in (old,target):
        require(path.resolve(strict=True)==path and path.parent==BASE and path.is_dir())
    require(CURRENT.resolve(strict=True) in (old,target))
    require(hashlib.sha256(manifest(old).encode()).hexdigest()==digest)
    require((manifest(target)+'\n').startswith(manifest(old)+'\n'))
    require(hashlib.sha256(manifest(target).encode()).hexdigest()==expected)
    if choice=='target':
        require(re.fullmatch('[0-9]+-'+re.escape(attempt),backup_name))
        run('sha256sum','-c','SHA256SUMS',cwd=BACKUPS/backup_name)
    release=old if choice=='previous' else target
    require(schema()==[manifest(release)]*2)
    legacy='tradeastra_worker_ready' not in (release/'dist/runtime/worker.js').read_text()
    require(not legacy or choice=='previous')
    doctor(release)
    reconcile(release,target)
    try:
        start(release,target,legacy)
        record(release.name,'recovered-process-only-verify-scans' if legacy else 'recovered')
        (BASE/'.recovery').unlink()
    except BaseException:
        stop()
        raise

if __name__=='__main__':
    os.umask(0o077)
    if sys.argv[1]=='--recover':
        require(os.geteuid()==0 and len(sys.argv)==3)
        with open('/run/tradeastra-release.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            recover(sys.argv[2])
        sys.exit(0)
    require(re.fullmatch('[a-f0-9]{40}',sys.argv[1]))
    deploy(BASE/sys.argv[1])
