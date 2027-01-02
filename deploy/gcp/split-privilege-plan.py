"""Pure B29 candidate planning/comparison, never a provisioner or activator.

Consumes ONLY the sanitized split-config descriptor and independently collected
non-secret facts. No CLI, I/O against host state, DDL, credentials, service calls,
lock acquisition, signals or provider. Matching offline facts are not live proof.
"""
import importlib.util
import re
import sys
from pathlib import Path

# Reuse the exact existing custody comparisons, not a parallel owner rule.
_spec=importlib.util.spec_from_file_location("b29_existing_kernel_custody",Path(__file__).with_name("kernel-host-custody.py"))
_custody=importlib.util.module_from_spec(_spec)
sys.modules[_spec.name]=_custody
_spec.loader.exec_module(_custody)

class PlanRejected(RuntimeError):
    def __init__(self):super().__init__("split_privilege_plan_rejected")
def require(ok):
    if not ok:raise PlanRejected()
def exact(x,keys):return type(x) is dict and set(x)==set(keys)
def uint(n):return type(n) is int and n>=0
def identity(n):return uint(n) and 1000<=n<=2147483647
def token(x,pattern):return type(x) is str and bool(re.fullmatch(pattern,x))
SERVICES=("kernel","api","paper")
FLAGS=("TA_MARKET_PICKS","TA_INTELLIGENCE_PICKS","TA_ONCHAIN_SPOT_PICKS","TA_SYNTHETIC_PICKS","TA_STRATEGY_SIMULATION")
ROLES={
 "kernel":{
  "TA_TESTNET_KERNEL_PASSWORD":"ta_paper_testnet_kernel",
  "TA_TESTNET_AUTHORITY_PASSWORD":"ta_paper_testnet_authority",
  "TA_TESTNET_ATTESTATION_PASSWORD":"ta_paper_testnet_attestation",
  "TA_TESTNET_SESSION_PASSWORD":"ta_paper_testnet_session"},
 "api":{
  "TA_API_PAPER_IDENTITY_PASSWORD":"ta_paper_api_identity",
  "TA_API_BACKTEST_IDENTITY_PASSWORD":"ta_backtest_api_identity",
  "TA_API_PAPER_ONBOARDING_PASSWORD":"ta_paper_api_onboarding",
  "TA_API_BACKTEST_ONBOARDING_PASSWORD":"ta_backtest_api_onboarding",
  "TA_API_PAPER_LINEAR_PASSWORD":"ta_paper_api_linear",
  "TA_API_BACKTEST_LINEAR_PASSWORD":"ta_backtest_api_linear",
  "TA_API_BACKTEST_REPLAY_PASSWORD":"ta_backtest_api_replay",
  "TA_API_PAPER_OPERATOR_PASSWORD":"ta_paper_api_operator"},
 "paper":{
  "TA_PAPER_AUTHORITY_PASSWORD":"ta_paper_worker_identity",
  "TA_PAPER_LINEAR_PASSWORD":"ta_paper_worker_linear"}
}
CONDITIONAL={"TA_DELTA_POLL_PASSWORD":"ta_paper_poll","TA_SPOT_ADMISSION_PASSWORD":"ta_paper_spot_admission"}
ENV_ROOT="/etc/tradeastra/split"
SOCKET_ROOT="/run/tradeastra-control"
READINESS_ROOT="/run/tradeastra-kernel-readiness"
RELEASE_ROOT="/opt/tradeastra"
ANCESTORS=("/","/etc","/etc/tradeastra","/run","/opt",RELEASE_ROOT)
BLOCKERS=(
 "real_distinct_paper_role_ports_and_effective_acl_unverified",
 "root_supervisor_authenticated_owner_and_first_scan_unwired",
 "split_unit_environment_and_tls_private_custody_unwired",
 "workspace_vault_ciphertext_compatibility_and_key_transition_unverified",
 "complete_api_paper_private_stream_and_protection_parity_unverified",
 "demo_forward_and_licensed_history_uncomposed",
 "provider_and_assistant_parity_unverified",
 "actual_identity_group_acl_and_release_proof_unverified",
 "protected_flat_held_first_adoption_and_authorization_required"
)

