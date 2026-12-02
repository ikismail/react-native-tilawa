# Verification

What has been checked, on which target. Last updated 3 December 2026.

## Android: Galaxy S23 Ultra (SM-S918B), Android 17

Example app, debug build, lite model (`tilawa-v2-lite-c16-l128-int8`), providers `nnapi+cpu`, 1 thread (the default before 0.2.0).

| Check | Result |
| --- | --- |
| Model and reference download, resume, sha256 | Works. The 24.7 MB model and the 8.5 MB reference download in 4 MB ranges and pass the native sha256 check |
| Model load from storage | Ready in 2.2 s on a warm start |
| Microphone permission prompt | Works |
| Capture source | `VOICE_RECOGNITION` (Android audio policy source 6), as intended |
| Live recitation, An-Nas (114:1–6) | The tracker followed to 114:6:3. A skipped ٱلْخَنَّاسِ (114:4:4) was confirmed 37.4 s in, confidence 0.74 |
| Interruption: app sent to the background | `interrupted` about 6 s after Home, `recording` within a second of coming back. Seen three times |
| Silenced audio during an interruption | Not pushed. For a 6.2 s interruption, Tilawa's session clock fell 6.5 s behind wall time |
| Stop and app exit | The mic stops cleanly (`stopped`) |

### Benchmark

`example/scripts/bench-android.sh` runs the example's benchmark suite: six test clips (Juz 30, three of them with a
skipped ayah), each once as fast as possible (throughput) and once fed in real time (latency). Debug build, phone
plugged in, 3 December 2026. Real-time factor (RTF) is compute time over audio time; the Phase 0 pass line is under 0.5.

| Providers × threads | Slowest RTF, throughput / real time | Highlight lag p95 (first 10 s) | Skips caught | False flags | Mistake confirmed after | CPU |
| --- | --- | --- | --- | --- | --- | --- |
| cpu × 4 | 0.25 / 0.40 | 4.3 s (2.9 s) | 3 of 3 | 0 | 4.0–11.6 s | 191 % |
| cpu × 1 | 0.32 / 0.42 | 4.3 s (2.9 s) | 3 of 3 | 0 | 4.0–11.6 s | 110 % |
| nnapi+cpu × 1 (4 runs) | 0.94–1.20 / 1.01–1.11 | 5.5–7.8 s (3.5–3.9 s) | 3 of 3 | 0 | 4.5–14.6 s | 75 % |
| nnapi+cpu × 4 | 0.90 / 1.05 | 5.6 s (3.2 s) | 3 of 3 | 0 | 5.2–13.9 s | 255 % |

- Plain CPU passes the 0.5 line with room to spare, even on one thread. NNAPI was 3–4 times slower and above 1.0,
  so it cannot keep up with a reciter. From 0.2.0 the Android default is `["cpu"]`.
- Memory peaked at 605–627 MB in every setup (debug build, whole app).
- Accuracy did not depend on the provider: every skip caught, no false flags on the clean clips.

## Not yet checked

- iOS on a device.
- Route changes: switching to a wired or Bluetooth headset during a take.
- A phone call during a take.
- Battery drain over a 10-minute take: needs a run with the phone unplugged (wireless adb).
- A mid-range Android phone and an iPhone 12, which the Phase 0 protocol asks for. The S23 Ultra is a flagship.
- A release build: memory and speed above are from a debug build.

## Known issues

- The word highlight trails the audio by about 3 s in the first 10 s and 4.3 s at p95 over a take, even on CPU with
  compute to spare (RTF 0.4). Position events carry the audio time of the last processed model frame, so the lag
  seems to come from buffering in the engine rather than from the phone. Not yet explained.
- With only room noise, the tracker can briefly report a position outside the passage before it locks on.
- `File.write` in expo-file-system is async from SDK 58. Version 0.1.0 awaits it; the download failed without that.
