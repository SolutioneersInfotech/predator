#!/usr/bin/python3 -I
import fcntl
import stat
from functools import lru_cache
import uuid
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import tarfile
import tempfile

BASE=Path('/opt/tradeastra')
CURRENT=BASE/'current'
ETC=Path('/etc/tradeastra')
BACKUPS=Path('/var/backups/tradeastra')
HOLD=BASE/'maintenance.hold'
UNITS=['tradeastra@api.service','tradeastra@worker.service']
DATABASES=('ta_backtest','ta_paper')

# Fail closed before any legacy owner/lifecycle action. Presence of any split
# indication (even a malformed/dangling symlink) is a migration/ownership
# hold, not permission to infer the predecessor exited.
SPLIT_UNITS=('tradeastra-split-kernel.service','tradeastra-split-api.service',
 'tradeastra-split-api-a.service','tradeastra-split-api-b.service',
 'tradeastra-split-paper.service','tradeastra-split-supervisor.service')
SPLIT_OWNER_MARKER='.split-owner'

RELEASE_LOCK=Path('/run/tradeastra-release.lock')
def trusted_lock_owner(s):return s.st_uid==s.st_gid==0

def lock_identity(fd):
    before=os.fstat(fd);named=RELEASE_LOCK.lstat()
    require(stat.S_ISREG(before.st_mode) and trusted_lock_owner(before) and
        stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and
        (before.st_dev,before.st_ino)==(named.st_dev,named.st_ino) and
        (named.st_uid,named.st_gid,named.st_mode,named.st_nlink)==(before.st_uid,before.st_gid,before.st_mode,before.st_nlink))
    return before.st_dev,before.st_ino

def acquire_release_lock():
    fd=os.open(RELEASE_LOCK,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    try:
        identity=lock_identity(fd)
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        require(lock_identity(fd)==identity)
        return os.fdopen(fd,'r+')
    except Exception:os.close(fd);raise

def inherited_release_lock(fd):
    # Independently opened lock must contend; same inherited open description
    # must already own the exclusive flock. Never implicitly trust a number
    # or create a replacement lock inode.
    require(type(fd) is int and 3<=fd<=1024)
    identity=lock_identity(fd)
    probe=os.open(RELEASE_LOCK,os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        require(lock_identity(probe)==identity)
        try:fcntl.flock(probe,fcntl.LOCK_SH|fcntl.LOCK_NB)
        except BlockingIOError:pass
        else:raise RuntimeError('Inherited release lock not held')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        require(lock_identity(fd)==identity)
        return os.fdopen(os.dup(fd),'r+')
    finally:os.close(probe)

def split_path_present(path):
    try:os.lstat(path);return True
    except FileNotFoundError:return False
    except OSError:return True

def legacy_split_absent(base):
    indicators=(base/SPLIT_OWNER_MARKER,base/'.kernel-owner.lock',Path('/var/lib/tradeastra-cd/split-setup.approval.json'),Path('/etc/tradeastra/split'),
        Path('/run/tradeastra-control'),Path('/run/tradeastra-kernel-readiness'))
    fragments=tuple(Path('/etc/systemd/system')/unit for unit in SPLIT_UNITS)+tuple(Path('/etc/systemd/system')/(unit+'.d') for unit in SPLIT_UNITS)
    if any(split_path_present(p) for p in (*indicators,*fragments)):return False
    # Missing marker alone is never proof of legacy mode. Verify that no
    # loaded (including transient/deleted-fragment) fixed split unit exists.
    keys=('LoadState','ActiveState','SubState','MainPID','ControlGroup','FragmentPath','DropInPaths')
    absent=dict(LoadState='not-found',ActiveState='inactive',SubState='dead',MainPID='0',ControlGroup='',FragmentPath='',DropInPaths='')
    try:
        for unit in SPLIT_UNITS:
            result=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+key for key in keys],unit],
                stdin=subprocess.DEVNULL,capture_output=True,timeout=2,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
            if result.returncode not in (0,1) or len(result.stdout)>4096:return False
            values={}
            for line in result.stdout.decode('ascii').splitlines():
                key,sep,value=line.partition('=')
                if sep!='=' or key not in keys or key in values:return False
                values[key]=value
            if values!=absent:return False
        # Installer and receiver must share the existing root release lock.
        # Re-check durable metadata immediately before legacy admission.
        return not any(split_path_present(p) for p in (*indicators,*fragments))
    except Exception:return False


# Only constant phase names reach stderr. Never include command arguments or exceptions.
phase='arguments'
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

def reconcile(release,runner,owner=None,drain=None,handover=False):
    require(not handover or drain)
    require(not owner or not drain)
    if drain is not None:
        require(re.fullmatch('[a-f0-9]{40}',drain))
    arguments=[owner] if owner else ([('--handover=' if handover else '--drain=')+drain] if drain else [])
    try:
        return run('systemd-run','--wait','--quiet','--collect','--pipe','-p','User=tradeastra',
        '-p','RuntimeMaxSec=100','-p','NoNewPrivileges=yes','-p','MemoryMax=220M',
        '-p','EnvironmentFile=/etc/tradeastra/runtime.env','-p','EnvironmentFile=/etc/tradeastra/roles.env',
        '-p','EnvironmentFile=-/etc/tradeastra/worker.env','--working-directory='+str(release),
        '/usr/bin/node',runner/'deploy/gcp/maintenance.mjs',*arguments)
    except (subprocess.CalledProcessError,subprocess.TimeoutExpired) as exc:
        code=(exc.stdout or b'').strip()
        if code not in {b'MAINTENANCE_'+name.encode() for name in (
          'PROFILE_INVALID','DATABASE_PROFILE','QUOTA_SCHEMA_MISMATCH','PENDING_STOP','RUNNING_BOTS',
          'AUTHORITY_DENIED','IDENTITY_UNVERIFIED','FLATNESS_UNVERIFIED','FRESH_READS_REQUIRED',
          'EXPOSURE_UNVERIFIED','SNAPSHOT_UNSAFE','AUTHORITY_CHANGED','OWNER_SCOPE_MISSING','UNSAFE_ACCOUNT','STATE_CHANGED','UNRESOLVED_INTENT')}:
            code=b'MAINTENANCE_CHECK_FAILED'
        record(runner.name,code.decode())
        print(code.decode(),file=sys.stderr)
        raise RuntimeError(code.decode()) from None

def drain_capable(release):
    marker=release/'deploy/gcp/entry-drain-v1'
    return trusted_file(marker) and marker.read_text()=='testnet-entry-admission-v1\n'

def drain_state():
    installed=query('ta_paper',"select to_regclass('ta_testnet.release_admission') is not null")
    require(installed in ('t','f'))
    if installed=='f':
        return None
    state=query('ta_paper',"select coalesce(attempt_sha,'open') from ta_testnet.release_admission where singleton")
    require(state=='open' or re.fullmatch('[a-f0-9]{40}',state))
    return state

def begin_drain(old,target):
    # The first gate-capable rollout still uses the previous strict
    # preflight. Never assume an older worker recognizes the new fence.
    if not drain_capable(old):
        return None
    require(drain_capable(target))
    require(re.fullmatch('[a-f0-9]{40}',target.name))
    require(drain_state() is not None)
    health(old)
    # Executed under the existing exclusive release lock with no recovery
    # record/hold. The UPDATE serializes with admitted entry transactions.
    # If a prior process died before writing recovery, keep admission closed
    # while rebinding the stale drain to this newly approved exact target.
    record(target.name,'drain-requesting')
    changed=query('ta_paper',"update ta_testnet.release_admission set attempt_sha='"+target.name+
        "',requested_at=clock_timestamp() where singleton returning attempt_sha")
    require(changed==target.name)
    try:
        record(target.name,'drain-requested')
    except Exception:
        print('deployment drain recorded in database; journal warning',file=sys.stderr)
    return target.name

