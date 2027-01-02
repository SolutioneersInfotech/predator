"""Concrete deterministic staged role-unit fragments. No write/install/start.
Installed bootstrap/supervisor authority and protected first adoption remain
separate and closed. Do not install or invoke these bytes before qualification.
"""
import hashlib,re
UNITS={'kernel':'tradeastra-split-kernel.service','paper':'tradeastra-split-paper.service',
       'api-a':'tradeastra-split-api-a.service','api-b':'tradeastra-split-api-b.service'}
class UnqualifiedUnit(Exception):pass
def require(ok):
 if not ok:raise UnqualifiedUnit()
def render_role_unit(role,release,stop_seconds):
    require(role in UNITS and type(release) is str and re.fullmatch('[a-f0-9]{40}',release))
    require(type(stop_seconds) is int and 1<=stop_seconds<=300)
    # Exact fixed bootstrap path, role-specific selector, no shell,
    # shared current symlink or systemd dependency/automatic successor.
    lines=['[Unit]','Description=TradeAstra staged independent '+role,'After=network.target','',
      '[Service]','Type=simple','User=root','Group=root','WorkingDirectory=/opt/tradeastra/'+release,
      'ExecStart=/usr/bin/python3 /usr/local/lib/tradeastra/split/staged-split-bootstrap.py '+role,
      'Restart=no','KillMode=control-group','SendSIGKILL=no','TimeoutStopSec='+str(stop_seconds),
      'NoNewPrivileges=yes','CapabilityBoundingSet=CAP_SETUID CAP_SETGID','AmbientCapabilities=',
      'ProtectSystem=strict','ProtectHome=yes','PrivateTmp=yes','ProtectKernelTunables=yes','ProtectControlGroups=yes',
      'RestrictSUIDSGID=yes','UMask=0077']
    if role=='kernel':lines.append('ReadWritePaths=/run/tradeastra-control/sockets')
    # No [Install], Wants/Requires/PartOf/BindsTo, privileged ExecStart +
    # prefix, EnvironmentFile or root credential echo.
    text='\n'.join(lines)+'\n'
    return {'unit':UNITS[role],'release':release,'selector':'/etc/tradeastra/split/'+role+'.selection.json',
      'fragment':text,'fragmentDigest':hashlib.sha256(text.encode('utf8')).hexdigest(),
      'activation':'FORBIDDEN','installedBootstrap':'unqualified','supervisor':'unqualified'}
def render_candidate_unit_bundle(pins,stop_seconds):
    require(type(pins) is dict and set(pins)==set(UNITS))
    result={}
    for role,pin in pins.items():
        require(type(pin) is dict and set(pin)=={'release','closureDigest'} and type(pin['closureDigest']) is str and re.fullmatch('[a-f0-9]{64}',pin['closureDigest']))
        unit=render_role_unit(role,pin['release'],stop_seconds)
        result[role]={**unit,'closureDigest':pin['closureDigest']}
    require(len({v['fragmentDigest'] for v in result.values()})==4)
    return {'revision':'b29-staged-role-fragments.1','activation':'FORBIDDEN','units':result,
        'supervisorUnit':'not_rendered_pending_independent_actual_root_privilege_and_lifecycle_qualification'}

def render_installed_role_unit(role,release,stop_seconds):
    """Source-only deterministic real launcher descriptor, not an install or
    activation. First-adoption/slot controller must qualify effective loaded
    fragment, protected selector/profile and exact supervisor/role custody.
    """
    staged=render_role_unit(role,release,stop_seconds)
    fragment=staged['fragment'].replace('/usr/local/lib/tradeastra/split/staged-split-bootstrap.py','/usr/local/lib/tradeastra/split/installed-split-bootstrap.py')
    return {**staged,'fragment':fragment,'fragmentDigest':hashlib.sha256(fragment.encode('utf8')).hexdigest(),
        'installedBootstrap':'source_only_unqualified'}

