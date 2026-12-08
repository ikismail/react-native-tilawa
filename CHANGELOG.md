# Changelog

## 0.2.2 (8 December 2026)

Docs only, no code changes.

- Tested on an iPhone 12 (iOS 26.6.1, CoreML + CPU): the model loads from storage in 9.9 s, and the benchmark suite
  passes with 3 of 3 skipped ayahs caught, no false flags and a slowest real-time factor of 0.44
  (docs/verification.md).
- README: iOS screenshots, and the tested-on note covers both phones.

## 0.2.1 (3 December 2026)

- Config plugin, Android fix 5: `libonnxruntimejsi.so` is now built with 16 KB pages
  (`-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON` for ORT's CMake build). It was the only native library in an app's APK
  that wasn't 16 KB-aligned, which Google Play requires for apps targeting Android 15+, and Android 16+ phones warned
  about it on launch. Applied only while ORT's build doesn't ask for 16 KB pages itself; `ort.android16KbPages` forces
  it on or off. Run `npx expo prebuild` again after upgrading.

## 0.2.0 (3 December 2026)

- Android: the default providers are now `["cpu"]` instead of `["nnapi","cpu"]`. On a Galaxy S23 Ultra, NNAPI ran
  at a real-time factor of 0.90–1.20 against 0.25–0.42 on CPU (docs/verification.md). Pass
  `providers: ["nnapi","cpu"]` to get the old behaviour.
- Example app: the benchmark pane runs a suite (throughput and real time on every test clip), scores caught skips and
  false flags from the clip names, measures highlight lag, saves results to `bench-results.jsonl`, and can be driven
  from `scripts/bench-android.sh`.

## 0.1.1 (2 December 2026)

Docs only, no code changes.

- README: npm and licence badges, and what has been tested on a real phone (Galaxy S23 Ultra, Android 17; not yet
  on an iOS device).

## 0.1.0 (2 December 2026)

First release.

- Native microphone stream on iOS (AVAudioEngine) and Android (AudioRecord): mono Float32 at 16 kHz, voice processing
  off, input level in dBFS, interruptions and route changes.
- `listen(session)`: microphone to `session.pushAudio`. Tracks interruptions and does not push the silenced audio, so
  Tilawa sees a pause (`keepInterruptedAudio` to change that).
- Persistent model storage on expo-file-system, with resumable range downloads and a native sha256 check.
- Config plugin with the four `onnxruntime-react-native` 1.24.3 build fixes.
- Hooks: `useTilawaModel`, `useMicrophone`, `useMemorizationSession` (with `micState` and `interruptions`).
- Example app with recite and benchmark panes.
