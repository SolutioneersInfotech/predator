"""Pure offline root evidence comparator tests. No provider/socket/process calls."""
import unittest,sys,copy,importlib.util,os,json,time
from pathlib import Path
F=Path(__file__).resolve().parent.parent/'deploy/gcp/kernel-host-custody.py';spec=importlib.util.spec_from_file_location('host_custody',F);m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
release='a'*40;digest='b'*64
def process(pid,uid,cgroup):
 return dict(pid=pid,starttime=42,uids=(uid,)*4,gids=(2103,)*4,groups=(),capEff=0,capPrm=0,capInh=0,noNewPrivs=1,state='S',cgroup=cgroup,cwd=(1,2),exe=(1,3))
def fixture():
 k=process(101,2101,'/system.slice/kernel.service');a=process(102,2102,'/system.slice/api.service');expected=dict(release=release,closureDigest=digest,kernelUid=2101,apiUid=2102,socketGid=2103,kernel={x:k[x] for x in ('pid','starttime','cgroup','cwd','exe')},api={x:a[x] for x in ('pid','starttime','cgroup','cwd','exe')},lockFd=7,lockIdentity=(3,4));measured=dict(format='tradeastra-kernel-full-artifact-v1',release=release,digest=digest,entries=1,bytes=1);lock=dict(pid=101,starttime=42,fd=7,identity=(3,4),exclusive=True);return [expected,measured,lock,k,a]
