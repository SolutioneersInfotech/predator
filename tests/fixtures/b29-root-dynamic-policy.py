"""Focused no-peer policy negatives with no host/systemd operations.
Actual host physical and receipt checks independently run in the full fixture.
"""
import unittest,importlib.util,sys,threading
from pathlib import Path
from unittest.mock import patch,Mock
p=Path(__file__).resolve().parents[2]/'deploy/gcp/staged-root-slot-supervisor.py'
spec=importlib.util.spec_from_file_location('test_dynamic_root',p);m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
class Policy(unittest.TestCase):
 def fixture(self):
  obj=m.DynamicRootReadinessSupervisor.__new__(m.DynamicRootReadinessSupervisor)
  obj.closed=False;obj._busy=threading.Lock();obj.expected={'release':'a'*40,'closureDigest':'b'*64,'kernelUid':2101,'socketGid':2103,'kernel':{'pid':101},'lockFd':7,'lockIdentity':(1,2)};obj.measured={};obj.window=None
  obj.last_wire=b'original';obj.publication=Mock();obj.publication.current=('exact-stamp',)
  obj.listener=Mock();obj.listener.accept.side_effect=TimeoutError()
  obj._check_listener=Mock();return obj
 def test_retain_only_on_no_peer_with_explicit_fresh_authority(self):
  x=self.fixture()
  with patch.object(m.os,'geteuid',return_value=0),patch.object(m.custody,'_verify_current_readiness_owner') as authority,patch.object(m.custody,'_verify_receipt_bytes') as expiry:
   self.assertEqual(x.refresh_once(),'retained_existing')
   self.assertGreaterEqual(authority.call_count,3);self.assertGreaterEqual(expiry.call_count,2)
   x.publication._publish.assert_not_called();x.publication.withdraw.assert_not_called();self.assertEqual(x.last_wire,b'original')
 def test_stale_receipt_unknown_owner_or_changed_stamp_withdraw(self):
  for mode in ('expiry','authority','stamp','missing'):
   x=self.fixture()
   if mode=='missing':x.last_wire=None
   if mode=='stamp':x.publication._same_target.side_effect=RuntimeError()
   with patch.object(m.os,'geteuid',return_value=0),patch.object(m.custody,'_verify_current_readiness_owner',side_effect=RuntimeError() if mode=='authority' else None),patch.object(m.custody,'_verify_receipt_bytes',side_effect=RuntimeError() if mode=='expiry' else None):
    self.assertEqual(x.refresh_once(),'unavailable');self.assertIsNone(x.last_wire);x.publication.withdraw.assert_called_once();x.publication._publish.assert_not_called()
 def test_accepted_peer_timeout_never_retains(self):
  x=self.fixture();peer=Mock();x.listener.accept.side_effect=None;x.listener.accept.return_value=(peer,None)
  with patch.object(m.os,'geteuid',return_value=0),patch.object(m.custody,'_verify_current_readiness_owner'),patch.object(m.custody,'issue_paper_readiness',side_effect=TimeoutError()),patch.object(m.custody,'_verify_receipt_bytes') as retain:
   self.assertEqual(x.refresh_once(),'unavailable');retain.assert_not_called();peer.close.assert_called_once();x.publication.withdraw.assert_called_once()
 def test_port_inventory_closed_only_with_complete_valid_tcp_tables(self):
  header="sl local_address rem_address st tx_queue\n"
  self.assertTrue(m.port_closed_from_tables(3000,(header,header)))
  self.assertFalse(m.port_closed_from_tables(3000,(header+"0: 0100007F:0BB8 00000000:0000 0A tail\n",header)))
  self.assertFalse(m.port_closed_from_tables(3000,(header,header+"0: "+("0"*32)+":0BB8 "+("0"*32)+":0000 0A tail\n")))
  self.assertTrue(m.port_closed_from_tables(3000,(header+"0: 0100007F:0BB8 0100007F:ABCD 01 tail\n",header)))
  self.assertFalse(m.port_closed_from_tables(3000,(header+"malformed\n",header)))
  self.assertFalse(m.port_closed_from_tables(3000,(header,"")))
class ConcreteUnitFragments(unittest.TestCase):
 def test_exact_bytes_independent_roles_and_no_mutable_selector(self):
  spec=importlib.util.spec_from_file_location('test_role_fragments',p.with_name('staged-split-unit-fragments.py'))
  f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
  pins={role:{'release':('b' if role=='api-b' else 'a')*40,'closureDigest':'c'*64} for role in f.UNITS}
  bundle=f.render_candidate_unit_bundle(pins,30);self.assertEqual(bundle['activation'],'FORBIDDEN')
  for role,v in bundle['units'].items():
   text=v['fragment'];self.assertIn('WorkingDirectory=/opt/tradeastra/'+pins[role]['release'],text)
   self.assertIn('staged-split-bootstrap.py '+role+'\n',text)
   for forbidden in ('/current','PartOf=','Requires=','BindsTo=','[Install]','Restart=always','EnvironmentFile=','ExecStart=+'):
    self.assertNotIn(forbidden,text)
  self.assertNotEqual(bundle['units']['api-a']['fragmentDigest'],bundle['units']['api-b']['fragmentDigest'])
  for role,release in [('api','a'*40),('api-b','current'),('kernel','../foreign')]:
   with self.assertRaises(f.UnqualifiedUnit):f.render_role_unit(role,release,30)
if __name__=='__main__':unittest.main()
