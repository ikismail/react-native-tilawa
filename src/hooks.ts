import type {
  CheckerEvent,
  EngineEvent,
  MemorizationPassage,
  PositionEvent,
  SessionPolicy,
  Tilawa,
  TilawaSession,
} from '@tilawa/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  getMicrophonePermissionsAsync,
  listen,
  startMicrophone,
  type Interruption,
  type Listening,
  type ListenOptions,
  type MicrophoneOptions,
  type MicrophoneState,
  type MicrophoneStream,
  type PermissionResponse,
} from './microphone';
import { ensureTilawaAssets, readReference } from './storage';
import { createNativeTilawa, type CreateNativeTilawaOptions, type NativeLoadProgress } from './tilawa';
import { pushWav, readWav, type DecodedWav, type PushWavOptions } from './wav';

/** Calls `fn` at most every `ms`, always delivering the latest value. */
function useThrottled<T>(ms: number, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState(initial);
  const latest = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef(0);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const set = useCallback(
    (v: T) => {
      latest.current = v;
      const now = Date.now();
      if (now - last.current >= ms) {
        last.current = now;
        setValue(v);
      } else if (!timer.current) {
        timer.current = setTimeout(() => {
          timer.current = null;
          last.current = Date.now();
          setValue(latest.current);
        }, ms - (now - last.current));
      }
    },
    [ms]
  );
  return [value, set];
}

// ---------------------------------------------------------------------------------------------------------------------
// useTilawaModel

export type TilawaModelStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface UseTilawaModelOptions extends Omit<CreateNativeTilawaOptions, 'signal'> {
  /** Set false to hold off loading (for example until the user opts in to a 33 MB download). Default true. */
  enabled?: boolean;
  /** Also return the Uthmani words of every ayah (from the reference Tilawa already downloads) as `text`. */
  withText?: boolean;
}

/** The Uthmani text in Tilawa's reference (Tanzil, via quran-transcript): words per ayah, as `WordRef.word` indexes them. */
export interface QuranText {
  /** Words of an ayah; `WordRef.word` is 1-based into this array. Empty when the ayah is unknown. */
  ayahWords(surah: number, ayah: number): string[];
  /** Number of ayahs in a surah. */
  ayahCount(surah: number): number;
}

function buildText(ref: { ayahs?: { s: number; a: number; w?: string[] }[] }): QuranText {
  const words = new Map<number, string[][]>();
  for (const x of ref.ayahs ?? []) {
    let s = words.get(x.s);
    if (!s) words.set(x.s, (s = []));
    s[x.a - 1] = x.w ?? [];
  }
  return {
    ayahWords: (surah, ayah) => words.get(surah)?.[ayah - 1] ?? [],
    ayahCount: (surah) => words.get(surah)?.length ?? 0,
  };
}

export interface UseTilawaModel {
  status: TilawaModelStatus;
  tilawa: Tilawa | null;
  /** With `withText`: the Quran text from the reference. */
  text: QuranText | null;
  /** Download and load progress; `stage` is `download`, `model`, `reference` or `warmup`. */
  progress: NativeLoadProgress | null;
  error: Error | null;
  /** Milliseconds from start to ready. */
  loadMs: number | null;
  /** Dispose and load again (for example after an error, or to switch providers). */
  reload(): void;
}

/**
 * Downloads (once, persistently) and loads Tilawa. The instance is disposed on unmount or when `tier`, `providers`,
 * `threads` or `assetBase` change.
 */