def clear_drain(drain):
    if drain is None:
        return
    require(re.fullmatch('[a-f0-9]{40}',drain))
    record(drain,'drain-opening')
    try:
        changed=query('ta_paper',"update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha='"+
            drain+"' returning singleton::text")
        require(changed=='true')
    except Exception:
        # A lost command receipt is inconclusive. Under the release lock,
        # independently verify the durable gate before declaring it open.
        require(drain_state()=='open')
    try:
        record(drain,'drain-opened')
    except Exception:
        print('deployment admission open verified; journal warning',file=sys.stderr)

def check_release(release,runner,drain):
    return reconcile(release,runner,drain=drain) if drain else reconcile(release,runner)

def backup(dest):
    dest.mkdir(mode=0o700)
    if re.fullmatch(r'[0-9]+-[a-f0-9]{40}',dest.name):
        (dest/'.cd-managed').write_text(dest.name)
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

def migrate(release,online=False):
    db=admin()
    env=dict(PATH=db['PATH'],B03_HOST=db['PGHOST'],B03_PORT=db['PGPORT'],
             B03_ADMIN_USER=db['PGUSER'],B03_ADMIN_PASSWORD=db['PGPASSWORD'])
    if online:
        env['B03_ONLINE_EXPANSION']='1'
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
        process=main_process(unit)
        if unit==UNITS[0] or not supervised(process):
            require((process/'cwd').resolve(strict=True)==release)
    invocation=run('systemctl','show','-p','InvocationID','--value',UNITS[1])
    require(re.fullmatch('[a-f0-9]{32}',invocation))
    if supervised(process):
        owner=worker_owner(process,invocation)
        require(host_matches(release) and host_matches(owner) and equivalent(owner,release))
        require(main_process(UNITS[1])==process)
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

def start(release,runner=None,legacy=False,drain=None):
    global phase
    require(not split_path_present(BASE/SPLIT_OWNER_MARKER))
    phase='switch-current'
    switch(release)
    phase='start-units'
    require(not split_path_present(BASE/SPLIT_OWNER_MARKER))
    HOLD.unlink()
    run('systemctl','start',*UNITS)
    phase='health-worker-journal-loopback-public'
    for attempt in range(12):
        try:
            health(release,legacy)
            break
        except Exception:
            if attempt==11:
                raise
            time.sleep(3)
    phase='post-start-schema'
    require(schema()==[manifest(release)]*2)
    phase='post-start-reconciliation'
    check_release(release,runner or release,drain)

def trusted_file(path):
    return (not path.is_symlink() and path.is_file() and path.stat().st_uid==os.geteuid()
            and not path.stat().st_mode&0o022 and path.stat().st_nlink==1)

def mark_success(directory):
    marker=directory/'cd-success'
    # Never follow or modify an existing inode, even for an idempotent retry.
    try:
        marker.touch(exist_ok=False)
    except FileExistsError:
        require(trusted_file(marker))

def category(path):
    if path.is_symlink() or not path.is_dir() or path.stat().st_uid!=os.geteuid() or path.stat().st_mode&0o022:
        return 'unmanaged'
    release=path.parent==BASE
    if not release and path.name.startswith('owner-'):
        return 'owner-resolution'
    fallback='legacy' if release else 'manual-recovery'
    pattern=r'[a-f0-9]{40}' if release else r'[0-9]+-[a-f0-9]{40}'
    marker=path/'.cd-managed'
    if (not re.fullmatch(pattern,path.name) or not trusted_file(marker)
            or marker.read_text()!=path.name):
        return fallback
    success=path/'cd-success'
    if not trusted_file(success):
        return 'incomplete-stage' if release else 'incomplete-backup'
    return 'managed-release' if release else 'deployment-backup'

def retain(target,old,dest):
    releases={target,old,CURRENT.resolve(strict=True)}
    if host_matches(target):
        # An API-only cut can leave the worker several releases behind.
        process=main_process(UNITS[1])
        releases.add((process/'cwd').resolve(strict=True))
    backups={dest}
    # Owner resume preserves the prior attempt independently of .recovery.
    for record_path in BACKUPS.glob('before-owner-resume-*.json'):
        if not re.fullmatch(r'before-owner-resume-[0-9]+[.]json',record_path.name):
            continue
        require(trusted_file(record_path))
        previous,attempt,name,_,_=json.loads(record_path.read_text())
        require(Path(previous).name==previous and re.fullmatch('[a-f0-9]{40}',attempt)
                and re.fullmatch('[0-9]+-'+attempt,name))
        releases.update((BASE/previous,BASE/attempt))
        backups.add(BACKUPS/name)
    previous_sets=[]
    for path in BACKUPS.iterdir():
        kind=category(path)
        if kind=='deployment-backup' and path.name.endswith('-'+old.name):
            previous_sets.append(path)
        if kind=='incomplete-backup':
            releases.add(BASE/path.name.split('-',1)[1])
    if previous_sets:
        backups.add(max(previous_sets,key=lambda p:(p/'cd-success').stat().st_mtime_ns))
    prune(BASE,'managed-release',3,releases)
    prune(BACKUPS,'deployment-backup',5,backups)

def prune(parent,kind,keep,protected):
    entries=sorted((p for p in parent.iterdir() if category(p)==kind),
                   key=lambda p:(p/'cd-success').stat().st_mtime_ns,reverse=True)
    for p in entries[keep:]:
        if p not in protected:
            shutil.rmtree(p)

def record(sha,stage):
    global phase
    if stage.startswith('owner-'):
        phase=stage
    run('logger','-t','tradeastra-cd','--',sha+' '+stage)

HOST=Path('/usr/local/libexec/tradeastra-worker.mjs')
DROPIN=Path('/etc/systemd/system/tradeastra@worker.service.d/rolling.conf')

def host_matches(release):
    folder=release/'deploy/gcp'
    marker=folder/'rolling-v1'
    return (drain_capable(release) and trusted_file(marker)
            and marker.read_text()=='single-host-worker-v1\n'
            and all(trusted_file(path) and trusted_file(folder/name)
                    and path.read_bytes()==(folder/name).read_bytes()
                    for path,name in [(HOST,'worker-host.mjs'),(DROPIN,'rolling-worker.conf')]))

def main_process(unit):
    pid=run('systemctl','show','-p','MainPID','--value',unit)
    require(re.fullmatch('[1-9][0-9]*',pid))
    return Path('/proc')/pid

def supervised(process):
    return (process/'cmdline').read_bytes().split(b'\0')==[b'/usr/bin/node',os.fsencode(HOST),b'']