class Custody(unittest.TestCase):
 def test_exact_independent_evidence(self): self.assertTrue(m.verify_custody(*fixture()))
 def test_reject_mutations(self):
  for idx,key,val in [(0,'closureDigest','c'*64),(0,'apiUid',2101),(1,'release','c'*40),(1,'digest','d'*64),(2,'pid',102),(2,'starttime',43),(2,'fd',8),(2,'identity',(3,5)),(2,'exclusive',False),(3,'starttime',43),(3,'cgroup','/other'),(3,'cwd',(1,9)),(3,'exe',(1,9)),(3,'uids',(2101,2101,0,2101)),(3,'gids',(2103,2103,0,2103)),(3,'groups',(2103,0)),(3,'capEff',1),(3,'capInh',1),(3,'capPrm',1),(3,'noNewPrivs',0),(3,'state','Z'),(4,'pid',101)]:
   args=fixture();args[idx][key]=val
   with self.subTest(idx=idx,key=key),self.assertRaisesRegex(m.Unverified,'kernel_host_custody_unverified'):m.verify_custody(*args)
 def test_exact_flock_record_shape(self):
  identity=(os.makedev(8,10),123)
  exact='1: FLOCK ADVISORY WRITE 101 08:0a:123 0 EOF'
  self.assertEqual(m.exclusive_lock_records([exact],identity),[(101,'0','EOF')])
  for record in [exact.replace('FLOCK','POSIX'),exact.replace('WRITE','READ'),exact.replace(':123',':124'),exact.replace('08:0a:','08:0b:'),'-> '+exact,'pos: 0']:
   self.assertEqual(m.exclusive_lock_records([record],identity),[])
  self.assertNotEqual(m.exclusive_lock_records([exact,exact],identity),[(101,'0','EOF')])
 def test_fixed_publication_receipt_rejects_malformed_stale_or_foreign(self):
  expected=fixture()[0];now=time.monotonic_ns()//1_000_000
  value=dict(revision='b29-kernel-owner-receipt.1',release=release,closureDigest=digest,kernelPid=101,kernelStartTime='42',lockDev='3',lockInode='4',
      bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),scanMonoMs=now,issuedMonoMs=now,expiresMonoMs=now+1500,nonce='a'*64)
  encode=lambda v:json.dumps(v,separators=(',',':'),sort_keys=True).encode()
  m._verify_receipt_bytes(encode(value),expected)
  for patch in [dict(kernelPid=102),dict(lockInode='5'),dict(expiresMonoMs=now+1501),dict(scanMonoMs=1,issuedMonoMs=1,expiresMonoMs=2),dict(owner='verified')]:
   with self.subTest(patch=patch),self.assertRaises(m.Unverified):m._verify_receipt_bytes(encode(dict(value,**patch)),expected)
  with self.assertRaises(m.Unverified):m._PinnedRootDirectory('/tmp',2104)
 def test_physical_proof_distinct_without_api_dependency(self):
  from unittest.mock import patch
  expected,measured,lock,kernel,api=fixture()
  del expected['api'];del expected['apiUid']
  with patch.object(m.os,'geteuid',return_value=0),patch.object(m,'process_snapshot',return_value=kernel) as snapshot,patch.object(m,'read_lock_owner',return_value=lock):
   issued=m.issue_physical_kernel_owner(expected,measured)
   self.assertEqual(json.loads(issued)['revision'],'b29-kernel-physical-owner.1')
   self.assertNotIn('scanMonoMs',json.loads(issued))
   self.assertTrue(all(c.args==(101,) for c in snapshot.call_args_list))
   m._verify_physical_receipt_bytes(issued,expected)
   for update in [dict(scanMonoMs=1),dict(kernelPid=102),dict(expiresMonoMs=1),dict(closureDigest='d'*64)]:
    raw=json.dumps(dict(json.loads(issued),**update),separators=(',',':'),sort_keys=True).encode()
    with self.assertRaises(m.Unverified):m._verify_physical_receipt_bytes(raw,expected)
   snapshot.return_value=dict(kernel,state='T')
   with self.assertRaises(m.Unverified):m.issue_physical_kernel_owner(expected,measured)
   snapshot.return_value=kernel
  with patch.object(m.os,'geteuid',return_value=0),patch.object(m,'process_snapshot',return_value=kernel),patch.object(m,'read_lock_owner',return_value=dict(lock,exclusive=False)):
   with self.assertRaises(m.Unverified):m.issue_physical_kernel_owner(expected,measured)
 def test_independent_heartbeats_close_on_stop_or_error(self):
  from unittest.mock import patch,Mock
  import threading
  expected,measured,*_=fixture()
  for name,run,args in [('RootPhysicalOwnerPublication',m.run_physical_owner_heartbeat,(expected,measured)),('RootReadinessSupervisor',m.run_scan_readiness_heartbeat,(expected,measured,2104))]:
   stop=threading.Event();worker=Mock()
   worker.refresh_once.side_effect=lambda:stop.set()
   with patch.object(m.os,'geteuid',return_value=0),patch.object(m,name,return_value=worker):
    run(*args,stop)
   worker.refresh_once.assert_called_once_with();worker.close.assert_called_once_with()
   stop=threading.Event();worker=Mock();worker.refresh_once.side_effect=m.Unverified()
   with patch.object(m.os,'geteuid',return_value=0),patch.object(m,name,return_value=worker),self.assertRaises(m.Unverified):
    run(*args,stop)
   worker.close.assert_called_once_with()
   stop.set()
   with patch.object(m.os,'geteuid',return_value=0),patch.object(m,name) as ctor:
    run(*args,stop);ctor.assert_not_called()
 def test_cgroup_overlap(self):
  for path in ['/system.slice/kernel.service','/system.slice/kernel.service/child','/system.slice','/','/system.slice/../api']:
   args=fixture();args[0]['api']['cgroup']=path;args[4]['cgroup']=path
   with self.subTest(path=path),self.assertRaises(m.Unverified):m.verify_custody(*args)

class StagedUnitPin(unittest.TestCase):
 def test_exact_fixed_unit_no_discovery_or_reloaded_legacy(self):
  values=dict(Id=m.STAGED_KERNEL_UNIT,LoadState='loaded',ActiveState='active',SubState='running',
      MainPID='101',ExecMainPID='101',ControlGroup=m.STAGED_KERNEL_CGROUP,FragmentPath=m.STAGED_KERNEL_FRAGMENT,
      DropInPaths='',NeedDaemonReload='no')
  wire=lambda x:'\n'.join(f'{k}={v}' for k,v in x.items())
  self.assertEqual(m.parse_staged_kernel_unit(wire(values)),{'pid':101,'cgroup':m.STAGED_KERNEL_CGROUP})
  for key,value in [('Id','tradeastra@worker.service'),('LoadState','not-found'),('ActiveState','activating'),
      ('SubState','dead'),('MainPID','1'),('MainPID','0101'),('ExecMainPID','102'),('ControlGroup','/other'),
      ('FragmentPath','/tmp/unit'),('DropInPaths','/etc/systemd/system/foreign.conf'),('NeedDaemonReload','yes')]:
   with self.subTest(key=key),self.assertRaises(m.Unverified):
    m.parse_staged_kernel_unit(wire(dict(values,**{key:value})))
  for raw in [wire(values)+'\nMainPID=102',wire(values)+'\nEnvironment=secret',wire(values).replace('NeedDaemonReload=no',''), '']:
   with self.assertRaises(m.Unverified):m.parse_staged_kernel_unit(raw)

