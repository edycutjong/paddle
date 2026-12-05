#!/usr/bin/env python3
"""Snapshot today's (UTC) Twilio Usage Records with a non-zero price, plus the account balance, as evidence for
cost figures. Usage: usage_snapshot.py <out.json>"""
import datetime, json, os, sys
import requests
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import twilio_env
env = twilio_env.load(); B, AUTH = twilio_env.api(env)
recs = requests.get(B + '/Usage/Records/Today.json', auth=AUTH, params={'PageSize': 1000}, timeout=30).json()['usage_records']
keep = ('category', 'description', 'usage', 'usage_unit', 'count', 'count_unit', 'price', 'price_unit', 'start_date', 'end_date')
bal = requests.get(B + '/Balance.json', auth=AUTH, timeout=30).json()
out = dict(taken_at_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
           balance=dict(balance=bal.get('balance'), currency=bal.get('currency')),
           usage_records_today=[{k: r.get(k) for k in keep} for r in recs if float(r.get('price') or 0) > 0])
json.dump(out, open(sys.argv[1], 'w'), indent=1); print(json.dumps(out)[:600])
