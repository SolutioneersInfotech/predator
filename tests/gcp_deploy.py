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


class RetainedKernelIOWait(unittest.TestCase):
    def setUp(self):
        import importlib.util
        root=Path(__file__).resolve().parents[1]/'deploy/gcp'
        spec=importlib.util.spec_from_file_location('owned_io_wait_dynamic',root/'staged-root-slot-supervisor.py')
        self.dynamic=importlib.util.module_from_spec(spec);sys.modules[spec.name]=self.dynamic;spec.loader.exec_module(self.dynamic)
        self.c=self.dynamic.custody
        self.r=self.dynamic.replacement
        self.k={'pid':123,'starttime':456,'cgroup':'/system.slice/kernel.service','cwd':(5,6),'exe':(7,8)}
        self.a={'pid':124,'starttime':457,'cgroup':'/system.slice/api.service','cwd':(5,9),'exe':(7,8)}
        self.expected={'release':'a'*40,'closureDigest':'b'*64,'kernelUid':2101,'socketGid':2103,'kernel':self.k,'lockFd':7,'lockIdentity':(1,2),'apiUid':2102,'api':self.a}
        self.measured={'format':'tradeastra-kernel-full-artifact-v1','release':'a'*40,'digest':'b'*64,'entries':1,'bytes':1}
        self.lock={'pid':123,'starttime':456,'fd':7,'identity':(1,2),'exclusive':True}
        self.enterContext(patch('os.geteuid',return_value=0))
    def snapshot(self,state,api=False,**changes):
        uid=2102 if api else 2101
        return {**(self.a if api else self.k),'uids':(uid,)*4,'gids':(2103,)*4,'groups':(),'capEff':0,'capPrm':0,'capInh':0,'noNewPrivs':1,'state':state,**changes}
    def test_exact_d_is_not_responsive_and_only_exact_second_proof_qualifies(self):
        for second in ('D','R','S'):
            with patch.object(self.c,'process_snapshot',side_effect=[self.snapshot('D'),self.snapshot(second)]),patch.object(self.c,'read_lock_owner',return_value=self.lock):
                with self.assertRaises(self.c.KernelIOWait):self.c._verify_current_physical_kernel(self.expected,self.measured)
        for initial,second in [('T','R'),('t','R'),('Z','R'),('X','R'),('?','R'),('D','T'),('D','Z')]:
            with patch.object(self.c,'process_snapshot',side_effect=[self.snapshot(initial),self.snapshot(second)]),patch.object(self.c,'read_lock_owner',return_value=self.lock):
                with self.assertRaises(self.c.Unverified) as failure:self.c._verify_current_physical_kernel(self.expected,self.measured)
                self.assertNotIsInstance(failure.exception,self.c.KernelIOWait)
        with patch.object(self.c,'process_snapshot',side_effect=[self.snapshot('D'),self.snapshot('D',starttime=999)]),patch.object(self.c,'read_lock_owner',return_value=self.lock):
            with self.assertRaises(self.c.Unverified) as failure:self.c._verify_current_physical_kernel(self.expected,self.measured)
            self.assertNotIsInstance(failure.exception,self.c.KernelIOWait)
        with patch.object(self.c,'process_snapshot',side_effect=[self.snapshot('D'),self.snapshot('D')]),patch.object(self.c,'read_lock_owner',side_effect=[self.lock,{**self.lock,'exclusive':False}]):
            with self.assertRaises(self.c.Unverified) as failure:self.c._verify_current_physical_kernel(self.expected,self.measured)
            self.assertNotIsInstance(failure.exception,self.c.KernelIOWait)
        with patch.object(self.c,'process_snapshot',return_value=self.snapshot('R')),patch.object(self.c,'read_lock_owner',return_value=self.lock):
            self.c._verify_current_physical_kernel(self.expected,self.measured)
    def test_gap_stays_retained_on_typed_wait_but_unknown_closes(self):
        window=self.r.StagedApiReplacement.__new__(self.r.StagedApiReplacement)
        window._state='gap';window._expected=self.expected;window._measured=self.measured;window._old=self.a;window._handle=None;window._deadline=self.r.mono()+2000
        with patch.object(self.r.custody,'prove_physical_exit'),patch.object(self.r.custody,'_verify_current_physical_kernel',side_effect=self.r.custody.KernelIOWait):
            with self.assertRaises(self.r.ReplacementIOWait):window.verify_current_receipt_authority()
            self.assertEqual(window._state,'gap');self.assertEqual(window.verify_retained_scan_authority(),self.expected)
        with patch.object(self.r.custody,'prove_physical_exit'),patch.object(self.r.custody,'_verify_current_physical_kernel',side_effect=self.r.custody.Unverified):
            with self.assertRaises(self.r.ReplacementRejected):window.verify_retained_scan_authority()
            self.assertEqual(window._state,'closed')
    def test_exact_peer_challenge_crossing_preapproved_old_physical_exit(self):
        # Owned socketpair; real challenge framing/nonce/peer credentials and
        # monotonic deadline. Only the external physical proof is a controlled
        # disposable fixture: the old API changes state after receiving the
        # challenge, never before. No provider, live host or actual workload.
        import socket,struct,threading
        for outcome in ('steady','complete','incomplete','foreign','io_wait','expired'):
            with self.subTest(outcome=outcome):
                before_exit=threading.Event();answered=threading.Event()
                window=self.r.StagedApiReplacement.__new__(self.r.StagedApiReplacement)
                expected={**self.expected,'kernel':{**self.k,'pid':os.getpid()},'kernelUid':os.getuid(),'socketGid':os.getgid()}
                window._state='before_exit';window._expected=expected;window._measured=self.measured
                window._old=self.a;window._handle=None;window._deadline=self.r.mono()+2000
                def old_current(*_):
                    if before_exit.is_set():raise self.r.custody.Unverified()
                def old_exit(*_):
                    if not before_exit.is_set() or outcome=='incomplete':raise self.r.custody.Unverified()
                def kernel_current(*_):
                    if outcome=='foreign':raise self.r.custody.Unverified()
                    if outcome=='io_wait':raise self.r.custody.KernelIOWait()
                def answer(client):
                    def read(n):
                        data=b''
                        while len(data)<n:
                            part=client.recv(n-len(data))
                            if not part:raise EOFError()
                            data+=part
                        return data
                    with client:
                        client.settimeout(2)
                        challenge=json.loads(read(struct.unpack('!I',read(4))[0]))
                        if outcome!='steady':before_exit.set()
                        if outcome=='expired':window._deadline=self.r.mono()
                        answered.set()
                        observed=self.r.mono()
                        body=json.dumps({**challenge,'scanMonoMs':observed,'observedMonoMs':observed},separators=(',',':')).encode()
                        client.sendall(struct.pack('!I',len(body))+body)
                server,client=socket.socketpair(socket.AF_UNIX,socket.SOCK_STREAM)
                try:
                    with patch.object(self.r.custody,'_verify_current_readiness_owner',side_effect=old_current),patch.object(self.r.custody,'prove_physical_exit',side_effect=old_exit) as exit_proof,patch.object(self.r.custody,'_verify_current_physical_kernel',side_effect=kernel_current):
                        worker=threading.Thread(target=answer,args=(client,));worker.start()
                        with server:
                            if outcome in ('steady','complete'):
                                receipt=json.loads(window.issue(server))
                                self.assertEqual(window._state,'gap' if outcome=='complete' else 'before_exit')
                                self.assertEqual(receipt['kernelPid'],expected['kernel']['pid'])
                                self.assertLessEqual(receipt['expiresMonoMs'],window._deadline)
                                self.assertLessEqual(receipt['expiresMonoMs'],receipt['issuedMonoMs']+1500)
                                self.assertGreater(receipt['expiresMonoMs'],self.r.mono())
                                if outcome=='complete':self.assertGreaterEqual(exit_proof.call_count,1)
                                else:exit_proof.assert_not_called()
                            elif outcome=='io_wait':
                                with self.assertRaises(self.r.ReplacementIOWait):window.issue(server)
                            else:
                                with self.assertRaises(self.r.ReplacementRejected):window.issue(server)
                                self.assertNotEqual(window._state,'gap')
                        worker.join(3);self.assertFalse(worker.is_alive());self.assertTrue(answered.is_set())
                finally:
                    server.close();client.close();window.close()
                    if 'worker' in locals():worker.join(3)

    def test_unchanged_original_receipt_only_and_expired_rejected(self):
        now=20000;boot='00000000-0000-0000-0000-000000000001'
        value={'revision':'b29-kernel-owner-receipt.1','release':'a'*40,'closureDigest':'b'*64,'kernelPid':123,'kernelStartTime':'456','lockDev':'1','lockInode':'2','bootId':boot,'scanMonoMs':19500,'issuedMonoMs':19700,'expiresMonoMs':20200,'nonce':'e'*64}
        wire=json.dumps(value,sort_keys=True,separators=(',',':')).encode()
        with patch('time.monotonic_ns',return_value=now*1000000),patch.object(Path,'read_text',return_value=boot),patch.object(self.c,'_verify_current_readiness_owner',side_effect=self.c.KernelIOWait):
            self.assertEqual(self.dynamic.verify_retained_scan_receipt(self.expected,self.measured,None,wire),self.expected)
        with patch('time.monotonic_ns',return_value=20200*1000000),patch.object(Path,'read_text',return_value=boot),patch.object(self.c,'_verify_current_readiness_owner',side_effect=self.c.KernelIOWait):
            with self.assertRaises(self.c.Unverified):self.dynamic.verify_retained_scan_receipt(self.expected,self.measured,None,wire)
    def test_dynamic_only_typed_prepublication_wait_may_retain(self):
        import threading
        from unittest.mock import Mock
        for failure,retained in ((self.c.KernelIOWait,True),(self.c.Unverified,False)):
            supervisor=self.dynamic.DynamicRootReadinessSupervisor.__new__(self.dynamic.DynamicRootReadinessSupervisor)
            supervisor.closed=False;supervisor._busy=threading.Lock();supervisor.window=None;supervisor.expected=self.expected;supervisor.measured=self.measured
            supervisor._authority=Mock();supervisor._check_listener=Mock();supervisor.listener=Mock();peer=Mock();supervisor.listener.accept.return_value=(peer,None)
            supervisor._retain_after_no_peer=Mock(return_value='retained_existing');supervisor._withdraw=Mock(return_value='unavailable')
            with patch.object(self.c,'issue_paper_readiness',side_effect=failure):
                self.assertEqual(supervisor.refresh_once(),'retained_existing' if retained else 'unavailable')
            self.assertEqual(supervisor._retain_after_no_peer.called,retained);self.assertEqual(supervisor._withdraw.called,not retained);peer.close.assert_called_once()
        supervisor=self.dynamic.DynamicRootReadinessSupervisor.__new__(self.dynamic.DynamicRootReadinessSupervisor)
        supervisor.closed=False;supervisor._busy=threading.Lock();supervisor.window=None;supervisor.expected=self.expected;supervisor.measured=self.measured
        supervisor._authority=Mock(side_effect=[None,None,self.c.KernelIOWait()]);supervisor._check_listener=Mock()
        supervisor.listener=Mock();supervisor.listener.accept.return_value=(Mock(),None);supervisor.publication=Mock()
        supervisor._retain_after_no_peer=Mock(return_value='retained_existing');supervisor._withdraw=Mock(return_value='unavailable')
        with patch.object(self.c,'issue_paper_readiness',return_value=b'fixture'):
            self.assertEqual(supervisor.refresh_once(),'unavailable')
        supervisor.publication._publish.assert_called_once_with(b'fixture');supervisor._retain_after_no_peer.assert_not_called();supervisor._withdraw.assert_called_once()


