#!/usr/bin/env python3
"""Turn one real call's session log into a scrubbed replay fixture for test/replay.test.ts: the plan, every inbound
ConversationRelay message after `setup` with its ms offset, the model's recorded lines, and the outcomes production
wrote. No call SIDs, numbers or identities are kept. Usage: export_fixture.py <session.json> <out.json> <name>"""
import json, sys
rows = json.load(open(sys.argv[1]))['rows']
setup = next(r for r in rows if r['k'] == 'in-setup')
plan = next(r for r in rows if r['k'] == 'plan')
caller = next((r for r in rows if r['k'] == 'caller'), {})
inbound = []
for r in rows:
    if r['t'] < setup['t'] or not r['k'].startswith('in-') or r['k'] == 'in-setup': continue
    m = r['msg']
    if m.get('type') == 'info' and m.get('name') == 'configUpdated': m = {'type': 'info', 'name': 'configUpdated', 'value': {}}
    inbound.append({'dt': round(r['t'] - setup['t'], 1), 'msg': {k: v for k, v in m.items() if k not in ('callSid', 'sessionId', 'accountSid', 'from', 'to')}})
texts = [r for r in rows if r['k'] == 'out-text']
colour = [r['text'].strip() for r in texts if r.get('kind') == 'colour']
answers = []
for r in rows:
    if r['k'] == 'answer':
        said = [x['text'].strip() for x in texts if x.get('kind') == 'answer' and r['t'] - 6000 <= x['t'] <= r['t'] + 1]
        answers.append({'intent': r['intent'], 'sentences': said[-1:] if said else []})
outcomes = [{k: r.get(k) for k in ('lotNo', 'outcome', 'hammerPrice', 'rule', 'ambiguous', 'bidChannel')} for r in rows if r['k'] == 'round-outcome']
json.dump({'name': sys.argv[3], 'paddle': caller.get('paddle', 100), 'rounds': plan['rounds'], 'colour': colour, 'answers': answers,
           'inbound': inbound, 'expected': outcomes}, open(sys.argv[2], 'w'), indent=0)
print(sys.argv[3], len(inbound), 'messages', len(outcomes), 'outcomes')
