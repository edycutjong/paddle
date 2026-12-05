#!/usr/bin/env python3
"""Offline check, no network and no keys: replays the committed ConversationRelay session logs from real calls
(test/fixtures/sessions/*.json) through the session state machine with fake timers and asserts every hammer price,
outcome and resolver rule matches what the live server decided on the call. Wraps `npm run replay`.
Usage: python3 scripts/verify_offline.py"""
import glob, os, re, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
fixtures = sorted(glob.glob(os.path.join(ROOT, 'test', 'fixtures', 'sessions', '*.json')))
r = subprocess.run(['npm', 'run', '--silent', 'replay'], cwd=ROOT, capture_output=True, text=True)
out = r.stdout + r.stderr
ok = re.findall(r'^ok \d+ - replay of a real call: (.+)$', out, re.M)
bad = re.findall(r'^not ok \d+ - replay of a real call: (.+)$', out, re.M)
print(f'{len(fixtures)} real-call fixtures; replayed ok {len(ok)}, failed {len(bad)}')
for n in bad: print('  FAIL', n)
if r.returncode or bad or len(ok) != len(fixtures):
    print(out[-3000:]); sys.exit(1)
