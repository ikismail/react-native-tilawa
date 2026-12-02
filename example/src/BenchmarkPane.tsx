import type { EngineEvent, Tilawa } from '@tilawa/core';
import * as Battery from 'expo-battery';
import { File, Paths } from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect, useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import { readWav, TilawaNative, type DecodedWav } from 'react-native-tilawa';

import { listClips, type Clip } from './clips';
import { Button, Card, Chip, colors, Row, styles } from './ui';

type Mode = 'throughput' | 'latency' | 'battery';

export interface BenchResult {
  mode: Mode;
  clip: string;
  passage: { surah: number; fromAyah: number; toAyah: number };
  platform: string;
  backend: string;
  providers: string[];
  threads: number;
  loadMs: number | null;
  audioMs: number;
  [k: string]: unknown;
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
};
const mb = (n: number | undefined) => (n == null ? null : +(n / 1048576).toFixed(1));
const footprint = () => {
  const m = TilawaNative.getMemoryUsage();
  return m.footprint ?? m.pss ?? 0;
};

function checksSummary(timed: { e: EngineEvent; at: number }[], t0: number) {
  const checks = timed.filter((x) => x.e.type === 'checker');
  const firstSuspected = new Map<string, number>();
  return checks.map(({ e, at }) => {
    if (e.type !== 'checker') throw new Error();
    if (e.state === 'suspected' && !firstSuspected.has(e.id)) firstSuspected.set(e.id, e.timeMs);
    const suspectedAt = firstSuspected.get(e.id);
    return {
      state: e.state,
      errorClass: e.errorClass,
      at: `${e.location.surah}:${e.location.ayah}:${e.location.word}`,
      audioMs: e.timeMs,
      // How far behind the audio the event reached JS.
      lagMs: t0 ? at - (t0 + e.timeMs) : null,
      // From the moment the mistake's evidence was in the audio to the confirmed event on screen.
      secondsToConfirmed: e.state === 'confirmed' && suspectedAt != null && t0 ? +((at - (t0 + suspectedAt)) / 1000).toFixed(2) : null,
    };
  });
}

async function runOnce(
  tilawa: Tilawa,
  wav: DecodedWav,
  passage: BenchResult['passage'],
  realtime: boolean,
  shouldStop: () => boolean
) {
  const s = tilawa.startMemorization(passage);
  const timed: { e: EngineEvent; at: number }[] = [];
  const unsub = s.subscribe((e) => timed.push({ e, at: Date.now() }));
  const chunk = Math.round(wav.sampleRate * 0.1);
  const pushMs: number[] = [];
  let peak = footprint();
  const t0 = Date.now();
  for (let i = 0; i < wav.samples.length && !shouldStop(); i += chunk) {
    const part = wav.samples.subarray(i, Math.min(i + chunk, wav.samples.length));
    if (realtime) {
      const due = t0 + (i / wav.sampleRate) * 1000;
      const wait = due - Date.now();
      if (wait > 0) await new Promise<void>((r) => setTimeout(r, wait));
    }
    const a = performance.now();
    await s.pushAudio(part, wav.sampleRate);
    pushMs.push(performance.now() - a);
    if (pushMs.length % 5 === 0) peak = Math.max(peak, footprint());
  }
  const e0 = performance.now();
  await s.end();
  const endMs = performance.now() - e0;
  peak = Math.max(peak, footprint());
  unsub();
  const mistakes = s.mistakes().length;
  s.dispose();
  const positions = timed.filter((x) => x.e.type === 'position');
  const posLag = positions.map((x) => x.at - (t0 + (x.e as any).timeMs));
  return { timed, t0, pushMs, endMs, peak, mistakes, positions: positions.length, posLag };
}

