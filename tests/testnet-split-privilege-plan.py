"""Synthetic pure proof fixtures: no host state, DB, keys or actual custody."""
import unittest,sys,copy,importlib.util,re,json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("split_privilege_plan",root/"deploy/gcp/split-privilege-plan.py")
m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
SHA="a"*40;DIGEST="b"*64
def descriptor(enabled=True):
 flags={k:"1" if enabled else "0" for k in m.FLAGS}
 roles={s:list(m.ROLES[s].values()) for s in m.SERVICES}
 if enabled:roles["paper"]+=list(m.CONDITIONAL.values())
 return {"revision":"b29-split-config.3","status":"configuration_only","actualPrivileges":"unverified",
         "services":[{"service":s,"configuredUid":2101+i,"databaseRoles":roles[s]} for i,s in enumerate(m.SERVICES)],
         "paper":{"dbPort":"5432","flags":flags},"testnet":{"configured":True,"requestedArmed":True,"runtimeHealth":"unverified","physicalOwner":"unverified"}}
def arguments(enabled=True):return [descriptor(enabled),SHA,DIGEST,3101,3102]
def layout(args):
 plan=m.build_plan(*args);paths=[]
 for i,p in enumerate(plan["plannedLayout"]):
  paths.append({**p,"realpath":p["path"],"gid":0 if p["gid"] is None else p["gid"],"mode":0o755 if p["mode"] is None else p["mode"],"device":10,"inode":100+i,"nlink":1 if p["kind"]=="file" else 2,"acl":"none"})
 return {"identities":{s:{k:v[k] for k in ("name","uid","gid","groups","login")} for s,v in plan["identities"].items()},
         "socketGroup":plan["socketGroup"],"paperGroup":plan["paperGroup"],"paths":paths}
def process_fixture(args,lay):
 paths={p["path"]:p for p in lay["paths"]}
 release=paths["/opt/tradeastra/"+SHA];file=paths["/opt/tradeastra/.kernel-owner.lock"]
 seed={};launch={}
 for i,s in enumerate(m.SERVICES):
  uid=2101+i;gid=3102 if s=="paper" else 3101
  launch[s]={"pid":101+i,"starttime":42,"cgroup":"/system.slice/"+s+".service","cwd":[release["device"],release["inode"]],"exe":[5,9]}
  seed[s]={**launch[s],"uids":[uid]*4,"gids":[gid]*4,"groups":[gid],"capEff":0,"capPrm":0,"capInh":0,"noNewPrivs":1,"state":"S"}
 launch["lockFd"]=7;launch["lockIdentity"]=[file["device"],file["inode"]]
 measured={"format":"tradeastra-kernel-full-artifact-v1","release":SHA,"digest":DIGEST,"entries":1,"bytes":0}
 lock={"pid":101,"starttime":42,"fd":7,"identity":launch["lockIdentity"],"exclusive":True}
 return launch,measured,lock,seed