def build_plan(attestation,release,closure_digest,socket_gid,paper_gid):
    try:
        require(exact(attestation,("revision","status","services","paper","testnet","actualPrivileges")))
        require(attestation["revision"]=="b29-split-config.3" and attestation["status"]=="configuration_only" and attestation["actualPrivileges"]=="unverified")
        t=attestation["testnet"];p=attestation["paper"]
        require(exact(t,("configured","requestedArmed","runtimeHealth","physicalOwner")) and t["configured"] is True and type(t["requestedArmed"]) is bool and t["runtimeHealth"]==t["physicalOwner"]=="unverified")
        require(exact(p,("dbPort","flags")) and token(p["dbPort"],r"[1-9][0-9]{0,4}") and int(p["dbPort"])<=65535 and exact(p["flags"],FLAGS) and all(v in ("0","1") for v in p["flags"].values()))
        require(token(release,r"[a-f0-9]{40}") and token(closure_digest,r"[a-f0-9]{64}") and identity(socket_gid) and identity(paper_gid) and socket_gid!=paper_gid)
        flags=p["flags"];expected_roles={s:dict(ROLES[s]) for s in SERVICES}
        if flags["TA_MARKET_PICKS"]=="1" or flags["TA_INTELLIGENCE_PICKS"]=="1":expected_roles["paper"]["TA_DELTA_POLL_PASSWORD"]=CONDITIONAL["TA_DELTA_POLL_PASSWORD"]
        if flags["TA_ONCHAIN_SPOT_PICKS"]=="1":expected_roles["paper"]["TA_SPOT_ADMISSION_PASSWORD"]=CONDITIONAL["TA_SPOT_ADMISSION_PASSWORD"]
        summaries=attestation["services"];require(type(summaries) is list and len(summaries)==3)
        identities={}
        for s,summary in zip(SERVICES,summaries):
            require(exact(summary,("service","configuredUid","databaseRoles")) and summary["service"]==s and identity(summary["configuredUid"]))
            require(summary["databaseRoles"]==list(expected_roles[s].values()))
            gid=paper_gid if s=="paper" else socket_gid
            identities[s]={"name":"tradeastra-"+s,"uid":summary["configuredUid"],"gid":gid,"groups":[gid],"login":"disabled",
                "roleCredentialNames":[{"key":k,"role":v,"database":"ta_backtest" if v.startswith("ta_backtest_") else "ta_paper"} for k,v in expected_roles[s].items()],
                "protectedEnvironmentPath":ENV_ROOT+"/"+s+".env"}
        require(len({v["uid"] for v in identities.values()})==3)
        layout=[{"path":path,"kind":"directory","uid":0,"gid":None,"mode":None} for path in ANCESTORS]
        layout.extend((
            {"path":ENV_ROOT,"kind":"directory","uid":0,"gid":0,"mode":0o700},
            {"path":SOCKET_ROOT,"kind":"directory","uid":0,"gid":socket_gid,"mode":0o750},
            {"path":READINESS_ROOT,"kind":"directory","uid":0,"gid":paper_gid,"mode":0o750},
            {"path":SOCKET_ROOT+"/sockets","kind":"directory","uid":identities["kernel"]["uid"],"gid":socket_gid,"mode":0o750},
            {"path":RELEASE_ROOT+"/"+release,"kind":"directory","uid":0,"gid":None,"mode":None},
            {"path":RELEASE_ROOT+"/.kernel-owner.lock","kind":"file","uid":0,"gid":0,"mode":0o600}))
        layout.extend({"path":v["protectedEnvironmentPath"],"kind":"file","uid":0,"gid":0,"mode":0o600} for v in identities.values())
        return {"revision":"b29-split-privilege-plan.2","status":"plan_only","activation":"FORBIDDEN","physicalOwner":"unverified",
            "actualDatabasePrivileges":"unverified","release":{"sha":release,"closureDigest":closure_digest,"path":RELEASE_ROOT+"/"+release},
            "dbPort":p["dbPort"],"paperFlags":dict(flags),"requestedArmed":t["requestedArmed"],
            "identities":identities,"socketGroup":{"gid":socket_gid,"memberUids":[identities[s]["uid"] for s in ("kernel","api")]},
            "paperGroup":{"gid":paper_gid,"memberUids":[identities["paper"]["uid"]]},
            "plannedLayout":layout,"keyCustody":{"kernelVaultName":"TA_TESTNET_SECRET_KEY","apiVaultName":"TA_WORKSPACE_SECRET_KEY",
                   "apiOidcSecret":"conditional_on_protected_config","tlsPrivateMaterial":"unwired_no_file_layout_authority"},
            "blockers":list(BLOCKERS),"adoptionSteps":[
                "independent_release_digest_identity_allocation_and_existing_key_compatibility_review",
                "protected_flat_held_maintenance_and_legacy_owner_physical_exit_required",
                "separately_approved_additive_roles_and_root_owned_protected_files_only",
                "verify_every_effective_database_acl_and_distinct_service_mount_environment",
                "prove_single_kernel_physical_lock_and_fresh_reconciled_eight_socket_readiness",
                "verify_paper_first_scan_api_role_and_scanner_continuity_before_separate_activation_approval"],
            "rollbackChecks":[
                "before_new_owner_start_preserve_legacy_roles_keys_release_and_protected_admission_hold",
                "remove_only_proven_candidate_only_resources_after_explicit_approved_rollback",
                "after_new_owner_start_require_drain_pidfd_exit_empty_cgroup_and_exact_lock_evidence",
                "reconcile_durable_intents_and_venue_state_before_legacy_or_successor_ownership",
                "restore_only_independently_verified_compatible_legacy_config_and_release_with_approval",
                "on_any_ambiguous_state_keep_held_never_start_duplicate_owner"]}
    except Exception:raise PlanRejected() from None