class InstalledLocalHealth(unittest.TestCase):
    def setUp(self):
        self.module=runpy.run_path(str(Path(__file__).resolve().parents[1]/'deploy/gcp/installed-root-control-service.py'),run_name='owned_installed_health_fixture')
        self.armed={'status':'ready','execution':'PAPER and Delta India TESTNET','capabilities':{'paper':True,'backtest':True,'testnet':{'configured':True,'armed':True,'environment':'india-testnet'}},'scope':'staged_api','databaseRoles':'verified','privateTransport':'peer_tls_pinned','live':False,'productionActivated':False,'executionHealth':'unverified'}
    def body(self,content,code,cache='no-store'):
        return subprocess.CompletedProcess([],0,json.dumps(content).encode()+b'\n'+str(code).encode()+b'\napplication/json\n'+cache.encode(),b'')
    def test_exact_local_health_and_unauthorized_session(self):
        outputs=[self.body(self.armed,200),self.body({'code':'unauthorized','status':401},401)]
        with patch('subprocess.run',side_effect=outputs) as command:
            self.module['check_installed_loopback'](True)
        self.assertEqual([c.args[0][-1] for c in command.call_args_list],['http://127.0.0.1:3000/health','http://127.0.0.1:3000/api/v1/session'])
        self.assertTrue(all(c.kwargs['timeout']==3 for c in command.call_args_list))
    def test_reject_false_local_capability_and_cached_session(self):
        for invalid in ({**self.armed,'productionActivated':True},{**self.armed,'executionHealth':'verified'},
                        {**self.armed,'live':True},{**self.armed,'privateTransport':'fixture_unverified'}):
            with patch('subprocess.run',return_value=self.body(invalid,200)):
                with self.assertRaises(self.module['Refused']):self.module['check_installed_loopback'](True)
        for invalid in (self.body({'code':'unauthorized','status':401},401,'public'),self.body({'code':'forbidden','status':403},401)):
            with patch('subprocess.run',side_effect=[self.body(self.armed,200),invalid]):
                with self.assertRaises(self.module['Refused']):self.module['check_installed_loopback'](True)
    def test_paper_scan_requires_current_identity_and_fresh_monotonic_cut(self):
        boot='1'*32; invocation='2'*32; now=20000
        row={'_PID':'1234','_SYSTEMD_INVOCATION_ID':invocation,'_BOOT_ID':boot,'__MONOTONIC_TIMESTAMP':'19900000','MESSAGE':'tradeastra_split_paper_scan'}
        self.assertEqual(self.module['validate_paper_scan_record'](row,1234,invocation,boot,now),19900)
        for changed in ({'_PID':'4321'},{'_SYSTEMD_INVOCATION_ID':'3'*32},{'_BOOT_ID':'4'*32},
                        {'MESSAGE':'tradeastra_split_paper_scan 10000'},{'MESSAGE':'unexpected'},
                        {'__MONOTONIC_TIMESTAMP':'11000000'},{'__MONOTONIC_TIMESTAMP':'20001000'}):
            with self.assertRaises(self.module['Refused']):
                self.module['validate_paper_scan_record']({**row,**changed},1234,invocation,boot,now)

    def test_shared_root_lifecycle_instance_and_manifest_recheck(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        approval={'helpers':{'staged-protected-lifecycle.py':'a'*64}}
        custody=object();authority=type('Authority',(),{});dynamic=SimpleNamespace(custody=custody,control=SimpleNamespace(RootDispatchAuthority=authority))
        lifecycle=SimpleNamespace(dynamic=dynamic,custody=custody)
        fn=self.module['load_shared_lifecycle']
        manifest=Mock(return_value=approval);load=Mock(return_value=lifecycle)
        with patch.dict(fn.__globals__,manifest=manifest,load=load):
            shared=fn(approval)
            self.assertIs(shared.dynamic.control.RootDispatchAuthority,authority)
            self.assertIs(shared.dynamic.custody,shared.custody)
            self.assertEqual(manifest.call_count,2);load.assert_called_once()
        with patch.dict(fn.__globals__,manifest=Mock(side_effect=[approval,{}]),load=load):
            with self.assertRaises(self.module['Refused']):fn(approval)
        mismatch=SimpleNamespace(dynamic=dynamic,custody=object())
        with patch.dict(fn.__globals__,manifest=Mock(return_value=approval),load=Mock(return_value=mismatch)):
            with self.assertRaises(self.module['Refused']):fn(approval)
    def test_active_health_and_typed_io_recovery_are_strict(self):
        active={**self.armed,'productionActivated':True}
        with patch('subprocess.run',side_effect=[self.body(active,200),self.body({'code':'unauthorized','status':401},401)]):
            self.module['check_installed_loopback'](True,True)
        from types import SimpleNamespace
        from unittest.mock import Mock
        import threading
        class IO(Exception):pass
        class Unknown(Exception):pass
        publisher=self.module['ActiveApiPublication'].__new__(self.module['ActiveApiPublication'])
        publisher.c=SimpleNamespace(KernelIOWait=IO);publisher.publications=SimpleNamespace(dynamic=SimpleNamespace(replacement=SimpleNamespace(ReplacementIOWait=IO)));publisher.directory=object();publisher.lock=threading.Lock();publisher._withdraw=Mock();publisher.io_deadline=None
        publisher._authority=Mock(side_effect=IO)
        with patch('time.monotonic',return_value=100):self.assertEqual(publisher.refresh_once(),'io_wait')
        self.assertEqual(publisher.io_deadline,110)
        with patch('time.monotonic',return_value=105):self.assertEqual(publisher.refresh_once(),'io_wait')
        self.assertEqual(publisher.io_deadline,110)
        with patch('time.monotonic',return_value=110):self.assertEqual(publisher.refresh_once(),'unavailable')
        publisher._authority=Mock(side_effect=Unknown);publisher.io_deadline=None
        self.assertEqual(publisher.refresh_once(),'unavailable');self.assertIsNone(publisher.io_deadline)


class ProtectedAdoptionAndSlotProtocol(unittest.TestCase):
    def setUp(self):
        self.control=runpy.run_path(str(Path(__file__).resolve().parents[1]/'deploy/gcp/staged-root-control-channel.py'),run_name='owned_protocol')
        self.request={'revision':'b29-root-slot-control.1','release':'a'*40,'archiveDigest':'b'*64,'approvalDigest':'c'*64}
    def test_single_connection_exact_phase_and_digest(self):
        import socket
        left,right=socket.socketpair(socket.AF_UNIX,socket.SOCK_SEQPACKET)
        with left,right:
            for stage in ('pre_split_authorized','split_start_admitted','active_held','admission_finalized','activated'):
                marker=None if stage=='pre_split_authorized' else 'd'*64
                self.control['send_first_packet'](left,self.request,stage,marker)
                self.assertEqual(self.control['read_first_packet'](right,self.request,stage,1,marker is not None),marker)
            for stage in ('target_health_verified','drain_open','activated'):
                self.control['send_slot_packet'](left,self.request,stage,'e'*64)
                self.assertEqual(self.control['read_slot_packet'](right,self.request,stage,1),'e'*64)
            self.control['send_first_packet'](left,self.request,'active_held','d'*64)
            with self.assertRaises(self.control['UnqualifiedControl']):self.control['read_first_packet'](right,self.request,'split_start_admitted',1,True)
            self.control['send_slot_packet'](left,{**self.request,'approvalDigest':'e'*64},'drain_open','d'*64)
            with self.assertRaises(self.control['UnqualifiedControl']):self.control['read_slot_packet'](right,self.request,'drain_open',1)
    def test_separate_first_approval_route_never_legacy_fallback(self):
        with patch.object(receive,'split_path_present',side_effect=lambda path:path==receive.FIRST_ADOPTION_APPROVAL),patch.object(receive,'dispatch_first_adoption',return_value='first') as first,patch.object(receive,'dispatch_split_release') as normal:
            self.assertEqual(receive.activate('a'*40,object(),'b'*64,'c'*64),'first')
            first.assert_called_once();normal.assert_not_called()
        with patch.object(receive,'split_path_present',return_value=True),patch.object(receive,'dispatch_first_adoption') as first,patch.object(receive,'dispatch_split_release',return_value='active') as normal:
            self.assertEqual(receive.activate('a'*40,object(),'b'*64,'c'*64),'active')
            normal.assert_called_once();first.assert_not_called()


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
        self.enterContext(patch.multiple(receive,ROOT=self.root,RELEASE_LOCK=self.root/'lock'))
        self.enterContext(patch.multiple(cd,BASE=self.root,BACKUPS=self.backups,CURRENT=self.root/'current',RELEASE_LOCK=self.root/'lock'))
        for module in (cd,receive):
            # Real lock inode and flock; fixture ownership is the unprivileged
            # hosted runner, not a production root lock.
            self.enterContext(patch.object(module,'trusted_lock_owner',side_effect=lambda st:st.st_uid==os.getuid() and st.st_gid==os.getgid()))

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
        self.enterContext(patch.object(receive,'legacy_split_absent',return_value=True))  # historical receipt behavior; mode fence tested separately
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

    def test_legacy_mode_absence_requires_exact_all_fixed_unit_proof(self):
        absent=b'LoadState=not-found\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlGroup=\nFragmentPath=\nDropInPaths=\n'
        for module in (receive,cd):
            with patch.object(module,'split_path_present',return_value=False),patch.object(module.subprocess,'run') as probe:
                probe.return_value.returncode=0;probe.return_value.stdout=absent
                self.assertTrue(module.legacy_split_absent(self.root))
                self.assertEqual([c.args[0][-1] for c in probe.call_args_list],list(module.SPLIT_UNITS))
                probe.return_value.stdout=absent.replace(b'MainPID=0',b'MainPID=201')
                self.assertFalse(module.legacy_split_absent(self.root))
                probe.return_value.stdout=b'LoadState=not-found\n'
                self.assertFalse(module.legacy_split_absent(self.root))
            with patch.object(module,'split_path_present',return_value=True),patch.object(module.subprocess,'run') as probe:
                self.assertFalse(module.legacy_split_absent(self.root));probe.assert_not_called()
        (self.root/receive.SPLIT_OWNER_MARKER).symlink_to(self.root/'missing')
        self.assertTrue(receive.split_path_present(self.root/receive.SPLIT_OWNER_MARKER))
        self.assertFalse(cd.legacy_split_absent(self.root))

    def test_split_mode_never_falls_back_to_legacy_on_unqualified_marker(self):
        target=self.make(1,success=False)
        (self.root/receive.SPLIT_OWNER_MARKER).touch()
        lock=self.enterContext(receive.acquire(self.root/'lock'))
        with patch.object(receive,'split_owner_record',side_effect=ValueError()),patch.object(receive,'log_phase'),patch.object(receive.subprocess,'run') as command,patch('sys.stdout',new_callable=io.StringIO) as out:
            with self.assertRaisesRegex(SystemExit,'split owner or protected slot dispatcher unqualified'):
                receive.activate(target.name,lock,'c'*64,'f'*64)
            command.assert_not_called();self.assertEqual(out.getvalue(),'')
        with patch.object(cd.os,'geteuid',return_value=0),patch.object(sys,'argv',['activate',target.name,'--release-lock-fd='+str(lock.fileno())]),patch.object(cd,'deploy') as deploy:
            with self.assertRaises(RuntimeError):cd.main()
            deploy.assert_not_called()
        with patch.object(cd,'switch') as switch,patch.object(cd,'run') as command:
            with self.assertRaises(RuntimeError):cd.start(target)
            with self.assertRaises(RuntimeError):cd.transfer(target,True)
            switch.assert_not_called();command.assert_not_called()

    def test_protected_split_route_fixed_dispatcher_and_retained_owner_receipt(self):
        target=self.make(2,success=False)
        (self.root/receive.SPLIT_OWNER_MARKER).touch()
        lock=self.enterContext(receive.acquire(self.root/'lock'))
        before={'revision':'b29-split-owner.1','state':'active','kernel':{'release':'a'*40,'closureDigest':'b'*64,'pid':202,'starttime':100,'lockDev':1,'lockInode':2,'cgroup':'/system.slice/tradeastra-split-kernel.service'},
                'paper':{'release':'a'*40,'closureDigest':'b'*64},'api':{'slot':'a','release':'a'*40,'closureDigest':'b'*64},'dispatcherDigest':'d'*64}
        after={**before,'api':{'slot':'b','release':target.name,'closureDigest':'e'*64}}
        with patch.object(receive,'split_owner_record',side_effect=[before,after]),patch.object(receive,'trusted_split_dispatcher',return_value=True),patch.object(receive,'record_split_dispatch_proof',return_value='f'*64),patch.object(receive,'log_phase'),patch.object(receive.subprocess,'run') as command,patch('sys.stdout',new_callable=io.StringIO) as out:
            command.return_value.returncode=0;command.return_value.stdout=('activated '+target.name+'\n').encode()
            receive.activate(target.name,lock,'c'*64,'f'*64)
            command.assert_called_once()
            self.assertEqual(command.call_args.args[0],[str(receive.SPLIT_DISPATCHER),target.name,'c'*64,str(lock.fileno()),'f'*64])
            self.assertEqual(command.call_args.kwargs['pass_fds'],(lock.fileno(),));self.assertEqual(out.getvalue(),'activated '+target.name+'\n')
        with patch.object(receive,'split_owner_record',return_value=before),patch.object(receive,'trusted_split_dispatcher',return_value=True),patch.object(receive,'record_split_dispatch_proof',side_effect=ValueError()),patch.object(receive,'log_phase'),patch.object(receive.subprocess,'run') as command:
            with self.assertRaisesRegex(SystemExit,'split owner or protected slot dispatcher unqualified'):
                receive.activate(target.name,lock,'c'*64,'f'*64)
            command.assert_not_called()
        bad={**after,'kernel':{**before['kernel'],'pid':333}}
        with patch.object(receive,'split_owner_record',side_effect=[before,bad]),patch.object(receive,'trusted_split_dispatcher',return_value=True),patch.object(receive,'record_split_dispatch_proof',return_value='f'*64),patch.object(receive,'log_phase'),patch.object(receive.subprocess,'run') as command,patch('sys.stdout',new_callable=io.StringIO) as out:
            command.return_value.returncode=0;command.return_value.stdout=('activated '+target.name+'\n').encode()
            with self.assertRaises(ValueError):receive.activate(target.name,lock,'c'*64,'f'*64)
            self.assertEqual(command.call_count,1);self.assertEqual(out.getvalue(),'')

    def test_sha_activation_requires_same_exclusive_lock_description(self):
        target=self.make(3,success=False)
        def deploy_under_lock(path):
            self.assertEqual(path,target)
            with self.assertRaises(BlockingIOError):receive.acquire(self.root/'lock')
        with patch.object(cd.os,'geteuid',return_value=0),patch.object(cd,'legacy_split_absent',return_value=True),patch.object(cd,'deploy',side_effect=deploy_under_lock) as deploy,patch('sys.stdout',new_callable=io.StringIO):
            # Direct root SHA retains existing policy, now under the same
            # exclusive lock as a signed receiver and future preparing marker.
            with patch.object(sys,'argv',['activate',target.name]):cd.main()
            self.assertEqual(deploy.call_count,1)
            with receive.acquire(self.root/'lock') as held:
                with patch.object(sys,'argv',['activate',target.name]):
                    with self.assertRaises(BlockingIOError):cd.main()
                with patch.object(sys,'argv',['activate',target.name,'--release-lock-fd='+str(held.fileno())]):cd.main()
                wrong=os.open(self.root/'lock',os.O_RDWR)
                try:
                    with patch.object(sys,'argv',['activate',target.name,'--release-lock-fd='+str(wrong)]):
                        with self.assertRaises(BlockingIOError):cd.main()
                finally:os.close(wrong)
            unlocked=os.open(self.root/'lock',os.O_RDWR)
            try:
                with patch.object(sys,'argv',['activate',target.name,'--release-lock-fd='+str(unlocked)]):
                    with self.assertRaises(RuntimeError):cd.main()
                cd.fcntl.flock(unlocked,cd.fcntl.LOCK_SH|cd.fcntl.LOCK_NB)
                with patch.object(sys,'argv',['activate',target.name,'--release-lock-fd='+str(unlocked)]):
                    with self.assertRaises(RuntimeError):cd.main()
            finally:os.close(unlocked)
            with patch.object(sys,'argv',['activate',target.name,'--release-lock-fd=bad']):
                with self.assertRaises(RuntimeError):cd.main()
            self.assertEqual(deploy.call_count,2)
    def test_release_lock_symlink_unknown_owner_refused(self):
        path=self.root/'lock';other=self.root/'other'
        other.touch(mode=0o600);path.symlink_to(other)
        with self.assertRaises(OSError):receive.acquire(path)
        path.unlink();path.touch(mode=0o600)
        with patch.object(receive,'trusted_lock_owner',return_value=False):
            with self.assertRaises(ValueError):receive.acquire(path)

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
        with patch.object(receive,'RELEASE_LOCK',path),patch.object(receive,'trusted_lock_owner',side_effect=lambda st:st.st_uid==os.getuid() and st.st_gid==os.getgid()):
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

_real_verify_spot_runtime=cd.verify_spot_runtime

class SpotConfiguration(unittest.TestCase):
    """Service/gate fixture: real private marker, exact env bytes and backup archive."""
    SOURCE='0bab5388-8044-4ba0-98b9-958a5ad50712'
    TERMS='d'*64
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.etc=self.root/'etc';self.etc.mkdir(mode=0o700)
        self.backups=self.root/'backups';self.backups.mkdir(mode=0o700)
        self.active=self.root/('a'*40);self.active.mkdir(mode=0o700)
        self.current=self.root/'current';self.current.symlink_to(self.active)
        self.hold=self.root/'maintenance.hold'
        self.runtime=self.etc/'runtime.env'
        self.original=b'TA_PROFILE=gcp-loopback\nPRIVATE_FIXTURE=never-print\nTA_ONCHAIN_SPOT_PICKS=0\n'
        self.runtime.write_bytes(self.original);self.runtime.chmod(0o600)
        (self.etc/'roles.env').write_text('PRIVATE_ROLE=never-print\n');(self.etc/'roles.env').chmod(0o600)
        self.events=[];self.gate='open';self.source_enabled=True;self.source_expired=False
        self.effective='0';self.running=True;self.fail=None
        self.enterContext(patch.multiple(cd,BASE=self.root,CURRENT=self.current,ETC=self.etc,BACKUPS=self.backups,HOLD=self.hold))
        self.enterContext(patch.object(cd,'spot_release',return_value=self.active))
        self.enterContext(patch.object(cd,'drain_state',side_effect=lambda:self.gate))
        self.enterContext(patch.object(cd,'begin_drain',side_effect=self.begin))
        self.enterContext(patch.object(cd,'clear_drain',side_effect=self.clear))
        self.enterContext(patch.object(cd,'check_release',side_effect=self.check_flat))
        self.enterContext(patch.object(cd,'backup',side_effect=self.backup))
        self.enterContext(patch.object(cd,'stop',side_effect=self.stop))
        self.enterContext(patch.object(cd,'doctor',side_effect=lambda *_:self.events.append('doctor')))
        self.enterContext(patch.object(cd,'start',side_effect=self.start))
        self.enterContext(patch.object(cd,'verify_spot_runtime',side_effect=self.verify))
        self.enterContext(patch.object(cd,'spot_runtime_identity',return_value=('verified-process-identity',)))
        self.enterContext(patch.object(cd,'spot_file_flag',side_effect=self.flag))
        self.enterContext(patch.object(cd,'spot_source_ready',side_effect=self.source_ready))
        self.enterContext(patch.object(cd,'spot_source_fence',side_effect=self.source_fence))
        self.enterContext(patch.object(cd,'spot_source_enable',side_effect=self.source_enable))
        self.enterContext(patch.object(cd,'spot_source_restore',side_effect=self.source_restore))
        self.enterContext(patch.object(cd,'spot_source_recovery_fence',side_effect=self.source_recovery_fence))
        self.enterContext(patch.object(cd,'query',return_value='1'))
        self.enterContext(patch.object(cd,'record'))
        self.enterContext(patch.object(cd.shutil,'disk_usage',return_value=type('Disk',(),{'free':10*1024**3})()))
        self.enterContext(patch.object(cd,'run',side_effect=self.run_command))
    def run_command(self,*args,**kwargs):
        self.assertEqual(args[:2],('sha256sum','-c'))
        return subprocess.run(args,cwd=kwargs['cwd'],check=True,capture_output=True,text=True).stdout
    def flag(self,path):
        values=[line.split(b'=',1)[1].decode() for line in path.read_bytes().splitlines() if line.startswith(b'TA_ONCHAIN_SPOT_PICKS=')]
        if len(values)>1: raise RuntimeError('ambiguous')
        return values[0] if values else 'unset'
    def begin(self,*args):
        self.assertEqual(self.gate,'open');self.assertTrue(cd.spot_marker_present())
        self.events.append('drain');self.gate=self.active.name;return self.gate
    def clear(self,gate):
        self.assertEqual(gate,self.gate);self.events.append('clear');self.gate='open'
    def check_flat(self,*args):
        self.events.append('check-flat')
        if self.fail=='nonflat': raise RuntimeError('nonflat')
    def backup(self,path):
        self.assertFalse(self.source_enabled);path.mkdir(mode=0o700)
        (path/'.cd-managed').write_text(path.name);(path/'.cd-managed').chmod(0o600)
        with tarfile.open(path/'config.tar','w') as archive:
            archive.add(self.runtime,arcname='./runtime.env')
        (path/'config.tar').chmod(0o600)
        (path/'SHA256SUMS').write_text(hashlib.sha256((path/'config.tar').read_bytes()).hexdigest()+'  config.tar\n')
        (path/'SHA256SUMS').chmod(0o600)
        self.events.append('backup')
        if self.fail=='backup': raise RuntimeError('backup')
    def stop(self):
        self.assertFalse(self.source_enabled);self.events.append('stop')
        self.hold.touch();self.running=False
    def start(self,*args,**kwargs):
        self.assertFalse(self.source_enabled);self.events.append('start')
        self.hold.unlink();self.running=True;self.effective=self.flag(self.runtime)
        if self.fail=='start': raise RuntimeError('start failed after flag')
    def verify(self,active,expected,digest,exact_owner=False,drain=None):
        self.assertEqual(active,self.active);self.assertTrue(self.running)
        self.assertEqual(self.effective,expected);self.assertEqual(self.flag(self.runtime),expected)
        self.assertEqual(hashlib.sha256(self.runtime.read_bytes()).hexdigest(),digest)
        self.events.append('verify-'+expected)
        if expected=='1':
            if self.fail=='verify': raise RuntimeError('verification fail')
            if self.fail=='expired': self.source_expired=True
        return ('verified-process-identity',)
    def source_ready(self,source,terms,stage='active'):
        self.assertEqual((source,terms),(self.SOURCE,self.TERMS))
        if self.source_expired: raise RuntimeError('expired')
        if stage in ('fenced','activate','restore'): self.assertFalse(self.source_enabled)
        else: self.assertTrue(self.source_enabled)
    def source_fence(self,source,terms):
        self.source_ready(source,terms,'initial')
        self.source_enabled=False;self.events.append('source-fenced')
    def source_enable(self,source,terms,stage):
        self.source_ready(source,terms,stage)
        self.assertEqual(stage,'activate');self.assertIn('verify-1',self.events)
        self.source_enabled=True;self.events.append('source-enabled')
        if self.fail=='restart-during-enable':self.fail='verify'
    def source_restore(self,marker):
        self.assertEqual(self.effective,'0')
        if self.source_expired: raise RuntimeError('expired')
        self.source_enabled=True;self.events.append('source-restored')
    def source_recovery_fence(self,marker):
        self.source_enabled=False;self.events.append('source-fenced-recovery')
    def invoke(self):
        with patch('sys.stdout',new_callable=io.StringIO) as out:
            cd.configure_onchain_spot(self.SOURCE+':'+self.TERMS)
            self.assertNotIn('never-print',out.getvalue())
    def recover_config(self):
        with patch('sys.stdout',new_callable=io.StringIO) as out:
            cd.recover_onchain_spot();self.assertNotIn('never-print',out.getvalue())
    def test_exact_narrow_flag_and_no_source_provider_until_verified(self):
        self.invoke()
        self.assertEqual(self.runtime.read_bytes(),self.original.replace(b'PICKS=0',b'PICKS=1'))
        self.assertEqual(self.events,['verify-0','drain','check-flat','source-fenced','backup','stop',
                        'check-flat','doctor','start','verify-1','source-enabled','verify-1','clear'])
        self.assertTrue(self.source_enabled);self.assertEqual(self.gate,'open');self.assertFalse(cd.spot_marker_present())
        self.invoke() # exact enabled idempotent, no stop
        self.assertEqual(self.events[-1],'verify-1');self.assertEqual(self.events.count('stop'),1)
    def test_preflight_nonflat_never_stops_or_mutates_source_or_flag(self):
        self.fail='nonflat'
        with self.assertRaises(RuntimeError):self.invoke()
        self.assertEqual(self.runtime.read_bytes(),self.original);self.assertTrue(self.source_enabled)
        self.assertEqual(self.gate,'open');self.assertFalse(cd.spot_marker_present())
        self.assertNotIn('stop',self.events);self.assertNotIn('source-fenced',self.events)
    def test_conflicting_override_or_ambiguous_flag_fails_before_gate(self):
        (self.etc/'api.env').write_text('TA_ONCHAIN_SPOT_PICKS=0\n');(self.etc/'api.env').chmod(0o600)
        with self.assertRaises(RuntimeError):self.invoke()
        self.assertEqual(self.gate,'open');self.assertEqual(self.events,[])
        (self.etc/'api.env').unlink()
        for data in (b'TA_ONCHAIN_SPOT_PICKS=0\nTA_ONCHAIN_SPOT_PICKS=0\n',b'export TA_ONCHAIN_SPOT_PICKS=0\n'):
            with self.assertRaises(RuntimeError):cd.enable_spot_bytes(data,'0')
        self.assertEqual(cd.enable_spot_bytes(b'EXAMPLE=value','unset'),b'EXAMPLE=value\nTA_ONCHAIN_SPOT_PICKS=1\n')
    def test_failure_after_config_change_remains_fenced_and_explicit_recovery_restores_only_original(self):
        self.fail='verify'
        with self.assertRaises(RuntimeError):self.invoke()
        self.assertEqual(self.gate,self.active.name);self.assertFalse(self.source_enabled)
        self.assertEqual(cd.read_spot_marker()['stage'],'backup-verified')
        self.assertEqual(self.effective,'1');self.assertNotIn('source-enabled',self.events)
        self.fail=None
        self.recover_config()
        self.assertTrue(self.source_enabled);self.assertEqual(self.runtime.read_bytes(),self.original)
        self.assertEqual(self.effective,'0');self.assertEqual(self.gate,'open');self.assertFalse(cd.spot_marker_present())
        self.assertLess(self.events.index('verify-0',self.events.index('source-fenced-recovery')),self.events.index('source-restored'))
    def test_expired_after_verification_never_enables_and_recovery_fails_closed(self):
        self.fail='expired'
        with self.assertRaises(RuntimeError):self.invoke()
        self.assertFalse(self.source_enabled);self.assertNotIn('source-enabled',self.events)
        self.assertEqual(self.gate,self.active.name);self.assertTrue(cd.spot_marker_present())
        self.fail=None
        with self.assertRaises(RuntimeError):self.recover_config()
        self.assertFalse(self.source_enabled);self.assertEqual(self.gate,self.active.name);self.assertTrue(cd.spot_marker_present())
    def test_corrupted_backup_and_changed_config_reject_recovery(self):
        self.fail='start'
        with self.assertRaises(RuntimeError):self.invoke()
        marker=cd.read_spot_marker()
        b=self.backups/marker['backup']/'config.tar';saved=b.read_bytes();b.write_bytes(b'corrupt')
        self.fail=None
        with self.assertRaises(subprocess.CalledProcessError):self.recover_config()
        self.assertEqual(self.gate,self.active.name);self.assertFalse(self.source_enabled)
        b.write_bytes(saved)
        self.runtime.write_bytes(b'TA_ONCHAIN_SPOT_PICKS=1\nUNREVIEWED=x\n')
        with self.assertRaises(RuntimeError):self.recover_config()
        self.assertFalse(self.source_enabled);self.assertTrue(cd.spot_marker_present())
    def test_restart_during_sql_enable_rechecks_under_closed_gate_and_fences(self):
        self.fail='restart-during-enable'
        with self.assertRaises(RuntimeError):self.invoke()
        self.assertIn('source-enabled',self.events)
        self.assertEqual(self.events[-2:],['verify-1','source-fenced-recovery'])
        self.assertFalse(self.source_enabled);self.assertEqual(self.gate,self.active.name)
        self.assertTrue(cd.spot_marker_present());self.assertNotIn('clear',self.events)

    def test_crash_after_fence_before_backup_recovers_exact_original(self):
        self.fail='backup'
        with self.assertRaises(RuntimeError):self.invoke()
        self.assertEqual(cd.read_spot_marker()['stage'],'intent');self.assertFalse(self.source_enabled)
        self.assertEqual(self.runtime.read_bytes(),self.original);self.assertNotIn('stop',self.events)
        self.fail=None;self.recover_config()
        self.assertTrue(self.source_enabled);self.assertEqual(self.gate,'open');self.assertFalse(cd.spot_marker_present())
    def test_crash_after_gate_open_receipt_recovery_does_not_restart(self):
        self.invoke()
        marker=dict(version=1,release=self.active.name,source=self.SOURCE,terms=self.TERMS,backup='1-'+self.active.name,
                    old=hashlib.sha256(self.original).hexdigest(),new=hashlib.sha256(self.runtime.read_bytes()).hexdigest(),
                    old_flag='0',prior_source_enabled=True,stage='enabled-verified')
        cd.write_spot_marker(marker)
        self.recover_config()
        self.assertEqual(self.events.count('stop'),1);self.assertFalse(cd.spot_marker_present())
    def test_receiver_blocks_marker_even_with_open_gate(self):
        cd.spot_marker().touch()
        with patch.object(receive,'ROOT',self.root),patch.object(receive,'legacy_split_absent',return_value=True),patch.object(receive,'log_phase'),patch.object(receive.subprocess,'run') as command:
            with self.assertRaisesRegex(SystemExit,'unresolved recovery'):receive.activate(self.active.name,None)
            command.assert_not_called()


    def test_process_restart_during_health_or_reconciliation_rejects_exact_verification(self):
        for during in ('health','reconcile'):
            with self.subTest(during=during):
                original=('api-pid','api-inv','api-start','worker','worker-inv','worker-start','child','child-start',self.active)
                restarted=('replacement-api-pid','replacement-inv','replacement-start',*original[3:])
                with (patch.object(cd,'spot_runtime_identity',side_effect=[original,restarted]),
                      patch.object(cd,'schema',return_value=['schema']*2),patch.object(cd,'manifest',return_value='schema'),
                      patch.object(cd,'health'),patch.object(cd,'host_environment'),patch.object(cd,'effective_spot_flag'),
                      patch.object(cd,'check_release'),patch.object(cd,'drain_state',return_value=self.active.name)):
                    # Replacement has the same effective flags but is a different invocation.
                    with self.assertRaises(RuntimeError):
                        _real_verify_spot_runtime(self.active,'0',hashlib.sha256(self.original).hexdigest(),True,self.active.name)

    def test_restart_between_health_verification_and_final_enable_keeps_source_fenced(self):
        with patch.object(cd,'spot_runtime_identity',return_value=('replacement-invocation',)):
            with self.assertRaises(RuntimeError):self.invoke()
        self.assertFalse(self.source_enabled);self.assertTrue(cd.spot_marker_present())
        self.assertEqual(self.gate,self.active.name);self.assertNotIn('source-enabled',self.events)



class InstalledSupervisorUnitPolicy(unittest.TestCase):
    def setUp(self):
        self.policy=runpy.run_path(str(Path(__file__).resolve().parents[1]/'deploy/gcp/staged-split-unit-fragments.py'))
        p=self.policy
        self.pid=1234
        self.values=dict.fromkeys(p['SUPERVISOR_FIXED'],'')
        self.values.update(Id=p['SUPERVISOR'],LoadState='loaded',ActiveState='active',SubState='running',MainPID=str(self.pid),
            ControlGroup='/system.slice/'+p['SUPERVISOR'],FragmentPath='/etc/systemd/system/'+p['SUPERVISOR'],
            NeedDaemonReload='no',Type='simple',User='root',Group='root',WorkingDirectory='/',Restart='no',
            KillMode='control-group',SendSIGKILL='no',NoNewPrivileges='yes',ProtectSystem='strict',ProtectHome='yes',
            PrivateTmp='yes',ProtectKernelTunables='yes',ProtectControlGroups='yes',RestrictSUIDSGID='yes',UMask='0077',
            CapabilityBoundingSet=' '.join(p['SUPERVISOR_CAPS']).lower(),ReadWritePaths=' '.join(p['SUPERVISOR_WRITES']),
            TimeoutStopUSec='30s',Requires='sysinit.target system.slice',Conflicts='shutdown.target')
    def parse(self,**changes):
        values={**self.values,**changes}
        return self.policy['parse_installed_root_supervisor']('\n'.join(k+'='+v for k,v in values.items()),self.pid)
    def test_fixed_role_descriptor_and_effective_candidate_not_activation(self):
        p=self.policy
        descriptor=p['render_installed_root_supervisor']()
        self.assertEqual(descriptor['activation'],'FORBIDDEN')
        self.assertEqual(descriptor['actualHostPrivilegeQualification'],'unverified')
        self.assertEqual(descriptor['approvedCapsCandidate'],'000000000008000d')
        self.assertEqual(descriptor['fragmentDigest'],hashlib.sha256(descriptor['fragment'].encode()).hexdigest())
        self.assertIn('ExecStart=/usr/bin/python3 -I /usr/local/lib/tradeastra/split/installed-root-control-service.py',descriptor['fragment'])
        self.assertEqual(self.parse()['activation'],'FORBIDDEN')
    def test_effective_protection_drift_and_stop_propagation_denied(self):
        for changes in (
            {'CapabilityBoundingSet':self.values['CapabilityBoundingSet']+' cap_sys_admin'},
            {'ReadWritePaths':self.values['ReadWritePaths']+' /'},
            {'MainPID':'1235'},{'ControlGroup':'/foreign'}, {'PartOf':'tradeastra-split-kernel.service'},
            {'Wants':'tradeastra-split-paper.service'},{'PropagatesStopTo':'tradeastra-split-api-a.service'},
            {'Restart':'always'}, {'SendSIGKILL':'yes'}, {'DropInPaths':'/foreign.conf'},
            {'NeedDaemonReload':'yes'}, {'Type':'forking'}, {'AmbientCapabilities':'cap_setuid'},
            {'ProtectSystem':'no'}, {'ReadWritePaths':'/run/tradeastra-control'}):
            with self.subTest(changes=changes):
                with self.assertRaises(self.policy['UnqualifiedUnit']):self.parse(**changes)



class InstalledSplitSetupPolicy(unittest.TestCase):
    def setUp(self):
        self.p=runpy.run_path(str(Path(__file__).resolve().parents[1]/'deploy/gcp/installed-split-setup.py'))
        self.wire=self.p['wire'];self.digest=self.p['digest'];self.now=1_000_000
        self.v={k:'2'*64 for k in self.p['SETUP_KEYS']}
        self.v.update(revision='b29-protected-split-setup.1',scope='protected_split_setup.1',release='a'*40,legacyRelease='b'*40,
            schema='051-strategy-history.sql',approvedCaps='000000000008000d',issuedAtMs=self.now-1000,expiresAtMs=self.now+1000,
            identities={'kernelUid':2101,'apiUid':2102,'paperUid':2103,'socketGid':2104,'paperGid':2105},
            helpers={k:'3'*64 for k in self.p['HELPERS']},
            unitFragments={k:'4'*64 for k in self.p['SLOTS']},
            legacyExit={role:{'pid':i+200,'starttime':i+100,'cgroup':group} for i,(role,group) in enumerate(self.p['LEGACY_CGROUPS'].items())})
        files={};expected={'fixture':'synthetic_only'}
        for role,slot in (('kernel','kernel'),('api','api-a'),('paper','paper')):
            identity={'uid':self.v['identities'][role+'Uid'],'env':{}};gid=2105 if role=='paper' else 2104
            profile={'revision':'b29-installed-role-envelope.1','slot':slot,'release':self.v['release'],'closureDigest':self.v['artifactDigest'],
                'gid':gid,'socketGid':2104,'expected':expected,'profile':identity}
            if role!='paper':profile['peer']={}
            if role=='api':profile.update(newsProfile=None,tickerMode='disabled')
            name=slot+('.profile-template.json' if role=='paper' else '.profile.json')
            files[name]=profile
            files[role+'.preflight.json']={'revision':'b29-installed-role-preflight.1','role':role,'release':self.v['release'],'gid':gid,'profile':identity,'expected':expected}
            selector={k:'5'*64 for k in self.p['SELECTOR_KEYS']}
            selector.update(revision='b29-installed-role-selector.1',slot=slot,release=self.v['release'],closureDigest=self.v['artifactDigest'],uid=identity['uid'],
                gid=gid,stopSeconds=10,unitFragmentDigest=self.v['unitFragments'][slot],supervisorFragmentDigest=self.v['supervisorFragmentDigest'],
                closureHelperDigest=self.v['helpers']['kernel-closure.mjs'],bootstrapDigest=self.v['helpers']['installed-split-bootstrap.py'],
                custodyHelperDigest=self.v['helpers']['kernel-host-custody.py'],unitPolicyDigest=self.v['helpers']['staged-split-unit-fragments.py'])
            if role=='paper':selector.pop('profileDigest')
            else:selector['profileDigest']=self.digest(self.wire(profile))
            files[slot+'.selection-unbound.json']=selector
        self.files={k:self.wire(x) for k,x in files.items()};self.bind()
    def bind(self):
        self.v['roleFiles']={k:self.digest(raw) for k,raw in self.files.items()}
        self.v['roleBundleDigest']=self.digest(self.wire(self.v['roleFiles']))
        self.v['kernelSelectorTemplateDigest']=self.v['roleFiles']['kernel.selection-unbound.json']
    def test_exact_setup_and_real_nonce_sealing_are_distinct(self):
        validated=self.p['validate_setup'](self.wire(self.v),self.now)
        self.assertEqual(validated,self.v)
        nonce='a'*64;sealed,hashes,bundle=self.p['seal_template_bundle'](validated,self.files,nonce)
        self.assertEqual(sealed,self.p['seal_template_bundle'](validated,self.files,nonce)[0])
        self.assertEqual(len(sealed),9)
        self.assertEqual(bundle,self.digest(self.wire(hashes)))
        for slot in self.p['SLOTS']:
            name=slot+('.selection-template.json' if slot=='paper' else '.selection.json')
            self.assertEqual(json.loads(sealed[name])['approvalDigest'],nonce)
            self.assertNotIn('approvalDigest',json.loads(self.files[slot+'.selection-unbound.json']))
        self.assertNotIn('firstAdoptionDigest',validated)
        self.assertNotEqual(bundle,self.v['roleBundleDigest'])
        self.assertNotEqual(bundle,self.p['seal_template_bundle'](validated,self.files,'b'*64)[2])
        with self.assertRaises(self.p['UnqualifiedSetup']):self.p['seal_template_bundle'](validated,self.files,validated['setupApprovalDigest'])
    def test_expiry_unknown_field_noncanonical_role_hash_and_alias_rejected(self):
        u=self.p['UnqualifiedSetup'];validate=self.p['validate_setup']
        for item in ({**self.v,'firstAdoptionDigest':'a'*64},{**self.v,'expiresAtMs':self.now},
                     {**self.v,'roleBundleDigest':'0'*64},{**self.v,'identities':{**self.v['identities'],'apiUid':2101}}):
            with self.assertRaises(u):validate(self.wire(item),self.now)
        with self.assertRaises(u):validate(self.wire(self.v)+b'\n',self.now)
        with self.assertRaises(u):self.p['validate_templates'](self.v,{**self.files,'kernel.profile.json':b'{}'})
    def test_even_rehashed_template_may_not_supply_nonce_or_wrong_role_pin(self):
        u=self.p['UnqualifiedSetup']
        filename='kernel.selection-unbound.json';original=self.files[filename]
        for field,value in (('approvalDigest','f'*64),('uid',2102),('closureDigest','f'*64),('unitFragmentDigest','f'*64)):
            self.files[filename]=self.wire({**json.loads(original),field:value});self.bind()
            with self.assertRaises(u):self.p['validate_templates'](self.v,self.files)


    def test_role_receipt_exact_setup_and_count_binding(self):
        r={'revision':'b29-split-role-install-receipt.1','status':'installed_not_activated',
           'setupManifestDigest':self.digest(self.wire(self.v)),'signedStageReceiptDigest':'9'*64,'loginCount':15,'roleCount':21,'installedAtMs':self.now-1}
        r.update({k:self.v[k] for k in ('setupApprovalDigest','release','schema','clusterFingerprint','rolePlanDigest','roleBundleDigest')})
        validate=self.p['validate_role_receipt'];u=self.p['UnqualifiedSetup']
        self.assertEqual(validate(self.wire(self.v),self.v,self.wire(r),self.now,'9'*64),r)
        for drift in ({'roleCount':19},{'signedStageReceiptDigest':'f'*64},{'clusterFingerprint':'f'*64},{'setupManifestDigest':'f'*64},{'installedAtMs':self.now+1},{'status':'activated'}):
            with self.assertRaises(u):validate(self.wire(self.v),self.v,self.wire({**r,**drift}),self.now,'9'*64)
    def test_disposable_new_file_is_exclusive_and_never_follows_symlink(self):
        # Actual isolated local files only, no root/systemd/provider paths.
        with tempfile.TemporaryDirectory(prefix='b29-setup-owned-') as tmp:
            root=Path(tmp);fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:
                write=self.p['publish_new_file'];uid=os.getuid();gid=os.getgid()
                write(fd,'fixture.json',b'{"synthetic":true}',0o400,uid,gid)
                self.assertEqual((root/'fixture.json').read_bytes(),b'{"synthetic":true}')
                self.assertEqual((root/'fixture.json').stat().st_mode&0o777,0o400)
                with self.assertRaises(FileExistsError):write(fd,'fixture.json',b'changed',0o400,uid,gid)
                (root/'link.json').symlink_to(root/'fixture.json')
                with self.assertRaises(FileExistsError):write(fd,'link.json',b'changed',0o400,uid,gid)
                with self.assertRaises(self.p['UnqualifiedSetup']):write(fd,'../foreign',b'changed',0o400,uid,gid)
                self.assertEqual((root/'fixture.json').read_bytes(),b'{"synthetic":true}')
            finally:os.close(fd)


    def test_fresh_separate_first_intent_and_actual_nonce_bind_sealed_approval(self):
        setup=self.wire(self.v);role=b'{"synthetic":"separate-role-receipt"}'
        receipt={'revision':'b29-split-setup-receipt.1','status':'files_staged_not_activated','setupManifestDigest':self.digest(setup),
            'roleReceiptDigest':self.digest(role),'signedStageReceiptDigest':'9'*64,'installedAtMs':self.now-500}
        receipt.update({k:self.v[k] for k in ('setupApprovalDigest','release','archiveDigest','artifactDigest','clusterFingerprint','roleBundleDigest','supervisorFragmentDigest')})
        receipt_raw=self.wire(receipt)
        intent={'revision':'b29-protected-first-adoption-intent.1','scope':'protected_first_adoption.1','intentApprovalDigest':'e'*64,
            'setupManifestDigest':self.digest(setup),'setupReceiptDigest':self.digest(receipt_raw),'roleReceiptDigest':self.digest(role),
            'issuedAtMs':self.now-100,'expiresAtMs':self.now+100}
        intent.update({k:self.v[k] for k in ('setupApprovalDigest','release','archiveDigest','artifactDigest','roleBundleDigest','legacyRelease','legacyExit')})
        validate=self.p['validate_first_intent'];u=self.p['UnqualifiedSetup']
        current=validate(self.v,setup,role,receipt_raw,self.wire(intent),self.v['release'],self.v['archiveDigest'],self.now,'9'*64)
        _,hashes,bundle=self.p['seal_template_bundle'](self.v,self.files,'c'*64)
        approved=json.loads(self.p['first_approval_bytes'](self.v,current,'c'*64,hashes,bundle))
        self.assertEqual(approved['approvalDigest'],'c'*64)
        self.assertEqual(approved['roleBundleDigest'],bundle)
        self.assertEqual(approved['kernelSelectorDigest'],hashes['kernel.selection.json'])
        with self.assertRaises(u):self.p['first_approval_bytes'](self.v,current,intent['intentApprovalDigest'],hashes,bundle)
        for drift in ({'scope':'protected_split_setup.1'},{'setupReceiptDigest':'f'*64},{'expiresAtMs':self.now},{'release':'f'*40}):
            with self.assertRaises(u):validate(self.v,setup,role,receipt_raw,self.wire({**intent,**drift}),self.v['release'],self.v['archiveDigest'],self.now,'9'*64)


    def test_os_named_nonlogin_distinct_identity_and_group_guard(self):
        p=self.p;ids=self.v['identities'];accounts={};memberships={}
        for role,name in p['OS_NAMES'].items():
            gid=ids['paperGid' if role=='paper' else 'socketGid']
            accounts[role]={'name':name,'uid':ids[role+'Uid'],'gid':gid,'shell':'/usr/sbin/nologin'}
            memberships[role]=[gid]
        groups={'socket':{'name':p['SOCKET_GROUP'],'gid':ids['socketGid']},'paper':{'name':p['PAPER_GROUP'],'gid':ids['paperGid']}}
        qualify=p['qualify_os_identities'];u=p['UnqualifiedSetup']
        qualify(self.v,accounts,groups,memberships,2999)
        with self.assertRaises(u):qualify(self.v,accounts,groups,{**memberships,'api':[ids['socketGid'],0]},2999)
        with self.assertRaises(u):qualify(self.v,accounts,groups,memberships,ids['kernelUid'])
        with self.assertRaises(u):qualify(self.v,{**accounts,'paper':{**accounts['paper'],'shell':'/bin/bash'}},groups,memberships,2999)
    def test_nonce_cleanup_never_prunes_protected_receipts_or_links(self):
        with tempfile.TemporaryDirectory(prefix='b29-nonce-owned-') as tmp:
            root=Path(tmp);current='a'*64;old='b'*64
            for name in (current,old,'split-setup.approval.json','split-role-install.receipt.json','c'*64+'.slot-claim'):
                p=root/name;p.write_bytes(b'fixture');p.chmod(0o600);os.utime(p,(10,10))
            (root/'split-setup.bundle').mkdir();(root/('d'*64)).symlink_to(root/'split-role-install.receipt.json')
            (root/('e'*64)).mkdir();os.utime(root/('e'*64),(10,10))
            receive.prune_old_nonce_files(root,current,100000,os.getuid(),os.getgid())
            self.assertFalse((root/old).exists());self.assertTrue((root/current).exists())
            for name in ('split-setup.approval.json','split-role-install.receipt.json','c'*64+'.slot-claim','split-setup.bundle','d'*64,'e'*64):
                self.assertTrue((root/name).exists())
    def test_signed_setup_reservation_cannot_activate_legacy_even_on_failure(self):
        release='a'*40;archive='b'*64;nonce='c'*64;lock=object()
        with patch.object(receive,'split_path_present',side_effect=lambda p:p==receive.SPLIT_SETUP_APPROVAL),patch.object(receive,'log_phase'),patch.object(receive.subprocess,'run') as runtime,patch.object(receive,'load_split_setup') as load:
            with self.assertRaises(SystemExit):receive.activate(release,lock,archive,nonce)
            load.return_value.qualify_signed_staging.assert_called_once_with(receive,release,archive,nonce,lock);runtime.assert_not_called()
            load.side_effect=RuntimeError()
            with self.assertRaises(SystemExit):receive.activate(release,lock,archive,nonce)
            runtime.assert_not_called()


    def test_preexisting_first_approval_is_held_not_resealed(self):
        release='a'*40;archive='b'*64;nonce='c'*64
        with patch.object(receive,'split_path_present',side_effect=lambda p:p==receive.FIRST_ADOPTION_APPROVAL),patch.object(receive,'log_phase'),patch.object(receive.subprocess,'run') as runtime,patch.object(receive,'load_split_setup') as load,patch.object(receive,'record_split_dispatch_proof') as proof:
            with self.assertRaises(SystemExit):receive.dispatch_first_adoption(release,archive,object(),nonce)
            load.assert_not_called();proof.assert_not_called();runtime.assert_not_called()


    def signed_stage_fixture(self):
        setup=self.wire(self.v);proof={'revision':'b29-signed-dispatch.1','release':self.v['release'],'archiveDigest':self.v['archiveDigest'],
            'approvalDigest':'c'*64,'receiverPid':1234,'receiverStarttime':'987654','lockDev':37,'lockInode':2468}
        proof_raw=self.wire(proof)
        receipt={'revision':'b29-split-signed-stage-receipt.1','status':'signed_staged_not_activated','setupManifestDigest':self.digest(setup),
            'signedProofDigest':self.digest(proof_raw),'stagedAtMs':self.now-100}
        receipt.update({k:self.v[k] for k in ('setupApprovalDigest','release','archiveDigest','artifactDigest','roleBundleDigest','clusterFingerprint')})
        receipt.update({k:proof[k] for k in ('approvalDigest','receiverPid','receiverStarttime','lockDev','lockInode')})
        return setup,proof,receipt
    def test_exact_signed_stage_receipt_binds_current_setup_and_actual_historical_nonce(self):
        setup,proof,receipt=self.signed_stage_fixture();validate=self.p['validate_signed_stage_receipt'];u=self.p['UnqualifiedSetup']
        self.assertEqual(validate(setup,self.v,self.wire(receipt),self.wire(proof),self.now),receipt)
        # Retained stage evidence may outlive short setup approval; it is
        # not current authority and cannot itself authorize DDL/admission.
        self.assertEqual(validate(setup,self.v,self.wire(receipt),self.wire(proof),self.v['expiresAtMs']+1),receipt)
        for drift in ({'status':'activated'},{'setupManifestDigest':'f'*64},{'archiveDigest':'f'*64},{'artifactDigest':'f'*64},
                      {'roleBundleDigest':'f'*64},{'clusterFingerprint':'f'*64},{'approvalDigest':self.v['setupApprovalDigest']},
                      {'receiverPid':5678},{'receiverStarttime':'0'},{'lockInode':0},{'stagedAtMs':self.v['expiresAtMs']}):
            with self.assertRaises(u):validate(setup,self.v,self.wire({**receipt,**drift}),self.wire(proof),self.now)
        forged={**proof,'receiverPid':5678};mutated={**receipt,'signedProofDigest':self.digest(self.wire(forged))}
        with self.assertRaises(u):validate(setup,self.v,self.wire(mutated),self.wire(forged),self.now)
        with self.assertRaises(u):validate(setup,self.v,self.wire(receipt)+b'\n',self.wire(proof),self.now)
    def test_disposable_stage_receipt_retains_exact_nonce_and_refuses_overwrite(self):
        setup,proof,receipt=self.signed_stage_fixture();validate=self.p['validate_signed_stage_receipt']
        with tempfile.TemporaryDirectory(prefix='b29-signed-stage-owned-') as tmp:
            root=Path(tmp);fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);uid=os.getuid();gid=os.getgid()
            try:
                write=self.p['publish_new_file'];name='split-signed-stage.receipt.json';nonce=proof['approvalDigest']
                write(fd,nonce,self.wire(proof),0o600,uid,gid);write(fd,name,self.wire(receipt),0o400,uid,gid)
                with self.assertRaises(FileExistsError):write(fd,name,b'{"status":"other"}',0o400,uid,gid)
                old=root/('b'*64);old.write_bytes(b'old');old.chmod(0o600)
                os.utime(root/nonce,(10,10));os.utime(old,(10,10))
                receive.prune_old_nonce_files(root,'a'*64,100000,uid,gid)
                self.assertFalse(old.exists())
                self.assertEqual(validate(setup,self.v,(root/name).read_bytes(),(root/nonce).read_bytes(),self.now),receipt)
                # Uncertain protected receipt custody must preserve all
                # historical nonce evidence, not infer which one to delete.
                (root/name).chmod(0o600);old.write_bytes(b'old');old.chmod(0o600);os.utime(old,(10,10))
                receive.prune_old_nonce_files(root,'a'*64,100000,uid,gid)
                self.assertTrue(old.exists());self.assertTrue((root/nonce).exists())
            finally:os.close(fd)