def host_environment(process):
    # Compare inside an isolated local process. Neither environment, diff,
    # secret hashes nor variable values may appear in argv or diagnostics.
    require(supervised(process))
    # util-linux flock -F keeps the locked inode through exec. Reject a
    # replaced host script until the unit has been deliberately restarted.
    require(any(fd.resolve()==HOST for fd in (process/'fd').iterdir()))
    files=[ETC/'runtime.env',ETC/'roles.env']
    if (ETC/'worker.env').exists():
        files.append(ETC/'worker.env')
    for path in files:
        require(trusted_file(path) and not path.stat().st_mode&0o077)
    run('/usr/bin/node','-e',r"""
        const fs=require('node:fs'),{parseEnv}=require('node:util');
        const [proc,...files]=process.argv.slice(1);
        const values=Object.assign({},...files.map(f=>parseEnv(fs.readFileSync(f,'utf8'))));
        const active=Object.fromEntries(fs.readFileSync(proc,'utf8').split('\0').filter(Boolean)
          .map(v=>[v.slice(0,v.indexOf('=')),v.slice(v.indexOf('=')+1)]));
        // LogNamespace=tradeastra injects LOG_NAMESPACE into the unit.
        // Accept only this pinned namespace, not an arbitrary system value.
        // An explicit config value must agree with that same active value.
        if(active.LOG_NAMESPACE!=='tradeastra'||
           (Object.hasOwn(values,'LOG_NAMESPACE')&&values.LOG_NAMESPACE!==active.LOG_NAMESPACE))process.exit(1);
        const system=/^(INVOCATION_ID|USER|HOME|LOGNAME|SHELL|PATH|LANG|LC_[A-Z_]+|JOURNAL_STREAM|SYSTEMD_EXEC_PID|MEMORY_PRESSURE_[A-Z_]+)$/;
        for(const k of new Set([...Object.keys(values),...Object.keys(active)])){
          if(k==='LOG_NAMESPACE')continue;
          if((Object.hasOwn(values,k)||!system.test(k))&&active[k]!==values[k])process.exit(1);
        }
    """,process/'environ',*files,env={'PATH':'/usr/bin:/bin'})

def ensure_supervisor():
    # A successor crash can put Restart=always in auto-restart for 15s.
    # Start only an inactive/failed pinned unit, never kill an active owner.
    for attempt in range(21):
        state=run('systemctl','show','-p','ActiveState','--value',UNITS[1])
        if state=='active':
            process=main_process(UNITS[1])
            if supervised(process):
                host_environment(process)
                return
        elif state in ('inactive','failed') and attempt==0:
            require(run('systemctl','show','-p','NeedDaemonReload','--value',UNITS[1])=='no')
            require(str(HOST) in run('systemctl','show','-p','ExecStart','--value',UNITS[1]))
            require(not split_path_present(BASE/SPLIT_OWNER_MARKER))
            run('systemctl','start',UNITS[1])
        time.sleep(1)
    require(False)


def worker_owner(process,invocation):
    # SIGUSR2 preserves InvocationID. A ready line from the predecessor
    # alone is insufficient. Require exactly one surviving, ready child.
    owner=(process/'cwd').resolve(strict=True)
    require(owner.parent==BASE and re.fullmatch('[a-f0-9]{40}',owner.name))
    line=run('journalctl','--namespace=tradeastra','--no-pager','-o','cat','-n','1',
             '_SYSTEMD_INVOCATION_ID='+invocation,'--grep=^tradeastra_worker_owner ')
    children=(process/'task'/process.name/'children').read_text().split()
    require(len(children)==1 and children[0].isdecimal())
    require(line=='tradeastra_worker_owner '+owner.name+' '+children[0])
    require((process.parent/children[0]/'cwd').resolve(strict=True)==owner)
    return owner

@lru_cache(maxsize=8)
def equivalent(left,right):
    if left==right:
        return True
    # All non-API code, dependencies and resources must be byte-identical.
    # Never classify by a commit message or by an operator-supplied flag.
    def tree(root):
        result={}
        for name in ('dist','src','db','contracts','node_modules','package.json','package-lock.json'):
            path=root/name
            require(path.exists() and not path.is_symlink())
            for p in path.rglob('*') if path.is_dir() else [path]:
                require(not p.is_symlink())
                rel=p.relative_to(root).as_posix()
                if p.is_dir() or rel in ('src/runtime/api.ts','dist/runtime/api.js',
                        'dist/runtime/api.js.map','dist/runtime/api.d.ts','dist/runtime/api.d.ts.map'):
                    continue
                require(p.is_file())
                with p.open('rb') as f:
                    result[rel]=hashlib.file_digest(f,'sha256').digest()
        return result
    return tree(left)==tree(right)

def online_compatible(old,target):
    # Explicit opt-in by migration author. Accept just one nullable column
    # per migration in ta, no defaults, backfills, grants or executable SQL.
    prior=manifest(old)
    after=manifest(target)
    if prior==after:
        return True
    if not after.startswith(prior+'\n'):
        return False
    for row in after[len(prior)+1:].splitlines():
        version,name,digest=row.split(':')
        if not re.fullmatch('[0-9]{3}-online-add-[a-z0-9-]+[.]sql',name):
            return False
        path=target/'db/migrations'/name
        if not trusted_file(path) or hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
            return False
        if not re.fullmatch(r'ALTER TABLE ta\.[a-z][a-z0-9_]* ADD COLUMN [a-z][a-z0-9_]* (text|integer|bigint|boolean) NULL;',path.read_text().strip()):
            return False
    return True

def wait_ready(release):
    for attempt in range(31):
        try:
            health(release)
            require(CURRENT.resolve(strict=True)==release)
            return
        except Exception:
            if attempt==30:
                raise
            time.sleep(3)

def transfer(release,worker_change):
    require(not split_path_present(BASE/SPLIT_OWNER_MARKER))
    if CURRENT.resolve(strict=True)!=release:
        switch(release)
    if worker_change:
        ensure_supervisor()
        require(not split_path_present(BASE/SPLIT_OWNER_MARKER))
        run('systemctl','kill','--kill-whom=main','--signal=SIGUSR2',UNITS[1])
    require(not split_path_present(BASE/SPLIT_OWNER_MARKER))
    run('systemctl','restart',UNITS[0])
    wait_ready(release)
    require(schema()==[manifest(release)]*2)

def overlap_capacity():
    # Swap alone does not keep a protection loop responsive.
    available=re.search(r'^MemAvailable:\s+([0-9]+) kB$',Path('/proc/meminfo').read_text(),re.M)
    require(available and int(available[1])>=192*1024)

def rolling(old,target,dest,resuming):
    global phase
    pending=BASE/'.rolling'
    drain=target.name
    original=manifest(old)
    final=manifest(target)
    phase='rolling-prerequisites'
    require(host_matches(old) and host_matches(target) and online_compatible(old,target))
    worker_change=not equivalent(old,target)
    if worker_change:
        overlap_capacity()
    record(drain,'worker-handover' if worker_change else 'api-only')
    if resuming:
        phase='rolling-recovery-checksum'
        require(dest.parent==BACKUPS and dest.resolve(strict=True)==dest and trusted_file(dest/'SHA256SUMS'))
        run('sha256sum','-c','SHA256SUMS',cwd=dest)
        state=drain_state()
        require(state in ('open',drain))
        ensure_supervisor()
        if state=='open':
            # Interrupted after final gate opening. Revalidate under a new
            # exact gate before issuing a receipt.
            begin_drain(CURRENT.resolve(strict=True),target)
        else:
            require(state==drain)
    else:
        phase='rolling-worker-environment'
        host_environment(main_process(UNITS[1]))
        require(begin_drain(old,target)==drain)
    try:
        phase='rolling-evidence'
        reconcile(CURRENT.resolve(strict=True),target,drain=drain,handover=True)
        if not resuming:
            phase='rolling-backup'
            backup(dest)
            tmp=BASE/'.rolling.tmp'
            tmp.write_text(json.dumps([old.name,drain,dest.name]))
            tmp.replace(pending)
        if schema()!=[final]*2:
            phase='online-expansion'
            require(original!=final)
            migrate(target,online=True)
        phase='rolling-doctor'
        doctor(target)
        phase='rolling-before-switch'
        require(drain_state()==drain and schema()==[final]*2)
        reconcile(CURRENT.resolve(strict=True),target,drain=drain,handover=True)
        phase='rolling-handover'
        if worker_change:
            overlap_capacity()
        host_environment(main_process(UNITS[1]))
        transfer(target,worker_change)
        phase='rolling-verification'
        health(target)
        host_environment(main_process(UNITS[1]))
        reconcile(target,target,drain=drain,handover=True)
    except BaseException:
        failed=phase
        phase='rolling-admission-closed'
        if not resuming and schema()==[original]*2 and not HOLD.exists() and not (BASE/'.recovery').exists():
            if CURRENT.resolve(strict=True)!=old:
                require(CURRENT.resolve(strict=True)==target and drain_state()==drain)
                doctor(old)
                transfer(old,worker_change)
                reconcile(old,target,drain=drain,handover=True)
            health(old)
            clear_drain(drain)
            pending.unlink(missing_ok=True)
            phase=failed+'-previous-verified'
        record(drain,phase)
        raise
    phase='rolling-finalize'
    clear_drain(drain)
    mark_success(target)
    mark_success(dest)
    pending.unlink()
    record(drain,'rolling-success')
    try:
        retain(target,old,dest)
    except Exception:
        record(drain,'retention-review-required')


