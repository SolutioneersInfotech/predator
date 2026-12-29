"""Build one bounded, reviewed daily catalogue from an official CSV. No network access."""
import csv
import json
import sys
from pathlib import Path

def prepare(source, approved):
    if source.stat().st_size > 128 * 1024 * 1024 or approved.stat().st_size > 1024 * 1024:
        raise ValueError("input too large")
    policy = json.loads(approved.read_text(encoding="utf-8"))
    if policy["environment"] not in ("kite-read", "dhan-read", "dhan-sandbox"):
        raise ValueError("unsupported environment")
    kite = policy["environment"] == "kite-read"
    # A reviewed token + venue + trading symbol prevents accidental reuse on expiry.
    allowed = policy["listings"]
    if not 1 <= len(allowed) <= 10000:
        raise ValueError("invalid selection size")
    rows = []
    seen = set()
    with source.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream, strict=True):
            if kite:
                key = "|".join(row[k] for k in ("exchange", "instrument_token", "tradingsymbol"))
            else:
                key = "|".join(row[k] for k in ("EXCH_ID", "SEGMENT", "SECURITY_ID", "SYMBOL_NAME"))
            if key not in allowed:
                continue
            if key in seen:
                raise ValueError("ambiguous listing")
            seen.add(key)
            if allowed[key] is not None:
                row["listedFrom"] = allowed[key]
            rows.append(row)
    if seen != set(allowed):
        raise ValueError("missing listing")
    payload = json.dumps({"environment": policy["environment"], "date": policy["date"],
                          "sessions": policy["sessions"], "rows": rows}, separators=(",", ":"))
    if len(payload) > 8 * 1024 * 1024:
        raise ValueError("output too large")
    return payload

if __name__ == "__main__":
    try:
        source, approved, output = map(Path, sys.argv[1:])
        payload = prepare(source, approved)
        with output.open("x", encoding="utf-8") as stream:
            stream.write(payload)
    except (OSError, ValueError, TypeError, KeyError, csv.Error):
        sys.exit("Check the official CSV, approved listing identities and unused output path")
