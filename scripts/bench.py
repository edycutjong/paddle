#!/usr/bin/env python3
"""Recompute paddle's measured numbers from the committed evidence CSVs and check every README number against them.

Inputs (written by scripts/measure/p1b_report.py from real calls: session logs + dual-channel recordings + Whisper):
  evidence/p1b/report.csv          one row per caller clip fired on a real call (stop latency, capture, turn gap, false SOLD)
  evidence/p1b/report-sales.csv    one row per round outcome (hammer price vs audio truth)
  evidence/p1b/report-answers.csv  one row per language-model answer (TTFT)
Outputs: a table on stdout and evidence/summary.json.

README check: a number in README.md written as <!--bench:KEY-->VALUE must equal this script's value for KEY, or the
script exits 1. KEYs are the flat keys of summary.json (e.g. stop_bid_p50_ms, heard_exact_k).

Usage: python3 scripts/bench.py [--min-release N]   (N: only calls served by Fly release >= N, e.g. the final build)
No network, no keys, no randomness: the same CSVs always give the same numbers."""
import argparse, csv, json, math, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EV = os.path.join(ROOT, 'evidence', 'p1b')
BID = {'mine', 'mine2', 'mine3', 'its-mine'}

ap = argparse.ArgumentParser()
ap.add_argument('--min-release', type=int, default=0)
ap.add_argument('--out', default=os.path.join(ROOT, 'evidence', 'summary.json'))
a = ap.parse_args()


def rows(name):
    with open(os.path.join(EV, name), newline='') as fh:
        return [r for r in csv.DictReader(fh) if int(r.get('release') or 0) >= a.min_release]


def num(v):
    return None if v in (None, '') else float(v)


def pct(xs, q):  # linear interpolation between closest ranks, the same definition as p1b_report.py
    xs = sorted(xs)
    if not xs: return None
    k = (len(xs) - 1) * q; f = math.floor(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f), 1)


def wilson(k, n, z=1.96):
    if not n: return [None, None]
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(c - h, 3), round(c + h, 3)]


steps, sales, answers = rows('report.csv'), rows('report-sales.csv'), rows('report-answers.csv')
truthed = [s for s in sales if s['outcome'] == 'sold_caller' and s['truth'] not in ('', None)]
exact_rows = [s for s in truthed if s.get('exact') in ('True', 'False')]  # a genuine tie is judged by tie_ok instead
exact = sum(s['exact'] == 'True' for s in exact_rows)
correct = sum(s.get('correct') == 'True' for s in truthed)
nonbid = [s for s in steps if s.get('false_sold') in ('True', 'False')]
S = {}


def dist(key, xs):
    S[key + '_n'] = len(xs); S[key + '_p50_ms'] = pct(xs, .5); S[key + '_p95_ms'] = pct(xs, .95)


S['calls'] = len({s['call'] for s in steps} | {s['call'] for s in sales})
S['heard_exact_k'], S['heard_exact_n'] = exact, len(exact_rows)
S['heard_exact_wilson95_lo'], S['heard_exact_wilson95_hi'] = wilson(exact, len(exact_rows))
S['tie_to_bidder_k'] = sum(s.get('tie_ok') == 'True' for s in truthed)
S['tie_to_bidder_n'] = sum(s.get('tie_ok') in ('True', 'False') for s in truthed)
S['heard_correct_k'], S['heard_correct_n'] = correct, len(truthed)
S['heard_correct_wilson95_lo'], S['heard_correct_wilson95_hi'] = wilson(correct, len(truthed))
S['overcharge_k'] = sum(1 for s in truthed if (num(s.get('error_steps')) or 0) > 0)
S['false_sold_k'], S['false_sold_n'] = sum(s['false_sold'] == 'True' for s in nonbid), len(nonbid)
S['false_sold_wilson95_hi'] = wilson(S['false_sold_k'], len(nonbid))[1]
dist('stop_bid', [num(s['stop_ms']) for s in steps if s['clip'] in BID and num(s.get('stop_ms')) is not None])
dist('bid_to_sold', [num(s['bid_to_sold_ms']) for s in steps if num(s.get('bid_to_sold_ms')) is not None])
dist('turn_gap', [num(s['turn_gap_ms']) for s in steps if num(s.get('turn_gap_ms')) is not None])
dist('llm_ttft', [num(x['ttftMs']) for x in answers if num(x.get('ttftMs')) is not None])
S['scope'] = (f'Fly release >= {a.min_release}' if a.min_release else 'all P1b calls') + \
    '; synthetic voices (macOS say) over the Voice JS SDK path, no PSTN hop, no human voice'

w = max(len(k) for k in S)
for k, v in S.items(): print(f'{k:<{w}}  {v}')
os.makedirs(os.path.dirname(a.out), exist_ok=True)
json.dump(S, open(a.out, 'w'), indent=1)

# README numbers must equal their recomputation
readme = os.path.join(ROOT, 'README.md')
bad, seen = [], 0
if os.path.exists(readme) and not a.min_release:
    for key, val in re.findall(r'<!--bench:([a-z0-9_]+)-->\s*([0-9.]+)', open(readme).read()):
        seen += 1
        if key not in S or S[key] is None or float(val) != float(S[key]): bad.append(f'{key}: README {val} vs evidence {S.get(key)}')
print(f'README numbers checked: {seen}, mismatched: {len(bad)}')
for b in bad: print('  MISMATCH', b)
sys.exit(1 if bad else 0)
