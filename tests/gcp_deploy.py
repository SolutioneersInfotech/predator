import io
import json
import os
import textwrap
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'deploy/gcp'))
import activate as cd
import receive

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

    def test_archive_path_escape(self):
        archive=cd.BASE/'release.tgz'
        with tarfile.open(archive,'w:gz') as bundle:
            bundle.addfile(tarfile.TarInfo('../escape'),io.BytesIO())
        with self.assertRaises(tarfile.FilterError):
            receive.unpack(archive,self.new,self.new.name)
        self.assertFalse((cd.BASE/'escape').exists())

if __name__=='__main__':
    unittest.main()
