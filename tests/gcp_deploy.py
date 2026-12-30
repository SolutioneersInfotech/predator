import io
import hashlib
import re
import json
import os
import textwrap
import runpy
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'deploy/gcp'))
import activate as cd
import receive

class HelperPins(unittest.TestCase):
    def test_reviewed_helper_installer_hash_pins_match_source(self):
        root=Path(__file__).resolve().parents[1]
        docs=(root/'docs/runtime/GCP-CD.md').read_text()
        for name in ('activate.py','receive.py','worker-host.mjs','rolling-worker.conf'):
            matches=re.findall(r'^([a-f0-9]{64})  '+re.escape(name)+r'$',docs,re.MULTILINE)
            self.assertEqual(matches,[hashlib.sha256((root/'deploy/gcp'/name).read_bytes()).hexdigest()])


class Approval(unittest.TestCase):
    def setUp(self):
        self.workflow=(Path(__file__).resolve().parents[1]/'.github/workflows/gcp-release.yml').read_text()
        block=self.workflow.split('      - name: Verify maintenance approval\n')[1]
        code=block.split('        run: |\n',1)[1].split('\n      - ',1)[0]
        self.script=compile(textwrap.dedent(code),'approval-gate','exec')
        self.rule=dict(type='required_reviewers',prevent_self_review=False,
                       reviewers=[dict(type='User',reviewer=dict(id=17))])
        self.env=dict(name='gcp-india-maintenance',id=42,protection_rules=[self.rule])
        self.review=dict(state='approved',user=dict(type='User',id=17),
                         environments=[dict(name=self.env['name'],id=42)])
        self.history=[self.review]
        self.enterContext(patch.dict(os.environ,GITHUB_REPOSITORY='owner/repo',
                                    GITHUB_ACTOR_ID='17',GITHUB_RUN_ID='123'))

    def verify(self,reason=None):
        def api(args,**options):
            self.assertEqual(args[:2],['gh','api'])
            return json.dumps({'repos/owner/repo/environments/gcp-india-maintenance':self.env,
                'repos/owner/repo/actions/runs/123/approvals':self.history}[args[2]])
        with patch('subprocess.check_output',side_effect=api),patch('sys.stdout',new_callable=io.StringIO) as out:
            if reason is None:
                exec(self.script,{})
                self.assertIn('Verified maintenance approval',out.getvalue())
            else:
                with self.assertRaises(SystemExit):
                    exec(self.script,{})
                self.assertIn('::error::'+reason,out.getvalue())

    def test_explicit_self_approval_and_separate_reviewer(self):
        self.verify()
        self.rule['prevent_self_review']=True
        self.verify('Environment does not allow self-review')
        os.environ['GITHUB_ACTOR_ID']='18'
        self.verify()

    def test_wrong_identity_or_missing_protection(self):
        self.review['user']['id']=18
        self.verify('Approval does not match')
        self.rule['reviewers']=[]
        self.verify('Assign the authorized')
        self.env['protection_rules']=[]
        self.verify('Configure required')

    def test_wrong_environment_rejection_and_no_approval(self):
        self.history=[]
        self.verify('Missing or conflicting')
        self.history=[self.review,dict(self.review,state='rejected')]
        self.verify('Missing or conflicting')
        self.history=[self.review]
        self.review['environments'][0]['id']=43
        self.verify('Missing or conflicting')

    def test_api_failure_is_sanitized(self):
        with patch('subprocess.check_output',side_effect=OSError('sensitive detail')),patch('sys.stdout',new_callable=io.StringIO) as out:
            with self.assertRaises(SystemExit):
                exec(self.script,{})
            self.assertIn('::error::Cannot read maintenance environment',out.getvalue())
            self.assertNotIn('sensitive detail',out.getvalue())

    def receipt(self,stdout,status=0,stderr=b''):
        sha='a'*40
        # Execute the workflow pipeline itself. Only the SSH transport is replaced.
        shell=textwrap.dedent(self.workflow.split('          # Keep SSH stdout')[1].split('\n',1)[1])
        self.assertIn('set -euo pipefail',self.workflow.rsplit('        run: |',1)[1])
        prefix="""set -euo pipefail
fail() { echo "::error::$1"; exit 1; }
gcloud() {
    cat >/dev/null
    cat fixture
    cat diagnostic >&2
    return "$SSH_STATUS"
}
"""
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            (root/'fixture').write_bytes(stdout)
            (root/'diagnostic').write_bytes(stderr)
            (root/'release.tgz').write_bytes(b'opaque')
            summary=root/'summary'
            result=subprocess.run(['bash','-c',prefix+shell],cwd=root,capture_output=True,timeout=5,
                env=dict(SHA=sha,SSH_STATUS=str(status),VM='vm',ZONE='zone',INSTANCE_ID='1',
                         PROJECT='project',HOME=directory,DIGEST='digest',proof='opaque',
                         GITHUB_STEP_SUMMARY=str(summary)))
            self.assertNotIn(b'opaque',result.stdout+result.stderr)
            self.assertEqual(summary.exists(),result.returncode==0)
            if summary.exists():
                self.assertEqual(summary.read_text(),'Activated verified release '+sha+'\n')
            return result

    def test_workflow_accepts_one_receipt_with_transport_framing(self):
        receipt=b'activated '+b'a'*40
        noise=(b'Generating public/private rsa key pair.\nYour identification has been saved in /opaque\n'
               b'Your public key has been saved in /opaque.pub\nThe key fingerprint is:\nSHA256:opaque runner\n'
               b"The key's randomart image is:\n+---[RSA 3072]----+\n|   .B.  |\n+----[SHA256]-----+\n")
        for stdout in (receipt,receipt+b'\n',b'\r\n'+receipt+b'\r\n',noise+receipt+b'\nWARNING: opaque\n'):
            with self.subTest(length=len(stdout)):
                result=self.receipt(stdout,stderr=b'verified-staged '+b'a'*40+b'\nopaque')
                self.assertEqual(result.returncode,0,result.stderr)

    def test_workflow_rejects_ambiguous_or_untrusted_output(self):
        valid=b'activated '+b'a'*40+b'\n'
        wrong=b'activated '+b'b'*40+b'\n'
        for stdout in (b'',b'verified-staged '+b'a'*40,b'maintenance-held',wrong,valid+valid,
                       valid+wrong,valid+b'activated opaque',valid+b'maintenance-held',
                       b'WARNING: '+valid,b' '+valid,valid.rstrip()+b' opaque',valid+b'\r',
                       valid+b'\x00',b'\x1b[32m'+valid,b'opaque\n'+valid,b' '*65537+valid):
            with self.subTest(length=len(stdout)):
                result=self.receipt(stdout,stderr=valid)
                self.assertNotEqual(result.returncode,0)
                self.assertIn(b'Activation receipt rejected',result.stderr)
                self.assertLess(len(result.stdout+result.stderr),350)
        self.assertNotEqual(self.receipt(valid,status=255).returncode,0)

    def test_receiver_failure_does_not_echo_exception_or_input(self):
        with patch('os.geteuid',side_effect=OSError('sensitive payload')),patch('subprocess.run') as logger,patch('sys.stderr',new_callable=io.StringIO) as err:
            with self.assertRaisesRegex(SystemExit,'failed phase=lock') as failure:
                runpy.run_path(receive.__file__,run_name='__main__')
        self.assertNotIn('sensitive payload',str(failure.exception)+err.getvalue())
        self.assertEqual(logger.call_args.args[0],['/usr/bin/logger','-t','tradeastra-cd','--','receiver outcome=failed phase=lock'])

    def test_receiver_journal_fixed_phase_redacts_exception_and_logger_failures(self):
        # Inject exceptions, never run the metadata/OIDC or staging calls.
        for phase in sorted(receive.PHASES):
            with (self.subTest(phase=phase),patch.object(receive,'phase',phase),patch.object(receive,'main',side_effect=RuntimeError('private-fixture')),
                  patch('subprocess.run') as logger,patch('sys.stdout',new_callable=io.StringIO) as out):
                with self.assertRaisesRegex(SystemExit,'failed phase='+re.escape(phase)) as failure:
                    receive.run_receiver()
                self.assertEqual(out.getvalue(),'')
                self.assertNotIn('private-fixture',str(failure.exception))
                logger.assert_called_once_with(['/usr/bin/logger','-t','tradeastra-cd','--','receiver outcome=failed phase='+phase],
                    stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=2,check=False,
                    env={'PATH':'/usr/bin:/bin'})
        with patch.object(receive,'phase','private-fixture'),patch('subprocess.run',side_effect=OSError('private-fixture')) as logger:
            receive.log_phase('private-fixture')
            self.assertEqual(logger.call_args.args[0][-1],'receiver outcome=failed phase=unknown')
        with (patch.object(receive,'phase','release-header'),patch.object(receive,'main',side_effect=ValueError('private-fixture')),
              patch('subprocess.run',side_effect=subprocess.TimeoutExpired('logger',2))):
            with self.assertRaisesRegex(SystemExit,'failed phase=release-header'):
                receive.run_receiver()

    def test_approval_precedes_cloud_access(self):
        deploy=self.workflow.split('\n  deploy:\n')[1]
        self.assertIn('environment: gcp-india-maintenance',deploy)
        self.assertIn("if: vars.TA_CD_ENABLED == 'true'",deploy)
        self.assertLess(deploy.index('Verify maintenance approval'),deploy.index('google-github-actions/auth@'))

