import type { EngineEvent, Tilawa } from '@tilawa/core';
import * as Battery from 'expo-battery';
import { File, Paths } from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect, useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import { readWav, TilawaNative, type DecodedWav } from 'react-native-tilawa';

import { checkRows, pct, positionLag, RTF_PASS, scoreChecks, suiteSummary, type Mode } from './bench';
import { listClips, type Clip } from './clips';
import { Button, Card, Chip, colors, Row, styles } from './ui';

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
  at: string;
  [k: string]: unknown;
}

const mb = (n: number | undefined) => (n == null ? null : +(n / 1048576).toFixed(1));
const footprint = () => {
  const m = TilawaNative.getMemoryUsage();
  return m.footprint ?? m.pss ?? 0;
};
const deviceName = () => {
  const c = Platform.constants as { Model?: string; Manufacturer?: string };
  return `${Platform.OS} ${Platform.Version}${c?.Model ? ` ${c.Manufacturer ? c.Manufacturer + ' ' : ''}${c.Model}` : ''}`;
};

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
  const positions = timed
    .filter((x) => x.e.type === 'position')
    .map((x) => {
      const audioMs = (x.e as { timeMs: number }).timeMs;
      return { audioMs, lagMs: x.at - (t0 + audioMs) };
    });
  return { timed, t0, pushMs, endMs, peak, mistakes, positions };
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
  const [clips, setClips] = useState<Clip[]>(listClips);
  const [clip, setClip] = useState<Clip | null>(() => clips[0] ?? null);
  const [mode, setMode] = useState<Mode>('throughput');
  const [minutes, setMinutes] = useState('10');
  const [running, setRunning] = useState<string | null>(null);
  const [results, setResults] = useState<BenchResult[]>([]);
  const [suite, setSuite] = useState<ReturnType<typeof suiteSummary> | null>(null);
  const [charging, setCharging] = useState(false);
  const stop = useRef(false);

  useEffect(() => {
    Battery.getBatteryStateAsync().then((s) => setCharging(s === Battery.BatteryState.CHARGING || s === Battery.BatteryState.FULL), () => {});
    const sub = Battery.addBatteryStateListener(({ batteryState: s }) =>
      setCharging(s === Battery.BatteryState.CHARGING || s === Battery.BatteryState.FULL)
    );
    return () => sub.remove();
  }, []);

  const run = async (m: Mode, c: Clip, mins = Number(minutes) || 10): Promise<BenchResult | null> => {
    if (!tilawa) return null;
    setRunning(`${m} · ${c.name}`);
    const wav = await readWav(c.uri);
    const passage = c.passage ?? { surah: 112, fromAyah: 1, toAyah: 4 };
    const base: BenchResult = {
      mode: m,
      clip: c.name,
      passage,
      platform: deviceName(),
      backend: tilawa.model.backend,
      providers,
      threads,
      loadMs,
      audioMs: Math.round(wav.durationMs),
      at: new Date().toISOString(),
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
          // A drop measured while charging means nothing; the summary says so.
          charging: state0 === Battery.BatteryState.CHARGING || state0 === Battery.BatteryState.FULL,
          batteryPctPer10Min: level0 >= 0 && level1 >= 0 ? +(((level0 - level1) * 100 * 10) / elapsedMin).toFixed(2) : null,
          cpuPct: +((100 * (TilawaNative.getCpuTimeMs() - cpu0)) / (performance.now() - w0)).toFixed(1),
          memStartMB: mb(mem0),
          memPeakMB: mb(peak),
        };
      } else {
        const realtime = m === 'latency';
        const r = await runOnce(tilawa, wav, passage, realtime, () => stop.current);
        const compute = r.pushMs.reduce((a, b) => a + b, 0) + r.endMs;
        const wall = performance.now() - w0;
        const checks = checkRows(r.timed, realtime ? r.t0 : 0);
        result = {
          ...base,
          rtf: +(compute / wav.durationMs).toFixed(3),
          pushP50Ms: pct(r.pushMs, 0.5),
          pushP95Ms: pct(r.pushMs, 0.95),
          pushMaxMs: r.pushMs.length ? Math.round(Math.max(...r.pushMs)) : null,
          endMs: +r.endMs.toFixed(0),
          cpuPct: +((100 * (TilawaNative.getCpuTimeMs() - cpu0)) / wall).toFixed(1),
          memStartMB: mb(mem0),
          memPeakMB: mb(r.peak),
          memDeltaMB: mb(r.peak - mem0),
          positions: r.positions.length,
          ...(realtime && positionLag(r.positions)),
          mistakes: r.mistakes,
          ...scoreChecks(c.name, checks),
          checks: checks.map(({ id: _, surah: _s, ayah: _a, word: _w, ...rest }) => rest),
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
      await out.write(JSON.stringify(result) + '\n', { append: true });
    } catch {}
    setResults((rs) => [result, ...rs]);
    return result;
  };

  /** Throughput on every clip, then latency on every clip (real time, about 2.5 minutes for the six test clips). */
  const runSuite = async (all = listClips()) => {
    stop.current = false;
    setSuite(null);
    const done: BenchResult[] = [];
    for (const m of ['throughput', 'latency'] as Mode[]) {
      for (const c of all) {
        if (stop.current) break;
        const r = await run(m, c);
        if (r) done.push(r);
      }
    }
    const s = suiteSummary(done);
    setSuite(s);
    console.log('[bench] suite ' + JSON.stringify(s));
    return s;
  };

  // Development: Documents/autorun.json = { "suite": true } or { "runs": [{ "mode": "throughput", "clip": "112_1-4_skip3.wav" }] }
  // runs once the model is ready, so benchmarks can be started from a shell (scripts/bench-android.sh).
  const autoran = useRef(false);
  useEffect(() => {
    if (!__DEV__ || !tilawa || autoran.current) return;
    const f = new File(Paths.document, 'autorun.json');
    if (!f.exists) return;
    autoran.current = true;
    (async () => {
      const spec = JSON.parse(await f.text()) as { suite?: boolean; runs?: { mode: Mode; clip: string; minutes?: number }[] };
      f.delete();
      if (spec.suite) await runSuite();
      const all = listClips();
      for (const r of spec.runs ?? []) {
        const c = all.find((x) => x.name === r.clip);
        stop.current = false;
        if (c) await run(r.mode, c, r.minutes);
        else console.log('[bench] missing clip ' + r.clip);
      }
      console.log('[bench] autorun done');
    })();
  }, [tilawa]);

  return (
    <View style={{ gap: 12 }}>
      <Card title="Benchmark">
        <Text style={styles.small}>
          Throughput pushes the clip as fast as the model takes it (real-time factor, push time, CPU, memory). Latency plays it in real
          time and times every event against the audio (seconds to a confirmed mistake, word-highlight lag). Battery loops it in real
          time with the screen on. Run suite does throughput, then latency, on every clip.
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
        {mode === 'battery' && charging && (
          <Text style={{ color: colors.warn }}>The phone is charging. Unplug it, or the battery drop means nothing.</Text>
        )}
        <Text style={styles.small}>Clip</Text>
        <Row wrap>
          {clips.length === 0 && <Text style={styles.small}>No clips in Documents/wav. Run scripts/make-test-clips.sh.</Text>}
          {clips.map((c) => (
            <Chip key={c.uri} label={c.name} selected={clip?.uri === c.uri} onPress={() => setClip(c)} />
          ))}
        </Row>
        <Row wrap>
          {running ? (
            <Button kind="danger" title="Stop" onPress={() => (stop.current = true)} />
          ) : (
            <>
              <Button
                testID="run-bench"
                title="Run"
                onPress={() => {
                  stop.current = false;
                  if (clip) run(mode, clip);
                }}
                disabled={!tilawa || !clip}
              />
              <Button testID="run-suite" kind="secondary" title="Run suite" onPress={() => runSuite()} disabled={!tilawa || clips.length === 0} />
            </>
          )}
          <Button kind="secondary" title="Rescan clips" onPress={() => setClips(listClips())} />
        </Row>
        {running && <Text style={styles.body}>Running {running}…</Text>}
      </Card>

      {suite && <SuiteCard s={suite} />}
      {results.map((r, i) => (
        <ResultCard key={i} r={r} />
      ))}
    </View>
  );
}

