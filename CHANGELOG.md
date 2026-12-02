# Changelog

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
