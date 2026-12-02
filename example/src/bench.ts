import type { EngineEvent } from '@tilawa/core';

/**
 * Phase 0 pass line for phone speed (docs/phase-0-protocol.md in the Hifz repo): real-time factor under 0.5 on a
 * mid-range Android phone and an iPhone 12. Compute time divided by audio time, so 0.5 means a second of audio takes
 * half a second to check.
 */
export const RTF_PASS = 0.5;

export type Mode = 'throughput' | 'latency' | 'battery';

export interface CheckRow {
  id: string;
  state: string;
  errorClass: string;
  at: string;
  surah: number;
  ayah: number;
  word: number;
  audioMs: number;
  lagMs: number | null;
  secondsToConfirmed: number | null;
}

/** The mistake a clip was built with, read from its name: `<surah>_<from>-<to>_skip<ayah>`. Clean clips have none. */
export function expectedMistake(clip: string): { kind: 'skip'; ayah: number } | 'none' | null {
  if (/_clean/i.test(clip)) return 'none';
  const m = /_skip(\d+)/i.exec(clip);
  return m ? { kind: 'skip', ayah: +m[1] } : null;
}

/**
 * A skipped ayah counts as caught by a confirmed omission or skip located in that ayah, or at the end of the one
 * before it (Tilawa may place the gap at the last word it heard). Every other confirmed mistake is a false flag.
 */
export function scoreChecks(clip: string, checks: CheckRow[]) {
  const expected = expectedMistake(clip);
  const confirmed = latestById(checks).filter((c) => c.state === 'confirmed');
  if (expected === null) return { expected: 'unknown' as const, caught: null, falseFlags: null, secondsToConfirmed: null };
  if (expected === 'none') return { expected: 'none' as const, caught: null, falseFlags: confirmed.length, secondsToConfirmed: null };
  const hit = confirmed.find(
    (c) =>
      (c.errorClass === 'skipped_passage' || c.errorClass === 'omitted_word') &&
      (c.ayah === expected.ayah || c.ayah === expected.ayah - 1)
  );
  return {
    expected: `skipped ayah ${expected.ayah}`,
    caught: !!hit,
    falseFlags: confirmed.length - (hit ? 1 : 0),
    secondsToConfirmed: hit ? (checks.find((c) => c.id === hit.id && c.secondsToConfirmed != null)?.secondsToConfirmed ?? null) : null,
  };
}

function latestById(checks: CheckRow[]) {
  const by = new Map<string, CheckRow>();
  for (const c of checks) by.set(c.id, c);
  return [...by.values()];
}

export function checkRows(timed: { e: EngineEvent; at: number }[], t0: number): CheckRow[] {
  const firstSuspected = new Map<string, number>();
  const rows: CheckRow[] = [];
  for (const { e, at } of timed) {
    if (e.type !== 'checker') continue;
    if (e.state === 'suspected' && !firstSuspected.has(e.id)) firstSuspected.set(e.id, e.timeMs);
    const suspectedAt = firstSuspected.get(e.id) ?? e.timeMs;
    rows.push({
      id: e.id,
      state: e.state,
      errorClass: e.errorClass,
      at: `${e.location.surah}:${e.location.ayah}:${e.location.word}`,
      surah: e.location.surah,
      ayah: e.location.ayah,
      word: e.location.word,
      audioMs: e.timeMs,
      // How far behind the audio the event reached JS (real-time runs only).
      lagMs: t0 ? at - (t0 + e.timeMs) : null,
      // From the moment the mistake was first suspected in the audio to the confirmed event in JS.
      secondsToConfirmed: e.state === 'confirmed' && t0 ? +((at - (t0 + suspectedAt)) / 1000).toFixed(2) : null,
    });
  }
  return rows;
}

export const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
};

/**
 * How far the word highlight trails the audio in a real-time run, overall and in the first 10 s of audio (the model
 * can start a take behind and catch up), and at the last position event.
 */
export function positionLag(positions: { audioMs: number; lagMs: number }[]) {
  const all = positions.map((p) => p.lagMs);
  const early = positions.filter((p) => p.audioMs < 10_000).map((p) => p.lagMs);
  return {
    positionLagP50Ms: pct(all, 0.5),
    positionLagP95Ms: pct(all, 0.95),
    positionLagMaxMs: all.length ? Math.round(Math.max(...all)) : null,
    positionLagFirst10sP95Ms: pct(early, 0.95),
    positionLagAtEndMs: positions.length ? Math.round(positions[positions.length - 1].lagMs) : null,
  };
}

/** One line per suite: the slowest real-time factor against the pass line, mistakes caught, false flags. */
export function suiteSummary(results: Record<string, unknown>[]) {
  const rtfs = results.map((r) => r.rtf).filter((x): x is number => typeof x === 'number');
  const skips = results.filter((r) => r.mode === 'latency' && typeof r.caught === 'boolean');
  const flags = results.filter((r) => r.mode === 'latency').reduce((n, r) => n + (typeof r.falseFlags === 'number' ? r.falseFlags : 0), 0);
  const ttc = skips.map((r) => r.secondsToConfirmed).filter((x): x is number => typeof x === 'number');
  const worst = rtfs.length ? Math.max(...rtfs) : null;
  return {
    runs: results.length,
    rtfWorst: worst,
    rtfPass: worst == null ? null : worst < RTF_PASS,
    caught: skips.filter((r) => r.caught).length,
    expected: skips.length,
    falseFlags: flags,
    secondsToConfirmedMax: ttc.length ? Math.max(...ttc) : null,
  };
}
