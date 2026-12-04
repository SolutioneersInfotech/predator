"""Offline signatures and configuration checks. Report paths only."""
import pathlib
import re
import subprocess
import sys

patterns = [rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----", rb"AKIA[A-Z0-9]{16}",
            rb"gh[pousr]_[A-Za-z0-9]{36,}", rb"AIza[0-9A-Za-z_-]{35}",
            rb"(?im)^\s*(?:const\s+)?(?:MASTER_KEY|JWT_SECRET|apiSecret|api_key)[ \t]*=[ \t]*[\"']?[a-zA-Z0-9_+/=-]{16,}"]
files = {pathlib.Path(p.decode()) for p in subprocess.check_output(["git","ls-files","-z"]).split(b"\0") if p}
for directory in sys.argv[1:]:
    files.update(path for path in pathlib.Path(directory).rglob("*") if path.is_file())
hits = set()
for path in files:
    if path.is_file() and not path.is_symlink():
        data = path.read_bytes()
        if any(re.search(pattern,data) for pattern in patterns):
            hits.add(str(path))
if hits:
    sys.exit("Review suspected secrets in " + ", ".join(sorted(hits)))
