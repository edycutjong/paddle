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
ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split()
TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
def u100(n): return ONES[n] if n < 20 else TENS[n // 10] + (' ' + ONES[n % 10] if n % 10 else '')
def pw(n):
    if n < 100: return u100(n)
    h, r = divmod(n, 100)
    return ONES[h] + ' hundred' if r == 0 else (f'{ONES[h]} hundred {ONES[r]}' if r < 20 else f'{ONES[h]} {u100(r)}')
WORDS = {pw(n): n for n in range(1000)}
for rd in plan['rounds']:
    if 'est' in rd: continue  # newer logs carry it; older ones: parse the spoken "Game value, X to Y." line
    line = next((x['text'] for x in texts if x.get('kind') == 'estimate' and x['round'] == rd['lotNo'] - 1), None)
    if line is None:  # lot never reached (caller left): take the estimate from the demo seed the call used
        seed = {l['id']: l for l in json.load(open('data/demo-seed.json'))['lots']}
        rd['est'] = [seed[rd['id']]['estLow'], seed[rd['id']]['estHigh']]
        continue
    lo, hi = line.replace('Game value, ', '').rstrip('. ').split(' to ')
    rd['est'] = [WORDS[lo.strip()], WORDS[hi.strip()]]
colour = [r['text'].strip() for r in texts if r.get('kind') == 'colour']
answers = []
for r in rows:
    if r['k'] == 'answer':
        said = [x['text'].strip() for x in texts if x.get('kind') == 'answer' and r['t'] - 6000 <= x['t'] <= r['t'] + 1]
        heard = [x for x in rows if x['k'] == 'in-prompt' and x['msg'].get('last') and x['t'] <= r['t']]
        # `for` = the caller's final prompt the answer was for, so a replay can skip answers to prompts the code no
        # longer sends to the model (e.g. a dismissal now treated as filler) instead of pairing answers by position.
        answers.append({'intent': r['intent'], 'sentences': said[-1:] if said else [],
                        **({'for': heard[-1]['msg'].get('voicePrompt', '').strip()} if heard else {})})
outcomes = [{k: r.get(k) for k in ('lotNo', 'outcome', 'hammerPrice', 'rule', 'ambiguous', 'bidChannel')} for r in rows if r['k'] == 'round-outcome']
cap = next((r for r in rows if r['k'] == 'cap'), None)
cap_ms = plan.get('capMs') or (round((cap['t'] - setup['t']) / 1000) * 1000 if cap else None)  # bench cap param
json.dump({'name': sys.argv[3], 'paddle': caller.get('paddle', 100), **({'capMs': cap_ms} if cap_ms else {}), 'rounds': plan['rounds'], 'colour': colour, 'answers': answers,
           'inbound': inbound, 'expected': outcomes}, open(sys.argv[2], 'w'), indent=0)
print(sys.argv[3], len(inbound), 'messages', len(outcomes), 'outcomes')
