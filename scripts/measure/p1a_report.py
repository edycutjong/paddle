#!/usr/bin/env python3
"""P1a measurements from ONE fetched call directory (fetch_call.py output: session.json, rec.wav, call.json,
recordings.json). Every number is recomputed from raw rows; nothing is typed in by hand.
  item 3  raw shapes of info messages (agentSpeaking / clientSpeaking / tokensPlayed / configUpdated)
  item 4  does a keypad press during the clock raise an `interrupt`? (delay, heard text)
  item 5  clock phrase durations, and the offset of the price's last word inside the phrase (agent channel + Whisper)
  item 13 send -> first audio (server send -> CR agentSpeaking:on), the inter-phrase gap, and the share of clock time
          that is gap (a bid starting there has no agent speech to interrupt)
Usage: p1a_report.py <dir>   -> <dir>/p1a-summary.json"""
import json, math, os, re, statistics as st, struct, sys, wave
import requests

d = sys.argv[1]
rows = json.load(open(os.path.join(d, 'session.json')))['rows']

def info(r, name=None):
    m = r.get('msg') or {}
    return r['k'] == 'in-info' and (name is None or m.get('name') == name)
def pct(xs, p):
    xs = sorted(xs); 
    if not xs: return None
    k = (len(xs) - 1) * p; f = math.floor(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f), 1)
def stats(xs):
    return dict(n=len(xs), p50=pct(xs, .5), p90=pct(xs, .9), min=round(min(xs), 1) if xs else None, max=round(max(xs), 1) if xs else None)
def norm(s): return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]+', ' ', s.lower())).strip()

# ---- item 3: shapes -------------------------------------------------------------------------------------------
shapes = {}
for r in rows:
    if r['k'].startswith('in-'):
        m = r.get('msg') or {}
        key = m.get('type') + (':' + m['name'] if m.get('type') == 'info' else '')
        if key not in shapes:
            v = m.get('value')
            shapes[key] = dict(keys=sorted(m.keys()), example=(v if not isinstance(v, dict) else {'keys': sorted(v.keys())}) if m.get('type') == 'info' else {k: m[k] for k in m if k not in ('callSid', 'sessionId', 'accountSid', 'customParameters', 'from', 'to')})
order_at_interrupt = []
for i, r in enumerate(rows):
    if r['k'] == 'in-interrupt':
        near = [x for x in rows if x['k'].startswith('in-') and abs(x['t'] - r['t']) <= 5]
        order_at_interrupt.append([x['k'] + (':' + x['msg'].get('name', '') + '=' + str(x['msg'].get('value', ''))[:12] if x['k'] == 'in-info' else '') for x in near])

# ---- clock phrases (server view) -------------------------------------------------------------------------------
sends = [r for r in rows if r['k'] == 'out-text']
ph = []
for i, s in enumerate(sends):
    nxt = sends[i + 1]['t'] if i + 1 < len(sends) else 1e18
    on = next((r['t'] for r in rows if info(r, 'agentSpeaking') and r['msg']['value'] == 'on' and s['t'] <= r['t'] < nxt), None)
    pl = next((r for r in rows if info(r, 'tokensPlayed') and s['t'] <= r['t'] < nxt + 5 and norm(s['text']).endswith(norm(r['msg']['value'])) and norm(r['msg']['value'])), None)
    intr = next((r for r in rows if r['k'] == 'in-interrupt' and s['t'] <= r['t'] < nxt), None)
    ph.append(dict(kind=s.get('kind'), round=s.get('round'), price=s.get('price'), text=s['text'], t_send=s['t'], t_on=on,
                   t_played=pl['t'] if pl else None, interrupted=bool(intr)))
clock = [p for p in ph if p['kind'] == 'clock']
lat = [p['t_on'] - p['t_send'] for p in clock if p['t_on']]
done = [p for p in clock if p['t_on'] and p['t_played'] and not p['interrupted']]
play_dur = [p['t_played'] - p['t_on'] for p in done]
cycle = [p['t_played'] - p['t_send'] for p in done]
gaps, spans = [], []
for a, b in zip(clock, clock[1:]):
    if a['round'] == b['round'] and a['t_played'] and b['t_on'] and not a['interrupted']:
        gaps.append(b['t_on'] - a['t_played']); spans.append(b['t_on'] - a['t_on'])

# ---- item 4: keypad -> interrupt ------------------------------------------------------------------------------
dtmf = []
for r in rows:
    if r['k'] == 'freeze' and r.get('src') == 'dtmf':
        i = next(x for x in rows if x['k'] == 'in-interrupt' and x['t'] >= r['t'] - 1) if any(x['k'] == 'in-interrupt' and x['t'] >= r['t'] - 1 for x in rows) else None
        dtmf.append(dict(round=r['round'], interrupt_after_ms=round(i['t'] - r['t'], 1) if i and i['t'] - r['t'] < 1000 else None,
                         utterance=i['msg'].get('utteranceUntilInterrupt') if i and i['t'] - r['t'] < 1000 else None))

