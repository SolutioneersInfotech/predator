"""Staged effective-unit read-only preflight. No install/start/reload/stop.
Root bootstrap starts with only UID/GID drop capabilities; actual MainPID
must separately prove post-drop identity and empty effective capabilities.
"""
import os,re,subprocess
UNITS={'kernel':'tradeastra-split-kernel.service','api':'tradeastra-split-api.service','api-a':'tradeastra-split-api-a.service','api-b':'tradeastra-split-api-b.service','paper':'tradeastra-split-paper.service','supervisor':'tradeastra-split-supervisor.service'}
RELATIONS=('Requires','Wants','Requisite','BindsTo','PartOf','Conflicts','PropagatesStopTo','StopPropagatedFrom','RequiredBy','WantedBy','RequisiteOf','BoundBy','ConsistsOf','Upholds','UpheldBy','OnFailure','OnSuccess','Triggers','TriggeredBy')
FIXED=('Id','LoadState','FragmentPath','DropInPaths','NeedDaemonReload','User','Group','WorkingDirectory','Restart','RestartForceExitStatus','KillMode','SendSIGKILL','NoNewPrivileges','ProtectSystem','ProtectHome','PrivateTmp','ProtectKernelTunables','ProtectControlGroups','RestrictSUIDSGID','UMask','CapabilityBoundingSet','AmbientCapabilities','ReadWritePaths','RuntimeDirectory','StateDirectory','CacheDirectory','LogsDirectory','ConfigurationDirectory','TimeoutStopUSec',*RELATIONS)
class Unqualified(Exception):pass
def require(ok):
 if not ok:raise Unqualified()
def parse_effective_role(role,release,timeout_stop,raw):
 """Compare exact loaded property text; not proof of artifact, installer or PID."""
 try:
  require(role in ('kernel','api','api-a','api-b','paper') and type(release) is str and re.fullmatch('[a-f0-9]{40}',release))
  require(type(timeout_stop) is str and re.fullmatch('[1-9][0-9]{0,2}s',timeout_stop) and int(timeout_stop[:-1])<=300)
  require(type(raw) is str and len(raw)<=16384)
  value={}
  for line in raw.splitlines():
   key,sep,field=line.partition('=');require(sep=='=' and key in FIXED and key not in value and '\x00' not in field);value[key]=field
  require(set(value)==set(FIXED))
  unit=UNITS[role];expected={'Id':unit,'LoadState':'loaded','FragmentPath':'/etc/systemd/system/'+unit,'DropInPaths':'','NeedDaemonReload':'no',
   'User':'root','Group':'root','WorkingDirectory':'/opt/tradeastra/'+release,'Restart':'no','RestartForceExitStatus':'','KillMode':'control-group','SendSIGKILL':'no',
   'NoNewPrivileges':'yes','ProtectSystem':'strict','ProtectHome':'yes','PrivateTmp':'yes','ProtectKernelTunables':'yes','ProtectControlGroups':'yes','RestrictSUIDSGID':'yes','UMask':'0077',
   'AmbientCapabilities':'','ReadWritePaths':'/run/tradeastra-control/sockets' if role=='kernel' else '',
   'RuntimeDirectory':'','StateDirectory':'','CacheDirectory':'','LogsDirectory':'','ConfigurationDirectory':'','TimeoutStopUSec':timeout_stop}
  require(all(value[k]==v for k,v in expected.items()))
  require(set(value['CapabilityBoundingSet'].split())=={'cap_setgid','cap_setuid'})
  # Ordering-only After/Before need not couple lifecycles. All effective
  # requirements/stop-propagation/trigger relationships among these fixed
  # services are forbidden; the trusted root supervisor sequences them.
  siblings=set(UNITS.values())-{unit}
  defaults={'Requires':{'sysinit.target','-.mount'},'Conflicts':{'shutdown.target'}}
  for key in RELATIONS:
   targets=set(value[key].split());require(not siblings.intersection(targets) and targets<=defaults.get(key,set()))
  return {'role':role,'release':release,'status':'matching_effective_unit_properties_only','activation':'FORBIDDEN'}
 except Exception:raise Unqualified() from None
def read_fixed_effective_role(role,release,timeout_stop):
 """Read only fixed properties from a real installed unit, only on explicit
 trusted root preflight. No activation, argv/env, role password or key read.
 """
 try:
  require(os.geteuid()==0 and role in ('kernel','api','api-a','api-b','paper'))
  result=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+k for k in FIXED],UNITS[role]],
   capture_output=True,text=True,check=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  return parse_effective_role(role,release,timeout_stop,result.stdout)
 except Exception:raise Unqualified() from None