class StagedScanBinding(unittest.TestCase):
 def test_api_replacement_closes_only_scan_and_pins_each_new_identity(self):
  k=fixture()[0];events=[]
  k['kernel']['cgroup']=m.STAGED_KERNEL_CGROUP
  class H:
   def __init__(self,p):self.pid=p['api']['pid'];events.append(('bind',self.pid));self.pin=p
   def refresh_once(self):events.append(('refresh',self.pid));return True
   def close(self):events.append(('close',self.pid))
  binding=m._RootScanBinding(k,2102,H)
  a=dict(pid=201,starttime=10,cgroup=m.STAGED_API_CGROUP,cwd=(1,2),exe=(1,3))
  self.assertTrue(binding.refresh(a));self.assertTrue(binding.refresh(a))
  self.assertFalse(binding.refresh(None));self.assertFalse(binding.refresh(None))
  self.assertTrue(binding.refresh(dict(a,pid=202,starttime=11)));binding.close()
  self.assertEqual(events,[('bind',201),('refresh',201),('refresh',201),('close',201),('bind',202),('refresh',202),('close',202)])
  self.assertEqual(k['kernel']['pid'],101)
  for bad in [dict(a,pid=101),dict(a,cgroup='/legacy')]:
   with self.assertRaises(m.Unverified):binding.refresh(bad)
 def test_api_unit_parser_never_accepts_kernel_or_legacy_unit(self):
  vals=dict(Id=m.STAGED_API_UNIT,LoadState='loaded',ActiveState='active',SubState='running',
   MainPID='201',ExecMainPID='201',ControlGroup=m.STAGED_API_CGROUP,FragmentPath=m.STAGED_API_FRAGMENT,DropInPaths='',NeedDaemonReload='no')
  wire=lambda x:'\n'.join(f'{k}={v}' for k,v in x.items())
  self.assertEqual(m.parse_staged_api_unit(wire(vals)),{'pid':201,'cgroup':m.STAGED_API_CGROUP})
  with self.assertRaises(m.Unverified):m.parse_staged_kernel_unit(wire(vals))
  with self.assertRaises(m.Unverified):m.parse_staged_api_unit(wire(dict(vals,Id='tradeastra@api.service')))
class StagedFixedApiSlots(unittest.TestCase):
 def test_exact_slots_and_no_unknown_alias(self):
  for slot in ('a','b'):
   unit='tradeastra-split-api-'+slot+'.service'
   vals={'Id':unit,'LoadState':'loaded','ActiveState':'active','SubState':'running','MainPID':'201','ExecMainPID':'201',
    'ControlGroup':'/system.slice/'+unit,'FragmentPath':'/etc/systemd/system/'+unit,'DropInPaths':'','NeedDaemonReload':'no'}
   wire=lambda v:'\n'.join(k+'='+x for k,x in v.items())
   self.assertEqual(m.parse_staged_api_slot_unit(wire(vals),slot),{'pid':201,'cgroup':'/system.slice/'+unit})
   with self.assertRaises(m.Unverified):m.parse_staged_api_slot_unit(wire(vals),'b' if slot=='a' else 'a')
   with self.assertRaises(m.Unverified):m.parse_staged_api_slot_unit(wire(vals),'current')
   with self.assertRaises(m.Unverified):m.parse_staged_api_unit(wire(vals))
   with self.assertRaises(m.Unverified):m.parse_staged_api_slot_unit(wire(dict(vals,ControlGroup=m.STAGED_API_CGROUP)),slot)
if __name__=='__main__':unittest.main()