class ProtectedRoleInstallerAdditionalProof(unittest.TestCase):
    def test_exact_immutable_release_reuse(self):
        root=Path(__file__).resolve().parents[1]
        out=subprocess.run([sys.executable,'-B',str(root/'tests/gcp-release-reuse.py')],cwd=root,capture_output=True,timeout=30)
        self.assertEqual(out.returncode,0,'immutable release reuse fixture failed')

    def test_exact_cluster_fingerprint_pure_drift_guards(self):
        root=Path(__file__).resolve().parents[1]
        out=subprocess.run([sys.executable,'-B',str(root/'tests/b29-role-install-cluster.py')],cwd=root,capture_output=True,timeout=30)
        self.assertEqual(out.returncode,0,'owned cluster fingerprint fixture failed')

    def test_owned_actual_inherited_flock_and_withdrawal(self):
        root=Path(__file__).resolve().parents[1]
        out=subprocess.run([sys.executable,'-B',str(root/'tests/b29-role-flock-owned.py')],cwd=root,capture_output=True,timeout=60)
        self.assertEqual(out.returncode,0,'owned physical flock fixture failed')
        self.assertIn(b'PASS owned temporary physical inherited FLOCK and withdrawal',out.stdout)


class ProtectedSplitPrepareProjection(unittest.TestCase):
    def setUp(self):
        self.p=runpy.run_path(str(Path(__file__).resolve().parents[1]/'deploy/gcp/installed-split-prepare.py'))
        self.api=dict(self.p['SHARED']);self.worker=dict(self.p['SHARED'])
        self.api.update(PORT='3000',TA_ORIGIN='https://tradeastra.solutioneers.in',TA_OIDC_ISSUER='https://auth.solutioneers.in',
            TA_OIDC_CLIENT_ID='synthetic-fixture',TA_TESTNET_SECRET_KEY='fixture-old-testnet-key-'+'x'*32,TA_TESTNET_ARMED='1')
        self.worker.update(TA_TESTNET_SECRET_KEY=self.api['TA_TESTNET_SECRET_KEY'],TA_TESTNET_ARMED='1')
        for env in (self.api,self.worker):env.update(TA_ONCHAIN_SPOT_PICKS='1',TA_SYNTHETIC_PICKS='1',TA_STRATEGY_SIMULATION='1')
        for k in self.p['NEWS']:self.api[k]='synthetic-news-value'
        self.rows={'paperEncryptedRows':0,'backtestEncryptedRows':0};self.old=['synthetic-old-db-token']
    def project(self,**kw):
        return self.p['project_legacy'](kw.get('api',self.api),kw.get('worker',self.worker),kw.get('rows',self.rows),kw.get('old',self.old))
    def test_exact_current_effective_projection_zero_workspace_none_oidc(self):
        value=self.project()
        self.assertEqual(value['api']['TA_OIDC_CLIENT_AUTH_METHOD'],'none')
        self.assertEqual(value['paper']['TA_MARKET_PICKS'],'0')
        self.assertEqual(value['paper']['TA_ONCHAIN_SPOT_PICKS'],'1')
        self.assertEqual(value['workspace']['keyMode'],'legacy_testnet_fallback')
        self.assertNotIn('TA_WORKSPACE_SECRET_KEY',value['api'])
        self.assertEqual(value['kernel']['TA_TESTNET_SECRET_KEY'],self.api['TA_TESTNET_SECRET_KEY'])
        self.assertEqual(set(value['newsProfile']['env']),set(self.p['NEWS']))
        self.assertFalse(any(k in value['kernel'] for k in self.p['NEWS']))
    def test_nonzero_rows_missing_current_values_and_divergence_refused(self):
        bad=self.p['Refused']
        for changes in (
            {'rows':{'paperEncryptedRows':1,'backtestEncryptedRows':0}},
            {'rows':{'paperEncryptedRows':0,'backtestEncryptedRows':1}},
            {'worker':{**self.worker,'TA_TESTNET_SECRET_KEY':'different'}},
            {'api':{**self.api,'TA_OIDC_CLIENT_AUTH_METHOD':'client_secret_basic'}},
            {'api':{**self.api,'TA_GROWW_PRODUCTION_READ':'1'}},
            {'worker':{**self.worker,'TA_MARKET_PICKS':'1'}},
            {'worker':{**self.worker,'TA_TESTNET_ARMED':'0'}},
            {'worker':{**self.worker,'GEMINI_API_KEY':'unexpected'}},
            {'api':{k:v for k,v in self.api.items() if k!='TA_NEWS_FALLBACK'}},
            {'worker':{k:v for k,v in self.worker.items() if k!='B03_PORT'}},
            {'old':[]}):
            with self.subTest(changes=list(changes)),self.assertRaises((bad,KeyError)):self.project(**changes)
    def test_existing_independent_workspace_key_preserved_only_with_fresh_zero_rows(self):
        api={**self.api,'TA_WORKSPACE_SECRET_KEY':'synthetic-existing-key-'+'y'*32}
        value=self.project(api=api);self.assertEqual(value['workspace']['keyMode'],'independent')
        self.assertEqual(value['api']['TA_WORKSPACE_SECRET_KEY'],api['TA_WORKSPACE_SECRET_KEY'])
        with self.assertRaises(self.p['Refused']):self.project(api=api,rows={'paperEncryptedRows':1,'backtestEncryptedRows':0})


    def test_protected_api_projection_exact_merge_and_presence(self):
        import shutil
        compare=self.p['compare_api_projection'];bad=self.p['Refused']
        node=shutil.which('node');self.assertIsNotNone(node)
        def env(values):return ''.join(f'{k}={v}\n' for k,v in values.items())
        common={k:v for k,v in self.api.items() if k in self.p['SHARED'] or k.startswith('TA_TESTNET_')}
        overrides={k:v for k,v in self.api.items() if k not in common}
        runtime=env({**common,'PORT':'1111'})
        roles=env({'UNRELATED_ROLE_PASSWORD':'synthetic-role-value'})
        api=env(overrides)
        compare(self.api,[runtime,roles,api],node=node)
        key='synthetic-independent-workspace-key'
        independent={**self.api,'TA_WORKSPACE_SECRET_KEY':key}
        compare(independent,[runtime,roles,api+env({'TA_WORKSPACE_SECRET_KEY':key})],node=node)
        for drift in (
            independent,
            {**self.api,'TA_OIDC_CLIENT_SECRET':'synthetic-different'},
            {**self.api,'GEMINI_API_KEY':'synthetic-different'},
            {k:v for k,v in self.api.items() if k!='TA_NEWS_FALLBACK'},
            {**self.api,'TA_MARKET_PICKS':'0'},
            {**self.api,'PORT':'1111'}):
            with self.assertRaises(bad):compare(drift,[runtime,roles,api],node=node)
        # Optional API override absent; effective selected values must still
        # be present in the required files, with no invented defaults.
        compare(self.api,[env(self.api),roles],node=node)
        with self.assertRaises(bad):compare(self.api,[runtime,roles],node=node)

    def test_api_config_provenance_must_remain_exact(self):
        from unittest.mock import patch
        verify=self.p['verified_api_projection'];scope=verify.__globals__;bad=self.p['Refused'];proof='a'*64
        with patch.dict(scope,{'api_config_provenance':lambda:'b'*64}):
            with self.assertRaises(bad):verify(123,proof)
        with patch.dict(scope,{'api_config_provenance':lambda:proof,
                'absent':lambda _:True,'root_bytes':lambda *_:b'FIXTURE=1\n',
                'selected_process_env':lambda _:self.api,'compare_api_projection':lambda *_:None}):
            self.assertEqual(verify(123,proof),self.api)
        observed=iter([proof,proof,'b'*64])
        with patch.dict(scope,{'api_config_provenance':lambda:next(observed),
                'absent':lambda _:True,'root_bytes':lambda *_:b'FIXTURE=1\n',
                'selected_process_env':lambda _:self.api,'compare_api_projection':lambda *_:None}):
            with self.assertRaises(bad):verify(123,proof)

    def test_api_loaded_environment_files_exact_order(self):
        from types import SimpleNamespace
        verify=self.p['verify_api_unit_config'];bad=self.p['Refused']
        exact='/etc/tradeastra/runtime.env (ignore_errors=no) /etc/tradeastra/roles.env (ignore_errors=no) /etc/tradeastra/api.env (ignore_errors=yes)'
        def mock(value):return SimpleNamespace(UNITS=('tradeastra@api.service',),run=lambda *_:value)
        verify(mock(exact))
        with self.assertRaises(bad):verify(mock(exact+' /etc/tradeastra/other.env (ignore_errors=yes)'))
        with self.assertRaises(bad):verify(mock('/etc/tradeastra/roles.env (ignore_errors=no) /etc/tradeastra/runtime.env (ignore_errors=no) /etc/tradeastra/api.env (ignore_errors=yes)'))

    def test_preparer_approval_is_distinct_bounded_exact_artifact_and_helper_manifest(self):
        setup=runpy.run_path(str(Path(__file__).resolve().parents[1]/'deploy/gcp/installed-split-setup.py'))
        from types import SimpleNamespace
        setup=SimpleNamespace(**{k:setup[k] for k in ('HELPERS','SLOTS','pins','LEGACY_CGROUPS')})
        import time
        now=time.time_ns()//1000000
        v={k:'a'*64 for k in ('prepareApprovalDigest','prepareHelperDigest','archiveDigest','artifactDigest','clusterFingerprint','receiverDigest',
            'legacyHelperDigest','setupHelperDigest','roleInstallerDigest','dispatcherDigest','supervisorDigest','nodeDigest','entrypointDigest','builderDigest','apiConfigProvenanceDigest')}
        v.update(revision='b29-protected-split-prepare.1',scope='protected_split_prepare.1',release='b'*40,legacyRelease='c'*40,
            schema='051-strategy-history.sql',helpers={k:'d'*64 for k in setup.HELPERS},stopSeconds={k:10 for k in setup.SLOTS},certDays=30,
            identities={'kernelUid':2101,'apiUid':2102,'paperUid':2103,'socketGid':2200,'paperGid':2201},
            legacyExit={k:{'pid':i+100,'starttime':i+10,'cgroup':group} for i,(k,group) in enumerate(setup.LEGACY_CGROUPS.items())},
            issuedAtMs=now-1000,expiresAtMs=now+60000)
        validate=self.p['verify_prepare_approval'];wire=self.p['wire'];self.assertEqual(validate(wire(v),setup),v)
        for drift in ({'scope':'protected_split_setup.1'},{'setupApprovalDigest':'f'*64},{'certDays':91},{'expiresAtMs':now-1},
                      {'helpers':{**v['helpers'],'unexpected':'f'*64}},{'builderDigest':'short'},{'apiConfigProvenanceDigest':'short'},{'release':v['legacyRelease']}):
            with self.assertRaises(self.p['Refused']):validate(wire({**v,**drift}),setup)

if __name__=='__main__':
    unittest.main()
