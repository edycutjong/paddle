#!/usr/bin/env python3
"""Build a bench caller track for a probe call: synthetic one-word "mine" clips (macOS `say`, 8 kHz mono) placed at
seeded offsets, plus a keypad schedule. Round k of the server's probe plan starts at lead + k*period after the sync
digit; each round's action is 'none', 'dtmf' or 'mine'. Writes <out>/caller.wav and <out>/plan.json."""
import argparse, json, os, random, struct, subprocess, tempfile, wave

RATE = 8000
ap = argparse.ArgumentParser()
ap.add_argument('--out', required=True); ap.add_argument('--seed', type=int, default=1)
ap.add_argument('--actions', default='none,dtmf,mine,none,dtmf,mine,dtmf,mine')
ap.add_argument('--lead', type=int, default=1500); ap.add_argument('--period', type=int, default=18000)
ap.add_argument('--min-d', type=int, default=4000); ap.add_argument('--max-d', type=int, default=11500)
ap.add_argument('--voices', default='Samantha,Daniel,Karen')
a = ap.parse_args(); os.makedirs(a.out, exist_ok=True); rnd = random.Random(a.seed)

def clip(voice):
    with tempfile.TemporaryDirectory() as td:
        aiff, wav = os.path.join(td, 'c.aiff'), os.path.join(td, 'c.wav')
        subprocess.run(['say', '-v', voice, '-o', aiff, 'Mine!'], check=True)
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', aiff, '-ac', '1', '-ar', str(RATE), '-sample_fmt', 's16', wav], check=True)
        w = wave.open(wav); return list(struct.unpack('<%dh' % w.getnframes(), w.readframes(w.getnframes())))

actions = a.actions.split(','); voices = a.voices.split(',')
clips = {v: clip(v) for v in voices}
total = a.lead + len(actions) * a.period + 6000
pcm = [0] * (RATE * total // 1000); events = []
for k, act in enumerate(actions):
    d = rnd.randint(a.min_d, a.max_d); at = a.lead + k * a.period + d
    ev = dict(round=k, action=act, d_ms=d, at_ms=at)
    if act == 'mine':
        v = rnd.choice(voices); s = clips[v]; o = RATE * at // 1000; ev['voice'] = v; ev['clip_ms'] = round(len(s) / RATE * 1000)
        for i, x in enumerate(s):
            if o + i < len(pcm): pcm[o + i] = x
    events.append(ev)
w = wave.open(os.path.join(a.out, 'caller.wav'), 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE)
w.writeframes(struct.pack('<%dh' % len(pcm), *pcm)); w.close()
digits = ','.join(f"{e['at_ms']}:1" for e in events if e['action'] == 'dtmf')
json.dump(dict(seed=a.seed, lead=a.lead, period=a.period, actions=actions, events=events, digits=digits, total_ms=total), open(os.path.join(a.out, 'plan.json'), 'w'), indent=1)
print(digits)