def build_launch_manifest(attestation,release,closure_digest,socket_gid,paper_gid,unit_digests):
    """Pure first-adoption descriptor; no commands, TLS bytes, OS operations or activation."""
    plan=build_plan(attestation,release,closure_digest,socket_gid,paper_gid)
    units={"kernel":_custody.STAGED_KERNEL_UNIT,"api":_custody.STAGED_API_UNIT,
           "paper":"tradeastra-split-paper.service","supervisor":"tradeastra-split-supervisor.service"}
    require(exact(unit_digests,units) and all(token(v,r"[a-f0-9]{64}") for v in unit_digests.values()) and
        len(set(unit_digests.values()))==4)
    services={}
    for name,unit in units.items():
        identity=plan["identities"].get(name)
        services[name]={"unit":unit,"fragment":"/etc/systemd/system/"+unit,
          "approvedFragmentDigest":unit_digests[name],"expectedCgroup":"/system.slice/"+unit,
          "physicalRelease":plan["release"]["path"],"closureDigest":closure_digest,
          "uid":identity["uid"] if identity else 0,"gid":identity["gid"] if identity else 0,
          "supplementaryGroups":identity["groups"] if identity else [],
          "protectedEnvironmentPath":identity["protectedEnvironmentPath"] if identity else None,
          "roleCredentialNames":identity["roleCredentialNames"] if identity else [],
          "retainedLockFd":_custody.STAGED_KERNEL_LOCK_FD if name=="kernel" else None,
          "mainPidProof":"independent_physical_observation_required"}
    return {"revision":"b29-split-launch-manifest.1","activation":"FORBIDDEN","status":"offline_descriptor_only",
        "firstAdoptionArtifact":dict(plan["release"]),"services":services,
        "physicalOwnerLock":_custody.STAGED_KERNEL_LOCK,
        "physicalPublicationPath":SOCKET_ROOT+"/kernel-owner.json",
        "scanPublicationPath":READINESS_ROOT+"/paper.json",
        "privateSocketCustody":"eight_fixed_mtls_listeners_and_independent_key_projection_unverified",
        "requiredEvidenceInOrder":["protected_flat_hold_and_legacy_physical_exit",
          "independent_artifact_unit_role_key_and_identity_qualification",
          "kernel_main_pid_and_retained_fd_verified_before_first_scan",
          "independent_root_physical_publication",
          "kernel_first_scan_and_fixed_listener_readiness",
          "api_current_role_peer_tls_and_ingress_health",
          "root_scan_challenge_and_fresh_authenticated_publication",
          "paper_current_role_and_first_scan"],
        "heartbeatLossDoesNotProveExit":True,"independentApiRelease":"UNVERIFIED_SEPARATE_ARTIFACT_AND_ABI_REQUIRED",
        "actualOwner":"unverified","blockers":list(plan["blockers"])}

