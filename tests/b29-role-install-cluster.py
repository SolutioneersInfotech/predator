"""Pure cluster pin checks; synthetic ledgers and mock read-only query only."""
import importlib.util,json,unittest
from pathlib import Path
p=Path(__file__).resolve().parents[1]/'deploy/gcp/installed-split-role-install.py';spec=importlib.util.spec_from_file_location('role_install',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class TestCluster(unittest.TestCase):
 def setUp(self):
  self.sid='111111111111111111';self.ledger=[dict(version=i,name=f'{i:03d}-fixture.sql' if i!=51 else '051-strategy-history.sql',digest='b'*64) for i in range(1,52)];self.result={db:dict(database=db,systemIdentifier=self.sid,ledger=json.loads(json.dumps(self.ledger))) for db in ('ta_backtest','ta_paper')};self.pin=m.digest(m.canonical({'systemIdentifier':self.sid,'databases':{db:self.ledger for db in self.result}}));self.calls=[]
 def query(self,name,sql):
  self.calls.append(name);self.assertTrue(sql.startswith('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'));self.assertIn("statement_timeout='3s'",sql);self.assertIn("lock_timeout='250ms'",sql);self.assertTrue(sql.endswith('ROLLBACK;'));return json.dumps(self.result[name])
 def test_exact(self):
  self.assertIs(m.verify_current_cluster_fingerprint(self,self.pin),True);self.assertEqual(self.calls,['ta_backtest','ta_paper'])
 def test_drift_not_admitted(self):
  for field,value in [('systemIdentifier','222222222222222222'),('database','other'),('ledger',self.ledger[:-1])]:
   original=self.result['ta_paper'][field];self.result['ta_paper'][field]=value
   with self.assertRaises(m.Refused):m.verify_current_cluster_fingerprint(self,self.pin)
   self.result['ta_paper'][field]=original
  self.result['ta_paper']['ledger'][0]['digest']='c'*64
  with self.assertRaises(m.Refused):m.verify_current_cluster_fingerprint(self,self.pin)
  with self.assertRaises(m.Refused):m.verify_current_cluster_fingerprint(self,'not-a-pin')
if __name__=='__main__':unittest.main()
