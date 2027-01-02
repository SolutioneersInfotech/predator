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
 def test_unit_launcher_descriptor_exact_offline_hardening_only(self):
  args=arguments();digests={name:letter*64 for name,letter in zip(("kernel","api","paper","supervisor"),"cdef")}
  binaries={"node":"1"*64,"supervisorInterpreter":"2"*64}
  p=m.build_unit_launcher_requirements(*args,digests,binaries)
  self.assertEqual(p["activation"],"FORBIDDEN");self.assertEqual(p["actualOwner"],"unverified")
  self.assertEqual(p["services"]["supervisor"]["capabilityExpectation"]["boundingSet"],None)
  self.assertEqual(p["services"]["supervisor"]["protectedInput"]["roleCredentialNames"],[])
  self.assertEqual(p["services"]["kernel"]["lockCustody"]["fd"],7)
  for n,v in p["services"].items():
   self.assertEqual(v["physicalRelease"],"/opt/tradeastra/"+SHA)
   self.assertEqual(v["workingDirectory"],v["physicalRelease"])
   self.assertIsNone(v["launch"]["runnableEntrypoint"])
   self.assertFalse(v["launch"]["automaticSuccessor"])
   self.assertEqual(v["lockCustody"]["fd"],7 if n=="kernel" else None)
   self.assertTrue(v["hardeningExpectation"]["NoNewPrivileges"])
   self.assertEqual(v["hardeningExpectation"]["Restart"],"no")
   self.assertFalse(v["hardeningExpectation"]["SendSIGKILL"])
   self.assertFalse(v["protectedInput"]["ambientEnvironmentAccepted"])
   self.assertFalse(v["protectedInput"]["secretMaterialAccepted"])
   self.assertTrue(all(not q.startswith("/opt") for q in v["writableRuntimePaths"]))
  self.assertEqual(m.compare_unit_launcher_descriptor(*args,digests,binaries,json.loads(json.dumps(p)))["activation"],"FORBIDDEN")
  for invalid in [{"node":"1"*64,"supervisorInterpreter":"1"*64},{"node":"invalid","supervisorInterpreter":"2"*64},{"node":"1"*64,"supervisorInterpreter":"2"*64,"extra":"3"*64}]:
   with self.assertRaises(m.PlanRejected):m.build_unit_launcher_requirements(*args,digests,invalid)
  for mutate in [
       lambda v:v["services"]["kernel"].update(workingDirectory="/opt/tradeastra/current"),
       lambda v:v["services"]["kernel"]["lockCustody"].update(fd=8),
       lambda v:v["services"]["api"]["lockCustody"].update(fd=7),
       lambda v:v["services"]["kernel"]["launch"].update(runnableEntrypoint="unapproved"),
       lambda v:v["services"]["api"]["launch"].update(automaticSuccessor=True),
       lambda v:v["services"]["kernel"]["hardeningExpectation"].update(NoNewPrivileges=1),
       lambda v:v["services"]["kernel"]["hardeningExpectation"].update(Restart="always"),
       lambda v:v["services"]["kernel"]["hardeningExpectation"].update(SendSIGKILL=True),
       lambda v:v["services"]["api"]["capabilityExpectation"].update(boundingSet=["CAP_DAC_OVERRIDE"]),
       lambda v:v["services"]["paper"]["writableRuntimePaths"].append("/opt/tradeastra"),
       lambda v:v["services"]["supervisor"]["capabilityExpectation"].update(boundingSet=[]),
       lambda v:v["services"]["api"]["protectedInput"].update(path="/etc/tradeastra/roles.env"),
       lambda v:v["services"]["api"]["protectedInput"].update(rawSecret="fixture-never-echo"),
       lambda v:v["services"]["api"].update(ExecStart="unapproved"),
       lambda v:v["services"]["api"]["runtime"].update(approvedDigest="9"*64)]:
   bad=copy.deepcopy(p);mutate(bad)
   with self.assertRaisesRegex(m.PlanRejected,"^split_privilege_plan_rejected$"):
    m.compare_unit_launcher_descriptor(*args,digests,binaries,bad)
 def test_independent_api_repin_exact_approval_and_observation(self):
  args=arguments();lay=layout(args);launch,measured,lock,process=process_fixture(args,lay)
  k={k:launch[k] for k in ("kernel","lockFd","lockIdentity")}
  k.update(release=SHA,closureDigest=DIGEST,kernelUid=2101,socketGid=3101)
  next_sha="c"*40;next_digest="d"*64;fragment="e"*64
  compat={"protocols":dict(m.API_REPIN_PROTOCOLS),"abiContractDigest":"f"*64,"schemaDigest":"1"*64}
  # Exact source protocol revisions, independent reviewed content/schema digests.
  actual={}
  for name,suffix in [("control.sock","ReadV2"),("command.sock","Command"),("retirement.sock","Retirement"),
      ("refresh.sock","Refresh"),("admission.sock","Admission"),("reveal.sock","Reveal"),("enroll.sock","Enroll"),("disconnect.sock","Disconnect")]:
   src=(root/"src/runtime"/("testnetControl"+suffix+".ts")).read_text()
   actual[name]=re.search(r'export const \w+Protocol="([^"]+)"',src).group(1)
  self.assertEqual(actual,m.API_REPIN_PROTOCOLS)
  approval={"revision":"b29-independent-api-repin.1","kernelRelease":SHA,"kernelClosureDigest":DIGEST,
   "apiRelease":next_sha,"apiClosureDigest":next_digest,"apiFragmentDigest":fragment,"apiUid":2102,**compat}
  api_pin={**launch["api"],"cwd":[10,999],"cgroup":"/system.slice/tradeastra-split-api.service"}
  observed_api={**process["api"],**api_pin}
  before={"artifact":{**measured,"release":next_sha,"digest":next_digest},"unitId":"tradeastra-split-api.service",
   "fragmentPath":"/etc/systemd/system/tradeastra-split-api.service","fragmentDigest":fragment,
   "compatibility":copy.deepcopy(compat),"releaseIdentity":[10,999],"pin":api_pin,"observedMonoMs":1000}
  after={**copy.deepcopy(before),"observedMonoMs":1100}
  evidence=[approval,k,measured,copy.deepcopy(compat),before,after,lock,process["kernel"],observed_api,1200]
  original=copy.deepcopy(evidence)
  result=m.compare_independent_api_repin(*evidence)
  self.assertEqual(result["activation"],"FORBIDDEN");self.assertEqual(result["physicalOwner"],"unverified")
  self.assertEqual(result["apiRelease"],next_sha);self.assertEqual(evidence,original)
  for mutate in [lambda v:v[0].update(kernelClosureDigest="9"*64),lambda v:v[0].update(apiRelease=SHA),
       lambda v:v[0].update(apiClosureDigest="9"*64),lambda v:v[3].update(abiContractDigest="9"*64),
       lambda v:v[4]["compatibility"].update(abiContractDigest="9"*64),lambda v:v[5]["compatibility"].update(schemaDigest="9"*64),
       lambda v:v[4]["compatibility"]["protocols"].update({"control.sock":"testnet-control-read.1"}),
       lambda v:v[5].update(fragmentDigest="9"*64),lambda v:v[4].update(unitId="tradeastra@api.service"),
       lambda v:v[5]["pin"].update(pid=333),lambda v:v[4].update(releaseIdentity=[10,998]),
       lambda v:v[6].update(fd=8),lambda v:v[7].update(starttime=123),lambda v:v[8].update(uids=[2101]*4),
       lambda v:v[8].update(state="T"),lambda v:v.__setitem__(9,1099),lambda v:v.__setitem__(9,11000)]:
   bad=copy.deepcopy(evidence);mutate(bad)
   with self.assertRaises(m.PlanRejected):m.compare_independent_api_repin(*bad)
 def test_fixed_alternating_api_slots_and_rollback_refusals(self):
  args=arguments();lay=layout(args);launch,measured,lock,process=process_fixture(args,lay)
  k={key:launch[key] for key in ("kernel","lockFd","lockIdentity")};k.update(release=SHA,closureDigest=DIGEST,kernelUid=2101,socketGid=3101)
  target="c"*40;digest="d"*64;fragment="e"*64
  compat={"protocols":dict(m.API_REPIN_PROTOCOLS),"abiContractDigest":"f"*64,"schemaDigest":"1"*64}
  approval={"revision":"b29-independent-api-slot-repin.1","fromSlot":"a","toSlot":"b","kernelRelease":SHA,"kernelClosureDigest":DIGEST,
   "apiRelease":target,"apiClosureDigest":digest,"apiFragmentDigest":fragment,"apiUid":2102,**compat}
  old={**launch["api"],"cgroup":"/system.slice/tradeastra-split-api-a.service"}
  pin={**old,"pid":old["pid"]+100,"starttime":old["starttime"]+1,"cwd":[10,999],"cgroup":"/system.slice/tradeastra-split-api-b.service"}
  observed={**process["api"],**pin}
  before={"artifact":{**measured,"release":target,"digest":digest},"unitId":"tradeastra-split-api-b.service",
    "fragmentPath":"/etc/systemd/system/tradeastra-split-api-b.service","fragmentDigest":fragment,
    "compatibility":copy.deepcopy(compat),"releaseIdentity":[10,999],"pin":pin,"observedMonoMs":1000}
  after={**copy.deepcopy(before),"observedMonoMs":1100}
  evidence=[approval,k,measured,compat,old,before,after,lock,process["kernel"],observed,1200]
  original=copy.deepcopy(evidence);result=m.compare_independent_api_slot_repin(*evidence)
  self.assertEqual(result["activation"],"FORBIDDEN");self.assertEqual(result["fromSlot"],"a");self.assertEqual(result["toSlot"],"b");self.assertEqual(evidence,original)
  for mutate in [lambda v:v[0].update(toSlot="a"),lambda v:v[0].update(toSlot="current"),lambda v:v[0].update(fromSlot="b"),
    lambda v:v[0].update(apiRelease=SHA),lambda v:v[0].update(apiClosureDigest="9"*64),
    lambda v:v[4].update(cgroup="/system.slice/tradeastra-split-api.service"),
    lambda v:v[5].update(unitId="tradeastra-split-api.service"),lambda v:v[6].update(fragmentPath="/etc/systemd/system/tradeastra-split-api-a.service"),
    lambda v:v[5]["pin"].update(pid=v[4]["pid"]),lambda v:v[9].update(cgroup="/system.slice/tradeastra-split-api-a.service")]:
   bad=copy.deepcopy(evidence);mutate(bad)
   with self.assertRaises(m.PlanRejected):m.compare_independent_api_slot_repin(*bad)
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