def build_unit_launcher_requirements(attestation,release,closure_digest,socket_gid,paper_gid,unit_digests,executable_digests):
    """Pure proposed hardening descriptor. Neither systemd configuration,
    an executable launch entrypoint, nor a trusted loader exists here.
    Digests are independently supplied approval inputs, never measured here.
    """
    try:
        launch=build_launch_manifest(attestation,release,closure_digest,socket_gid,paper_gid,unit_digests)
        require(exact(executable_digests,("node","supervisorInterpreter")) and
            all(token(v,r"[a-f0-9]{64}") for v in executable_digests.values()) and len(set(executable_digests.values()))==2)
        services={}
        for name,fixed in launch["services"].items():
            root=name=="supervisor";kernel=name=="kernel"
            # These are offline expected settings, not actual unit contents.
            hardening={"NoNewPrivileges":True,"ProtectSystem":"strict","ProtectHome":True,"PrivateTmp":True,
                "ProtectKernelTunables":True,"ProtectControlGroups":True,"RestrictSUIDSGID":True,"UMask":"0077",
                "Restart":"no","KillMode":"control-group","SendSIGKILL":False,"AmbientCapabilities":[]}
            # The root supervisor's necessary privileges, stop deadlines,
            # network policy and resource budgets are NOT yet qualified.
            capability={"status":"unqualified_root_supervisor_review_required","boundingSet":None} if root else {
                "status":"proposed_unprivileged","boundingSet":[]}
            writes=([SOCKET_ROOT,READINESS_ROOT] if root else [SOCKET_ROOT+"/sockets"] if kernel else [])
            runtime={"proposedExecutable":"/usr/bin/python3" if root else "/usr/bin/node",
                "approvedDigest":executable_digests["supervisorInterpreter" if root else "node"],
                "actualRuntimeCustody":"unverified"}
            services[name]={ "unit":fixed["unit"],"fragment":fixed["fragment"],
                "approvedFragmentDigest":fixed["approvedFragmentDigest"],"expectedCgroup":fixed["expectedCgroup"],
                "physicalRelease":fixed["physicalRelease"],"closureDigest":fixed["closureDigest"],
                "uid":fixed["uid"],"gid":fixed["gid"],"supplementaryGroups":fixed["supplementaryGroups"],
                "workingDirectory":fixed["physicalRelease"],"runtime":runtime,"hardeningExpectation":hardening,
                "capabilityExpectation":capability,"writableRuntimePaths":writes,
                "launch":{"runnableEntrypoint":None,"shellOrMutableRelease":False,"automaticSuccessor":False,
                    "mainPidProof":"independent_current_physical_observation_required",
                    "stopPolicy":"protected_drain_and_physical_exit_review_required"},
                "protectedInput":{"path":fixed["protectedEnvironmentPath"],"roleCredentialNames":fixed["roleCredentialNames"],
                    "loader":"no_database_credentials" if root else "trusted_exact_map_projection_unimplemented",
                    "ambientEnvironmentAccepted":False,"secretMaterialAccepted":False},
                "peerMaterial":"trusted_separate_fixed_peer_pin_and_tls_loader_unimplemented" if name in ("kernel","api") else "none",
                "lockCustody":{"fd":fixed["retainedLockFd"],"path":_custody.STAGED_KERNEL_LOCK if kernel else None,
                    "precondition":"same_physical_pid_retains_exact_root_owned_lock_before_exec_unimplemented" if kernel else
                    "independent_read_only_observation" if root else "no_owner_descriptor"},
                "networkPolicy":"unqualified_fixed_endpoint_and_egress_review_required",
                "resourcePolicy":"unqualified_co_located_capacity_and_stop_deadline_review_required"}
        return {"revision":"b29-unit-launcher-requirements.1","status":"offline_expectations_only","activation":"FORBIDDEN",
            "actualUnitInstallation":"unverified","actualOwner":"unverified","firstAdoptionArtifact":launch["firstAdoptionArtifact"],
            "independentApiRelease":launch["independentApiRelease"],"services":services,
            "requiredEvidenceInOrder":launch["requiredEvidenceInOrder"],"heartbeatLossDoesNotProveExit":True,
            "requiredInterfaces":["trusted_root_approved_unit_executable_and_artifact_custody",
                "exact_protected_service_map_and_independent_tls_material_loader",
                "same_pid_retained_kernel_lock_fd7_bootstrap_and_privilege_drop",
                "reviewed_separate_service_entrypoints_and_supervisor_publication",
                "effective_db_role_and_identity_acl_qualification",
                "bounded_network_resource_and_stop_policy_acceptance",
                "protected_first_adoption_and_rollback_with_physical_exit"],
            "blockers":launch["blockers"]}
    except Exception:raise PlanRejected() from None