function SuiteCard({ s }: { s: ReturnType<typeof suiteSummary> }) {
  return (
    <Card title="Suite" right={<Verdict pass={s.rtfPass} />}>
      <Line label="Slowest real-time factor" value={s.rtfWorst == null ? '–' : `${s.rtfWorst} (pass line: under ${RTF_PASS})`} />
      <Line label="Skipped ayahs caught" value={`${s.caught} of ${s.expected}`} bad={s.caught < s.expected} />
      <Line label="False flags (real-time runs)" value={String(s.falseFlags)} bad={s.falseFlags > 0} />
      <Line label="Slowest time to a confirmed mistake" value={s.secondsToConfirmedMax == null ? '–' : `${s.secondsToConfirmedMax} s`} />
      <Text style={styles.small}>{s.runs} runs. Each result is also in Documents/bench-results.jsonl.</Text>
    </Card>
  );
}

function ResultCard({ r }: { r: BenchResult }) {
  const [raw, setRaw] = useState(false);
  const n = (k: string) => (typeof r[k] === 'number' ? (r[k] as number) : null);
  const rtf = n('rtf');
  return (
    <Card title={`${r.mode} · ${r.clip}`} right={r.mode !== 'battery' ? <Verdict pass={rtf == null ? null : rtf < RTF_PASS} /> : undefined}>
      <Line label="Real-time factor" value={rtf == null ? '–' : `${rtf}${r.mode === 'latency' ? ' (paced in real time)' : ''}`} />
      {r.mode !== 'battery' && <Line label="Push p50 / p95 / max" value={`${n('pushP50Ms')} / ${n('pushP95Ms')} / ${n('pushMaxMs')} ms`} />}
      {r.mode === 'latency' && (
        <>
          <Line label="Highlight lag p50 / p95" value={`${n('positionLagP50Ms')} / ${n('positionLagP95Ms')} ms`} />
          <Line
            label="First 10 s p95 · max · at end"
            value={`${n('positionLagFirst10sP95Ms')} · ${n('positionLagMaxMs')} · ${n('positionLagAtEndMs')} ms`}
            bad={(n('positionLagMaxMs') ?? 0) > 1000}
          />
        </>
      )}
      {r.mode !== 'battery' && r.expected !== 'unknown' && (
        <Line
          label={r.expected === 'none' ? 'Clean clip' : `Expected: ${r.expected}`}
          value={
            r.expected === 'none'
              ? `${n('falseFlags')} false flags`
              : `${r.caught ? 'caught' : 'missed'}${n('secondsToConfirmed') != null ? `, confirmed ${n('secondsToConfirmed')} s after first suspected` : ''}${n('falseFlags') ? `, ${n('falseFlags')} false flags` : ''}`
          }
          bad={r.expected === 'none' ? (n('falseFlags') ?? 0) > 0 : !r.caught || (n('falseFlags') ?? 0) > 0}
        />
      )}
      {r.mode === 'battery' && (
        <>
          <Line label="Minutes · loops" value={`${n('minutes')} · ${n('loops')}`} />
          <Line
            label="Battery per 10 min"
            value={r.charging ? 'not measured: the phone was charging' : `${n('batteryPctPer10Min')} %`}
            bad={!!r.charging}
          />
        </>
      )}
      <Line label="Memory start / peak" value={`${n('memStartMB')} / ${n('memPeakMB')} MB`} />
      <Line label="CPU" value={`${n('cpuPct')} % of one core`} />
      <Text style={styles.small}>
        {r.platform} · {r.backend} · {r.providers.join('+')} · {r.threads} thread{r.threads === 1 ? '' : 's'} · {(r.audioMs / 1000).toFixed(1)} s of
        audio
      </Text>
      <Button kind="secondary" title={raw ? 'Hide raw JSON' : 'Raw JSON'} onPress={() => setRaw(!raw)} />
      {raw && (
        <Text selectable style={styles.mono}>
          {JSON.stringify(r, null, 1)}
        </Text>
      )}
    </Card>
  );
}

function Verdict({ pass }: { pass: boolean | null }) {
  if (pass == null) return null;
  return <Text style={{ fontWeight: '700', color: pass ? colors.ok : colors.bad }}>{pass ? 'under 0.5' : 'too slow'}</Text>;
}

function Line({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
      <Text style={styles.small}>{label}</Text>
      <Text style={[styles.body, { flexShrink: 1, textAlign: 'right' }, bad && { color: colors.bad }]}>{value}</Text>
    </View>
  );
}
