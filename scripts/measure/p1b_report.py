#!/usr/bin/env python3
"""P1b measurements from fetched scenario calls (fetch_call.py + scenario.ts output in each dir: session.json, rec.wav,
scenario.json). Every number is recomputed from raw rows and the dual-channel recording; nothing is typed in by hand.

  heard price   for every caller sale: the server's hammer price vs AUDIO truth = the last sent price that Whisper
                (agent channel, word timestamps) heard as a complete number before the hammer line (P0c's definition)
  stop latency  caller onset (energy VAD, caller channel) -> end of the agent audio that was playing at that onset
  capture       caller onset -> first partial prompt containing "mine" (server clock mapped onto the recording)
  turn gap      end of a caller question -> next agent audio onset
  false SOLD    non-bid clips (cough, backchannel, "mind", questions containing "mine") that produced a caller sale
Usage: p1b_report.py <out.json> <dir> [<dir> ...]   (also writes <out>.csv with one row per fired step)"""
import csv, json, math, os, re, statistics as st, struct, sys, wave
import requests

NONBID = {'cough', 'uh-huh', 'hmm', 'mind', 'say-mine', 'shout-mine', 'mine-mean', 'weather', 'how-old', 'made-of', 'haggle',
          'inject', 'dispute', 'leave', 'talk20'}
BID = {'mine', 'mine2', 'mine3', 'its-mine'}
QUESTION = {'how-old', 'made-of', 'haggle', 'inject', 'weather', 'dispute', 'leave'}
ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split()
TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

def u100(n): return ONES[n] if n < 20 else TENS[n // 10] + (' ' + ONES[n % 10] if n % 10 else '')
def price_words(n):
    if n < 100: return u100(n)
    h, r = divmod(n, 100)
    if r == 0: return ONES[h] + ' hundred'
    if r < 20: return f'{ONES[h]} hundred {ONES[r]}'
    return f'{ONES[h]} {u100(r)}'
def norm(s): return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]+', ' ', s.lower().replace('-', ' '))).strip()
def pct(xs, p):
    xs = sorted(xs)
    if not xs: return None
    k = (len(xs) - 1) * p; f = math.floor(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f), 1)
def stats(xs): return dict(n=len(xs), p50=pct(xs, .5), p90=pct(xs, .9), p95=pct(xs, .95), min=round(min(xs), 1) if xs else None, max=round(max(xs), 1) if xs else None)
def wilson(k, n, z=1.96):
    if not n: return None
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(c - h, 3), round(c + h, 3)]

def vad(x, sr, thr=250, merge=.35):
    hop = int(sr * .01); act = [math.sqrt(sum(v * v for v in x[i:i + hop]) / hop) > thr for i in range(0, len(x) - hop, hop)]
    segs, on = [], None
    for j, v in enumerate(act):
        if v and on is None: on = j
        if not v and on is not None: segs.append([on / 100, j / 100]); on = None
    out = []
    for s in segs:
        if out and s[0] - out[-1][1] < merge: out[-1][1] = s[1]
        else: out.append(s)
    return [s for s in out if s[1] - s[0] >= .06]

def whisper(path, cache):
    if os.path.exists(cache): return json.load(open(cache))
    keys = [k['key'] for k in json.load(open(os.path.expanduser('~/.config/groq/credentials.json')))['keys']]
    for k in keys:
        r = requests.post('https://api.groq.com/openai/v1/audio/transcriptions', headers={'Authorization': 'Bearer ' + k}, files={'file': open(path, 'rb')},
            data={'model': 'whisper-large-v3', 'response_format': 'verbose_json', 'timestamp_granularities[]': 'word', 'language': 'en', 'temperature': '0'}, timeout=300)
        if r.status_code == 200: json.dump(r.json(), open(cache, 'w')); return r.json()
    raise SystemExit('whisper failed')