class OwnerMaintenance(unittest.TestCase):
    def test_confirmation_binds_exact_intent_and_stop_count(self):
        client='a'*32
        with patch('sys.stdin.isatty',return_value=True), patch('sys.stdout',new_callable=io.StringIO) as output:
            for answer in ('','QUARANTINE '+'b'*32+' STOP 1',f'QUARANTINE {client} STOP 2'):
                with patch('getpass.getpass',return_value=answer),self.assertRaises(RuntimeError):
                    cd.confirm('DOGEUSD',client,1)
            with patch('getpass.getpass',return_value=f'QUARANTINE {client} STOP 1'):
                cd.confirm('DOGEUSD',client,1)
            self.assertNotIn(client,output.getvalue())

    def test_probe_diagnostics_are_allowlisted(self):
        for raw,code in [(b'MAINTENANCE_PENDING_STOP\n','MAINTENANCE_PENDING_STOP'),
                         (b'MAINTENANCE_PENDING_STOP private','MAINTENANCE_CHECK_FAILED')]:
            failed=cd.subprocess.CalledProcessError(1,'node',output=raw)
            with patch.object(cd,'run',side_effect=failed),patch.object(cd,'record') as record:
                with self.assertRaisesRegex(RuntimeError,'^'+code+'$'):
                    cd.reconcile(cd.BASE,cd.BASE/'release')
                record.assert_called_once_with('release',code)

    def test_hold_and_inactive_units_mandatory(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(cd,'HOLD',Path(tmp)/'hold'):
            with self.assertRaises(RuntimeError):
                cd.held()
            cd.HOLD.touch()
            guard='ConditionPathExists=!/opt/tradeastra/maintenance.hold'
            with patch.object(cd,'run',side_effect=[guard,'inactive',guard,'active']),self.assertRaises(RuntimeError):
                cd.held()
            with patch.object(cd,'run',side_effect=[guard,'inactive',guard,'inactive']):
                cd.held()

class Retention(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.backups=self.root/'backups'
        self.backups.mkdir(mode=0o700)
        self.enterContext(patch.object(receive,'ROOT',self.root))
        self.enterContext(patch.multiple(cd,BASE=self.root,BACKUPS=self.backups,CURRENT=self.root/'current'))

    def make(self,n,backup=False,success=True):
        sha=f'{n:040x}'
        directory=self.backups/(str(n)+'-'+sha) if backup else self.root/sha
        directory.mkdir(mode=0o700)
        (directory/'.cd-managed').write_text(directory.name)
        if success:
            cd.mark_success(directory)
            os.utime(directory/'cd-success',(n,n))
        return directory

    def stage(self,n):
        path=self.root/'staging'
        path.mkdir(exist_ok=True)
        sha=f'{n:040x}'
        (path/'RELEASE').write_text(sha)
        receive.publish(path,sha)
        return self.root/sha

    def test_stage_capacity_counts_only_managed_incomplete(self):
        for n in range(10,16):
            legacy=self.root/f'{n:040x}'
            legacy.mkdir()
            self.assertEqual(cd.category(legacy),'legacy')
        targets=[self.stage(n) for n in range(4)]
        self.assertTrue(all(cd.category(t)=='incomplete-stage' for t in targets))
        with self.assertRaises(ValueError):
            self.stage(5)
        self.stage(1)  # same SHA can still be compared and resumed
        self.assertFalse((targets[1]/'cd-success').exists())
        cd.mark_success(targets[0])
        self.stage(5)

    def test_receiver_capacity_failure_journal_and_no_receipt(self):
        targets=[self.stage(n) for n in range(4)]
        with (patch.object(receive,'phase','staging-capacity-check-four-incomplete'),
              patch.object(receive,'main',side_effect=lambda:self.stage(5)),
              patch('subprocess.run') as logger,patch('sys.stdout',new_callable=io.StringIO) as out):
            with self.assertRaisesRegex(SystemExit,'failed phase=staging-capacity-check-four-incomplete'):
                receive.run_receiver()
            self.assertEqual(out.getvalue(),'')
            self.assertEqual(logger.call_args.args[0][-1],
                             'receiver outcome=failed phase=staging-capacity-check-four-incomplete')
        self.assertTrue(all(cd.category(t)=='incomplete-stage' for t in targets))
        self.assertFalse((self.root/f'{5:040x}').exists())

    def test_symlink_and_writable_target_refused(self):
        target=self.stage(3)
        secret=self.root/'other'
        secret.write_text('unchanged')
        (target/'cd-success').symlink_to(secret)
        with self.assertRaises(RuntimeError):
            cd.mark_success(target)
        with self.assertRaises(ValueError):
            self.stage(3)
        self.assertEqual(cd.category(target),'incomplete-stage')
        (target/'cd-success').unlink()
        target.chmod(0o777)
        with self.assertRaises(ValueError):
            self.stage(3)

    def test_retention_protects_recovery_and_unmanaged_paths(self):
        releases=[self.make(n) for n in range(12)]
        sets=[self.make(n,True) for n in range(12)]
        cd.CURRENT.symlink_to(releases[0])
        owner=self.backups/('owner-42-'+'b'*40)
        manual=self.backups/('42-'+'c'*40)
        legacy=self.root/('d'*40)
        for path in (owner,manual,legacy):
            path.mkdir()
            (path/'cd-success').touch()
        self.assertEqual([cd.category(p) for p in (owner,manual,legacy)],
                         ['owner-resolution','manual-recovery','legacy'])
        incomplete=self.make(16,True,False)
        stage=self.make(16,False,False)
        (self.backups/'before-owner-resume-1.json').write_text(json.dumps(
            [releases[2].name,releases[3].name,sets[3].name,'old','new']))
        cd.retain(releases[0],releases[1],sets[0])
        for p in [*releases[:4],*releases[-3:],sets[0],sets[1],sets[3],*sets[-5:],owner,manual,legacy,incomplete,stage]:
            self.assertTrue(p.exists())
        self.assertFalse(releases[4].exists())
        self.assertFalse(sets[4].exists())

    def test_verified_stage_is_not_an_activation_receipt(self):
        target=self.make(1,success=False)
        cd.CURRENT.symlink_to(target)
        lock=self.enterContext(receive.acquire(self.root/'lock'))
        out=self.enterContext(patch('sys.stdout',new_callable=io.StringIO))
        self.enterContext(patch('sys.stderr',new_callable=io.StringIO))
        run=self.enterContext(patch('subprocess.run'))
        diagnostics=self.enterContext(patch.object(receive,'log_phase'))
        (self.root/'maintenance.hold').touch()
        run.return_value.stdout=b'inactive'
        with self.assertRaisesRegex(SystemExit,'maintenance-held staged-only'):
            receive.activate(target.name,lock)
        self.assertEqual(run.call_count,2)
        diagnostics.assert_called_with('maintenance-held')
        run.return_value.stdout=b'active'
        with self.assertRaisesRegex(SystemExit,'check-service-state'):
            receive.activate(target.name,lock)
        diagnostics.assert_called_with('hold-state-unverified')
        (self.root/'maintenance.hold').unlink()
        (self.root/'.recovery').touch()
        with self.assertRaisesRegex(SystemExit,'unresolved recovery'):
            receive.activate(target.name,lock)
        diagnostics.assert_called_with('staged-only-unresolved-recovery')
        (self.root/'.recovery').unlink()
        run.return_value.returncode=1
        with self.assertRaisesRegex(SystemExit,'activation unconfirmed'):
            receive.activate(target.name,lock)
        diagnostics.assert_called_with('activation-unconfirmed')
        run.return_value.returncode=0
        run.return_value.stdout=b''
        with patch.object(receive,'main',side_effect=lambda:receive.activate(target.name,lock)):
            with self.assertRaisesRegex(SystemExit,'failed phase=activation-receipt'):
                receive.run_receiver()
        diagnostics.assert_called_with('failed')
        self.assertEqual(out.getvalue(),'')
        run.return_value.stdout=('activated '+target.name+'\n').encode()
        receive.activate(target.name,lock)
        self.assertEqual(out.getvalue(),'activated '+target.name+'\n')
        diagnostics.assert_called_with('activated')

    def test_package_cannot_assert_own_success(self):
        for name in ('cd-success','.cd-managed'):
            archive=self.root/'forged.tgz'
            with tarfile.open(archive,'w:gz') as bundle:
                bundle.addfile(tarfile.TarInfo(name),io.BytesIO())
            with self.assertRaises(ValueError):
                receive.unpack(archive,self.root/('unpack-'+name),'a'*40)

class Compatibility(unittest.TestCase):
    def test_restrict_online_changes_and_worker_equivalence(self):
        with tempfile.TemporaryDirectory() as root:
            old,new=Path(root)/'a',Path(root)/'b'
            for path in (old,new):
                for folder in ('db/migrations','dist/runtime','src/runtime','contracts','node_modules'):
                    (path/folder).mkdir(parents=True)
                for f in ('package.json','package-lock.json','dist/runtime/worker.js','db/migrations/001-start.sql'):
                    (path/f).touch()
            (new/'dist/runtime/api.js').write_text('different')
            self.assertTrue(cd.equivalent(old,new))
            (new/'dist/runtime/worker.js').write_text('changed')
            cd.equivalent.cache_clear()
            self.assertFalse(cd.equivalent(old,new))
            migration=new/'db/migrations/002-online-add-label.sql'
            migration.write_text('ALTER TABLE ta.example ADD COLUMN label text NULL;')
            self.assertTrue(cd.online_compatible(old,new))
            for unsafe in ('ALTER TABLE ta.example ADD COLUMN label text NOT NULL;',
                           'ALTER TABLE ta.example ADD COLUMN label text NULL; DROP TABLE ta.example;',
                           'ALTER TABLE ta_testnet.bot ADD COLUMN label text NULL;'):
                migration.write_text(unsafe)
                self.assertFalse(cd.online_compatible(old,new))

    def test_worker_environment_accepts_only_pinned_systemd_log_namespace(self):
        # Run the real Node comparison against isolated /proc-like bytes and
        # protected fixture env files. Never read a real process environment.
        import shutil
        node=shutil.which('node')
        self.assertIsNotNone(node)
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            host=root/'worker-host.mjs'
            host.write_text('// fixture')
            proc=root/'process'
            (proc/'fd').mkdir(parents=True)
            (proc/'fd/3').symlink_to(host)
            (proc/'cmdline').write_bytes(b'/usr/bin/node\0'+os.fsencode(host)+b'\0')
            runtime=root/'runtime.env'
            roles=root/'roles.env'
            worker=root/'worker.env'
            for file,contents in [(runtime,'TA_PROFILE=gcp-loopback\n'),(roles,'FIXTURE_SCOPE=example\n'),(worker,'FIXTURE_SCOPE=worker\n')]:
                file.write_text(contents)
                file.chmod(0o600)
            actual_run=cd.run
            def local_node(*args,**kwargs):
                self.assertEqual(args[0],'/usr/bin/node')
                return actual_run(node,*args[1:],cwd=root,**kwargs)
            original={'TA_PROFILE':'gcp-loopback','FIXTURE_SCOPE':'worker','LOG_NAMESPACE':'tradeastra','INVOCATION_ID':'fixture'}
            def compare(active,explicit=''):
                worker.write_text('FIXTURE_SCOPE=worker\n'+explicit)
                (proc/'environ').write_bytes(b'\0'.join(os.fsencode(k+'='+v) for k,v in active.items())+b'\0')
                cd.host_environment(proc)
            with patch.multiple(cd,BASE=root,ETC=root,HOST=host),patch.object(cd,'run',side_effect=local_node):
                compare(original)  # systemd adds exactly tradeastra, no config declaration
                compare(original,'LOG_NAMESPACE=tradeastra\n')
                for active,explicit in [
                    ({**original,'LOG_NAMESPACE':'other'},''),
                    ({**original,'LOG_NAMESPACE':'other'},'LOG_NAMESPACE=other\n'),
                    (original,'LOG_NAMESPACE=other\n'),
                    ({k:v for k,v in original.items() if k!='LOG_NAMESPACE'},''),
                    ({**original,'UNEXPECTED_ENV':'unexpected'},''),
                    ({**original,'TA_PROFILE':'different'},''),
                    ({**original,'FIXTURE_SCOPE':'example'},'')]:
                    with self.subTest(active=active,explicit=explicit),self.assertRaises(subprocess.CalledProcessError):
                        compare(active,explicit)

    def test_stale_receipt_or_two_children_never_confirms_transfer(self):
        with tempfile.TemporaryDirectory() as temp,patch.object(cd,'run') as journal:
            root=Path(temp)
            release=root/('a'*40)
            release.mkdir()
            parent=root/'123'
            (parent/'task/123').mkdir(parents=True)
            (parent/'cwd').symlink_to(release)
            (root/'888').mkdir()
            (root/'888/cwd').symlink_to(release)
            children=parent/'task/123/children'
            with patch.object(cd,'BASE',root):
                journal.return_value='tradeastra_worker_owner '+release.name+' 888'
                children.write_text('999 888')
                with self.assertRaises(RuntimeError):cd.worker_owner(parent,'id')
                children.write_text('888')
                self.assertEqual(cd.worker_owner(parent,'id'),release)
                journal.return_value='tradeastra_worker_owner '+release.name+' 999'
                with self.assertRaises(RuntimeError):cd.worker_owner(parent,'id')


class Deployment(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root=Path(temp.name)
        self.old=root/('a'*40)
        self.new=root/('b'*40)
        for release in [self.old,self.new]:
            for name in ['deploy/gcp/maintenance.mjs','dist/runtime/worker.js']:
                path=release/name
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_text('tradeastra_worker_ready')
        (root/'current').symlink_to(self.old)
        self.enterContext(patch.multiple(cd,BASE=root,CURRENT=root/'current',HOLD=root/'hold',BACKUPS=root/'backup'))
        self.enterContext(patch('shutil.disk_usage',return_value=type('Disk',(),{'free':10**10})))
        self.enterContext(patch('shutil.which',return_value='/usr/bin/node'))
        for name in ['record','run','query','backup','schema','manifest','migrate','doctor','health','reconcile','prune']:
            self.enterContext(patch.object(cd,name))
        self.enterContext(patch('time.sleep'))
        cd.run.side_effect=lambda *a,**kw:{'node':'24','docker':'127.0.0.1:5432','systemctl':
            'ConditionPathExists=!/opt/tradeastra/maintenance.hold' if a[1]=='cat' else 'inactive'}.get(a[0],'')
        cd.query.return_value='1024'
        cd.schema.return_value=['schema']*2
        cd.manifest.return_value='schema'
        cd.backup.side_effect=lambda path:path.mkdir()

    def install_drain(self,old=True,target=True):
        for release,enabled in [(self.old,old),(self.new,target)]:
            if enabled:
                (release/'deploy/gcp/entry-drain-v1').write_text('testnet-entry-admission-v1\n')
        self.gate='open'
        def query(database,sql):
            if 'pg_database_size' in sql:return '1024'
            if "to_regclass('ta_testnet.release_admission')" in sql:return 't'
            if "coalesce(attempt_sha,'open')" in sql:return self.gate
            if "set attempt_sha=null" in sql:
                if self.gate!=self.new.name:return ''
                self.gate='open';return 'true'
            if "set attempt_sha='" in sql:
                self.gate=self.new.name;return self.gate
            self.fail("unexpected deployment database query")
        cd.query.side_effect=query

    def rolling_setup(self,change=True):
        self.install_drain()
        (self.old/'.cd-managed').write_text(self.old.name)
        cd.mark_success(self.old)
        self.enterContext(patch.object(cd,'DROPIN',self.old/'.cd-managed'))
        for name in ('host_matches','supervised','ensure_supervisor','main_process','host_environment','overlap_capacity'):
            self.enterContext(patch.object(cd,name,return_value=True))
        self.enterContext(patch.object(cd,'equivalent',return_value=not change))
        cd.backup.side_effect=lambda path:(path.mkdir(),(path/'SHA256SUMS').touch())

    def test_first_adoption_requires_flatness_and_never_restarts_api(self):
        self.rolling_setup()
        cd.CURRENT.unlink()
        cd.CURRENT.symlink_to(self.new)
        (self.new/'.cd-managed').write_text(self.new.name)
        cd.mark_success(self.new)
        previous=cd.run.side_effect
        def unit(*args,**kw):
            if 'NeedDaemonReload' in args:return 'no'
            if 'ExecStart' in args:return str(cd.HOST)
            return previous(*args,**kw)
        cd.run.side_effect=unit
        cd.reconcile.side_effect=RuntimeError('nonflat')
        with self.assertRaisesRegex(RuntimeError,'nonflat'):
            cd.adopt()
        self.assertEqual(self.gate,'open')
        self.assertFalse(any('restart' in c.args for c in cd.run.call_args_list))
        cd.reconcile.side_effect=None
        cd.adopt()
        self.assertEqual([c.args for c in cd.run.call_args_list if 'restart' in c.args],
                         [('systemctl','restart',cd.UNITS[1])])
        self.assertTrue(all('handover' not in c.kwargs for c in cd.reconcile.call_args_list))
        self.assertEqual(self.gate,'open')

    def test_adoption_retry_keeps_existing_gate_closed_on_preflight_failure(self):
        self.rolling_setup()
        cd.CURRENT.unlink()
        cd.CURRENT.symlink_to(self.new)
        (self.new/'.cd-managed').write_text(self.new.name)
        cd.mark_success(self.new)
        self.gate=self.new.name
        previous=cd.run.side_effect
        def unit(*args,**kw):
            if 'NeedDaemonReload' in args:return 'no'
            if 'ExecStart' in args:return str(cd.HOST)
            return previous(*args,**kw)
        cd.run.side_effect=unit
        cd.reconcile.side_effect=RuntimeError('retry preflight failed')
        with self.assertRaisesRegex(RuntimeError,'retry preflight failed'):
            cd.adopt()
        self.assertEqual(self.gate,self.new.name)
        self.assertFalse(any('restart' in c.args for c in cd.run.call_args_list))
        cd.reconcile.side_effect=None
        cd.adopt()
        self.assertEqual(self.gate,'open')
        self.assertEqual([c.args for c in cd.run.call_args_list if 'restart' in c.args],
                         [('systemctl','restart',cd.UNITS[1])])

    def test_api_only_preserves_worker_and_rechecks_evidence(self):
        self.rolling_setup(False)
        cd.deploy(self.new)
        commands=[c.args for c in cd.run.call_args_list if c.args[0]=='systemctl']
        self.assertEqual([c for c in commands if c[1]!='cat'],[('systemctl','restart',cd.UNITS[0])])
        self.assertEqual(cd.reconcile.call_count,3)
        for call in cd.reconcile.call_args_list:
            self.assertEqual(call.kwargs,dict(drain=self.new.name,handover=True))
        self.assertEqual(self.gate,'open')
        cd.migrate.assert_not_called()
        cd.deploy(self.new)
        self.assertTrue(cd.reconcile.call_args.kwargs['handover'])

    def test_failed_successor_rolls_back_under_same_fence(self):
        self.rolling_setup()
        checked=[]
        def ready(release):
            checked.append(release)
            self.assertEqual(self.gate,self.new.name)
            self.assertEqual(cd.CURRENT.resolve(),release)
            if release==self.new:
                raise RuntimeError('not ready')
        with patch.object(cd,'wait_ready',ready),self.assertRaisesRegex(RuntimeError,'not ready'):
            cd.deploy(self.new)
        self.assertEqual(checked,[self.new,self.old])
        self.assertEqual(sum(c.args[:2]==('systemctl','kill') for c in cd.run.call_args_list),2)
        self.assertFalse((self.new/'cd-success').exists())
        self.assertEqual(self.gate,'open')
        self.assertFalse(cd.HOLD.exists())

    def test_closed_gate_survives_failed_rollback_and_retries_exact_target(self):
        self.rolling_setup()
        with patch.object(cd,'wait_ready',side_effect=RuntimeError()),self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertEqual(self.gate,self.new.name)
        self.assertTrue((cd.BASE/'.rolling').exists())
        with self.assertRaises(RuntimeError):
            cd.deploy(self.old)
        cd.deploy(self.new)
        self.assertEqual(cd.backup.call_count,1)
        self.assertEqual(self.gate,'open')
        self.assertFalse((cd.BASE/'.rolling').exists())
        self.assertTrue((self.new/'cd-success').exists())

    def test_expansion_partial_commit_is_forward_only(self):
        self.rolling_setup()
        cd.manifest.side_effect=lambda path:'schema\nmore' if path==self.new else 'schema'
        def advance(release,online=False):
            self.assertTrue(online)
            if cd.migrate.call_count==1:
                cd.schema.return_value=['schema\nmore','schema']
                raise RuntimeError('partial')
            cd.schema.return_value=['schema\nmore']*2
        cd.migrate.side_effect=advance
        with patch.object(cd,'online_compatible',return_value=True):
            with self.assertRaisesRegex(RuntimeError,'partial'):
                cd.deploy(self.new)
            self.assertEqual(cd.CURRENT.resolve(),self.old)
            self.assertEqual(self.gate,self.new.name)
            cd.deploy(self.new)
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertEqual(self.gate,'open')
        self.assertEqual(cd.migrate.call_count,2)

    def test_environment_change_stops_before_drain(self):
        self.rolling_setup()
        cd.host_environment.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        cd.backup.assert_not_called()
        self.assertEqual(self.gate,'open')

    def test_drain_running_flat_handoff_keeps_fence_until_post_start_reconciliation(self):
        self.install_drain()
        checks=[]
        def reconcile(release,runner,**kw):
            self.assertEqual(self.gate,self.new.name)
            self.assertEqual(kw.get('drain'),self.new.name)
            checks.append((release,runner))
        cd.reconcile.side_effect=reconcile
        cd.deploy(self.new)
        self.assertEqual(checks,[(self.old,self.new),(self.old,self.new),(self.new,self.new)])
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertEqual(self.gate,'open')
        self.assertFalse(cd.HOLD.exists())
        self.assertTrue((self.new/'cd-success').exists())

    def test_drain_nonflat_defers_without_stopping_and_reopens_old_admission(self):
        self.install_drain()
        cd.reconcile.side_effect=RuntimeError("MAINTENANCE_FLATNESS_UNVERIFIED")
        with self.assertRaisesRegex(RuntimeError,"FLATNESS_UNVERIFIED"):
            cd.deploy(self.new)
        self.assertEqual(cd.CURRENT.resolve(),self.old)
        self.assertEqual(self.gate,'open')
        self.assertFalse(cd.HOLD.exists())
        cd.backup.assert_not_called()
        self.assertFalse(any(a.args[:2]==('systemctl','stop') for a in cd.run.call_args_list))

    def test_drain_partial_migration_stays_held_then_verified_target_recovery_reopens(self):
        self.install_drain()
        cd.manifest.side_effect=lambda release:'schema' if release==self.old else 'schema\n038'
        cd.migrate.side_effect=lambda release:setattr(cd.schema,'return_value',['schema\n038']*2)
        cd.doctor.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertTrue(cd.HOLD.exists())
        self.assertEqual(self.gate,self.new.name)
        cd.doctor.side_effect=None
        cd.recover('target')
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertFalse(cd.HOLD.exists())
        self.assertEqual(self.gate,'open')

    def test_043_failed_target_health_never_starts_incompatible_previous_worker(self):
        self.install_drain()
        old_schema='042'
        new_schema='042\n043-local-abort'
        cd.schema.return_value=[old_schema]*2
        cd.manifest.side_effect=lambda release:old_schema if release==self.old else new_schema
        cd.migrate.side_effect=lambda release:setattr(cd.schema,'return_value',[new_schema]*2)
        # Old health succeeds for drain establishment. Target health fails
        # after systemd start; migration is already committed.
        cd.health.side_effect=[None]+[RuntimeError()]*12
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertTrue(cd.HOLD.exists())
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertEqual(self.gate,self.new.name)
        self.assertEqual(cd.health.call_args_list[0].args,(self.old,))
        self.assertTrue(all(call.args[0]==self.new for call in cd.health.call_args_list[1:]))
        cd.health.side_effect=None
        with self.assertRaises(RuntimeError):
            cd.recover('previous')
        self.assertTrue(cd.HOLD.exists())
        self.assertEqual(self.gate,self.new.name)
        cd.recover('target')
        self.assertFalse(cd.HOLD.exists())
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertEqual(self.gate,'open')

    def test_drain_compatible_rollback_reopens_only_after_old_health(self):
        self.install_drain()
        cd.health.side_effect=[None]+[RuntimeError()]*12+[None]
        with self.assertRaises(RuntimeError):cd.deploy(self.new)
        self.assertEqual(cd.CURRENT.resolve(),self.old)
        self.assertEqual(self.gate,'open')
        self.assertFalse(cd.HOLD.exists())
        cd.record.assert_called_with(self.new.name,'rolled-back')

    def test_first_gate_rollout_retains_strict_preflight_and_downgrade_refuses(self):
        self.install_drain(old=False,target=True)
        cd.deploy(self.new)
        self.assertEqual(self.gate,'open')
        self.assertTrue(all('drain' not in call.kwargs for call in cd.reconcile.call_args_list))

    def test_gate_capable_old_release_cannot_downgrade_to_unfenced_worker(self):
        self.install_drain(old=True,target=False)
        with self.assertRaises(RuntimeError):cd.deploy(self.new)
        self.assertEqual(cd.CURRENT.resolve(),self.old)
        self.assertEqual(self.gate,'open')
        self.assertFalse(cd.HOLD.exists())
        cd.backup.assert_not_called()

    def test_backup_limit_excludes_manual_and_owner_archives(self):
        cd.BACKUPS.mkdir(mode=0o700)
        for n in range(6):
            for prefix in ('manual-','owner-'):
                (cd.BACKUPS/(prefix+str(n)+'-'+self.new.name)).mkdir()
        cd.deploy(self.new)
        cd.backup.assert_called_once()

    def test_backup_guard_and_disk_rejections_precede_stop(self):
        cd.BACKUPS.mkdir(mode=0o700)
        for n in range(3):
            attempt=cd.BACKUPS/(str(n)+'-'+self.new.name)
            attempt.mkdir()
            (attempt/'.cd-managed').write_text(attempt.name)
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertIn('backup-capacity',cd.phase)
        cd.mark_success(attempt)
        with patch('shutil.disk_usage',return_value=type('Disk',(),{'free':128})),self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertIn('backup-disk',cd.phase)
        cd.backup.assert_not_called()
        self.assertFalse(cd.HOLD.exists())

    def test_recovery_record_cannot_be_overwritten(self):
        record=cd.BASE/'.recovery'
        record.write_text('protected')
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertEqual(record.read_text(),'protected')
        cd.backup.assert_not_called()

    def test_030_failure_after_029_never_rolls_back_schema(self):
        cd.schema.return_value=['029']*2
        cd.manifest.side_effect=lambda release:'029' if release==self.old else '029\n030'
        cd.migrate.side_effect=lambda release:setattr(cd.schema,'return_value',['029\n030']*2)
        cd.doctor.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertTrue(cd.HOLD.exists())
        self.assertFalse((self.new/'cd-success').exists())
        with self.assertRaises(RuntimeError):
            cd.recover('previous')
        cd.doctor.side_effect=None
        cd.recover('target')
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertFalse((self.new/'cd-success').exists())

    def test_concurrent_receiver(self):
        path=cd.BASE/'lock'
        with receive.acquire(path):
            with self.assertRaises(BlockingIOError):
                receive.acquire(path)

    def test_unsafe_preflight(self):
        cd.reconcile.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        cd.backup.assert_not_called()
        self.assertFalse(cd.HOLD.exists())

    def test_partial_migration_stays_held(self):
        cd.migrate.side_effect=RuntimeError()
        cd.schema.side_effect=[['schema']*2,['schema','changed']]
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertTrue(cd.HOLD.exists())
        cd.health.assert_not_called()
        self.assertEqual(cd.CURRENT.resolve(),self.old)

    def test_health_failure_rolls_back_compatible_only(self):
        cd.health.side_effect=[RuntimeError()]*12+[None]
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertEqual(cd.CURRENT.resolve(),self.old)
        self.assertFalse(cd.HOLD.exists())
        cd.record.assert_called_with(self.new.name,'rolled-back')

    def test_changed_schema_blocks_rollback(self):
        cd.health.side_effect=RuntimeError()
        cd.schema.side_effect=[['schema']*2,['changed']*2]
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertTrue(cd.HOLD.exists())
        self.assertEqual(cd.CURRENT.resolve(),self.new)

    def test_backup_failure_blocks_migration(self):
        cd.backup.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        cd.migrate.assert_not_called()
        self.assertTrue(cd.HOLD.exists())
        self.assertEqual(cd.CURRENT.resolve(),self.old)

    def test_first_release_does_not_guess_worker_readiness(self):
        (self.old/'dist/runtime/worker.js').write_text('legacy')
        cd.health.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertTrue(cd.HOLD.exists())
        self.assertEqual(cd.CURRENT.resolve(),self.new)

    def test_owner_recovers_markerless_previous_only_on_exact_history(self):
        (self.old/'dist/runtime/worker.js').write_text('pre-CD')
        (self.old/'deploy/gcp/maintenance.mjs').unlink()
        cd.migrate.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        self.assertTrue(cd.HOLD.exists())
        cd.schema.return_value=['schema','other']
        with self.assertRaises(RuntimeError):
            cd.recover('previous')
        cd.schema.return_value=['schema']*2
        cd.reconcile.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.recover('previous')
        self.assertTrue(cd.HOLD.exists())
        cd.reconcile.side_effect=None
        cd.recover('previous')
        cd.health.assert_called_with(self.old,True)
        cd.reconcile.assert_called_with(self.old,self.new)
        self.assertFalse(cd.HOLD.exists())
        with self.assertRaises(RuntimeError):
            cd.recover('previous')

    def test_028_after_027_requires_forward_recovery(self):
        cd.manifest.side_effect=lambda release:'schema' if release==self.old else 'schema\n028'
        cd.migrate.side_effect=lambda release:setattr(cd.schema,'return_value',['schema\n028']*2)
        cd.doctor.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.deploy(self.new)
        cd.doctor.side_effect=None
        with self.assertRaises(RuntimeError):
            cd.recover('previous')
        self.assertTrue(cd.HOLD.exists())
        cd.health.side_effect=RuntimeError()
        with self.assertRaises(RuntimeError):
            cd.recover('target')
        self.assertTrue(cd.HOLD.exists())
        cd.health.side_effect=None
        cd.recover('target')
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertFalse(cd.HOLD.exists())
        cd.migrate.assert_called_once()

    def test_success(self):
        cd.deploy(self.new)
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        cd.doctor.assert_called_once_with(self.new)
        cd.backup.assert_called_once()
        self.assertFalse(cd.HOLD.exists())

    def test_retention_problem_after_activation_preserves_running_release(self):
        cd.BACKUPS.mkdir(mode=0o700)
        (cd.BACKUPS/'before-owner-resume-123.json').write_text('invalid')
        with patch('sys.stderr',new_callable=io.StringIO) as warnings:
            cd.deploy(self.new)
        self.assertIn('retention warning',warnings.getvalue())
        self.assertEqual(cd.CURRENT.resolve(),self.new)
        self.assertFalse(cd.HOLD.exists())
        cd.prune.assert_not_called()

    def test_archive_path_escape(self):
        archive=cd.BASE/'release.tgz'
        with tarfile.open(archive,'w:gz') as bundle:
            bundle.addfile(tarfile.TarInfo('../escape'),io.BytesIO())
        with self.assertRaises(tarfile.FilterError):
            receive.unpack(archive,self.new,self.new.name)
        self.assertFalse((cd.BASE/'escape').exists())

if __name__=='__main__':
    unittest.main()