def compare_unit_launcher_descriptor(attestation,release,closure_digest,socket_gid,paper_gid,unit_digests,executable_digests,observed):
    """Exact offline comparison, not proof of a loaded or runnable unit.
    No unknown keys, type coercions, command, or raw environment accepted.
    """
    try:
        expected=build_unit_launcher_requirements(attestation,release,closure_digest,socket_gid,paper_gid,unit_digests,executable_digests)
        def same(a,b):
            if type(a) is not type(b):return False
            if type(a) is dict:return set(a)==set(b) and all(same(a[k],b[k]) for k in a)
            if type(a) is list:return len(a)==len(b) and all(same(x,y) for x,y in zip(a,b))
            return a==b
        require(same(expected,observed))
        return {"revision":expected["revision"],"status":"matching_offline_unit_launcher_expectations_only",
            "activation":"FORBIDDEN","actualUnitInstallation":"unverified","actualOwner":"unverified"}
    except Exception:raise PlanRejected() from None

# Exact reviewed protocol labels are necessary, but not sufficient for a
# re-pin. Independent content and schema digest qualification is also required.
API_REPIN_PROTOCOLS={
 "control.sock":"testnet-control-read.2",
 "command.sock":"testnet-control-command.1",
 "retirement.sock":"testnet-control-retirement.1",
 "refresh.sock":"testnet-control-refresh.1",
 "admission.sock":"testnet-control-admission.1",
 "reveal.sock":"testnet-control-reveal.1",
 "enroll.sock":"testnet-control-enroll.1",
 "disconnect.sock":"testnet-control-disconnect.1"
}
API_REPIN_MAX_OBSERVATION_MS=10000

def compare_independent_api_repin(approval,kernel_pin,kernel_measured,kernel_compatibility,before,after,lock,observed_kernel,observed_api,now_mono_ms):
    return _compare_independent_api_repin(approval,kernel_pin,kernel_measured,kernel_compatibility,before,after,lock,observed_kernel,observed_api,now_mono_ms,
        _custody.STAGED_API_UNIT,_custody.STAGED_API_FRAGMENT,None)