def deploy(target,held_resume=False):
    global phase
    require(not spot_marker_present())
    phase='release-paths'
    old=CURRENT.resolve(strict=True)
    require(CURRENT.is_symlink() and old.parent==BASE and target.parent==BASE and target.resolve(strict=True)==target)
    require(not HOLD.is_symlink() and not (BASE/'.recovery').is_symlink())
    require(target.stat().st_uid==os.geteuid() and not target.stat().st_mode&0o022)
    phase='maintenance-guard'
    if held_resume:
        held()
    else:
        require(not HOLD.exists() and not (BASE/'.recovery').exists())
    pending=BASE/'.rolling'
    require(not pending.is_symlink())
    resuming=pending.exists()
    if resuming:
        phase='rolling-recovery-identity'
        require(not held_resume and trusted_file(pending))
        previous,attempt,backup_name=json.loads(pending.read_text())
        require(attempt==target.name and re.fullmatch('[a-f0-9]{40}',previous) and previous!=attempt)
        require(re.fullmatch('[0-9]+-'+attempt,backup_name) and old in (BASE/previous,target))
        old=BASE/previous
        require(old.resolve(strict=True)==old and category(old)=='managed-release')
    if target==old:
        require(not held_resume)
        phase='active-health'
        health(old)
        require(schema()==[manifest(old)]*2)
        if DROPIN.exists():
            require(host_matches(old))
            host_environment(main_process(UNITS[1]))
        # An idempotent retry still verifies the exact active release.
        drain=begin_drain(old,target)
        try:
            if host_matches(old) and supervised(main_process(UNITS[1])):
                reconcile(old,target,drain=drain,handover=True)
            else:
                check_release(old,target,drain)
        finally:
            if drain:
                health(old)
                clear_drain(drain)
        record(target.name,'already-active')
        return
    BACKUPS.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(not BACKUPS.is_symlink() and BACKUPS.stat().st_uid==os.geteuid() and not BACKUPS.stat().st_mode&0o077)
    # Preserve failed recovery evidence. Require operator review instead of
    # filling the disk or silently deleting a potentially required backup.
    phase='backup-capacity-review-three-incomplete'
    require(resuming or sum(category(p)=='incomplete-backup' for p in BACKUPS.iterdir())<3)
    dest=BACKUPS/(str(time.time_ns())+'-'+target.name)
    phase='backup-disk-check-two-db-copies-plus-1-GiB'
    size=sum(int(query(db,'select pg_database_size(current_database())')) for db in DATABASES)
    require(shutil.disk_usage(BACKUPS).free>2*size+1024**3)
    require(shutil.disk_usage(BASE).free>1024**3)
    phase='node24-docker-loopback-tools'
    require(run('node','-p','process.versions.node.split(".")[0]')=='24')
    require(run('docker','port','tradeastra-postgres','5432/tcp')=='127.0.0.1:5432')
    require(shutil.which('node')=='/usr/bin/node')
    for cmd in ['pg_dump','pg_restore','pg_dumpall','tar','curl','systemd-run','journalctl']:
        require(shutil.which(cmd))
    phase='systemd-hold-guard'
    for unit in UNITS:
        require('ConditionPathExists=!/opt/tradeastra/maintenance.hold' in run('systemctl','cat',unit))
    phase='schema-history-prefix'
    before=schema()
    if resuming:
        require(all((s+'\n').startswith(manifest(old)+'\n') for s in before))
    else:
        require(before==[manifest(old)]*2)
    require(all((manifest(target)+'\n').startswith(s+'\n') for s in before))
    phase='maintenance-preflight'
    record(target.name,'preflight')
    require((target/'deploy/gcp/maintenance.mjs').is_file())
    require('tradeastra_worker_ready' in (target/'dist/runtime/worker.js').read_text())
    if resuming:
        return rolling(old,target,BACKUPS/backup_name,True)
    if not held_resume and DROPIN.exists():
        require(host_matches(old) and supervised(main_process(UNITS[1])))
        phase='rolling-version-check'
        require(host_matches(target))
        if online_compatible(old,target):
            require(category(old)=='managed-release')
            return rolling(old,target,dest,False)
    # Keep compatibility with a supervised legacy owner-resume: it already
    # has the units held and cannot prove the active worker supports drain.
    if held_resume:
        drain=None
        if drain_capable(old):
            state=drain_state()
            require(state is not None)
            if state!='open':
                require(state==target.name and drain_capable(target))
                drain=state
    else:
        drain=begin_drain(old,target)
    try:
        check_release(old,target,drain)
        # Keep the pair independent of the potentially already switched symlink.
        phase='recovery-record'
        pending=BASE/'.recovery.tmp'
        pending.write_text(json.dumps([old.name,target.name,dest.name,
            hashlib.sha256(before[0].encode()).hexdigest(),hashlib.sha256(manifest(target).encode()).hexdigest()]))
        pending.replace(BASE/'.recovery')
    except BaseException:
        # A nonflat account or unresolved order defers activation without
        # stopping bots. Reopen only the exact drain after the unchanged
        # active runtime is verified, and never clear a recovery/hold fence.
        if drain and not HOLD.exists() and not (BASE/'.recovery').exists():
            require(CURRENT.resolve(strict=True)==old and schema()==before)
            health(old)
            clear_drain(drain)
        raise
    phase=stage='stop'
    try:
        stop()
        phase=stage='maintenance'
        check_release(old,target,drain)
        phase=stage='backup'
        backup(dest)
        phase=stage='migration'
        migrate(target)
        phase=stage='doctor'
        doctor(target)
        phase=stage='health'
        if drain:
            start(target,drain=drain)
            clear_drain(drain)
        else:
            start(target)
    except BaseException:
        stop()
        record(target.name,stage+'-failed-held')
        if (stage in ('migration','doctor','health') and schema()==before and manifest(old)==before[0]
                and (old/'deploy/gcp/maintenance.mjs').is_file()
                and 'tradeastra_worker_ready' in (old/'dist/runtime/worker.js').read_text()):
            try:
                check_release(old,target,drain)
                doctor(old)
                if drain:
                    start(old,target,drain=drain)
                    clear_drain(drain)
                else:
                    start(old)
                phase=stage+'-failed-rolled-back'
                record(target.name,'rolled-back')
                (BASE/'.recovery').unlink()
            except BaseException:
                stop()
                phase='rollback-failed-held'
                record(target.name,'rollback-failed-held')
        raise
    phase='activation-record'
    (BASE/'.recovery').unlink()
    record(target.name,'success')
    mark_success(dest)
    mark_success(target)
    phase='post-activation-retention'
    try:
        retain(target,old,dest)
    except Exception:
        # Health and reconciliation already passed. Do not repeat a migration
        # or roll back a healthy release because cleanup needs attention.
        record(target.name,'retention-review-required')
        print('activated with retention warning. Review managed storage before next release.',file=sys.stderr)

