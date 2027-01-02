"""Pure negative controls; no systemd invocation or host unit access."""
import importlib.util,sys
from pathlib import Path
s=importlib.util.spec_from_file_location('b29_independent_units',Path(__file__).resolve().parents[2]/'deploy/gcp/staged-unit-independence.py')
m=importlib.util.module_from_spec(s);sys.modules[s.name]=m;s.loader.exec_module(m)
def example(role):
 r='a'*40;unit=m.UNITS[role]
 facts={key:'' for key in m.FIXED}
 facts.update({'Id':unit,'LoadState':'loaded','FragmentPath':'/etc/systemd/system/'+unit,'NeedDaemonReload':'no','User':'root','Group':'root',
 'WorkingDirectory':'/opt/tradeastra/'+r,'Restart':'no','KillMode':'control-group','SendSIGKILL':'no','NoNewPrivileges':'yes','ProtectSystem':'strict','ProtectHome':'yes',
 'PrivateTmp':'yes','ProtectKernelTunables':'yes','ProtectControlGroups':'yes','RestrictSUIDSGID':'yes','UMask':'0077','CapabilityBoundingSet':'cap_setgid cap_setuid',
 'ReadWritePaths':'/run/tradeastra-control/sockets' if role=='kernel' else '','TimeoutStopUSec':'30s'})
 return r,facts
def wire(facts):return '\n'.join(k+'='+v for k,v in facts.items())
def reject(role,release,facts):
 try:m.parse_effective_role(role,release,'30s',wire(facts))
 except m.Unqualified:return
 raise AssertionError('Unsafe effective unit accepted')
for role in ('kernel','api','api-a','api-b','paper'):
 r,f=example(role);assert m.parse_effective_role(role,r,'30s',wire(f))['activation']=='FORBIDDEN'
 for key in m.RELATIONS:
  bad=dict(f);bad[key]=m.UNITS['api' if role!='api' else 'kernel'];reject(role,r,bad)
 reject(role,r,{**f,'OnFailure':'unknown-handler.service'});reject(role,r,{**f,'WantedBy':'multi-user.target'})
 for mutation in ({'WorkingDirectory':'/opt/tradeastra/current'},{'Restart':'always'},{'RestartForceExitStatus':'1'},{'SendSIGKILL':'yes'},
  {'CapabilityBoundingSet':'cap_setgid cap_setuid cap_sys_admin'},{'AmbientCapabilities':'cap_setuid'},{'DropInPaths':'/tmp/override.conf'},{'NeedDaemonReload':'yes'},
  {'ReadWritePaths':'/opt/tradeastra'},{'RuntimeDirectory':'tradeastra-control'},{'User':'tradeastra'}):
  reject(role,r,{**f,**mutation})
print('STAGED_EFFECTIVE_UNIT_NEGATIVES_PASS')