def compare_independent_api_slot_repin(approval,kernel_pin,kernel_measured,kernel_compatibility,old_api_pin,before,after,lock,observed_kernel,observed_api,now_mono_ms):
    """Only two fixed alternating slots. No current-pointer rollback or arbitrary unit."""
    try:
        require(type(approval) is dict and approval.get("revision")=="b29-independent-api-slot-repin.1")
        old=_custody.staged_api_slot_unit(approval.get("fromSlot"));target=_custody.staged_api_slot_unit(approval.get("toSlot"))
        require(old!=target and exact(old_api_pin,("pid","starttime","cgroup","cwd","exe")) and uint(old_api_pin["pid"]) and old_api_pin["pid"]>1 and uint(old_api_pin["starttime"]) and old_api_pin["starttime"]>0 and old_api_pin["cgroup"]=="/system.slice/"+old)
        require(before["pin"]["pid"]!=old_api_pin["pid"] and after["pin"]["pid"]!=old_api_pin["pid"])
        normalized={k:v for k,v in approval.items() if k not in ("fromSlot","toSlot")}
        normalized["revision"]="b29-independent-api-repin.1"
        out=_compare_independent_api_repin(normalized,kernel_pin,kernel_measured,kernel_compatibility,before,after,lock,observed_kernel,observed_api,now_mono_ms,
            target,"/etc/systemd/system/"+target,"/system.slice/"+target)
        return {**out,"revision":"b29-independent-api-slot-repin.1","fromSlot":approval["fromSlot"],"toSlot":approval["toSlot"]}
    except Exception:raise PlanRejected() from None

def _compare_independent_api_repin(approval,kernel_pin,kernel_measured,kernel_compatibility,before,after,lock,observed_kernel,observed_api,now_mono_ms,unit,fragment,cgroup):
    """Offline evidence comparison only. Every expected pin/digest and measured
    fact must be independently supplied by the trusted reviewer. No host read,
    unit launch, compatibility inference, receipt issuance, or owner promotion.
    """
    try:
        require(exact(approval,("revision","kernelRelease","kernelClosureDigest","apiRelease","apiClosureDigest",
            "apiFragmentDigest","apiUid","abiContractDigest","schemaDigest","protocols")))
        require(approval["revision"]=="b29-independent-api-repin.1" and identity(approval["apiUid"]))
        require(all(token(approval[k],r"[a-f0-9]{40}") for k in ("kernelRelease","apiRelease")) and
            approval["kernelRelease"]!=approval["apiRelease"])
        require(all(token(approval[k],r"[a-f0-9]{64}") for k in ("kernelClosureDigest","apiClosureDigest","apiFragmentDigest","abiContractDigest","schemaDigest")))
        require(exact(approval["protocols"],API_REPIN_PROTOCOLS) and approval["protocols"]==API_REPIN_PROTOCOLS)
        compat={"protocols":API_REPIN_PROTOCOLS,"abiContractDigest":approval["abiContractDigest"],"schemaDigest":approval["schemaDigest"]}
        require(kernel_compatibility==compat)
        require(exact(kernel_pin,("release","closureDigest","kernelUid","socketGid","kernel","lockFd","lockIdentity")) and
            kernel_pin["release"]==approval["kernelRelease"] and kernel_pin["closureDigest"]==approval["kernelClosureDigest"] and
            kernel_pin["lockFd"]==_custody.STAGED_KERNEL_LOCK_FD and approval["apiUid"]!=kernel_pin["kernelUid"])
        def artifact(value,sha,digest):
            require(exact(value,("format","release","digest","entries","bytes")) and value["format"]=="tradeastra-kernel-full-artifact-v1" and
                value["release"]==sha and value["digest"]==digest and uint(value["entries"]) and value["entries"]>0 and uint(value["bytes"]))
        artifact(kernel_measured,approval["kernelRelease"],approval["kernelClosureDigest"])
        def pair(v):
            require(type(v) in (tuple,list) and len(v)==2 and all(uint(x) for x in v) and v[1]>0)
            return tuple(v)
        def pin(v):
            require(exact(v,("pid","starttime","cgroup","cwd","exe")) and uint(v["pid"]) and v["pid"]>1 and uint(v["starttime"]) and v["starttime"]>0)
            return {**v,"cwd":pair(v["cwd"]),"exe":pair(v["exe"])}
        def process(v):
            require(exact(v,("pid","starttime","cgroup","cwd","exe","uids","gids","groups","capEff","capPrm","capInh","noNewPrivs","state")))
            require(all(type(v[k]) in (tuple,list) and all(uint(x) for x in v[k]) for k in ("uids","gids","groups")) and
                all(uint(v[k]) for k in ("pid","starttime","capEff","capPrm","capInh","noNewPrivs")))
            return {**v,"cwd":pair(v["cwd"]),"exe":pair(v["exe"]),"uids":tuple(v["uids"]),"gids":tuple(v["gids"]),"groups":tuple(v["groups"])}
        def observation(v):
            require(exact(v,("artifact","unitId","fragmentPath","fragmentDigest","compatibility","releaseIdentity","pin","observedMonoMs")))
            artifact(v["artifact"],approval["apiRelease"],approval["apiClosureDigest"])
            require(v["unitId"]==unit and v["fragmentPath"]==fragment and v["fragmentDigest"]==approval["apiFragmentDigest"])
            require(v["compatibility"]==compat and uint(v["observedMonoMs"]))
            identity_pair=pair(v["releaseIdentity"]);captured=pin(v["pin"]);require(identity_pair==captured["cwd"] and (cgroup is None or captured["cgroup"]==cgroup))
            return {**v,"releaseIdentity":identity_pair,"pin":captured}
        a,b=observation(before),observation(after)
        require(uint(now_mono_ms) and a["observedMonoMs"]<=b["observedMonoMs"]<=now_mono_ms and
            now_mono_ms-a["observedMonoMs"]<API_REPIN_MAX_OBSERVATION_MS)
        require({k:v for k,v in a.items() if k!="observedMonoMs"}=={k:v for k,v in b.items() if k!="observedMonoMs"})
        retained=pin(kernel_pin["kernel"])
        require(retained["cwd"]!=b["releaseIdentity"])
        kp,ap=process(observed_kernel),process(observed_api)
        require(kp["state"] in ("R","S") and ap["state"] in ("R","S"))
        require(exact(lock,("pid","starttime","fd","identity","exclusive")))
        current_lock={**lock,"identity":pair(lock["identity"])}
        expected={**kernel_pin,"kernel":retained,"lockIdentity":pair(kernel_pin["lockIdentity"]),"apiUid":approval["apiUid"],"api":b["pin"]}
        require(_custody.verify_custody(expected,kernel_measured,current_lock,kp,ap))
        return {"revision":"b29-independent-api-repin.1","status":"matching_offline_repin_evidence_only","activation":"FORBIDDEN",
            "physicalOwner":"unverified","kernelRelease":kernel_pin["release"],"apiRelease":approval["apiRelease"]}
    except Exception:raise PlanRejected() from None