def recover(choice):
    global phase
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
    phase='recovery-backup-checksum'
    if choice=='target':
        require(re.fullmatch('[0-9]+-'+re.escape(attempt),backup_name))
        run('sha256sum','-c','SHA256SUMS',cwd=BACKUPS/backup_name)
    phase='recovery-exact-schema'
    release=old if choice=='previous' else target
    require(schema()==[manifest(release)]*2)
    legacy='tradeastra_worker_ready' not in (release/'dist/runtime/worker.js').read_text()
    require(not legacy or choice=='previous')
    phase='recovery-doctor'
    doctor(release)
    phase='recovery-reconciliation'
    drain=None
    if drain_capable(release):
        state=drain_state()
        require(state is not None)
        if state!='open':
            require(state==attempt and drain_capable(target) and drain_capable(old) and not legacy)
            drain=state
    check_release(release,target,drain)
    try:
        if drain:
            start(release,target,legacy,drain=drain)
            clear_drain(drain)
        else:
            start(release,target,legacy)
        record(release.name,'recovered-process-only-verify-scans' if legacy else 'recovered')
        (BASE/'.recovery').unlink()
    except BaseException:
        stop()
        raise

def held():
    require(HOLD.is_file() and not HOLD.is_symlink())
    for unit in UNITS:
        require('ConditionPathExists=!/opt/tradeastra/maintenance.hold' in run('systemctl','cat',unit))
        require(run('systemctl','show','-p','ActiveState','--value',unit)=='inactive')

def owner_config():
    path=ETC/'recovery-owner'
    require(path.is_file() and not path.is_symlink() and path.stat().st_uid==0 and not path.stat().st_mode&0o077)
    uid,tenant,member=path.read_text().split()
    require(uid==os.environ.get('SUDO_UID') and uid.isdecimal() and int(uid)>0)
    return int(uid),str(uuid.UUID(tenant)),str(uuid.UUID(member))

def confirm(symbol,client,count):
    require(re.fullmatch('[A-Z0-9_-]{1,40}',symbol) and re.fullmatch('[a-f0-9]{32}',client))
    require(sys.stdin.isatty())
    print('UNKNOWN historical intent on',symbol,'ending',client[-6:],flush=True)
    print('This stops',count,'running/paused TESTNET bots on the authorized account.')
    print('No cancellation, fill or financial adjustment. Attribution remains unknown. Permanent bot quarantine.')
    answer=getpass.getpass('Type QUARANTINE <full client ID> STOP '+str(count)+' to confirm: ')
    require(answer==f'QUARANTINE {client} STOP {count}')

