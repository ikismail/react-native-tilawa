#!/usr/bin/env bash
# Builds Juz 30 test recitations for the example app and copies them into its Documents/wav folder on a booted iOS
# simulator and/or a connected Android emulator.
#
# The audio is Mishary Alafasy's per-ayah recitation from everyayah.com, downloaded at run time and never committed
# (check everyayah.com's terms before redistributing it). Clips are named <surah>_<from>-<to>_<label>.wav so the app
# picks the passage from the name. "skip" clips leave an ayah out, which Tilawa should flag.
#
# Usage: scripts/make-test-clips.sh [ios|android|both]   (default both; needs macOS afconvert or ffmpeg, python3)
# SIMULATOR=<udid> picks the simulator when several are booted; ANDROID_SERIAL picks the Android device.
set -euo pipefail
TARGET="${1:-both}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/.test-clips"
BUNDLE=expo.modules.tilawa.example
mkdir -p "$OUT/ayah"

fetch() { # 112001
  local id=$1
  [ -f "$OUT/ayah/$id.wav" ] && return
  curl -sfL -o "$OUT/ayah/$id.mp3" "https://everyayah.com/data/Alafasy_64kbps/$id.mp3"
  if command -v afconvert >/dev/null; then
    afconvert -f WAVE -d LEI16@16000 -c 1 "$OUT/ayah/$id.mp3" "$OUT/ayah/$id.wav"
  else
    ffmpeg -loglevel error -y -i "$OUT/ayah/$id.mp3" -ac 1 -ar 16000 -c:a pcm_s16le "$OUT/ayah/$id.wav"
  fi
}

clip() { # name ayah-ids...
  local name=$1; shift
  for id in "$@"; do fetch "$id"; done
  python3 -I - "$OUT/$name.wav" "$OUT/ayah" "$@" <<'PY'
import sys, wave
out, d, ids = sys.argv[1], sys.argv[2], sys.argv[3:]
frames = b''
for i in ids:
    w = wave.open(f'{d}/{i}.wav'); assert w.getframerate() == 16000 and w.getnchannels() == 1
    frames += w.readframes(w.getnframes()) + b'\0\0' * 6400  # 0.4 s pause between ayahs
o = wave.open(out, 'wb'); o.setnchannels(1); o.setsampwidth(2); o.setframerate(16000); o.writeframes(frames); o.close()
print(f'{out}: {len(frames) / 32000:.1f} s')
PY
}

clip 112_1-4_clean 112001 112002 112003 112004
clip 112_1-4_skip3 112001 112002 112004
clip 114_1-6_clean 114001 114002 114003 114004 114005 114006
clip 114_1-6_skip3 114001 114002 114004 114005 114006
clip 108_1-3_clean 108001 108002 108003
clip 103_1-3_skip2 103001 103003

if [[ "$TARGET" == ios || "$TARGET" == both ]]; then
  if DATA=$(xcrun simctl get_app_container "${SIMULATOR:-booted}" "$BUNDLE" data 2>/dev/null); then
    mkdir -p "$DATA/Documents/wav" && cp "$OUT"/*.wav "$DATA/Documents/wav/" && echo "iOS simulator: copied to $DATA/Documents/wav"
  else
    echo "iOS: no booted simulator with $BUNDLE installed; skipped"
  fi
fi
if [[ "$TARGET" == android || "$TARGET" == both ]]; then
  if adb get-state >/dev/null 2>&1; then
    adb shell run-as "$BUNDLE" mkdir -p files/wav
    for f in "$OUT"/*.wav; do
      adb push "$f" /data/local/tmp/ >/dev/null
      adb shell run-as "$BUNDLE" cp "/data/local/tmp/$(basename "$f")" files/wav/
      adb shell rm "/data/local/tmp/$(basename "$f")"
    done
    echo "Android: copied to files/wav"
  else
    echo "Android: no device; skipped"
  fi
fi
