"""Build one bounded, reviewed daily catalogue from an official CSV or SmartAPI JSON file. No network access."""
import csv
import json
import sys
from pathlib import Path

def records(stream, environment):
    if environment == "angel-read":
        yield from json.load(stream)
    elif environment == "fyers-read":
        # FYERS headerless symbol master, preserve decimal and token text.
        fields = "token name type lotsize tick_size isin hours updated expiry symbol exchange segment exchangeToken underlying UNDERLYING_SECURITY_ID strike side".split()
        for values in csv.reader(stream, strict=True):
            if len(values) < len(fields):
                raise ValueError("incomplete row")
            yield dict(zip(fields, values))
    else:
        yield from csv.DictReader(stream, strict=True)

def prepare(source, approved):
    if source.stat().st_size > 128 * 1024 * 1024 or approved.stat().st_size > 1024 * 1024:
        raise ValueError("input too large")
    policy = json.loads(approved.read_text(encoding="utf-8"))
    if policy["environment"] not in ("kite-read", "dhan-read", "dhan-sandbox", "angel-read", "fyers-read"):
        raise ValueError("unsupported environment")
    kite = policy["environment"] == "kite-read"
    # A reviewed token + venue + trading symbol prevents accidental reuse on expiry.
    allowed = policy["listings"]
    if not 1 <= len(allowed) <= 10000:
        raise ValueError("invalid selection size")
    rows = []
    seen = set()
    with source.open(encoding="utf-8-sig", newline="") as stream:
        for row in records(stream, policy["environment"]):
            if policy["environment"] == "angel-read":
                key = "|".join(row[k] for k in ("exch_seg", "token", "symbol"))
            elif policy["environment"] == "fyers-read":
                key = "|".join(row[k] for k in ("token", "symbol"))
            elif kite:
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
        sys.exit("Check the official master, approved listing identities and unused output path")
