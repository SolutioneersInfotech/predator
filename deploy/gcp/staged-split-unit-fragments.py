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
