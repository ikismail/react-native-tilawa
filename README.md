# react-native-tilawa

[![npm](https://img.shields.io/npm/v/react-native-tilawa)](https://www.npmjs.com/package/react-native-tilawa) [![license](https://img.shields.io/npm/l/react-native-tilawa)](https://github.com/ikismail/react-native-tilawa/blob/main/LICENSE)

An Expo module that makes [Tilawa](https://github.com/yazinsai/tilawa) (`@tilawa/core`, offline Quran recitation
checking) usable in React Native apps. Tilawa's own React Native entry, `@tilawa/core/react-native`, works without a
microphone helper, keeps the model in memory, and needs manual build fixes. Its docs mark it "Experimental, not yet
validated on devices". This module adds the missing parts around it. It does not fork the engine.

| Gap in `@tilawa/core/react-native` | What this module adds |
| --- | --- |
| No microphone helper | Native capture (iOS AVAudioEngine, Android AudioRecord) that streams mono Float32 at 16 kHz to JS. Echo cancellation, noise suppression and AGC are off, as in Tilawa's web `listen()`. Includes an input level in dBFS, a noise-floor estimate, and interruption and route-change handling. |
| The model is kept in memory, so it downloads on every launch | A persistent `storage` (expo-file-system) with `size` and `pathOf`, so a cached model loads from its file and never crosses into JS. Downloads resume after an interruption and are checked with sha256 natively. |
| `onnxruntime-react-native` 1.24.3 needs four build fixes, and a fifth for Google Play | A config plugin that applies all five. Each fix checks for its problem first, so it switches itself off once upstream fixes it. |
| Needs `BigInt64Array`; providers per platform | A runtime check with a clear error, and provider defaults per platform |
| No React API | `useTilawaModel`, `useMicrophone`, `useMemorizationSession` |

Version 0.1, [on npm](https://www.npmjs.com/package/react-native-tilawa). iOS and Android, new architecture, Expo SDK 58 /
React Native 0.88. Web is out of scope, because Tilawa already supports browsers.

**Tested on real phones:** on a Galaxy S23 Ultra (Android 17), with live recitation, the model downloads and loads
from storage, the tracker follows the reciter, mistakes are caught, and interruptions are reported. On an iPhone 12
(iOS 26.6.1, CoreML + CPU), the model loads from storage in 9.9 s and the benchmark suite passes. In the suite the lite
model checks audio at a real-time factor of 0.25–0.42 on the S23 Ultra and 0.26–0.44 on the iPhone 12 (under the 0.5
target), and on both phones it caught every skipped ayah with no false flags. Details: [docs/verification.md](https://github.com/ikismail/react-native-tilawa/blob/main/docs/verification.md).

## Screenshots

### iOS

The example app on an iPhone 12 (iOS 26.6.1), playing the benchmark's test recitations through a session:

| Model loaded from storage | A skipped ayah caught | Tracking, with a skipped ayah confirmed |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/ikismail/react-native-tilawa/main/docs/screenshots/ios-model.png" width="260" alt="Model card on iPhone: ready in 9.9 s, lite model on onnxruntime-react-native with coreml+cpu, passage set to Al-'Asr"> | <img src="https://raw.githubusercontent.com/ikismail/react-native-tilawa/main/docs/screenshots/ios-skip.png" width="260" alt="Al-'Asr with ayah 2 skipped: the tracker locked at 103:3:9, the start of ayah 2 is marked, and one skipped passage at 103:2:1 is listed as confirmed after 12.4 s"> | <img src="https://raw.githubusercontent.com/ikismail/react-native-tilawa/main/docs/screenshots/ios-tracking.png" width="260" alt="An-Nas with ayah 3 skipped: the tracker is locked at 114:5:4 and highlights the current word, ayah 3 is marked as a confirmed mistake"> |

### Android

The example app on a Galaxy S23 Ultra (Android 17), with a live recitation:

| Model loaded from storage | A skipped word caught | Microphone interrupted |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/ikismail/react-native-tilawa/main/docs/screenshots/model.png" width="260" alt="Model card: ready in 2.2 s, lite model on onnxruntime-react-native, passage picker"> | <img src="https://raw.githubusercontent.com/ikismail/react-native-tilawa/main/docs/screenshots/recite.png" width="260" alt="An-Nas recited live: the tracker followed to ayah 6, and the skipped word ٱلْخَنَّاسِ at 114:4:4 is marked and listed as a confirmed mistake"> | <img src="https://raw.githubusercontent.com/ikismail/react-native-tilawa/main/docs/screenshots/interruption.png" width="260" alt="Recite card after the app was backgrounded: the microphone was paused once for 6.2 s, words said then weren't checked"> |

## Install

```sh
npx expo install react-native-tilawa expo-file-system
npm install @tilawa/core@^2.0.1 onnxruntime-react-native@1.24.3
```

Add the plugin to `app.json`, then prebuild:

```json
{
  "expo": {
    "plugins": [
      ["react-native-tilawa", { "microphonePermission": "Allow $(PRODUCT_NAME) to listen to your recitation." }]
    ]
  }
}
```

```sh
npx expo prebuild --clean
npx expo run:ios      # or run:android
```

This needs a development build. Expo Go won't work, because the module and ONNX Runtime contain native code.

### What the plugin changes

| Fix | Platform | Applied when (`"auto"`, the default) | Option to force it on or off |
| --- | --- | --- | --- |
| 1. `onnxruntime-c` pod archive returns 404: the pod is pinned to a sha256-checked mirror of the unmodified 1.24.3 archive | iOS | `onnxruntime-react-native` is 1.24.3, the only version mirrored | `ort.iosPodMirror` |
| 2. `OnnxruntimeModule.mm` uses `RCTCxxBridge`, which RN 0.88 no longer declares: a one-class header is force-included into that pod | iOS | ORT's source uses `RCTCxxBridge` and React Native no longer declares it | `ort.iosCxxBridgeShim` |
| 3. Gradle 9 removed `VersionNumber`, and ORT resolves `onnxruntime-android:latest.integration`: the plugin shims the class and pins Android ORT to the JS package's version | Android | ORT's `build.gradle` uses either | `ort.androidGradle` |
| 4. Expo autolinking skips ORT because of its legacy `unimodule.json`: the plugin registers `OnnxruntimePackage` in `MainApplication` | Android | ORT ships `unimodule.json` | `ort.androidRegisterPackage` |
| 5. Google Play requires 16 KB page alignment for Android 15+, and ORT's `libonnxruntimejsi.so` is linked with 4 KB pages on NDK r27: the plugin passes `-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON` to ORT's CMake build | Android | ORT's build doesn't already ask for 16 KB pages | `ort.android16KbPages` |

Fixes 1–4 come from Tilawa's [support matrix](https://github.com/yazinsai/tilawa/blob/main/docs/support.md#building-onnxruntime-react-native-1243).
The plugin also sets `NSMicrophoneUsageDescription` and `RECORD_AUDIO`. During `prebuild` it logs which fixes it applied.

## Usage

```tsx
import { useTilawaModel, useMemorizationSession } from 'react-native-tilawa';

export function Recite() {
  // Downloads the lite model (24.7 MB) and reference (8.5 MB) once, then loads them from disk.
  const model = useTilawaModel({ tier: 'lite' });
  const take = useMemorizationSession(model.tilawa, { surah: 112, fromAyah: 1, toAyah: 4 });

  if (model.status !== 'ready') return <Text>{model.status} {Math.round((model.progress?.fraction ?? 0) * 100)}%</Text>;
  return (
    <View>
      <Button title={take.status === 'listening' ? 'Stop' : 'Recite'} onPress={take.status === 'listening' ? take.stop : take.startListening} />
      <Text>At {take.position?.expected ? `${take.position.expected.ayah}:${take.position.expected.word}` : '…'}</Text>
      {take.checks.map((c) => (
        <Text key={c.id}>{c.errorClass} at {c.location.ayah}:{c.location.word} ({c.state})</Text>
      ))}
    </View>
  );
}
```

Without hooks:

```ts
import { createNativeTilawa, listen } from 'react-native-tilawa';

const tilawa = await createNativeTilawa({ tier: 'lite', onProgress: (p) => console.log(p.stage, p.fraction) });
const session = tilawa.startMemorization({ surah: 112, fromAyah: 1, toAyah: 4 });
session.subscribe((e) => e.type === 'checker' && console.log(e.state, e.errorClass, e.location));
const mic = await listen(session);           // microphone → session.pushAudio
// …
const finalEvents = await mic.stop();        // stops the mic, then session.end()
```

## API

### Loading

- `createNativeTilawa(options)`: checks the runtime, makes sure the model and reference are on disk, then calls
  `createTilawa` from `@tilawa/core/react-native` with `storage`, `pathOf`, `reference` and `providers` filled in. It
  takes Tilawa's own options (`tier`, `assetBase`, `threads`, `signal`, `recordEvidence`…) plus `storage` and
  `onProgress`. Progress has a `download` stage (with `key` set to the file) before Tilawa's `model`, `reference` and
  `warmup` stages.
- `ensureTilawaAssets({ tier, assetBase, storage, onProgress, signal })`: download and verify only. Safe to call on
  every launch: when the cache is complete, it costs two `stat` calls.
- `createFileStorage(directory?)`: a `NativeModelStorage` in `Documents/tilawa`. `pathOf(key)` returns a plain path.
- `clearTilawaAssets()`: deletes the downloads.
- `checkRuntime()` and `defaultProviders()`. The default providers are `["coreml","cpu"]` on iOS and `["cpu"]` on
  Android. On a Galaxy S23 Ultra, NNAPI was 3–4 times slower than plain CPU and could not keep up with a reciter (see
  [docs/verification.md](https://github.com/ikismail/react-native-tilawa/blob/main/docs/verification.md)). Pass
  `providers: ["nnapi","cpu"]` to compare.

Downloads use HTTP range requests in 4 MB chunks. Each finished chunk is appended to a `.partial` file on disk, so a
killed app resumes where it stopped. When all the bytes are in, the file's length and sha256 are checked against
Tilawa's registry before the file is moved into place.

### Microphone

- `startMicrophone({ sampleRate = 16000, onAudio, onLevel, onStateChange, onError, ... })`: returns
  `{ sampleRate, deviceSampleRate, stop() }`. Only one stream runs at a time.
- `listen(session, options)`: microphone → `session.pushAudio`, the counterpart of Tilawa's web `tilawa.listen`.
  `stop()` resolves with the session's final events. The result also has `interrupted` and `interruptions`
  (`{ startedAt, endedAt, reason }` each). While the OS has the capture silenced, its audio is not pushed, so Tilawa
  sees a pause instead of a stretch of zeros. Its session clock counts delivered audio, as with VAD gating. Pass
  `keepInterruptedAudio: true` to push it anyway. Either way, words said during an interruption go unheard, so tell
  the reciter.
- `getMicrophonePermissionsAsync()` and `requestMicrophonePermissionsAsync()`.

On iOS the audio session is `.playAndRecord` with `.measurement` mode, which turns off voice processing. An
AVAudioConverter turns the hardware rate (usually 48 kHz) into 16 kHz mono. After a call or Siri ends, the stream
resumes, and it restarts on a route change or engine reconfiguration. On Android the source is `VOICE_RECOGNITION`,
which the Android CDD requires to have no AGC or noise suppression. Any AEC, NS or AGC effect on the session is
disabled. `source: "unprocessed"` is used where the device supports it. On Android 10 and later, `onStateChange`
reports when another app or a call silences the capture.

Audio reaches JS as base64-encoded Float32 in each event, about 8.5 KB per 100 ms.

### Hooks

- `useTilawaModel({ tier, providers, threads, withText, enabled, ... })` returns
  `{ status, tilawa, progress, error, loadMs, text, reload }`. With `withText`, `text.ayahWords(surah, ayah)` gives the
  Uthmani words from the reference Tilawa already downloads, indexed the way `WordRef.word` indexes them.
- `useMicrophone({ onAudio, ... })` returns `{ status, level, noiseFloor, permission, error, sampleRate, start, stop }`.
  `noiseFloor` is the 10th percentile of the last 5 seconds of levels. Above about -45 dBFS, the room is probably too
  noisy.
- `useMemorizationSession(tilawa, passage, { policy, keepEvents, microphone })` returns
  `{ status, position, checks, mistakes, level, micState, interruptions, error, startListening, startWav, stop, reset }`.
  `checks` holds the latest state of each checker decision. `mistakes` is `session.mistakes()`. `micState` is
  `recording`, `interrupted` or `stopped` for a microphone take (null before one), and `interruptions` lists the
  take's interruptions, so the app can say the microphone was paused and which words went unchecked.

### WAV input

- `readWav(uri)` and `decodeWav(bytes)` handle 8/16/24/32-bit integer and 32/64-bit float PCM, and mix the channels
  down to mono.
- `pushWav(session, wav, { realtime, chunkMs })` feeds a file into a session in microphone-sized chunks, so you can
  test without reciting.

## Example app

`example/` lets you pick a Juz 30 surah and recite, and shows the live position (highlighting the current word) and
the mistakes. Its **Benchmark** tab measures:

- **Throughput**: real-time factor, push time p50/p95/max, CPU and memory.
- **Latency**: real-time playback, measuring the time to a confirmed mistake and the word-highlight lag (overall, in
  the first 10 seconds, and at the end). Clips named `…_skip<ayah>` must have that ayah caught; `…_clean` clips must
  have no flags.
- **Battery**: a loop of N minutes with the screen on. Unplug the phone first, or the drop means nothing.
- **Run suite**: throughput, then latency, on every clip, with one verdict against a real-time factor of 0.5.

To run the suite on an Android phone from a shell and get a table of the results:

```sh
cd example
scripts/bench-android.sh              # suite, about 3 minutes; results in bench-results/
scripts/bench-android.sh battery 10   # 10-minute battery run (use wireless debugging, unplugged)
```

```sh
cd example
npm install
npx expo prebuild && npx expo run:ios     # or run:android
scripts/make-test-clips.sh                # builds test WAVs and copies them into the app on a simulator or emulator
```

No recitation audio is committed. The script downloads per-ayah audio from everyayah.com and builds the test clips
locally, including clips with a skipped ayah.

## Status

See [docs/verification.md](https://github.com/ikismail/react-native-tilawa/blob/main/docs/verification.md) for what has been checked on which target, the benchmark numbers,
and known issues.

## Attribution

- **Tilawa** ([tilawa.dev](https://tilawa.dev), [github.com/yazinsai/tilawa](https://github.com/yazinsai/tilawa)) by
  yazinsai. The engine (`@tilawa/core`) is MIT. The models this module downloads (`tilawa-v2-lite-c16-l128-int8`,
  `tilawa-v2-full-c16-l128-int8`) are released under **CC BY 4.0**. Apps that ship or download them must credit
  Tilawa, for example: "Recitation checking by Tilawa (tilawa.dev), model licensed CC BY 4.0." The models are trained
  on data with its own attribution terms, listed in Tilawa's
  [NOTICE.md](https://github.com/yazinsai/tilawa/blob/main/NOTICE.md).
- The reference (`ref-v3.json`) is derived from the **Tanzil** Uthmani text ([tanzil.net](https://tanzil.net)). If
  you display it, keep it verbatim and credit Tanzil.
- **ONNX Runtime** (MIT) runs inference. It is a peer dependency.
- The iOS mirror of the `onnxruntime-c` 1.24.3 archive is the one Tilawa's docs name. It is pinned by sha256.

## License

MIT for this module's code. The models and data it downloads keep their own licenses (see above).