def owner_action(choice,sha):
    require(re.fullmatch('[a-f0-9]{40}',sha))
    uid,tenant,member=owner_config()
    target=BASE/sha
    old=CURRENT.resolve(strict=True)
    require(CURRENT.is_symlink() and old.parent==BASE and target.resolve(strict=True)==target and old!=target)
    require(target.stat().st_uid==0 and not target.stat().st_mode&0o022 and (target/'RELEASE').read_text().strip()==sha)
    held()
    before=manifest(old)
    require(schema()==[before]*2 and (manifest(target)+'\n').startswith(before+'\n'))
    sql=target/'db/derivative-migrations/029-owner-quarantine.sql'
    require(sql.is_file() and not sql.is_symlink() and sql.stat().st_uid==0 and not sql.stat().st_mode&0o022)
    if choice=='--resume-held':
        record(sha,'owner-resume-validation')
        require(query('ta_paper',f"select ta_testnet.owner_resume_allowed({uid},'{tenant}','{member}','{sha}')")=='t')
        # Keep the original failed deployment record alongside its backup.
        prior=BASE/'.recovery'
        if prior.exists():
            shutil.copyfile(prior,BACKUPS/('before-owner-resume-'+str(time.time_ns())+'.json'))
        deploy(target,held_resume=True)
        return
    require(len(before.splitlines()) in (27,28))
    # Never pass operator data, client IDs or administrator credentials to the probe.
    rows=query('ta_paper',f"""select i.client_id,b.symbol,
      encode(sha256(convert_to(concat_ws(':',a.tenant_id,a.member_id,a.verified_venue_id,a.generation),'UTF8')),'hex'),
      (select count(*) from ta_testnet.bot x where (x.tenant_id,x.member_id)=(a.tenant_id,a.member_id)
        and x.state in ('running','paused'))
      from ta_testnet.intent i join ta_testnet.bot b on b.id=i.bot_id
      join ta_testnet.broker_account a on (a.tenant_id,a.member_id)=(i.tenant_id,i.member_id)
      where i.state='unknown' and i.tenant_id='{tenant}' and i.member_id='{member}' and a.verified_venue_id is not null""")
    client,symbol,key,total=rows.split('|')
    require(re.fullmatch('[0-9a-f]{64}',key))
    record(sha,'owner-confirmation-required')
    confirm(symbol,client,int(total))
    held()
    BACKUPS.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(not BACKUPS.is_symlink() and BACKUPS.stat().st_uid==os.geteuid() and not BACKUPS.stat().st_mode&0o077)
    require(shutil.disk_usage(BACKUPS).free>2*sum(int(query(db,'select pg_database_size(current_database())')) for db in DATABASES)+1024**3)
    record(sha,'owner-backup')
    backup(BACKUPS/('owner-'+str(time.time_ns())+'-'+sha))
    held()
    record(sha,'owner-identity-flatness-check')
    proof=reconcile(old,target,key)
    require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z',proof))
    held()
    # One atomic transaction. No migration ledger entries until normal deployment.
    statement=sql.read_text()+f"\nselect ta_testnet.owner_quarantine('{client}','{key}',{int(total)},{uid},'{sha}','{proof}');"
    record(sha,'owner-atomic-disposition-check')
    subprocess.run(['psql','-Xq','-1','-v','ON_ERROR_STOP=1','-d','ta_paper','-f','-'],
        input=statement.encode(),check=True,cwd=BASE,env=admin(),timeout=12,
        stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    record(sha,'owner-quarantine-committed-held')
    print('Owner disposition committed. Services remain held.')


def adopt():
    # Local root only. Changes the process host on the already activated
    # release, never picks a target, installs code, or migrates a database.
    global phase
    phase='adopt-supervisor'
    active=CURRENT.resolve(strict=True)
    require(CURRENT.is_symlink() and active.parent==BASE and category(active)=='managed-release')
    require(host_matches(active) and not HOLD.exists() and not (BASE/'.recovery').exists())
    require(run('systemctl','show','-p','NeedDaemonReload','--value',UNITS[1])=='no')
    require(str(HOST) in run('systemctl','show','-p','ExecStart','--value',UNITS[1]))
    initial_gate=drain_state()
    require(schema()==[manifest(active)]*2 and initial_gate in ('open',active.name))
    doctor(active)
    drain=begin_drain(active,active)
    require(drain==active.name)
    try:
        check_release(active,active,drain)
    except Exception:
        # A first preflight deferral may restore the unchanged open runtime.
        # An adoption retry after any post-restart failure entered with the
        # same release's closed gate. Never reopen it on a failed retry.
        if initial_gate=='open':
            health(active)
            clear_drain(drain)
        raise
    phase='adopt-worker-restart'
    require(not split_path_present(BASE/SPLIT_OWNER_MARKER))
    run('systemctl','restart',UNITS[1])
    wait_ready(active)
    host_environment(main_process(UNITS[1]))
    require(schema()==[manifest(active)]*2)
    check_release(active,active,drain)
    clear_drain(drain)
    record(active.name,'worker-host-installed')


# Root-only, same-release, narrowly scoped research flag reload. The receiver
# cannot invoke it. All existing venue checks are GET-only; no bot lifecycle commands.
SPOT_FLAG='TA_ONCHAIN_SPOT_PICKS'
SPOT_IDENTITY='917ffcbec0424fe891c81c0430dbf13d0b264bf6ce506256f205ebe6453102f0'

def spot_marker():
    return BASE/'.spot-config'

def spot_marker_present():
    p=spot_marker()
    return p.exists() or p.is_symlink()

def protected_spot_file(path):
    require(trusted_file(path) and not path.stat().st_mode&0o077 and path.stat().st_size<=1024**2)
    return path.read_bytes()

def sha_bytes(data):
    return hashlib.sha256(data).hexdigest()

def atomic_protected(path,data):
    # No persistent temporary inode, no symlink-following, no config output.
    if path.exists() or path.is_symlink():
        protected_spot_file(path)
    fd,tmp=tempfile.mkstemp(prefix='.'+path.name+'-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp,path)
        sync_directory(path.parent)
    finally:
        Path(tmp).unlink(missing_ok=True)

def sync_directory(directory):
    fd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def write_spot_marker(marker):
    atomic_protected(spot_marker(),json.dumps(marker,sort_keys=True,separators=(',',':')).encode())

def remove_spot_marker():
    protected_spot_file(spot_marker())
    spot_marker().unlink()
    sync_directory(BASE)

def read_spot_marker():
    marker=json.loads(protected_spot_file(spot_marker()))
    require(isinstance(marker,dict) and set(marker)=={'version','release','source','terms','backup','old','new','old_flag','prior_source_enabled','stage'})
    require(marker['version']==1 and re.fullmatch('[a-f0-9]{40}',marker['release'])
            and re.fullmatch('[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',marker['source'])
            and all(re.fullmatch('[a-f0-9]{64}',marker[k]) for k in ('terms','old','new'))
            and marker['old']!=marker['new'] and marker['old_flag'] in ('unset','0') and marker['prior_source_enabled'] is True
            and re.fullmatch('[0-9]+-'+marker['release'],marker['backup'])
            and marker['stage'] in ('intent','backup-verified','enabled-verified','rollback-verified'))
    return marker

def spot_release():
    active=CURRENT.resolve(strict=True)
    require(CURRENT.is_symlink() and active.parent==BASE and category(active)=='managed-release')
    require(host_matches(active) and not (BASE/'.rolling').exists() and not (BASE/'.rolling').is_symlink()
            and not (BASE/'.recovery').exists() and not (BASE/'.recovery').is_symlink()
            and not HOLD.is_symlink())
    # Both separately adopted root helpers must match this deployed artifact.
    for installed,name in ((Path(__file__).resolve(),'activate.py'),(Path('/usr/local/sbin/tradeastra-release'),'receive.py')):
        bundled=active/'deploy/gcp'/name
        require(trusted_file(installed) and trusted_file(bundled) and installed.read_bytes()==bundled.read_bytes())
    expected=manifest(active)
    require(re.search(r'^49:049-onchain-spot-read-board[.]sql:[a-f0-9]{64}$',expected,re.M)
            and schema()==[expected]*2)
    return active

def spot_source_condition(source,terms,stage):
    require(re.fullmatch('[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',source)
            and re.fullmatch('[a-f0-9]{64}',terms))
    require(stage in ('initial','fenced','activate','restore','active','recovery-active','recovery-fenced'))
    clauses={
        'initial':"enabled and lease is null and lease_until is null and last_success is null and partial is null "
                  "and (terms->>'startHour')::bigint>floor(extract(epoch from clock_timestamp()+interval '15 minutes')*1000) "
                  "and not exists(select 1 from ta.onchain_spot_quality q where q.scan_id=onchain_spot_scan.id and not q.revoked)",
        'fenced':"not enabled and lease is null and lease_until is null",
        'activate':"not enabled and lease is null and lease_until is null and "
                   "(terms->>'startHour')::bigint>floor(extract(epoch from clock_timestamp())*1000)",
        'restore':"not enabled and lease is null and lease_until is null",
        'active':"enabled",
        'recovery-active':"enabled",
        'recovery-fenced':"not enabled and lease is null and lease_until is null",
    }
    # Recovery may safely DISABLE the same exact grant even after it expires
    # or degrades; it still cannot re-enable a non-current grant.
    current="" if stage.startswith("recovery-") else """and valid_from<=clock_timestamp() and valid_until>clock_timestamp()
        and health in ('warming','ready') and reason is null
        and (terms->>'reviewedAt')::bigint<=floor(extract(epoch from clock_timestamp())*1000)
        and (terms->>'reviewedAt')::bigint>floor(extract(epoch from clock_timestamp())*1000)-2592000000
        and valid_until>=to_timestamp(((terms->>'startHour')::bigint+193*3600000::bigint)/1000.0)"""
    return f"""id='{source}'::uuid and not revoked {current}
        and terms->>'identity'='{SPOT_IDENTITY}'
        and terms->>'wireMode'='base-finalized-hour-slice.1'
        and (select count(*) from ta.onchain_spot_scan where not revoked)=1
        and encode(sha256(convert_to(terms::text,'UTF8')),'hex')='{terms}'
        and ({clauses[stage]})"""

def spot_source_ready(source,terms,stage='active'):
    condition=spot_source_condition(source,terms,stage)
    require(query('ta_paper',"select count(*)=1 from ta.onchain_spot_scan where "+condition)=='t')

def spot_source_change_sql(condition,enabled):
    # Every mutation uses the same transaction-scoped admission lock as the
    # protected source/quality operator. Separate statements give UPDATE a
    # fresh snapshot after lock acquisition. Never hold this lock across
    # service startup or provider calls; the durable marker blocks replacements.
    value='true' if enabled else 'false'
    return ("begin; set local lock_timeout='1s'; set local statement_timeout='5s'; select pg_advisory_xact_lock(42104859); "
            "with changed as (update ta.onchain_spot_scan set enabled="+value+" where "+condition+
            " returning id) select count(*)=1 from changed; commit;")

def spot_source_fence(source,terms):
    condition=spot_source_condition(source,terms,'initial')
    require(query('ta_paper',spot_source_change_sql(condition,False))=='t')
    # The existing immutable grant trigger clears lease and private projection.
    spot_source_ready(source,terms,'fenced')

def spot_source_enable(source,terms,stage):
    require(stage in ('activate','restore'))
    condition=spot_source_condition(source,terms,stage)
    require(query('ta_paper',spot_source_change_sql(condition,True))=='t')
    spot_source_ready(source,terms,'active')

def spot_source_revoked(marker):
    # Emergency operator revocation of exactly the pending source is safe:
    # old authority can never be restored and replacement is forbidden.
    source,terms=marker['source'],marker['terms']
    require(re.fullmatch('[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',source)
            and re.fullmatch('[a-f0-9]{64}',terms))
    return query('ta_paper',f"""select count(*)=1 from ta.onchain_spot_scan
        where id='{source}'::uuid and revoked and not enabled and lease is null and lease_until is null
          and (select count(*) from ta.onchain_spot_scan where not revoked)=0
          and encode(sha256(convert_to(terms::text,'UTF8')),'hex')='{terms}'""")=='t'

def spot_source_restore(marker):
    # Called only after proven original effective flag off. If the original
    # approved grant is already enabled, no mutation. Changed/revoked/expired
    # grant cannot be re-enabled, and uncertainty leaves marker and gate.
    if spot_source_revoked(marker):
        return
    source,terms=marker['source'],marker['terms']
    condition=spot_source_condition(source,terms,'active')
    if query('ta_paper',"select count(*)=1 from ta.onchain_spot_scan where "+condition)=='t':
        return
    spot_source_enable(source,terms,'restore')

def spot_source_recovery_fence(marker):
    # May have crashed after both flags were verified and source reenabled.
    # Under exact closed gate, fence the same approved grant first. The
    # existing trigger invalidates a lease even if one guarded read was begun.
    if spot_source_revoked(marker):
        return
    source,terms=marker['source'],marker['terms']
    condition=spot_source_condition(source,terms,'recovery-active')
    if query('ta_paper',"select count(*)=1 from ta.onchain_spot_scan where "+condition)=='t':
        require(query('ta_paper',spot_source_change_sql(condition,False))=='t')
    spot_source_ready(source,terms,'recovery-fenced')

def spot_file_flag(path):
    protected_spot_file(path)
    value=run('/usr/bin/node','-e',r"""
      const fs=require('node:fs'),{parseEnv}=require('node:util');
      const v=parseEnv(fs.readFileSync(process.argv[1],'utf8')).TA_ONCHAIN_SPOT_PICKS;
      if(v===undefined)process.stdout.write('unset');
      else if(v==='0'||v==='1')process.stdout.write(v);
      else process.exit(1);
    """,path,env={'PATH':'/usr/bin:/bin'})
    require(value in ('unset','0','1'))
    return value

def spot_config_state():
    runtime=ETC/'runtime.env'
    raw=protected_spot_file(runtime)
    require((ETC/'roles.env').exists())
    for name in ('roles.env','api.env','worker.env'):
        path=ETC/name
        if path.exists() or path.is_symlink():
            # Require all overrides absent, including a presently equal one.
            require(spot_file_flag(path)=='unset')
    value=spot_file_flag(runtime)
    return raw,value

def enable_spot_bytes(raw,value):
    # Only one simple assignment, or an absent key. Preserve every other byte.
    # Ambiguous quoting/export/multiline/duplicate key rejects rather than edits.
    require(value in ('unset','0'))
    lines=raw.splitlines(keepends=True)
    matches=[i for i,line in enumerate(lines) if re.match(rb'^\s*(?:export\s+)?TA_ONCHAIN_SPOT_PICKS\s*=',line)]
    if value=='0':
        require(len(matches)==1 and lines[matches[0]] in (b'TA_ONCHAIN_SPOT_PICKS=0\n',b'TA_ONCHAIN_SPOT_PICKS=0\r\n',b'TA_ONCHAIN_SPOT_PICKS=0'))
        i=matches[0]
        lines[i]=lines[i].replace(b'TA_ONCHAIN_SPOT_PICKS=0',b'TA_ONCHAIN_SPOT_PICKS=1')
        return b''.join(lines)
    require(not matches)
    return raw+(b'' if raw.endswith(b'\n') or not raw else b'\n')+b'TA_ONCHAIN_SPOT_PICKS=1\n'

def effective_spot_flag(proc,expected):
    values=[v.split(b'=',1)[1] for v in (proc/'environ').read_bytes().split(b'\0') if v.startswith(b'TA_ONCHAIN_SPOT_PICKS=')]
    require(values==([] if expected=='unset' else [expected.encode()]))

def process_starttime(proc):
    # /proc/PID/stat field 22 follows the parenthesized executable name.
    # A reused numeric PID must not count as the verified process.
    fields=(proc/'stat').read_text().rsplit(')',1)[1].split()
    require(len(fields)>19 and fields[19].isdecimal())
    return fields[19]

def spot_runtime_identity(active,exact_owner=False):
    api=main_process(UNITS[0])
    worker=main_process(UNITS[1])
    api_inv=run('systemctl','show','-p','InvocationID','--value',UNITS[0])
    worker_inv=run('systemctl','show','-p','InvocationID','--value',UNITS[1])
    require(all(re.fullmatch('[a-f0-9]{32}',v) for v in (api_inv,worker_inv)))
    require((api/'cwd').resolve(strict=True)==active)
    owner=worker_owner(worker,worker_inv)
    require(owner==active if exact_owner else equivalent(owner,active))
    children=(worker/'task'/worker.name/'children').read_text().split()
    require(len(children)==1 and children[0].isdecimal())
    child=worker.parent/children[0]
    require((child/'cwd').resolve(strict=True)==owner)
    return (api,api_inv,process_starttime(api),worker,worker_inv,process_starttime(worker),
            child,process_starttime(child),owner)

def verify_spot_runtime(active,expected,digest,exact_owner=False,drain=None):
    require(CURRENT.resolve(strict=True)==active and schema()==[manifest(active)]*2)
    data,flag=spot_config_state()
    require(sha_bytes(data)==digest and flag==expected)
    # Freeze all process identities BEFORE health/reconciliation, not after it.
    identity=spot_runtime_identity(active,exact_owner)
    api,_,_,worker,_,_,child,_,_=identity
    health(active)
    host_environment(worker)
    for process in (api,worker,child):
        effective_spot_flag(process,expected)
    if drain is not None:
        require(drain_state()==drain)
        check_release(active,active,drain)
    require(spot_runtime_identity(active,exact_owner)==identity and CURRENT.resolve(strict=True)==active
            and schema()==[manifest(active)]*2 and (drain is None or drain_state()==drain))
    return identity

def spot_backup_runtime(marker):
    dest=BACKUPS/marker['backup']
    require(dest.parent==BACKUPS and dest.resolve(strict=True)==dest and dest.stat().st_uid==os.geteuid()
            and not dest.stat().st_mode&0o077 and trusted_file(dest/'SHA256SUMS'))
    require(trusted_file(dest/'.cd-managed') and (dest/'.cd-managed').read_text()==dest.name)
    run('sha256sum','-c','SHA256SUMS',cwd=dest)
    config=dest/'config.tar'
    require(trusted_file(config))
    # Read exactly the one root-owned private member into memory, not extract
    # paths or restore unrelated settings/credentials.
    with tarfile.open(config,'r:') as archive:
        members=[m for m in archive.getmembers() if m.name in ('./runtime.env','runtime.env')]
        require(len(members)==1)
        m=members[0]
        require(m.isfile() and m.uid==os.geteuid() and not m.mode&0o077 and 0<m.size<=1024**2)
        raw=archive.extractfile(m).read()
    require(sha_bytes(raw)==marker['old'])
    return raw

def finish_spot(marker,stage):
    # Persist the independently verified result before opening admission.
    marker['stage']=stage
    write_spot_marker(marker)
    clear_drain(marker['release'])
    remove_spot_marker()
    record(marker['release'],'spot-config-'+stage)

def configure_onchain_spot(arg):
    # The exact protected source dry-run/apply precedes this separately
    # approved service-window operation. Only enable is permitted.
    global phase
    phase='spot-config-prerequisites'
    require(not spot_marker_present() and not HOLD.exists() and drain_state()=='open')
    source,terms=arg.split(':')
    active=spot_release()
    raw,old_flag=spot_config_state()
    verify_spot_runtime(active,old_flag,sha_bytes(raw))
    if old_flag=='1':
        spot_source_ready(source,terms,'active')
        record(active.name,'spot-config-already-enabled')
        print('spot config already enabled')
        return
    spot_source_ready(source,terms,'initial')
    updated=enable_spot_bytes(raw,old_flag)
    BACKUPS.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(not BACKUPS.is_symlink() and BACKUPS.stat().st_uid==os.geteuid() and not BACKUPS.stat().st_mode&0o077
            and sum(category(p)=='incomplete-backup' for p in BACKUPS.iterdir())<3)
    size=sum(int(query(db,'select pg_database_size(current_database())')) for db in DATABASES)
    require(shutil.disk_usage(BACKUPS).free>2*size+1024**3)
    marker=dict(version=1,release=active.name,source=source,terms=terms,backup=str(time.time_ns())+'-'+active.name,
                old=sha_bytes(raw),new=sha_bytes(updated),old_flag=old_flag,prior_source_enabled=True,stage='intent')
    # Intent exists BEFORE any gate mutation, so even a killed operator blocks
    # all regular deployment/adoption until explicit recovery.
    write_spot_marker(marker)
    phase='spot-config-flat-preflight'
    try:
        drain=begin_drain(active,active)
        require(drain==active.name)
        check_release(active,active,drain)
    except Exception:
        # Standard release semantics: restore exact unchanged healthy runtime
        # only when no configuration or service change occurred.
        verify_spot_runtime(active,old_flag,marker['old'])
        require(drain_state() in ('open',active.name) and not HOLD.exists())
        if drain_state()==active.name:
            clear_drain(active.name)
        remove_spot_marker()
        raise
    phase='spot-config-source-fence'
    spot_source_fence(source,terms)
    phase='spot-config-backup'
    backup(BACKUPS/marker['backup'])
    require(spot_backup_runtime(marker)==raw)
    marker['stage']='backup-verified'
    write_spot_marker(marker)
    phase='spot-config-stop-flat'
    require(drain_state()==active.name)
    stop()
    check_release(active,active,drain)
    require(spot_config_state()==(raw,old_flag))
    spot_source_ready(source,terms,'activate')
    phase='spot-config-atomic-flag'
    atomic_protected(ETC/'runtime.env',updated)
    require(spot_config_state()==(updated,'1'))
    phase='spot-config-doctor'
    doctor(active)
    phase='spot-config-start'
    start(active,drain=drain)
    phase='spot-config-verify'
    identity=verify_spot_runtime(active,'1',marker['new'],True,drain)
    # No provider read until the exact verified API/worker/child are still
    # present immediately before bounded advisory-locked enable.
    require(spot_runtime_identity(active,True)==identity and drain_state()==drain)
    spot_source_enable(source,terms,'activate')
    # The gated scanner cannot claim/read while this exact deployment gate
    # remains closed. Re-prove the same processes through the SQL enable.
    try:
        require(drain_state()==drain)
        post=verify_spot_runtime(active,'1',marker['new'],True,drain)
        require(post==identity and spot_runtime_identity(active,True)==identity and drain_state()==drain)
        spot_source_ready(source,terms,'active')
    except Exception:
        # Do not reopen admission or pretend a replacement PID was verified.
        # Exact revoke may already have fenced the source; never reenable it.
        require(drain_state()==drain)
        spot_source_recovery_fence(marker)
        raise
    require(drain_state()==drain)
    mark_success(BACKUPS/marker['backup'])
    finish_spot(marker,'enabled-verified')
    print('spot config enabled')

def recover_onchain_spot():
    # Explicit local admin with reviewed marker. No blind retry or gate
    # clearing. A pending backup-stage operation recovers original config.
    global phase
    phase='spot-config-recovery-marker'
    marker=read_spot_marker()
    active=spot_release()
    require(active.name==marker['release'])
    gate=drain_state()
    require(gate in ('open',active.name))
    stage=marker['stage']
    if stage=='intent':
        # An interrupted preflight cannot have changed config/services.
        require(not HOLD.exists())
        verify_spot_runtime(active,marker['old_flag'],marker['old'])
        spot_source_restore(marker)
        if gate==active.name:
            clear_drain(gate)
        remove_spot_marker()
        record(active.name,'spot-config-preflight-recovered')
        return
    if gate=='open':
        # Opening admission happens only after verified status persisted.
        # Do not stop a live bot or mutate configuration in this branch.
        require(stage in ('enabled-verified','rollback-verified') and not HOLD.exists())
        expected='1' if stage=='enabled-verified' else marker['old_flag']
        verify_spot_runtime(active,expected,marker['new'] if expected=='1' else marker['old'],True)
        remove_spot_marker()
        record(active.name,'spot-config-receipt-recovered')
        return
    if stage=='rollback-verified':
        require(not HOLD.exists())
        verify_spot_runtime(active,marker['old_flag'],marker['old'],True,gate)
        spot_source_restore(marker)
        finish_spot(marker,'rollback-verified')
        return
    phase='spot-config-recovery-backup'
    previous=spot_backup_runtime(marker)
    current,flag=spot_config_state()
    require(sha_bytes(current) in (marker['old'],marker['new'])
            and flag in (marker['old_flag'],'1') and drain_state()==active.name)
    # Re-prove flatness before touching any process, including after a crash.
    check_release(active,active,gate)
    spot_source_recovery_fence(marker)
    phase='spot-config-recovery-stop'
    stop()
    check_release(active,active,gate)
    phase='spot-config-recovery-original'
    atomic_protected(ETC/'runtime.env',previous)
    require(spot_config_state()==(previous,marker['old_flag']))
    doctor(active)
    start(active,drain=gate)
    verify_spot_runtime(active,marker['old_flag'],marker['old'],True,gate)
    spot_source_restore(marker)
    require(drain_state()==gate)
    finish_spot(marker,'rollback-verified')
    print('spot config original restored')


def main():
    global phase
    os.umask(0o077)
    require(os.geteuid()==0 and len(sys.argv) in (2,3))
    command=sys.argv[1]
    if command in ('--configure-onchain-spot','--recover-spot-config'):
        require(len(sys.argv)==(3 if command=='--configure-onchain-spot' else 2))
        phase='exclusive-lock'
        with acquire_release_lock() as lock:
            phase='split-mode-fence';require(legacy_split_absent(BASE))
            if command=='--configure-onchain-spot':
                configure_onchain_spot(sys.argv[2])
            else:
                recover_onchain_spot()
        return
    require(not spot_marker_present())
    if command in ('--recover','--owner-resolve','--resume-held','--adopt-worker-host'):
        require(len(sys.argv)==(2 if command=='--adopt-worker-host' else 3))
        phase='exclusive-lock'
        with acquire_release_lock() as lock:
            phase='split-mode-fence';require(legacy_split_absent(BASE))
            require(not spot_marker_present() and not (BASE/'.rolling').exists())
            phase='recovery-history-backup-and-authority'
            if command=='--adopt-worker-host':
                adopt()
            elif command=='--recover':
                recover(sys.argv[2])
            else:
                owner_action(command,sys.argv[2])
        return
    require(re.fullmatch('[a-f0-9]{40}',command))
    phase='exclusive-lock'
    if len(sys.argv)==3:
        match=re.fullmatch('--release-lock-fd=([1-9][0-9]{0,3})',sys.argv[2]);require(match is not None)
        held_lock=inherited_release_lock(int(match.group(1)))
    else:held_lock=acquire_release_lock()
    with held_lock:
        phase='split-mode-fence';require(legacy_split_absent(BASE))
        deploy(BASE/command)
        print("activated "+command)

if __name__=='__main__':
    try:
        main()
    except Exception:
        outcome='failed'
        if HOLD.exists() and phase!='split-mode-fence' and not split_path_present(BASE/SPLIT_OWNER_MARKER):
            try:
                held()
                outcome='maintenance-held'
            except Exception:
                outcome='failed hold-present-check-service-state'
        try:
            run('logger','-t','tradeastra-cd','--',outcome+' phase='+phase)
        except Exception:
            pass
        sys.exit(outcome+' phase='+phase+' inspect tradeastra-cd journal and current release before retrying')
