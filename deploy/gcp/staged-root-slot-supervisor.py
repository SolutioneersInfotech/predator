"""Staged concrete root publication/admission across independently approved API
slots. No unit installer, systemctl mutation, provider or owner election.
Original static publisher remains unchanged.
"""
import os,sys,time,socket,copy,threading,json,secrets,re,stat,importlib.util
from pathlib import Path
def module(name,file):
 spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file));value=importlib.util.module_from_spec(spec);sys.modules[name]=value;spec.loader.exec_module(value);return value
custody=module('b29_dynamic_custody','kernel-host-custody.py')
replacement=module('b29_dynamic_replacement','staged-api-replacement.py')
unit_policy=module('b29_dynamic_effective_unit','staged-unit-independence.py')
def require(ok):custody.require(ok)
def mono():return time.monotonic_ns()//1_000_000
def verify_retained_scan_receipt(expected,measured,window,wire):
    """Root proof for existing unexpired wire after a true no-peer accept miss.
    Does not publish or mint a receipt. Caller separately checks exact owned
    publication identity and that no peer connection was accepted.
    """
    require(os.geteuid()==0 and wire is not None)
    current=expected
    if window is None:custody._verify_current_readiness_owner(expected,measured)
    else:current=window.verify_current_receipt_authority()
    require(all(current[k]==expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')))
    custody._verify_receipt_bytes(wire,current)
    if window is None:custody._verify_current_readiness_owner(current,measured)
    else:window.verify_current_receipt_authority()
    custody._verify_receipt_bytes(wire,current)
    return current

class DynamicRootReadinessSupervisor(custody.RootReadinessSupervisor):
    """One fixed root socket and publication across one preapproved exit window.
    No fresh receipt is created by timeout/retention. Accepted-peer errors,
    foreign roots, stale/unknown ownership and failed policy withdraw.
    """
    def __init__(self,expected,measured,paper_gid):
        super().__init__(expected,measured,paper_gid);self.window=None;self.last_wire=None
    def _authority(self):
        if self.window is None:
            custody._verify_current_readiness_owner(self.expected,self.measured)
        else:
            current=self.window.verify_current_receipt_authority()
            # Gap may never substitute a different retained kernel.
            require(all(current[k]==self.expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')))
            self.expected=current
    def _withdraw(self):
        self.last_wire=None;self.publication.withdraw()
        return 'unavailable'
    def _retain_after_no_peer(self):
        # Only used when accept timed out WITHOUT accepting a connection.
        # Original receipt stamp + expiry, no re-publication or relabeling.
        try:
            require(self.last_wire is not None);self._check_listener()
            self.expected=verify_retained_scan_receipt(self.expected,self.measured,self.window,self.last_wire)
            self.publication._same_target();require(self.publication.current is not None)
            self.expected=verify_retained_scan_receipt(self.expected,self.measured,self.window,self.last_wire)
            return 'retained_existing'
        except Exception:return self._withdraw()
    def refresh_once(self):
        require(not self.closed and os.geteuid()==0 and self._busy.acquire(blocking=False))
        peer=None
        try:
            self._authority();self._check_listener();self.listener.settimeout(0.5)
            try:peer,_=self.listener.accept()
            except TimeoutError:return self._retain_after_no_peer()
            # Once a peer was accepted, any failure is unknown or contradictory
            # evidence (including timeout mid-challenge), not a harmless miss.
            wire=self.window.issue(peer) if self.window else custody.issue_paper_readiness(self.expected,self.measured,peer)
            self._authority();self._check_listener();self.publication._publish(wire);self._authority()
            self.last_wire=wire;return 'published'
        except Exception:return self._withdraw()
        finally:
            try:
                if peer is not None:peer.close()
            finally:self._busy.release()
    def begin_slot_replacement(self,approval,target_artifact,compatibility,target_compatibility):
        require(not self.closed and os.geteuid()==0 and self._busy.acquire(blocking=False))
        try:
            self._authority();require(approval.get('revision')=='b29-independent-api-slot-repin.1')
            if self.window is not None:
                require(self.window._state=='repinned');self.window.close();self.window=None
            self.window=replacement.StagedApiReplacement(self.expected,self.measured,approval,target_artifact,compatibility,target_compatibility)
        finally:self._busy.release()
    def confirm_old_exit(self):
        require(not self.closed and os.geteuid()==0 and self._busy.acquire(blocking=False))
        try:
            require(self.window is not None);self.window.confirm_old_exit();self._authority()
        except Exception:self._withdraw();raise
        finally:self._busy.release()
    def cancel_before_exit(self):
        # A failed/aborted rollout can retain NORMAL old API proof only if it
        # actually still owns the exact original slot. Never renew a gap.
        require(not self.closed and os.geteuid()==0 and self._busy.acquire(blocking=False))
        try:
            require(self.window is not None and self.window._state=='before_exit')
            custody._verify_current_readiness_owner(self.expected,self.measured)
            self.window.close();self.window=None
        finally:self._busy.release()
    def accept_slot_repin(self,before,after):
        require(not self.closed and os.geteuid()==0 and self._busy.acquire(blocking=False))
        try:
            require(self.window is not None);result=self.window.accept_repin(before,after);self._authority()
            return result
        finally:self._busy.release()
    def close(self):
        if self.closed:return
        # Caller serializes against refresh, as original fixed publisher.
        try:super().close()
        finally:
            if self.closed:
                if self.window is not None:self.window.close();self.window=None
                self.last_wire=None

API_ADMISSION_FILE='api-admission.json'
def port_closed_from_tables(port,tables):
    """Bounded fail-closed read of exact kernel TCP listener inventory."""
    try:
        require(type(port) is int and 1024<=port<=65535 and type(tables) is tuple and len(tables)==2)
        for table,width in zip(tables,(8,32)):
            require(type(table) is str and len(table)<=2*1024*1024)
            lines=table.splitlines();require(bool(lines) and 'local_address' in lines[0] and 'st' in lines[0].split())
            for line in lines[1:]:
                fields=line.split();require(len(fields)>=4)
                match=re.fullmatch('[0-9A-Fa-f]{'+str(width)+'}:([0-9A-Fa-f]{4})',fields[1]);require(match is not None and re.fullmatch('[0-9A-Fa-f]{2}',fields[3]))
                if fields[3].upper()=='0A' and int(match.group(1),16)==port:return False
        return True
    except Exception:return False
def verify_api_port_closed(port):
    require(os.geteuid()==0)
    tables=[]
    for path in ('/proc/net/tcp','/proc/net/tcp6'):
        with open(path,'r',encoding='ascii') as f:tables.append(f.read(2*1024*1024+1))
    require(port_closed_from_tables(port,tuple(tables)))
class RootSlotApiAdmission:
    """One fixed root startup receipt, not ongoing API mutation authority.
    External trusted lifecycle must withdraw before stop and prove old exact
    process/cgroup exit and port closed. Neither receipt expiry nor port
    observation constitutes physical owner exit.
    """
    def __init__(self,socket_gid):
        self.directory=custody._PinnedRootDirectory(custody.SUPERVISOR_DIRECTORY,socket_gid)
        self.current=None;self.closed=False;self._busy=threading.Lock()
        try:require(self.directory.entry(API_ADMISSION_FILE) is None)
        except Exception:self.directory.close();raise
    def _same_target(self):
        self.directory.check();st=self.directory.entry(API_ADMISSION_FILE)
        require(st is None if self.current is None else custody._receipt_file(st,self.directory.gid) and custody._receipt_stamp(st)==self.current)
    def _withdraw(self):
        self._same_target()
        if self.current is not None:
            os.unlink(API_ADMISSION_FILE,dir_fd=self.directory.fd);self.current=None;os.fsync(self.directory.fd);self.directory.check()
    def withdraw(self):
        require(os.geteuid()==0 and not self.closed and self._busy.acquire(blocking=False))
        try:self._withdraw()
        finally:self._busy.release()
    def admit_repinned(self,window,expected,kernel_measured,approval,api_measured):
        # Read-only production-shaped proof. No start/stop or selector writer.
        require(os.geteuid()==0 and not self.closed and self.current is None and self._busy.acquire(blocking=False))
        d=self.directory;tmp='.api-admission-'+secrets.token_hex(16);fd=None;temp_id=None
        def authority():
            require(type(approval) is dict and set(approval)=={'revision','slot','release','closureDigest','fragmentDigest','apiUid','port','timeoutStop'} and approval['revision']=='b29-api-slot-admission.1' and approval['apiUid']==expected['apiUid'])
            require(isinstance(window,replacement.StagedApiReplacement) and window._slot and window._state=='repinned' and window.verify_current_receipt_authority()==expected)
            reviewed=window._approval
            require((reviewed['toSlot'],reviewed['apiRelease'],reviewed['apiClosureDigest'],reviewed['apiFragmentDigest'],reviewed['apiUid'])==(approval['slot'],approval['release'],approval['closureDigest'],approval['fragmentDigest'],approval['apiUid']))
            require(unit_policy.read_fixed_effective_role('api-'+approval['slot'],approval['release'],approval['timeoutStop'])['activation']=='FORBIDDEN')
            slot,release,fragment_digest,port=(approval[k] for k in ('slot','release','fragmentDigest','port'))
            require(api_measured['format']=='tradeastra-kernel-full-artifact-v1' and api_measured['release']==release and api_measured['digest']==approval['closureDigest'] and
             re.fullmatch('[a-f0-9]{64}',api_measured['digest']) and custody.integer(api_measured['entries']) and api_measured['entries']>0 and custody.integer(api_measured['bytes']) and api_measured['bytes']>0)
            current=custody.capture_staged_api_slot_pin(slot,release,fragment_digest,expected['apiUid'],expected['socketGid'])
            require(current==expected['api'])
            custody._verify_current_readiness_owner(expected,kernel_measured);verify_api_port_closed(port)
            return current
        try:
            pin=authority();release,slot,fragment_digest=(approval[k] for k in ('release','slot','fragmentDigest'));self._same_target();now=mono()
            wire=json.dumps({'revision':'b29-api-admission.1','release':release,'closureDigest':api_measured['digest'],'pid':pin['pid'],'starttime':str(pin['starttime']),
                'issuedMonoMs':now,'expiresMonoMs':now+1500,'nonce':secrets.token_hex(32)},separators=(',',':'),sort_keys=True).encode()
            fd=os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_WRONLY|os.O_CLOEXEC,0o600,dir_fd=d.fd);temp_id=custody.pair(os.fstat(fd))
            with os.fdopen(os.dup(fd),'wb') as out:out.write(wire);out.flush()
            os.fchown(fd,0,d.gid);os.fchmod(fd,0o640);os.fsync(fd)
            st=os.fstat(fd);named=d.entry(tmp);require(custody._receipt_file(st,d.gid) and named is not None and custody.pair(named)==temp_id)
            authority();self._same_target();require(mono()<now+1500)
            os.replace(tmp,API_ADMISSION_FILE,src_dir_fd=d.fd,dst_dir_fd=d.fd)
            self.current=custody._receipt_stamp(os.fstat(fd));temp_id=None;os.fsync(d.fd);self._same_target()
            # Listener may now bind. Do not require port closed AFTER publishing;
            # reverify exact physical/current identities and root-owned stamp.
            require(custody.capture_staged_api_slot_pin(slot,release,fragment_digest,expected['apiUid'],expected['socketGid'])==pin)
            custody._verify_current_readiness_owner(expected,kernel_measured)
        except Exception:
            try:self._withdraw()
            except Exception:pass
            raise
        finally:
            if fd is not None:os.close(fd)
            if temp_id is not None:
                st=d.entry(tmp)
                if st is not None and custody.pair(st)==temp_id and stat.S_ISREG(st.st_mode):os.unlink(tmp,dir_fd=d.fd)
            self._busy.release()
    def close(self):
        if self.closed:return
        require(os.geteuid()==0 and self._busy.acquire(blocking=False));self.closed=True
        try:self._withdraw()
        finally:self.directory.close();self._busy.release()