def compare_layout(attestation,release,closure_digest,socket_gid,paper_gid,observed):
    """Offline matching records supplied by trusted review; not host attestation."""
    try:
        plan=build_plan(attestation,release,closure_digest,socket_gid,paper_gid)
        require(exact(observed,("identities","socketGroup","paperGroup","paths")))
        expected_id={s:{k:v[k] for k in ("name","uid","gid","groups","login")} for s,v in plan["identities"].items()}
        require(observed["identities"]==expected_id and observed["socketGroup"]==plan["socketGroup"] and observed["paperGroup"]==plan["paperGroup"])
        require(type(observed["paths"]) is list and len(observed["paths"])==len(plan["plannedLayout"]))
        found={x["path"]:x for x in observed["paths"]};require(set(found)=={p["path"] for p in plan["plannedLayout"]})
        pairs=set()
        for expected in plan["plannedLayout"]:
            fact=found[expected["path"]]
            require(exact(fact,("path","realpath","kind","uid","gid","mode","nlink","device","inode","acl")) and fact["realpath"]==expected["path"] and fact["kind"]==expected["kind"] and fact["uid"]==expected["uid"] and fact["acl"]=="none")
            require(all(uint(fact[k]) for k in ("uid","gid","mode","nlink","device","inode")) and fact["inode"]>0 and fact["nlink"]>0 and fact["mode"]<=0o7777)
            require(expected["gid"] is None or fact["gid"]==expected["gid"])
            require((fact["mode"]&0o7022)==0 if expected["mode"] is None else fact["mode"]==expected["mode"])
            if fact["kind"]=="directory" and expected["mode"] is None:
                # Root must traverse every ancestor. Services share immutable
                # release traversal, not a writable ACL or a second GID.
                require(fact["mode"]&0o500==0o500)
                if fact["path"] in ("/","/run","/opt",RELEASE_ROOT,plan["release"]["path"]):
                    require(fact["mode"]&0o005==0o005)
            require(fact["kind"]!="file" or fact["nlink"]==1)
            pair=(fact["device"],fact["inode"]);require(pair not in pairs);pairs.add(pair)
        return {"status":"matching_offline_layout_only","activation":"FORBIDDEN","actualDatabasePrivileges":"unverified"}
    except Exception:raise PlanRejected() from None