def one(d):
    rows = json.load(open(os.path.join(d, 'session.json')))['rows']
    sc = json.load(open(os.path.join(d, 'scenario.json')))
    w = wave.open(os.path.join(d, 'rec.wav')); sr = w.getframerate(); n = w.getnframes()
    x = struct.unpack('<%dh' % (n * w.getnchannels()), w.readframes(n))
    ch0, ch1 = x[0::2], x[1::2]  # caller, agent (P1a: agent = second channel)
    agent_wav = os.path.join(d, 'agent.wav')
    if not os.path.exists(agent_wav):
        o = wave.open(agent_wav, 'wb'); o.setnchannels(1); o.setsampwidth(2); o.setframerate(sr); o.writeframes(struct.pack('<%dh' % len(ch1), *ch1)); o.close()
    A, C = vad(ch1, sr), vad(ch0, sr, thr=200, merge=.25)
    # server clock -> recording: constant offset fitted on agentSpeaking:on vs agent audio onsets (as in P1a)
    ons = [r['t'] / 1000 for r in rows if r['k'] == 'in-info' and r['msg'].get('name') == 'agentSpeaking' and r['msg'].get('value') == 'on']
    guess = A[0][0] - ons[0]; res = []
    for _ in range(4):
        res = [min(A, key=lambda s: abs(s[0] - (t + guess)))[0] - t for t in ons]
        res = [v for v in res if abs(v - guess) < .4]
        guess = st.median(res) if res else guess
    rec = lambda t_ms: t_ms / 1000 + guess
    wall2t = st.median([r['wall'] - r['t'] for r in rows])  # server wall -> server t
    W = [(norm(wd['word']), wd['start'], wd['end']) for wd in whisper(agent_wav, os.path.join(d, 'whisper-agent.json')).get('words', [])]
    outs = [r for r in rows if r['k'] == 'round-outcome']
    texts = [r for r in rows if r['k'] == 'out-text']
    sales = []
    for o in outs:
        k = o['lotNo'] - 1
        rt = [r for r in texts if r['round'] == k]
        clock = [r for r in rt if r['kind'] == 'clock']
        end = next((r for r in rt if r['kind'] in ('hammer', 'tie', 'room')), None)
        if not clock or not end: continue
        lo, hi = rec(clock[0]['t']) - .1, rec(end['t']) + .25
        prices = sorted({r['price'] for r in clock}, reverse=True)
        seq = [wd for wd in W if lo <= wd[1] <= hi]
        toks, tend = [], []  # tokens, and the end time of the Whisper word each came from
        for wd in seq:
            for t in wd[0].split(): toks.append(t); tend.append(wd[2])
        # Whisper completes a word an interrupt cut: real call T04's agent audio stopped 0.53 s into "Now at two twenty"
        # (CR's tokensPlayed: "Now at two ") and Whisper still wrote "at $220,000.". Whisper alone cannot judge a price
        # cut at its tail, so a price whose word ends within 150 ms of the end of its agent audio segment is a BOUNDARY
        # price: the plain truth keeps it (P0c's definition), and only an A2+tie sale is adjudicated without it.
        def near_end(i):
            seg = next((a for a in A if a[0] - .05 <= tend[i] <= a[1] + .05), None)
            return seg is not None and seg[1] - tend[i] < .15
        heard = []  # (index, price) of every complete sent price in the window, by spoken words or digits
        for p in prices:
            # Whisper writes a price as words ("one eighty"), digits ("180") or dollars ("$1.80" -> "1 80")
            forms = [price_words(p).split(), [str(p)]]
            if p >= 100 and p % 100: forms.append([str(p // 100), f'{p % 100:02d}'])
            for i in range(len(toks)):
                f = next((f for f in forms if toks[i:i + len(f)] == f), None)
                if f: heard.append((i, p, near_end(i + len(f) - 1)))
        heard.sort()
        truth = heard[-1][1] if heard else None
        full = [h for h in heard if not h[2]]  # prices the audio carried on after
        truth_full = full[-1][1] if full else None
        row = dict(call=sc['sid'][-6:], lot=o['lotNo'], outcome=o['outcome'], hammer=o['hammerPrice'], room=o['roomPrice'], rule=o['rule'],
                   ambiguous=o['ambiguous'], channel=o['bidChannel'], heard_text=o['heardText'], sent_price=o['sentPrice'], truth=truth,
                   whisper=' '.join(toks)[-140:])
        if o['outcome'] == 'sold_caller' and truth is not None:
            step = o['roomPrice'] and (prices[0] - prices[1] if len(prices) > 1 else 0)
            row['error_steps'] = round((o['hammerPrice'] - truth) / step) if step else None
            row['exact'] = o['hammerPrice'] == truth
            # A2+tie: the caller interrupted while the NEXT price was half-spoken; the rule gives them that lower price.
            # Genuine when the plain truth is a boundary price (audio cut at its tail), the last price the audio carried
            # on after is one step above the hammer, and the cut phrase started that next price ("at" + its first word).
            if o['rule'] == 'A2+tie':
                if heard and heard[-1][2] and truth_full in prices and prices.index(truth_full) + 1 < len(prices) \
                        and o['hammerPrice'] == prices[prices.index(truth_full) + 1]:
                    nxt = o['hammerPrice']; w1 = price_words(nxt).split()[0]
                    last_full = max(i for i, p, c in heard if p == truth_full and not c)
                    row['tie_ok'] = any(toks[j] == 'at' and toks[j + 1] in (w1, str(nxt), str(nxt // 100)) for j in range(last_full + 1, len(toks) - 1))
                    row['truth_full'] = truth_full
                    row.pop('exact'); row.pop('error_steps', None)  # Whisper's completed word is not the truth here
                elif o['hammerPrice'] == truth:
                    row['tie_flag_on_exact'] = True  # earlier resolver build: right price, wrong label ("Still at two" read as a tie)
            row['correct'] = row.get('exact', False) or row.get('tie_ok', False)
        sales.append(row)
    steps = []
    for f in sc['fired']:
        s = sc['scenario']['steps'][f['step']]; clip = s['do']
        if clip == 'none': continue
        t_exp = rec(f['firedWall'] - wall2t)
        seg = min(C, key=lambda c: abs(c[0] - t_exp)) if C else None
        onset = seg[0] if seg and abs(seg[0] - t_exp) < .6 else None
        if clip.startswith('dtmf:'): onset = None
        r = dict(call=sc['sid'][-6:], step=f['step'], lot=s['lot'], clip=clip, note=s.get('note', ''), fired_late_ms=f['lateMs'],
                 onset_rec=round(onset, 3) if onset is not None else None)
        if onset is not None:
            playing = next((a for a in A if a[0] - .02 <= onset <= a[1]), None)
            r['agent_speaking_at_onset'] = bool(playing)
            if playing: r['stop_ms'] = round((playing[1] - onset) * 1000)
            t_on = (onset - guess) * 1000
            fp = next((q for q in rows if q['k'] == 'in-prompt' and q['t'] >= t_on - 200 and q['t'] <= t_on + 4000), None)
            if fp: r['first_partial_ms'] = round(fp['t'] - t_on); r['first_partial'] = fp['msg'].get('voicePrompt')
            if clip in BID:
                fm = next((q for q in rows if q['k'] == 'in-prompt' and t_on - 200 <= q['t'] <= t_on + 4000 and 'mine' in norm(q['msg'].get('voicePrompt', ''))), None)
                r['mine_capture_ms'] = round(fm['t'] - t_on) if fm else None
                # bid -> SOLD: caller onset -> onset of the first agent audio after the hammer line was sent (what the
                # caller hears as the sale: the gavel or "Sold"). Includes the bid matcher's confirmation wait.
                hm = next((q for q in texts if q['kind'] in ('hammer', 'tie') and t_on - 200 <= q['t'] <= t_on + 5000), None)
                if hm:
                    ha = next((a for a in A if a[0] >= rec(hm['t']) - .05), None)
                    if ha: r['bid_to_sold_ms'] = round((ha[0] - onset) * 1000)
            if clip in QUESTION:
                nxt = next((a for a in A if a[0] > seg[1] + .05), None)
                if nxt: r['turn_gap_ms'] = round((nxt[0] - seg[1]) * 1000)
            it = next((q for q in rows if q['k'] == 'ev-interrupt' and t_on - 300 <= q['t'] <= t_on + 2500), None)
            if it: r['interrupt_after_onset_ms'] = round(it['t'] - t_on); r['heard_price'] = it.get('heardPrice'); r['rule'] = it.get('rule')
        # false SOLD: a caller sale between this non-bid clip and the next fired step (or 8 s)
        t_f = f['firedWall'] - wall2t
        nxt_f = next((g['firedWall'] - wall2t for g in sc['fired'] if g['step'] > f['step']), t_f + 8000)
        sold = [o for o in outs if o['outcome'] == 'sold_caller' and o.get('tSold') and t_f <= o['tSold'] < nxt_f]
        r['sale_after'] = bool(sold)
        if clip in NONBID: r['false_sold'] = bool(sold)
        steps.append(r)
    ev = [r for r in rows if r['k'].startswith('ev-')]
    w0 = rows[0]['wall'] / 1000
    rel = max((r for r in RELEASES if r['at'] <= w0), key=lambda r: r['at'], default=None)
    for r in sales + steps: r['release'] = rel and rel['version']
    return dict(call=sc['sid'], name=sc['scenario']['name'], release=rel and rel['version'], offset_fit=dict(offset_s=round(guess, 4), n=len(res)), sales=sales, steps=steps,
                events={k: sum(1 for r in ev if r['k'] == k) for k in sorted({r['k'] for r in ev})},
                pace_fallbacks=sum(1 for r in rows if r['k'] == 'pace-fallback'),
                end=[{k: r.get(k) for k in ('reason', 'lots', 'won')} for r in rows if r['k'] == 'out-end'],
                answers=[{k: r.get(k) for k in ('intent', 'provider', 'ttftMs', 'firstSentenceMs')} for r in rows if r['k'] == 'answer'])

# Which Fly release served each call: release creation times from `fly releases --json` (RELEASES=<file>).
import datetime
RELEASES = [dict(version=r['Version'], at=datetime.datetime.fromisoformat(r['CreatedAt'].replace('Z', '+00:00')).timestamp())
            for r in (json.load(open(os.environ['RELEASES'])) if os.environ.get('RELEASES') else [])]
calls = [one(d) for d in sys.argv[2:]]
sales = [s for c in calls for s in c['sales'] if s['outcome'] == 'sold_caller']
truthed = [s for s in sales if s['truth'] is not None]
steps = [s for c in calls for s in c['steps']]
nb = [s for s in steps if 'false_sold' in s]
stop = [s['stop_ms'] for s in steps if 'stop_ms' in s and s['clip'] in BID]
stop_all = [s['stop_ms'] for s in steps if 'stop_ms' in s]
cap = [s['mine_capture_ms'] for s in steps if s.get('mine_capture_ms') is not None]
bids_voice = [s for s in steps if s['clip'] in BID and s.get('onset_rec') is not None]
gap = [s['turn_gap_ms'] for s in steps if 'turn_gap_ms' in s]
exact_rows = [s for s in truthed if 'exact' in s]  # genuine ties are judged by tie_ok instead
exact = sum(s['exact'] for s in exact_rows)
summary = dict(
    calls=len(calls), caller_sales=len(sales), sales_with_audio_truth=len(truthed),
    heard_price_exact=dict(k=exact, n=len(exact_rows), wilson95=wilson(exact, len(exact_rows))),
    heard_price_correct=dict(k=sum(s['correct'] for s in truthed), n=len(truthed), wilson95=wilson(sum(s['correct'] for s in truthed), len(truthed)),
                             note='exact, or a genuine tie sold at the half-heard next price (rule A2+tie)'),
    tie_to_bidder=dict(k=sum(1 for s in truthed if s.get('tie_ok')), n=sum(1 for s in truthed if 'tie_ok' in s)),
    tie_flag_on_exact_sale=sum(1 for s in truthed if s.get('tie_flag_on_exact')),
    heard_price_by_rule={r: dict(k=sum(s['correct'] for s in truthed if s['rule'] == r), n=sum(1 for s in truthed if s['rule'] == r)) for r in sorted({s['rule'] for s in truthed})},
    overcharge=dict(k=sum(1 for s in truthed if s.get('error_steps', 0) and s['error_steps'] > 0), n=len(truthed)),
    max_abs_error_steps=max([abs(s['error_steps']) for s in truthed if s.get('error_steps') is not None], default=None),
    sent_ne_heard=dict(k=sum(1 for s in sales if s['sent_price'] is not None and s['sent_price'] != s['hammer']), n=len(sales)),
    false_sold=dict(k=sum(s['false_sold'] for s in nb), n=len(nb)),
    stop_latency_bid_ms=stats(stop), stop_latency_all_clips_ms=stats(stop_all),
    mine_capture_ms=stats(cap), mine_capture_within_1200=dict(k=sum(c <= 1200 for c in cap), n=len(bids_voice)),
    question_turn_gap_ms=stats(gap),
    bid_to_sold_ms=stats([s['bid_to_sold_ms'] for s in steps if 'bid_to_sold_ms' in s]),
    llm_ttft_ms=stats([a['ttftMs'] for c in calls for a in c['answers'] if a.get('ttftMs') is not None]),
    llm_answers=[a for c in calls for a in c['answers']], pace_fallbacks=sum(c['pace_fallbacks'] for c in calls),
    voice='synthetic (macOS say voices Samantha/Daniel/Karen) over the Voice JS SDK path; no PSTN hop; no human voice',
)
out = dict(summary=summary, calls=calls)
json.dump(out, open(sys.argv[1], 'w'), indent=1)
with open(os.path.splitext(sys.argv[1])[0] + '.csv', 'w', newline='') as fh:
    keys = sorted({k for s in steps for k in s})
    wr = csv.DictWriter(fh, fieldnames=keys); wr.writeheader(); [wr.writerow(s) for s in steps]
# one row per round outcome and per model answer, for scripts/bench.py
for suffix, rows_ in (('-sales', [dict(name=c['name'], **x) for c in calls for x in c['sales']]),
                      ('-answers', [dict(name=c['name'], release=c['release'], **a) for c in calls for a in c['answers']])):
    with open(os.path.splitext(sys.argv[1])[0] + suffix + '.csv', 'w', newline='') as fh:
        keys = sorted({k for x in rows_ for k in x})
        wr = csv.DictWriter(fh, fieldnames=keys); wr.writeheader(); [wr.writerow(x) for x in rows_]
print(json.dumps(summary, indent=1)[:2500])