SUPERVISOR='tradeastra-split-supervisor.service'
SUPERVISOR_CAPS=('CAP_CHOWN','CAP_DAC_READ_SEARCH','CAP_FOWNER','CAP_SYS_PTRACE')
SUPERVISOR_MASK='000000000008000d'
SUPERVISOR_WRITES=('/opt/tradeastra','/etc/tradeastra/split','/etc/systemd/system','/run/tradeastra-control','/run/tradeastra-kernel-readiness','/var/lib/tradeastra-cd')
SUPERVISOR_RELATIONS=('Requires','Wants','Requisite','BindsTo','PartOf','Conflicts','PropagatesStopTo','StopPropagatedFrom','RequiredBy','WantedBy','RequisiteOf','BoundBy','ConsistsOf','Upholds','UpheldBy','OnFailure','OnSuccess','Triggers','TriggeredBy')
SUPERVISOR_FIXED=('Id','LoadState','ActiveState','SubState','MainPID','ControlGroup','FragmentPath','DropInPaths','NeedDaemonReload','Type','User','Group','WorkingDirectory','Restart','RestartForceExitStatus','KillMode','SendSIGKILL','NoNewPrivileges','ProtectSystem','ProtectHome','PrivateTmp','ProtectKernelTunables','ProtectControlGroups','RestrictSUIDSGID','UMask','CapabilityBoundingSet','AmbientCapabilities','ReadWritePaths','RuntimeDirectory','StateDirectory','CacheDirectory','LogsDirectory','ConfigurationDirectory','TimeoutStopUSec',*SUPERVISOR_RELATIONS)
def render_installed_root_supervisor():
    # Candidate ceiling, not proof these are sufficient on the actual host.
    # Never widen rights on a failed check. Short-lived signed receiver
    # owns DB admin and legacy drain/backup; this process only root custody,
    # fixed slot descriptor/marker/receipt writes, signed nonce claim in the
    # existing root-only CD journal and systemd control.
    lines=['[Unit]','Description=TradeAstra protected split root supervisor','After=network.target','',
      '[Service]','Type=simple','User=root','Group=root','WorkingDirectory=/',
      'ExecStart=/usr/bin/python3 -I /usr/local/lib/tradeastra/split/installed-root-control-service.py',
      'Restart=no','KillMode=control-group','SendSIGKILL=no','TimeoutStopSec=30',
      'NoNewPrivileges=yes','CapabilityBoundingSet='+' '.join(SUPERVISOR_CAPS),'AmbientCapabilities=',
      'ProtectSystem=strict','ProtectHome=yes','PrivateTmp=yes','ProtectKernelTunables=yes','ProtectControlGroups=yes',
      'RestrictSUIDSGID=yes','UMask=0077','ReadWritePaths='+' '.join(SUPERVISOR_WRITES)]
    text='\n'.join(lines)+'\n'
    return {'unit':SUPERVISOR,'fragment':text,'fragmentDigest':hashlib.sha256(text.encode()).hexdigest(),'approvedCapsCandidate':SUPERVISOR_MASK,
      'activation':'FORBIDDEN','actualHostPrivilegeQualification':'unverified'}

def parse_installed_root_supervisor(raw,pid):
    require(type(raw) is str and len(raw)<=16384 and type(pid) is int and pid>1)
    values={}
    for line in raw.splitlines():
        key,sep,value=line.partition('=');require(sep=='=' and key in SUPERVISOR_FIXED and key not in values and chr(0) not in value);values[key]=value
    require(set(values)==set(SUPERVISOR_FIXED))
    exact={'Id':SUPERVISOR,'LoadState':'loaded','MainPID':str(pid),'ControlGroup':'/system.slice/'+SUPERVISOR,'FragmentPath':'/etc/systemd/system/'+SUPERVISOR,'DropInPaths':'','NeedDaemonReload':'no',
      'Type':'simple','User':'root','Group':'root','WorkingDirectory':'/','Restart':'no','RestartForceExitStatus':'','KillMode':'control-group','SendSIGKILL':'no','NoNewPrivileges':'yes',
      'ProtectSystem':'strict','ProtectHome':'yes','PrivateTmp':'yes','ProtectKernelTunables':'yes','ProtectControlGroups':'yes','RestrictSUIDSGID':'yes','UMask':'0077',
      'AmbientCapabilities':'','RuntimeDirectory':'','StateDirectory':'','CacheDirectory':'','LogsDirectory':'','ConfigurationDirectory':'','TimeoutStopUSec':'30s'}
    require(all(values[k]==v for k,v in exact.items()) and values['ActiveState'] in ('activating','active') and values['SubState'] in ('start','running'))
    require(set(values['CapabilityBoundingSet'].lower().split())=={c.lower() for c in SUPERVISOR_CAPS})
    require(set(values['ReadWritePaths'].split())==set(SUPERVISOR_WRITES))
    # No lifecycle coupling to any fixed execution/API/PAPER role.
    siblings=set(UNITS.values())|{'tradeastra@api.service','tradeastra@worker.service','tradeastra-split-api.service'}
    defaults={'Requires':{'sysinit.target','-.mount','system.slice'},'Conflicts':{'shutdown.target'}}
    for key in SUPERVISOR_RELATIONS:
        targets=set(values[key].split());require(not targets.intersection(siblings) and targets<=defaults.get(key,set()))
    return {'status':'matching_supervisor_properties_only','activation':'FORBIDDEN','actualHostPrivilegeQualification':'unverified'}