def compare_processes(attestation,release,closure_digest,socket_gid,paper_gid,layout,expected,measured,lock,observed):
    """Reuse root-pinned physical comparison for kernel/API; add separate PAPER.
    The caller is responsible for independent trusted collection and freshness.
    A matching snapshot cannot authorize an owner or establish live readiness.
    """
    try:
        plan=build_plan(attestation,release,closure_digest,socket_gid,paper_gid)
        compare_layout(attestation,release,closure_digest,socket_gid,paper_gid,layout)
        require(exact(observed,SERVICES) and exact(expected,("kernel","api","paper","lockFd","lockIdentity")))
        ids=plan["identities"]
        # Accept JSON pairs/arrays, canonicalize only the fields used by existing
        # custody verifier. Never read process environment, argv or keys here.
        def pair(v):
            require(type(v) in (tuple,list) and len(v)==2 and all(uint(x) for x in v) and v[1]>0)
            return tuple(v)
        def launch(v):
            require(exact(v,("pid","starttime","cgroup","cwd","exe")))
            return {**v,"cwd":pair(v["cwd"]),"exe":pair(v["exe"])}
        def process(v):
            require(exact(v,("pid","starttime","cgroup","cwd","exe","uids","gids","groups","capEff","capPrm","capInh","noNewPrivs","state")))
            require(all(type(v[k]) in (tuple,list) and all(uint(x) for x in v[k]) for k in ("uids","gids","groups")))
            require(all(uint(v[k]) for k in ("pid","starttime","capEff","capPrm","capInh","noNewPrivs")))
            return {**v,"cwd":pair(v["cwd"]),"exe":pair(v["exe"]),"uids":tuple(v["uids"]),"gids":tuple(v["gids"]),"groups":tuple(v["groups"])}
        by_path={v["path"]:v for v in layout["paths"]}
        def physical(path):
            item=by_path[path];return (item["device"],item["inode"])
        release_inode=physical(plan["release"]["path"]);lock_inode=physical(RELEASE_ROOT+"/.kernel-owner.lock")
        expected={**expected,**{s:launch(expected[s]) for s in SERVICES},"lockIdentity":pair(expected["lockIdentity"])}
        observed={s:process(observed[s]) for s in SERVICES}
        require(all(expected[s]["cwd"]==release_inode for s in SERVICES) and expected["lockIdentity"]==lock_inode)
        require(all(expected[s]["exe"]==expected["kernel"]["exe"] for s in SERVICES))
        require(exact(lock,("pid","starttime","fd","identity","exclusive")))
        lock={**lock,"identity":pair(lock["identity"])}
        pin={"release":plan["release"]["sha"],"closureDigest":plan["release"]["closureDigest"],"kernelUid":ids["kernel"]["uid"],
             "apiUid":ids["api"]["uid"],"socketGid":ids["api"]["gid"],"kernel":expected["kernel"],"api":expected["api"],
             "lockFd":expected["lockFd"],"lockIdentity":expected["lockIdentity"]}
        require(_custody.verify_custody(pin,measured,lock,observed["kernel"],observed["api"]))
        _custody.verify_process(expected["paper"],observed["paper"],ids["paper"]["uid"],ids["paper"]["gid"])
        paths=[observed[s]["cgroup"] for s in SERVICES];require(len({observed[s]["pid"] for s in SERVICES})==3)
        require(all(a!=b and not a.startswith(b+"/") and not b.startswith(a+"/") for i,a in enumerate(paths) for b in paths[i+1:]))
        return {"status":"matching_offline_process_facts_only","activation":"FORBIDDEN","physicalOwner":"unverified"}
    except Exception:raise PlanRejected() from None