class Plan(unittest.TestCase):
 def test_role_inventory_matches_source(self):
  actual=dict(re.findall(r'\b(TA_[A-Z_]+_PASSWORD):"(ta_[a-z0-9_]+)"',(root/"src/runtime/splitConfigAttestation.ts").read_text()))
  expected={k:v for lane in m.ROLES.values() for k,v in lane.items()};expected.update(m.CONDITIONAL)
  self.assertEqual(actual,expected)
  for enabled,count in [(True,16),(False,14)]:
   p=m.build_plan(*arguments(enabled));self.assertEqual(sum(len(v["roleCredentialNames"]) for v in p["identities"].values()),count)
   self.assertEqual(p["revision"],"b29-split-privilege-plan.2")
   expected_paper=["ta_paper_worker_identity","ta_paper_worker_linear"]+(["ta_paper_poll","ta_paper_spot_admission"] if enabled else [])
   self.assertEqual([v["role"] for v in p["identities"]["paper"]["roleCredentialNames"]],expected_paper)
   self.assertIn("demo_forward_and_licensed_history_uncomposed",p["blockers"])
   self.assertEqual(p["activation"],"FORBIDDEN");self.assertEqual(p["status"],"plan_only");self.assertEqual(p["actualDatabasePrivileges"],"unverified")
   self.assertEqual(p["socketGroup"]["memberUids"],[2101,2102]);self.assertEqual(p["paperGroup"]["memberUids"],[2103])
   self.assertEqual(json.loads(json.dumps(p)),p);self.assertGreater(len(p["blockers"]),0)
 def test_bad_descriptor_and_key_field_refused_without_echo(self):
  for mutate in [lambda a:a[0].update(revision="b29-split-config.2"),lambda a:a[0]["services"][1].update(configuredUid=2101),
                 *[lambda a,role=role:a[0]["services"][2]["databaseRoles"].append(role) for role in ("ta_backtest_worker_linear","ta_backtest_worker_replay","ta_paper_worker_operator","ta_paper_worker_forward","ta_paper_worker_history")],lambda a:a[0]["services"][1]["databaseRoles"].append("ta_paper_operator"),
                 lambda a:a[0]["services"][2]["databaseRoles"].pop(),lambda a:a[0]["paper"]["flags"].update(TA_ONCHAIN_SPOT_PICKS="0"),
                 lambda a:a[0]["services"][0].update(rawSecret="never-log-this"),
                 lambda a:a.__setitem__(4,3101),lambda a:a.__setitem__(2,"invalid")]:
   args=arguments();mutate(args)
   with self.assertRaisesRegex(m.PlanRejected,"^split_privilege_plan_rejected$"):m.build_plan(*args)
 def test_launch_manifest_exact_fixed_first_adoption_only(self):
  args=arguments();digests={name:letter*64 for name,letter in zip(("kernel","api","paper","supervisor"),"cdef")}
  p=m.build_launch_manifest(*args,digests)
  self.assertEqual(p["activation"],"FORBIDDEN");self.assertEqual(p["actualOwner"],"unverified")
  self.assertTrue(p["heartbeatLossDoesNotProveExit"])
  self.assertEqual(p["independentApiRelease"],"UNVERIFIED_SEPARATE_ARTIFACT_AND_ABI_REQUIRED")
  expected_units={n:"tradeastra-split-"+n+".service" for n in digests}
  self.assertEqual({n:v["unit"] for n,v in p["services"].items()},expected_units)
  for n,v in p["services"].items():
   self.assertEqual(v["fragment"],"/etc/systemd/system/"+expected_units[n])
   self.assertEqual(v["physicalRelease"],"/opt/tradeastra/"+SHA)
   self.assertEqual(v["approvedFragmentDigest"],digests[n])
   self.assertEqual(v["retainedLockFd"],7 if n=="kernel" else None)
   self.assertEqual(v["uid"],0 if n=="supervisor" else descriptor()["services"][m.SERVICES.index(n)]["configuredUid"])
  self.assertEqual(p["services"]["supervisor"]["roleCredentialNames"],[])
  self.assertIsNone(p["services"]["supervisor"]["protectedEnvironmentPath"])
  e=p["requiredEvidenceInOrder"]
  self.assertLess(e.index("independent_root_physical_publication"),e.index("kernel_first_scan_and_fixed_listener_readiness"))
  self.assertLess(e.index("api_current_role_peer_tls_and_ingress_health"),e.index("root_scan_challenge_and_fresh_authenticated_publication"))
  self.assertLess(e.index("root_scan_challenge_and_fresh_authenticated_publication"),e.index("paper_current_role_and_first_scan"))
  for invalid in [{**digests,"unit":"bad"},{**digests,"paper":digests["api"]},{**digests,"api":"not-a-digest"},{k:v for k,v in digests.items() if k!="kernel"}]:
   with self.assertRaises(m.PlanRejected):m.build_launch_manifest(*args,invalid)
  stale=arguments();stale[0]["revision"]="b29-split-config.2"
  with self.assertRaises(m.PlanRejected):m.build_launch_manifest(*stale,digests)
 def test_layout_rejects_unsafe_observations(self):
  args=arguments();lay=layout(args);self.assertEqual(m.compare_layout(*args,lay)["activation"],"FORBIDDEN")
  for mutate in [lambda x:x["socketGroup"]["memberUids"].append(2103),lambda x:x["identities"]["paper"].update(groups=[3101]),
                 lambda x:x["paths"][-1].update(mode=0o640),lambda x:x["paths"][-1].update(nlink=2),
                 lambda x:x["paths"][-1].update(realpath="/tmp/replacement"),lambda x:x["paths"][-1].update(acl="named"),
                 lambda x:x["paths"][-1].update(inode=x["paths"][-2]["inode"]),lambda x:x["paths"][0].update(mode=0o777),lambda x:x["paths"][0].update(mode=0o700),
                 lambda x:x["paths"].pop()]:
   bad=copy.deepcopy(lay);mutate(bad)
   with self.assertRaises(m.PlanRejected):m.compare_layout(*args,bad)
 def test_physical_fact_comparison_reuses_pinned_owner_and_worker_checks(self):
  args=arguments();lay=layout(args);facts=process_fixture(args,lay)
  self.assertEqual(m.compare_processes(*args,lay,*facts)["physicalOwner"],"unverified")
  for mutate in [lambda f:f[2].update(fd=8),lambda f:f[1].update(digest="c"*64),lambda f:f[3]["paper"].update(cgroup="/system.slice/api.service"),
                 lambda f:f[3]["paper"].update(gids=[3101]*4),lambda f:f[3]["paper"].update(capEff=1),
                 lambda f:f[0]["paper"].update(cwd=[1,2]),lambda f:f[0].update(lockIdentity=[1,2]),lambda f:f[3]["paper"].update(starttime=43)]:
   bad=copy.deepcopy(facts);mutate(bad)
   with self.assertRaises(m.PlanRejected):m.compare_processes(*args,lay,*bad)
if __name__=="__main__":unittest.main()