export function useTilawaModel(options: UseTilawaModelOptions = {}): UseTilawaModel {
  const { enabled = true, withText = false, ...rest } = options;
  const opts = useRef(rest);
  opts.current = rest;
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<Omit<UseTilawaModel, 'progress' | 'reload'>>({
    status: 'idle',
    tilawa: null,
    text: null,
    error: null,
    loadMs: null,
  });
  const [progress, setProgress] = useThrottled<NativeLoadProgress | null>(100, null);

  useEffect(() => {
    if (!enabled) return;
    const ac = new AbortController();
    let cancelled = false;
    let instance: Tilawa | null = null;
    const t0 = Date.now();
    setState({ status: 'loading', tilawa: null, text: null, error: null, loadMs: null });
    const onProgress = (p: NativeLoadProgress) => {
      if (!cancelled) setProgress(p);
      opts.current.onProgress?.(p);
    };
    (async () => {
      // Download once, read the reference once: Tilawa gets it as `reference`, the app gets its words as `text`.
      const assets = await ensureTilawaAssets({
        tier: opts.current.tier,
        storage: opts.current.storage,
        assetBase: opts.current.assetBase,
        signal: ac.signal,
        onProgress: (p) => onProgress({ stage: 'download', ...p }),
      });
      const reference = opts.current.reference ?? (await readReference(assets));
      const text = withText ? buildText(reference as any) : null;
      const t = await createNativeTilawa({ ...opts.current, storage: assets.storage, reference, signal: ac.signal, onProgress });
      return { t, text };
    })().then(
      ({ t, text }) => {
        if (cancelled) return void t.dispose();
        instance = t;
        setState({ status: 'ready', tilawa: t, text, error: null, loadMs: Date.now() - t0 });
      },
      (e) => {
        if (!cancelled) setState({ status: 'error', tilawa: null, text: null, error: e instanceof Error ? e : new Error(String(e)), loadMs: null });
      }
    );
    return () => {
      cancelled = true;
      ac.abort();
      instance?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, withText, nonce, rest.tier, rest.assetBase, rest.threads, rest.providers?.join(',')]);

  return { ...state, progress, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

// ---------------------------------------------------------------------------------------------------------------------
// useMicrophone

export type MicrophoneStatus = 'idle' | 'starting' | 'recording' | 'interrupted' | 'error';

export interface UseMicrophoneOptions extends Omit<MicrophoneOptions, 'onLevel' | 'onStateChange'> {
  /** How often `level` re-renders, ms. Default 100. */
  levelIntervalMs?: number;
}

export interface UseMicrophone {
  status: MicrophoneStatus;
  /** Latest RMS input level, dBFS. */
  level: number | null;
  /**
   * Estimated noise floor, dBFS: the 10th percentile of the last ~5 s of levels. Above about -45 dBFS the room is
   * likely too noisy for reliable checking.
   */
  noiseFloor: number | null;
  permission: PermissionResponse | null;
  error: Error | null;
  sampleRate: number | null;
  start(): Promise<void>;
  stop(): Promise<void>;
}

const FLOOR_WINDOW = 50;

/** The microphone as React state. Samples go to `onAudio`; they never pass through React state. */
export function useMicrophone(options: UseMicrophoneOptions = {}): UseMicrophone {
  const opts = useRef(options);
  opts.current = options;
  const [status, setStatus] = useState<MicrophoneStatus>('idle');
  const [error, setError] = useState<Error | null>(null);
  const [permission, setPermission] = useState<PermissionResponse | null>(null);
  const [sampleRate, setSampleRate] = useState<number | null>(null);
  const [meter, setMeter] = useThrottled<{ level: number | null; noiseFloor: number | null }>(options.levelIntervalMs ?? 100, {
    level: null,
    noiseFloor: null,
  });
  const stream = useRef<MicrophoneStream | null>(null);
  const levels = useRef<number[]>([]);

  useEffect(() => {
    getMicrophonePermissionsAsync().then(setPermission, () => {});
    return () => void stream.current?.stop();
  }, []);

  const start = useCallback(async () => {
    setStatus('starting');
    setError(null);
    levels.current = [];
    try {
      const { levelIntervalMs: _, ...native } = opts.current;
      stream.current = await startMicrophone({
        ...native,
        onAudio: (s, r) => opts.current.onAudio?.(s, r),
        onError: (m) => opts.current.onError?.(m),
        onLevel: (db) => {
          const l = levels.current;
          l.push(db);
          if (l.length > FLOOR_WINDOW) l.shift();
          const sorted = [...l].sort((a, b) => a - b);
          setMeter({ level: db, noiseFloor: l.length >= 10 ? sorted[Math.floor(sorted.length * 0.1)] : null });
        },
        onStateChange: (e) => setStatus(e.state === 'stopped' ? 'idle' : e.state),
      });
      setSampleRate(stream.current.sampleRate);
      setStatus('recording');
    } catch (e) {
      setError(e as Error);
      setStatus('error');
    } finally {
      getMicrophonePermissionsAsync().then(setPermission, () => {});
    }
  }, [setMeter]);

  const stop = useCallback(async () => {
    const s = stream.current;
    stream.current = null;
    await s?.stop();
    setStatus('idle');
  }, []);

  return { status, level: meter.level, noiseFloor: meter.noiseFloor, permission, error, sampleRate, start, stop };
}

// ---------------------------------------------------------------------------------------------------------------------
// useMemorizationSession

export type SessionStatus = 'idle' | 'listening' | 'playing' | 'ending' | 'ended' | 'error';

export interface TimedEvent {
  event: EngineEvent;
  /** `Date.now()` when the event reached JS. */
  at: number;
}

export interface UseMemorizationSessionOptions {
  policy?: SessionPolicy;
  /** Passed to the microphone when listening. */
  microphone?: Omit<ListenOptions, 'onEvents' | 'onLevel'>;
  /** How often position and checks re-render, ms. Default 100. */
  renderIntervalMs?: number;
  /** Keep every event with its arrival time in `events` (benchmarks, debugging). Default false. */
  keepEvents?: boolean;
}

export interface UseMemorizationSession {
  status: SessionStatus;
  session: TilawaSession | null;
  /** The latest `position` event. */
  position: PositionEvent | null;
  /** Every checker decision so far, latest state per mistake id, in order of first appearance. */
  checks: CheckerEvent[];
  /** `session.mistakes()`: confirmed mistakes (plus resolved ones with `countSelfCorrections`). */
  mistakes: CheckerEvent[];
  /** Input level while listening, dBFS. */
  level: number | null;
  /**
   * The microphone while listening: `interrupted` when the OS has cut the app off (a call, an assistant, the app
   * backgrounded). Its audio is not pushed meanwhile, so words said then go unheard: tell the reciter. `stopped` after
   * the take, null before listening and for WAV takes.
   */
  micState: MicrophoneState | null;
  /** Interruptions during the current take, oldest first. */
  interruptions: Interruption[];
  error: Error | null;
  /** All events with arrival times, when `keepEvents` is on. */
  events: TimedEvent[];
  /** Starts a session and the microphone. */
  startListening(): Promise<void>;
  /** Starts a session fed from a WAV file (URI or decoded) instead of the microphone. */
  startWav(wav: string | DecodedWav, options?: Omit<PushWavOptions, 'end'>): Promise<void>;
  /** Stops the input and ends the session (its open mistakes get decided). */
  stop(): Promise<void>;
  /** Disposes the session and clears state. */
  reset(): void;
}

/**
 * One memorization take at a time for `passage`: starts the session, streams the microphone (or a WAV) into it, and
 * exposes the reader's position and the mistakes as state.
 */
export function useMemorizationSession(
  tilawa: Tilawa | null,
  passage: MemorizationPassage,
  options: UseMemorizationSessionOptions = {}
): UseMemorizationSession {
  const opts = useRef(options);
  opts.current = options;
  const [status, setStatus] = useState<SessionStatus>('idle');
  const [error, setError] = useState<Error | null>(null);
  const [session, setSession] = useState<TilawaSession | null>(null);
  const interval = options.renderIntervalMs ?? 100;
  const [view, setView] = useThrottled<{ position: PositionEvent | null; checks: CheckerEvent[]; mistakes: CheckerEvent[]; events: TimedEvent[] }>(
    interval,
    { position: null, checks: [], mistakes: [], events: [] }
  );
  const [level, setLevel] = useThrottled<number | null>(interval, null);
  const [mic, setMic] = useState<{ state: MicrophoneState | null; interruptions: Interruption[] }>({ state: null, interruptions: [] });
  const live = useRef<{ session: TilawaSession; unsubscribe: () => void; mic?: Listening; abort?: AbortController } | null>(null);

  const teardown = useCallback(() => {
    const l = live.current;
    live.current = null;
    if (!l) return;
    l.abort?.abort();
    l.mic?.stop().catch(() => {});
    l.unsubscribe();
    l.session.dispose();
  }, []);

  useEffect(() => teardown, [teardown]);
  // A new model or passage invalidates the take.
  useEffect(() => {
    teardown();
    setStatus('idle');
    setSession(null);
  }, [tilawa, passage.surah, passage.fromAyah, passage.toAyah, teardown]);

  const begin = useCallback((): TilawaSession => {
    if (!tilawa) throw new Error('Tilawa is not loaded yet');
    teardown();
    setError(null);
    const s = tilawa.startMemorization(passage, opts.current.policy);
    const byId = new Map<string, CheckerEvent>();
    let position: PositionEvent | null = null;
    const events: TimedEvent[] = [];
    const unsubscribe = s.subscribe((event) => {
      if (opts.current.keepEvents) events.push({ event, at: Date.now() });
      if (event.type === 'position') position = event;
      else if (event.type === 'checker') byId.set(event.id, event);
      else return;
      setView({ position, checks: [...byId.values()], mistakes: s.mistakes(), events: opts.current.keepEvents ? [...events] : [] });
    });
    live.current = { session: s, unsubscribe };
    setMic({ state: null, interruptions: [] });
    setSession(s);
    setView({ position: null, checks: [], mistakes: [], events: [] });
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tilawa, passage.surah, passage.fromAyah, passage.toAyah, teardown, setView]);

  const fail = useCallback((e: unknown) => {
    setError(e instanceof Error ? e : new Error(String(e)));
    setStatus('error');
  }, []);

  const startListening = useCallback(async () => {
    try {
      const s = begin();
      const userMic = opts.current.microphone;
      let handle: Listening | null = null;
      const mic = await listen(s, {
        ...userMic,
        onLevel: (db) => setLevel(db),
        onPushError: fail,
        onStateChange: (e) => {
          if (live.current?.session === s) setMic({ state: e.state, interruptions: handle ? [...handle.interruptions] : [] });
          userMic?.onStateChange?.(e);
        },
      });
      handle = mic;
      if (live.current?.session === s) {
        live.current.mic = mic;
        setMic({ state: mic.interrupted ? 'interrupted' : 'recording', interruptions: [...mic.interruptions] });
      } else await mic.stop();
      setStatus('listening');
    } catch (e) {
      teardown();
      fail(e);
    }
  }, [begin, fail, setLevel, teardown]);

  const startWav = useCallback(
    async (wav: string | DecodedWav, o: Omit<PushWavOptions, 'end'> = {}) => {
      try {
        const s = begin();
        const decoded = typeof wav === 'string' ? await readWav(wav) : wav;
        const abort = new AbortController();
        if (live.current) live.current.abort = abort;
        setStatus('playing');
        await pushWav(s, decoded, { ...o, signal: abort.signal, end: false });
        if (live.current?.session !== s || abort.signal.aborted) return;
        setStatus('ending');
        await s.end();
        setStatus('ended');
      } catch (e) {
        fail(e);
      }
    },
    [begin, fail]
  );

  const stop = useCallback(async () => {
    const l = live.current;
    if (!l) return;
    setStatus('ending');
    try {
      l.abort?.abort();
      if (l.mic) await l.mic.stop();
      else if (l.session.state === 'active') await l.session.end();
      setStatus('ended');
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  const reset = useCallback(() => {
    teardown();
    setSession(null);
    setStatus('idle');
    setMic({ state: null, interruptions: [] });
    setView({ position: null, checks: [], mistakes: [], events: [] });
  }, [teardown, setView]);

  return { status, session, ...view, level, micState: mic.state, interruptions: mic.interruptions, error, startListening, startWav, stop, reset };
}
