#!/usr/bin/env python3
"""Copy one fetched call directory into evidence/<phase>/<label>/ for the repo: the session log, call + recording
metadata, the Whisper words and the summary. Account and app SIDs are masked; phone numbers were never logged.
Audio stays out of git (Twilio keeps the recording; its SID is in recordings.json).
Usage: export_evidence.py <fetched dir> <evidence dir>"""
import os, re, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
os.makedirs(dst, exist_ok=True)
MASK = [(re.compile(r'\bAC[0-9a-f]{32}\b'), 'AC[account]'), (re.compile(r'\bAP[0-9a-f]{32}\b'), 'AP[app]'),
        (re.compile(r'\bSK[0-9a-f]{32}\b'), 'SK[key]')]
for f in ('session.json', 'call.json', 'recordings.json', 'p1a-summary.json', 'whisper-agent.json', 'plan.json', 'browser.json', 'scenario.json'):
    p = os.path.join(src, f)
    if not os.path.exists(p): continue
    t = open(p).read()
    for rx, rep in MASK: t = rx.sub(rep, t)
    open(os.path.join(dst, f), 'w').write(t)
print('exported', sorted(os.listdir(dst)))
