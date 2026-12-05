#!/usr/bin/env python3
"""Fetch everything about one call into <out>/: the server's session log (admin API), the Twilio Call resource
(duration, price), its Recordings (metadata + dual-channel WAV). Prices can take minutes to post: re-run to refresh.
Usage: fetch_call.py <callSid> <out> [--base https://paddle-saleroom.fly.dev] [--no-wav]"""
import argparse, json, os, sys, time
import requests
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import twilio_env

ap = argparse.ArgumentParser(); ap.add_argument('sid'); ap.add_argument('out')
ap.add_argument('--base', default='https://paddle-saleroom.fly.dev'); ap.add_argument('--no-wav', action='store_true')
a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
env = twilio_env.load(); B, AUTH = twilio_env.api(env)
admin = open(os.path.expanduser(os.environ.get('PADDLE_ADMIN_TOKEN_FILE', '~/.config/paddle/admin.token'))).read().strip()

s = requests.get(f'{a.base}/admin/session', params={'callSid': a.sid}, headers={'authorization': f'Bearer {admin}'}, timeout=30)
s.raise_for_status(); json.dump(s.json(), open(os.path.join(a.out, 'session.json'), 'w'), indent=1)
call = requests.get(f'{B}/Calls/{a.sid}.json', auth=AUTH, timeout=30).json()
keep = ('sid', 'status', 'direction', 'duration', 'price', 'price_unit', 'start_time', 'end_time', 'answered_by')
json.dump({k: call.get(k) for k in keep}, open(os.path.join(a.out, 'call.json'), 'w'), indent=1)
recs = []
for _ in range(20):
    recs = requests.get(f'{B}/Calls/{a.sid}/Recordings.json', auth=AUTH, timeout=30).json().get('recordings', [])
    if recs and all(r['status'] == 'completed' for r in recs): break
    time.sleep(3)
keep = ('sid', 'status', 'channels', 'duration', 'price', 'price_unit', 'source', 'start_time', 'track')
json.dump([{k: r.get(k) for k in keep} for r in recs], open(os.path.join(a.out, 'recordings.json'), 'w'), indent=1)
if recs and not a.no_wav:
    r = requests.get(f"{B}/Recordings/{recs[0]['sid']}.wav", auth=AUTH, timeout=120); r.raise_for_status()
    open(os.path.join(a.out, 'rec.wav'), 'wb').write(r.content)
print(json.dumps(dict(call=call.get('status'), duration=call.get('duration'), price=call.get('price'),
                      recordings=[(r['channels'], r['duration'], r.get('price'), r['source']) for r in recs], rows=len(s.json()['rows']))))
