#!/usr/bin/env python3
"""Check that Twilio still holds every recording listed in evidence/p1b/calls/*/recordings.json (HTTP status per SID).
Writes evidence/p1b/recordings-check.json. Needs the Twilio credentials in ~/.config (scripts/twilio_env.py)."""
import datetime, glob, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import requests, twilio_env
base, auth = twilio_env.api(twilio_env.load())
out = []
for f in sorted(glob.glob('evidence/p1b/calls/*/recordings.json')):
    d = json.load(open(f)); recs = d if isinstance(d, list) else d.get('recordings', [])
    for r in recs:
        if r.get('sid'): out.append(dict(call=f.split('/')[-2], sid=r['sid'], status=requests.get(f"{base}/Recordings/{r['sid']}.json", auth=auth).status_code))
json.dump(dict(checked=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'), n=len(out),
               ok=sum(o['status'] == 200 for o in out), rows=out), open('evidence/p1b/recordings-check.json', 'w'), indent=1)
print(f"{sum(o['status'] == 200 for o in out)}/{len(out)} recordings retrievable")