# ---- items 5 + 13 on the recording ----------------------------------------------------------------------------
rec = {}
wp = os.path.join(d, 'rec.wav')
if os.path.exists(wp):
    w = wave.open(wp); sr = w.getframerate(); n = w.getnframes(); x = struct.unpack('<%dh' % (n * 2), w.readframes(n)); ag = x[1::2]
    a1 = os.path.join(d, 'agent.wav'); o = wave.open(a1, 'wb'); o.setnchannels(1); o.setsampwidth(2); o.setframerate(sr); o.writeframes(struct.pack('<%dh' % len(ag), *ag)); o.close()
    hop = int(sr * .01); act = [math.sqrt(sum(v * v for v in ag[i:i + hop]) / hop) > 250 for i in range(0, len(ag) - hop, hop)]
    segs, on_ = [], None
    for j, v in enumerate(act):
        if v and on_ is None: on_ = j
        if not v and on_ is not None: segs.append([on_ / 100, j / 100]); on_ = None
    merged = []
    for s in segs:
        if merged and s[0] - merged[-1][1] < .35: merged[-1][1] = s[1]   # merge pauses inside a phrase (comma), keep phrase gaps
        else: merged.append(s)
    # offset (recording seconds - server seconds) fitted on every agentSpeaking:on vs nearest audio onset
    ons = [r['t'] / 1000 for r in rows if info(r, 'agentSpeaking') and r['msg']['value'] == 'on']
    guess = merged[0][0] - ons[0]
    for _ in range(3):
        res = []
        for t in ons:
            c = min(merged, key=lambda s: abs(s[0] - (t + guess)))
            if abs(c[0] - (t + guess)) < .4: res.append(c[0] - t)
        guess = st.median(res)
    resid = [abs(r_ - guess) * 1000 for r_ in res]
    fit_pairs = []
    for t in ons:
        c = min(merged, key=lambda s_: abs(s_[0] - (t + guess)))
        fit_pairs.append(dict(agent_speaking_on_server_s=round(t, 4), audio_onset_rec_s=c[0], residual_ms=round((c[0] - t - guess) * 1000, 1)))
    # Whisper word timestamps on the agent channel (independent of ConversationRelay's own text)
    cache = os.path.join(d, 'whisper-agent.json')
    if not os.path.exists(cache):
        keys = [k['key'] for k in json.load(open(os.path.expanduser('~/.config/groq/credentials.json')))['keys']]
        for k in keys:
            r = requests.post('https://api.groq.com/openai/v1/audio/transcriptions', headers={'Authorization': 'Bearer ' + k}, files={'file': open(a1, 'rb')},
                data={'model': 'whisper-large-v3', 'response_format': 'verbose_json', 'timestamp_granularities[]': 'word', 'language': 'en', 'temperature': '0'}, timeout=180)
            if r.status_code == 200: json.dump(r.json(), open(cache, 'w')); break
    words = [(norm(wd['word']), wd['start'], wd['end']) for wd in json.load(open(cache)).get('words', [])] if os.path.exists(cache) else []
    per = []
    all_on = sorted(ons)
    for p in done:
        t0 = p['t_on'] / 1000 + guess
        seg = min(merged, key=lambda s: abs(s[0] - t0))
        if abs(seg[0] - t0) > .4: continue
        # the phrase's audio = every VAD segment from its onset until the next agentSpeaking:on (mapped to the recording)
        nxt = next((t + guess for t in all_on if t + guess > seg[0] + .3), seg[1] + 5)
        seg = [seg[0], max(s_[1] for s_ in merged if seg[0] <= s_[0] < nxt - .05)]
        ws = [wd for wd in words if seg[0] - .15 <= wd[1] <= seg[1] + .1]
        who = next((i for i, wd in enumerate(ws) if wd[0] == 'who'), None)
        price_end = ws[who - 1][2] - seg[0] if who else None
        per.append(dict(round=p['round'], price=p['price'], audio_ms=round((seg[1] - seg[0]) * 1000), price_word_end_ms=round(price_end * 1000) if price_end else None,
                        whisper=' '.join(wd[0] for wd in ws)))
    pe = [q['price_word_end_ms'] for q in per if q['price_word_end_ms']]
    rec = dict(agent_channel_index=1, vad=dict(threshold_rms=250, hop_s=.01, merge_gap_s=.35, segments=merged),
               offset_fit=dict(offset_s=round(guess, 4), pairs=fit_pairs), offset_fit_residual_ms=stats(resid), phrases=per, audio_ms=stats([q['audio_ms'] for q in per]),
               price_word_end_from_audio_onset_ms=stats(pe), price_word_end_from_send_ms=stats([e + l for e, l in zip(pe, [st.median(lat)] * len(pe))]) if pe else None,
               phrases_over_1500ms=sum(q['audio_ms'] > 1500 for q in per))

out = dict(call=json.load(open(os.path.join(d, 'call.json'))), recordings=json.load(open(os.path.join(d, 'recordings.json'))),
           item3_shapes=shapes, item3_messages_within_5ms_of_interrupt=order_at_interrupt,
           item13_send_to_agent_speaking_on_ms=stats(lat), clock_play_ms_agentSpeaking_on_to_tokensPlayed=stats(play_dur),
           clock_cycle_send_to_tokensPlayed_ms=stats(cycle), item13_gap_ms=stats(gaps),
           item13_gap_share_of_clock_time=round(sum(gaps) / sum(spans), 3) if spans else None,
           item4_dtmf=dtmf, item5_recording=rec, n_clock_phrases=len(clock))
json.dump(out, open(os.path.join(d, 'p1a-summary.json'), 'w'), indent=1)
print(json.dumps({k: v for k, v in out.items() if k not in ('item3_shapes', 'item3_messages_within_5ms_of_interrupt')}, indent=None)[:3000])