export function BenchmarkPane({
  tilawa,
  loadMs,
  providers,
  threads,
}: {
  tilawa: Tilawa | null;
  loadMs: number | null;
  providers: string[];
  threads: number;
}) {
  const [clips, setClips] = useState<Clip[]>([]);
  const [clip, setClip] = useState<Clip | null>(null);
  const [mode, setMode] = useState<Mode>('throughput');
  const [minutes, setMinutes] = useState('10');
  const [running, setRunning] = useState<string | null>(null);
  const [results, setResults] = useState<BenchResult[]>([]);
  const stop = useRef(false);

  useEffect(() => {
    const c = listClips();
    setClips(c);
    setClip((x) => x ?? c[0] ?? null);
  }, []);

  const run = async (m: Mode, c: Clip, mins = Number(minutes) || 10): Promise<BenchResult | null> => {
    if (!tilawa) return null;
    stop.current = false;
    setRunning(`${m} · ${c.name}`);
    const wav = await readWav(c.uri);
    const passage = c.passage ?? { surah: 112, fromAyah: 1, toAyah: 4 };
    const base: BenchResult = {
      mode: m,
      clip: c.name,
      passage,
      platform: `${Platform.OS} ${Platform.Version}${(Platform.constants as any)?.Model ? ` ${(Platform.constants as any).Model}` : ''}`,
      backend: tilawa.model.backend,
      providers,
      threads,
      loadMs,
      audioMs: Math.round(wav.durationMs),
    };
    let result: BenchResult;
    const mem0 = footprint();
    const cpu0 = TilawaNative.getCpuTimeMs();
    const w0 = performance.now();
    try {
      if (m === 'battery') {
        await activateKeepAwakeAsync('tilawa-bench');
        const level0 = await Battery.getBatteryLevelAsync();
        const state0 = await Battery.getBatteryStateAsync();
        const until = Date.now() + mins * 60_000;
        let loops = 0;
        let audioMs = 0;
        let computeMs = 0;
        let peak = mem0;
        while (Date.now() < until && !stop.current) {
          const r = await runOnce(tilawa, wav, passage, true, () => stop.current || Date.now() >= until);
          loops++;
          audioMs += r.pushMs.length * 100;
          computeMs += r.pushMs.reduce((a, b) => a + b, 0) + r.endMs;
          peak = Math.max(peak, r.peak);
          setRunning(`battery · loop ${loops} · ${Math.round((until - Date.now()) / 1000)} s left`);
        }
        const level1 = await Battery.getBatteryLevelAsync();
        const elapsedMin = (performance.now() - w0) / 60_000;
        result = {
          ...base,
          minutes: +elapsedMin.toFixed(2),
          loops,
          rtf: +(computeMs / Math.max(1, audioMs)).toFixed(3),
          batteryStart: level0,
          batteryEnd: level1,
          batteryState: state0,
          batteryPctPer10Min: level0 >= 0 && level1 >= 0 ? +(((level0 - level1) * 100 * 10) / elapsedMin).toFixed(2) : null,
          cpuPct: +((100 * (TilawaNative.getCpuTimeMs() - cpu0)) / (performance.now() - w0)).toFixed(1),
          memStartMB: mb(mem0),
          memPeakMB: mb(peak),
        };
      } else {
        const r = await runOnce(tilawa, wav, passage, m === 'latency', () => stop.current);
        const compute = r.pushMs.reduce((a, b) => a + b, 0) + r.endMs;
        const wall = performance.now() - w0;
        result = {
          ...base,
          rtf: +(compute / wav.durationMs).toFixed(3),
          pushP50Ms: pct(r.pushMs, 0.5),
          pushP95Ms: pct(r.pushMs, 0.95),
          endMs: +r.endMs.toFixed(0),
          cpuPct: +((100 * (TilawaNative.getCpuTimeMs() - cpu0)) / wall).toFixed(1),
          memStartMB: mb(mem0),
          memPeakMB: mb(r.peak),
          memDeltaMB: mb(r.peak - mem0),
          positions: r.positions,
          ...(m === 'latency' && { positionLagP50Ms: pct(r.posLag, 0.5), positionLagP95Ms: pct(r.posLag, 0.95) }),
          mistakes: r.mistakes,
          checks: checksSummary(r.timed, m === 'latency' ? r.t0 : 0),
        };
      }
    } finally {
      if (m === 'battery') deactivateKeepAwake('tilawa-bench');
      setRunning(null);
    }
    console.log('[bench] ' + JSON.stringify(result));
    try {
      const out = new File(Paths.document, 'bench-results.jsonl');
      if (!out.exists) out.create();
      out.write(JSON.stringify(result) + '\n', { append: true });
    } catch {}
    setResults((rs) => [result, ...rs]);
    return result;
  };

  // Development: Documents/autorun.json = { "runs": [{ "mode": "throughput", "clip": "112_1-4_skip3.wav" }, ...] }
  // runs once the model is ready, so benchmarks can be started from a shell (scripts/bench-*.sh).
  const autoran = useRef(false);
  useEffect(() => {
    if (!__DEV__ || !tilawa || autoran.current) return;
    const f = new File(Paths.document, 'autorun.json');
    if (!f.exists) return;
    autoran.current = true;
    (async () => {
      const spec = JSON.parse(await f.text()) as { runs: { mode: Mode; clip: string; minutes?: number }[] };
      f.delete();
      const all = listClips();
      for (const r of spec.runs) {
        const c = all.find((x) => x.name === r.clip);
        if (c) await run(r.mode, c, r.minutes);
        else console.log('[bench] missing clip ' + r.clip);
      }
      console.log('[bench] autorun done');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tilawa]);

  return (
    <View style={{ gap: 12 }}>
      <Card title="Benchmark">
        <Text style={styles.small}>
          Throughput pushes the clip as fast as the model takes it (real-time factor, push time, CPU, memory). Latency plays it in real
          time and times every event against the audio (seconds to a confirmed mistake, word-highlight lag). Battery loops it in real
          time with the screen on.
        </Text>
        <Row wrap>
          {(['throughput', 'latency', 'battery'] as Mode[]).map((m) => (
            <Chip key={m} label={m} selected={mode === m} onPress={() => setMode(m)} />
          ))}
          {mode === 'battery' && (
            <>
              <TextInput
                value={minutes}
                onChangeText={setMinutes}
                keyboardType="number-pad"
                style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, minWidth: 44 }}
              />
              <Text style={styles.small}>minutes</Text>
            </>
          )}
        </Row>
        <Text style={styles.small}>Clip</Text>
        <Row wrap>
          {clips.length === 0 && <Text style={styles.small}>No clips in Documents/wav. Run scripts/make-test-clips.sh.</Text>}
          {clips.map((c) => (
            <Chip key={c.uri} label={c.name} selected={clip?.uri === c.uri} onPress={() => setClip(c)} />
          ))}
        </Row>
        <Row>
          {running ? (
            <Button kind="danger" title="Stop" onPress={() => (stop.current = true)} />
          ) : (
            <Button testID="run-bench" title="Run" onPress={() => clip && run(mode, clip)} disabled={!tilawa || !clip} />
          )}
          <Button kind="secondary" title="Rescan clips" onPress={() => setClips(listClips())} />
        </Row>
        {running && <Text style={styles.body}>Running {running}…</Text>}
      </Card>

      {results.map((r, i) => (
        <Card key={i} title={`${r.mode} · ${r.clip}`}>
          <Text selectable style={styles.mono}>
            {JSON.stringify(r, null, 1)}
          </Text>
        </Card>
      ))}
    </View>
  );
}
