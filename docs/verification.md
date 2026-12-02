# Verification

What has been checked, on which target. Last updated 2 December 2026.

## Android: Galaxy S23 Ultra (SM-S918B), Android 17

Example app, debug build, lite model (`tilawa-v2-lite-c16-l128-int8`), providers `nnapi+cpu`, 1 thread.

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

## Not yet checked

- iOS on a device.
- Route changes: switching to a wired or Bluetooth headset during a take.
- A phone call during a take.
- The benchmark pane: real-time factor, time to a confirmed mistake, memory and battery.

## Known issues

- Early in a take, Tilawa can run a few seconds behind real time (3.7 s behind, 11 s into one take), then catch up.
  Not yet measured on the benchmark pane.
- With only room noise, the tracker can briefly report a position outside the passage before it locks on.
- `File.write` in expo-file-system is async from SDK 58. Version 0.1.0 awaits it; the download failed without that.
