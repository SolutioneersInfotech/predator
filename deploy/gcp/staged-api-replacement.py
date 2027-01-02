"""Explicit staged root-only API replacement window. Never wired to deployment.
Normal publisher still requires current API custody. The bounded gap permits
only root-issued PAPER scan receipts from the *same* retained physical kernel
after proven old API exit and independently approved compatible target.
It never opens a listener, grants API mutation authority or promotes an owner.
"""
import os,time,copy,re,importlib.util,sys,json
from pathlib import Path
def module(name,file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file))
    value=importlib.util.module_from_spec(spec);sys.modules[name]=value;spec.loader.exec_module(value);return value
custody=module('b29_gap_kernel_custody','kernel-host-custody.py')
plan=module('b29_gap_split_plan','split-privilege-plan.py')
MAX_WINDOW_MS=30000
class ReplacementRejected(Exception): pass
class ReplacementIOWait(ReplacementRejected): pass
def require(ok):
    if not ok:raise ReplacementRejected()
def mono():return time.monotonic_ns()//1_000_000
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def token(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def artifact(v,release,digest):
    return exact(v,('format','release','digest','entries','bytes')) and v['format']=='tradeastra-kernel-full-artifact-v1' and v['release']==release and v['digest']==digest and type(v['entries']) is int and v['entries']>0 and type(v['bytes']) is int and v['bytes']>0
class StagedApiReplacement:
    def __init__(self,expected,measured,approval,target_artifact,compatibility,target_compatibility,*,lifetime_ms=MAX_WINDOW_MS):
        self._handle=None;self._state='closed'
        try:
            require(os.geteuid()==0 and type(lifetime_ms) is int and 1000<=lifetime_ms<=MAX_WINDOW_MS)
            expected,measured,approval,target_artifact,compatibility,target_compatibility=copy.deepcopy((expected,measured,approval,target_artifact,compatibility,target_compatibility))
            require(exact(expected,('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity','apiUid','api')))
            keys=('revision','kernelRelease','kernelClosureDigest','apiRelease','apiClosureDigest','apiFragmentDigest','apiUid','abiContractDigest','schemaDigest','protocols')
            self._slot=approval.get('revision')=='b29-independent-api-slot-repin.1'
            require(exact(approval,(*keys,'fromSlot','toSlot') if self._slot else keys))
            if self._slot:
                old=custody.staged_api_slot_unit(approval['fromSlot']);target=custody.staged_api_slot_unit(approval['toSlot'])
                require(old!=target and expected['api']['cgroup']=='/system.slice/'+old)
            require((self._slot or approval['revision']=='b29-independent-api-repin.1') and approval['apiUid']==expected['apiUid'] and approval['kernelRelease']==expected['release'] and approval['kernelClosureDigest']==expected['closureDigest'])
            require(token(approval['kernelRelease'],40) and token(approval['apiRelease'],40) and approval['kernelRelease']!=approval['apiRelease'])
            require(all(token(approval[k],64) for k in ('kernelClosureDigest','apiClosureDigest','apiFragmentDigest','abiContractDigest','schemaDigest')))
            require(expected['lockFd']==custody.STAGED_KERNEL_LOCK_FD and approval['apiUid']!=expected['kernelUid'])
            require(target_compatibility==compatibility and approval['protocols']==plan.API_REPIN_PROTOCOLS and compatibility=={'protocols':plan.API_REPIN_PROTOCOLS,'abiContractDigest':approval['abiContractDigest'],'schemaDigest':approval['schemaDigest']})
            require(artifact(measured,approval['kernelRelease'],approval['kernelClosureDigest']) and artifact(target_artifact,approval['apiRelease'],approval['apiClosureDigest']))
            # The caller is the trusted root reviewer: both measured artifacts,
            # explicit compatibility and target/fragment approval must already
            # derive from independent qualified immutable release evidence.
            # Never infer rights or compatibility from a PID or heartbeat.
            custody._verify_current_readiness_owner(expected,measured)
            self._handle=custody.open_pinned_pidfd(expected['api'])
            custody._verify_current_readiness_owner(expected,measured)
            self._expected=expected;self._measured=measured;self._approval=approval
            self._target=target_artifact;self._compatibility=compatibility
            self._old=copy.deepcopy(expected['api']);self._deadline=mono()+lifetime_ms
            self._state='before_exit'
        except Exception:
            self.close();raise ReplacementRejected() from None
    def _window(self,state):
        require(os.geteuid()==0 and self._state==state and mono()<self._deadline)
    def confirm_old_exit(self):
        """No early gap permission from a stop request, timeout or stale scan."""
        try:
            if self._state=='gap':self._gap_custody();return
            self._window('before_exit');custody.prove_physical_exit(self._handle,self._old)
            custody._verify_current_physical_kernel(self._expected,self._measured)
            self._window('before_exit');self._state='gap'
        except custody.KernelIOWait:
            # Exact old physical exit was already proven, current retained
            # kernel has the same lock but is not responsive. No new proof.
            if self._state=='before_exit':self._window('before_exit');self._state='gap'
            else:self._window('gap')
            raise ReplacementIOWait() from None
        except ReplacementIOWait:raise
        except Exception:raise ReplacementRejected() from None
    def _gap_custody(self):
        self._window('gap')
        # Original API must be physically exited, old cgroup empty/gone.
        # The next candidate must use a distinct reviewed cgroup and remain
        # closed/unexposed until separately repinned. No unknown successor.
        try:
            custody.prove_physical_exit(self._handle,self._old)
            custody._verify_current_physical_kernel(self._expected,self._measured)
        except custody.KernelIOWait:
            self._window('gap');raise
        except Exception:
            self.close();raise ReplacementRejected() from None
        self._window('gap')
    def verify_current_receipt_authority(self):
        """Root-only current proof; no new receipt, API authority, or promotion."""
        try:
            if self._state=='before_exit':
                self._window('before_exit')
                try:custody._verify_current_readiness_owner(self._expected,self._measured)
                except custody.KernelIOWait:raise ReplacementIOWait() from None
                except Exception:
                    # Explicit target was preapproved and the old pidfd was
                    # opened before exit. Root may recognize actual exit now;
                    # never infer it from timeout or a loss of API heartbeat.
                    self.confirm_old_exit()
            if self._state=='gap':self._gap_custody()
            elif self._state=='repinned':custody._verify_current_readiness_owner(self._expected,self._measured)
            else:require(self._state=='before_exit')
            return copy.deepcopy(self._expected)
        except custody.KernelIOWait:raise ReplacementIOWait() from None
        except ReplacementIOWait:raise
        except Exception:raise ReplacementRejected() from None
    def verify_retained_scan_authority(self):
        # Retention-only. The strict authority already rechecked all physical
        # identity/lock and exact old API exit evidence before classifying D.
        # This cannot mint, repin or admit; the caller verifies old receipt TTL.
        try:return self.verify_current_receipt_authority()
        except ReplacementIOWait:
            if self._state!='repinned':self._window(self._state)
            require(self._state in ('before_exit','gap','repinned'));return copy.deepcopy(self._expected)
    def issue(self,connection):
        try:
            import socket,struct
            require(isinstance(connection,socket.socket) and connection.family==socket.AF_UNIX and connection.type==socket.SOCK_STREAM)
            peer=struct.unpack('3i',connection.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
            require(peer==(self._expected['kernel']['pid'],self._expected['kernelUid'],self._expected['socketGid']))
            self.verify_current_receipt_authority()
            if self._state=='gap':
                # Same original peer UID/PID/GID, fresh actual scan challenge,
                # lock and root proof before AND after challenge. Only the
                # intentionally absent, proven-exited API requirement changes.
                wire=custody._issue_paper_readiness_with_custody(self._expected,connection,self._gap_custody)
                self._gap_custody()
                receipt=json.loads(wire);receipt['expiresMonoMs']=min(receipt['expiresMonoMs'],self._deadline)
                require(mono()<receipt['expiresMonoMs'])
                return json.dumps(receipt,separators=(',',':'),sort_keys=True).encode('utf8')
            require(self._state in ('before_exit','repinned'))
            if self._state=='before_exit':
                # A valid challenge may straddle the physically completed old
                # API exit. Revalidate the same preapproved window at both
                # custody checks, never reuse the now-absent old API pin.
                # Any incomplete exit, mismatch or expired window still
                # rejects; a retained receipt is never minted on exact D.
                def current():
                    try:self.verify_current_receipt_authority()
                    except ReplacementIOWait:raise custody.KernelIOWait() from None
                    require(self._state in ('before_exit','gap'))
                wire=custody._issue_paper_readiness_with_custody(self._expected,connection,current)
                current()
                if self._state=='before_exit':return wire
                receipt=json.loads(wire);receipt['expiresMonoMs']=min(receipt['expiresMonoMs'],self._deadline)
                require(mono()<receipt['expiresMonoMs'])
                return json.dumps(receipt,separators=(',',':'),sort_keys=True).encode('utf8')
            return custody.issue_paper_readiness(self._expected,self._measured,connection)
        except custody.KernelIOWait:raise ReplacementIOWait() from None
        except ReplacementIOWait:raise
        except Exception:raise ReplacementRejected() from None
    def accept_repin(self,before,after):
        """Require normal exact measured independent repin; no API permission."""
        try:
            self._gap_custody()
            before,after=copy.deepcopy((before,after));require(before['artifact']==after['artifact']==self._target)
            api=after['pin'];require(api['pid']!=self._old['pid'] and api['cgroup']!=self._old['cgroup'])
            kernel={k:self._expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')}
            kp=custody.process_snapshot(kernel['kernel']['pid']);ap=custody.process_snapshot(api['pid'])
            lock=custody.read_lock_owner(kernel['lockIdentity'],kp['pid'],kernel['lockFd'])
            result=(plan.compare_independent_api_slot_repin(self._approval,kernel,self._measured,self._compatibility,self._old,before,after,lock,kp,ap,mono()) if self._slot else plan.compare_independent_api_repin(self._approval,kernel,self._measured,self._compatibility,before,after,lock,kp,ap,mono()))
            require(result['status']=='matching_offline_repin_evidence_only' and result['activation']=='FORBIDDEN')
            new={**kernel,'apiUid':self._approval['apiUid'],'api':api}
            custody._verify_current_readiness_owner(new,self._measured)
            self._gap_custody();self._expected=new;self._state='repinned'
            return result
        except custody.KernelIOWait:raise ReplacementIOWait() from None
        except ReplacementIOWait:raise
        except Exception:raise ReplacementRejected() from None
    def close(self):
        self._state='closed'
        if self._handle is not None:
            os.close(self._handle.fd);self._handle=None
