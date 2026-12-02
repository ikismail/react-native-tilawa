#!/usr/bin/env bash
# Runs the example app's benchmark on a connected Android phone and collects the results.
#
#   scripts/bench-android.sh                 # the suite: throughput, then latency, on every test clip (~3 minutes)
#   scripts/bench-android.sh battery 10      # battery: loops 114_1-6_clean.wav in real time for 10 minutes
#   PROVIDER=cpu THREADS=4 scripts/bench-android.sh   # model setup: PROVIDER cpu | platform (defaultProviders()), THREADS 1 | 2 | 4
#
# Needs: the example installed as a debug build, Metro running for it (`npx expo start`), the phone's port 8081
# reaching Metro (`adb reverse tcp:8081 tcp:<metro port>`), and python3. Test clips are built and copied with
# scripts/make-test-clips.sh if the phone has none. With several devices attached, set ANDROID_SERIAL.
# Results: bench-results/<phone>-<time>.jsonl, plus a table on stdout.
set -euo pipefail
# Note: no `grep -q` after a pipe here. It exits at the first match, adb gets SIGPIPE, and pipefail reports failure.
HERE="$(cd "$(dirname "$0")/.." && pwd)"
APP=expo.modules.tilawa.example
MODE="${1:-suite}"
MINUTES="${2:-10}"
export ANDROID_SERIAL="${ANDROID_SERIAL:-$(adb devices | awk 'NR>1 && $2=="device" {print $1; exit}')}"
[ -n "$ANDROID_SERIAL" ] || { echo "No Android device attached" >&2; exit 1; }
sh_() { adb shell "$@"; }
runas() { adb shell run-as "$APP" "$@"; }

runas ls files >/dev/null 2>&1 || { echo "$APP (debug build) is not installed on $ANDROID_SERIAL" >&2; exit 1; }
if [ -z "$(runas ls files/wav 2>/dev/null | grep -i '\.wav$' || true)" ]; then
  echo "No clips on the phone: building and copying them"
  "$HERE/scripts/make-test-clips.sh" android
fi

SETUP="\"provider\":\"${PROVIDER:-platform}\",\"threads\":${THREADS:-1}"
case "$MODE" in
  suite) SPEC="{\"suite\":true,$SETUP}"; TIMEOUT=900 ;;
  battery) SPEC="{\"runs\":[{\"mode\":\"battery\",\"clip\":\"114_1-6_clean.wav\",\"minutes\":$MINUTES}],$SETUP}"; TIMEOUT=$(( MINUTES * 60 + 300 )) ;;
  *) echo "Usage: $0 [suite | battery MINUTES]" >&2; exit 2 ;;
esac
if [ "$MODE" = battery ] && sh_ dumpsys battery | grep -E "(AC|USB|Wireless) powered: true" >/dev/null; then
  echo "Warning: the phone is powered, so the battery drop will be meaningless. Use wireless debugging (adb tcpip) and unplug it." >&2
fi

BEFORE=$({ runas cat files/bench-results.jsonl 2>/dev/null || true; } | wc -l | tr -d ' ')
echo "$SPEC" > "${TMPDIR:-/tmp}/tilawa-autorun.json"
adb push "${TMPDIR:-/tmp}/tilawa-autorun.json" /data/local/tmp/tilawa-autorun.json >/dev/null
runas cp /data/local/tmp/tilawa-autorun.json files/autorun.json
sh_ rm /data/local/tmp/tilawa-autorun.json

launch() {
  adb logcat -b all -c
  sh_ am force-stop "$APP"
  sleep 2  # a cold start straight after force-stop can fail to reach Metro ("Unable to load script")
  sh_ am start -n "$APP/.MainActivity" >/dev/null
}
launch
echo "Running $MODE on $(sh_ getprop ro.product.model | tr -d '\r') (timeout ${TIMEOUT}s)…"
START=$(date +%s)
RETRIED=0
until adb logcat -d -s ReactNativeJS:V | grep "\[bench\] autorun done" >/dev/null; do
  if adb logcat -d -b crash | grep "Process: $APP" >/dev/null; then
    # The autorun file is deleted only once a run starts, so a launch that never loaded JS can simply be retried.
    if [ "$RETRIED" = 0 ] && adb logcat -d -b crash | grep "Unable to load script" >/dev/null && runas ls files/autorun.json >/dev/null 2>&1; then
      echo "The app couldn't reach Metro; retrying once"; RETRIED=1; launch; continue
    fi
    echo "The app crashed: adb logcat -d -b crash" >&2; exit 1
  fi
  if [ $(( $(date +%s) - START )) -gt "$TIMEOUT" ]; then echo "Timed out waiting for the benchmark" >&2; exit 1; fi
  sleep 5
done

mkdir -p "$HERE/bench-results"
OUT="$HERE/bench-results/$(sh_ getprop ro.product.model | tr -d '\r ')-${PROVIDER:-platform}-t${THREADS:-1}-$(date +%Y%m%d-%H%M).jsonl"
runas cat files/bench-results.jsonl | tail -n +"$(( BEFORE + 1 ))" > "$OUT"
echo "$(wc -l < "$OUT" | tr -d ' ') results: $OUT"

python3 -I - "$OUT" <<'PY'
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
PASS = 0.5
def f(v, s=''): return '–' if v is None else f'{v}{s}'
print()
print('| Mode | Clip | RTF | Push p95 | Lag p95 / first 10 s / max | Mistake | Memory peak | CPU |')
print('| --- | --- | --- | --- | --- | --- | --- | --- |')
for r in rows:
    m = r.get('expected')
    if m == 'none': mis = f"{r.get('falseFlags')} false flags"
    elif m and m != 'unknown': mis = ('caught' if r.get('caught') else 'MISSED') + (f", {r['secondsToConfirmed']} s" if r.get('secondsToConfirmed') is not None else '') + (f", {r['falseFlags']} false" if r.get('falseFlags') else '')
    else: mis = '–'
    if r['mode'] == 'battery':
        mis = 'charging: not measured' if r.get('charging') else f"{r.get('batteryPctPer10Min')} % per 10 min"
    lag = f"{f(r.get('positionLagP95Ms'))} / {f(r.get('positionLagFirst10sP95Ms'))} / {f(r.get('positionLagMaxMs'))} ms" if r['mode'] == 'latency' else '–'
    print(f"| {r['mode']} | {r['clip']} | {f(r.get('rtf'))} | {f(r.get('pushP95Ms'), ' ms')} | {lag} | {mis} | {f(r.get('memPeakMB'), ' MB')} | {f(r.get('cpuPct'), ' %')} |")
rtfs = [r['rtf'] for r in rows if isinstance(r.get('rtf'), (int, float))]
if rtfs:
    w = max(rtfs)
    print(f"\nSlowest real-time factor {w}: {'under' if w < PASS else 'NOT under'} the {PASS} pass line.")
if rows: print(f"{rows[0]['platform']} · {rows[0]['backend']} · {'+'.join(rows[0]['providers'])} · {rows[0]['threads']} thread(s)")
PY
