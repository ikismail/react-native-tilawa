import type { EngineEvent, TilawaSession } from '@tilawa/core';

import { base64ToFloat32 } from './base64';
import Native, {
  type MicrophoneState,
  type NativeStartOptions,
  type PermissionResponse,
  type StateEventPayload,
} from './TilawaModule';

export type { MicrophoneState, PermissionResponse, StateEventPayload };

export class MicrophoneError extends Error {
  constructor(
    readonly reason: 'denied' | 'unavailable' | 'busy',
    message: string
  ) {
    super(message);
    this.name = 'MicrophoneError';
  }
}

export interface MicrophoneOptions extends NativeStartOptions {
  /** Mono Float32 samples in [-1, 1] at `sampleRate`, about every 40–100 ms. */
  onAudio?: (samples: Float32Array, sampleRate: number) => void;
  /** RMS input level of each buffer, in dBFS. */
  onLevel?: (db: number, peakDb: number) => void;
  /** Interruptions (calls, Siri, other apps), route changes, stop. */
  onStateChange?: (e: StateEventPayload) => void;
  onError?: (message: string) => void;
}

export interface MicrophoneStream {
  /** The rate `onAudio` delivers. */
  readonly sampleRate: number;
  /** The hardware rate before conversion (iOS), or the record rate (Android). */
  readonly deviceSampleRate: number;
  stop(): Promise<void>;
}

export function getMicrophonePermissionsAsync(): Promise<PermissionResponse> {
  return Native.getPermissionsAsync();
}

export function requestMicrophonePermissionsAsync(): Promise<PermissionResponse> {
  return Native.requestPermissionsAsync();
}

let active: { stop: () => Promise<void> } | null = null;

/**
 * Opens the microphone: mono Float32 at 16 kHz (by default), with echo cancellation, noise suppression and AGC off.
 * Asks for permission if it hasn't been decided. Only one stream runs at a time; starting another stops the first.
 */
export async function startMicrophone(options: MicrophoneOptions = {}): Promise<MicrophoneStream> {
  let perm = await Native.getPermissionsAsync();
  if (perm.status === 'undetermined') perm = await Native.requestPermissionsAsync();
  if (!perm.granted) throw new MicrophoneError('denied', 'Microphone permission was denied');
  if (active) await active.stop();

  const { onAudio, onLevel, onStateChange, onError, ...native } = options;
  const subs = [
    onAudio && Native.addListener('onAudio', (e) => onAudio(base64ToFloat32(e.data), e.sampleRate)),
    onLevel && Native.addListener('onLevel', (e) => onLevel(e.db, e.peakDb)),
    onStateChange && Native.addListener('onStateChange', onStateChange),
    onError && Native.addListener('onError', (e) => onError(e.message)),
  ].filter(Boolean) as { remove(): void }[];

  let result;
  try {
    result = await Native.startAsync({ sampleRate: 16000, ...native });
  } catch (e: any) {
    subs.forEach((s) => s.remove());
    const reason = String(e?.code ?? '').endsWith('DENIED') ? 'denied' : 'unavailable';
    throw new MicrophoneError(reason, e?.message ?? String(e));
  }

  let stopped = false;
  const handle = {
    sampleRate: result.sampleRate,
    deviceSampleRate: result.deviceSampleRate,
    async stop() {
      if (stopped) return;
      stopped = true;
      if (active === handle) active = null;
      try {
        await Native.stopAsync();
      } finally {
        // Let the last native events drain before unsubscribing.
        setTimeout(() => subs.forEach((s) => s.remove()), 0);
      }
    },
  };
  active = handle;
  return handle;
}

/** A stretch of the take when the OS cut the app off from the microphone (a call, an assistant, the app backgrounded). */
export interface Interruption {
  /** `Date.now()` when the microphone reported `interrupted`. */
  startedAt: number;
  /** `Date.now()` when it reported `recording` or `stopped` again; null while it lasts. */
  endedAt: number | null;
  /** The native reason, e.g. "interruption". */
  reason?: string;
}

export interface ListenOptions extends Omit<MicrophoneOptions, 'onAudio'> {
  /** Also receive the microphone's samples, including any silenced ones during an interruption. */
  onAudio?: (samples: Float32Array, sampleRate: number) => void;
  /**
   * Push audio into the session during an interruption too. Default false: the OS delivers silence then, and dropping
   * it makes the gap look like a pause to Tilawa (its clock counts delivered audio, as with VAD gating) rather than a
   * stretch of zeros. Words said meanwhile are never heard either way, so tell the reciter: see `interruptions`.
   */
  keepInterruptedAudio?: boolean;
  /** The events each push produced. `session.subscribe` is usually simpler. */
  onEvents?: (events: EngineEvent[]) => void;
  /** A failed push (inference error). Default: logged, except after the session ended. */
  onPushError?: (e: unknown) => void;
}

export interface Listening {
  readonly sampleRate: number;
  readonly deviceSampleRate: number;
  /** True while the OS has the microphone silenced. */
  readonly interrupted: boolean;
  /** Every interruption so far, oldest first. */
  readonly interruptions: readonly Interruption[];
  /** Stops the microphone, then ends the session: its final events. Idempotent. */
  stop(): Promise<EngineEvent[]>;
}

/**
 * The React Native counterpart of Tilawa's web `tilawa.listen(session)`: microphone → `session.pushAudio`.
 * `stop()` stops the microphone, waits for queued audio, then calls `session.end()` and resolves with its events.
 */
export async function listen(session: TilawaSession, options: ListenOptions = {}): Promise<Listening> {
  const { onEvents, onPushError, onAudio, onStateChange, keepInterruptedAudio = false, ...rest } = options;
  let interrupted = false;
  const interruptions: Interruption[] = [];
  const mic = await startMicrophone({
    ...rest,
    onStateChange: (e) => {
      if (e.state === 'interrupted' && !interrupted) {
        interrupted = true;
        interruptions.push({ startedAt: Date.now(), endedAt: null, reason: e.reason });
      } else if (e.state !== 'interrupted' && interrupted) {
        interrupted = false;
        interruptions[interruptions.length - 1].endedAt = Date.now();
      }
      onStateChange?.(e);
    },
    onAudio: (samples, rate) => {
      onAudio?.(samples, rate);
      if (session.state !== 'active') return;
      if (interrupted && !keepInterruptedAudio) return;
      session.pushAudio(samples, rate).then(onEvents, (e) => {
        if (session.state === 'active' || session.state === 'ending') (onPushError ?? console.warn)(e);
      });
    },
  });
  let ending: Promise<EngineEvent[]> | null = null;
  return {
    sampleRate: mic.sampleRate,
    deviceSampleRate: mic.deviceSampleRate,
    get interrupted() {
      return interrupted;
    },
    interruptions,
    stop() {
      ending ??= (async () => {
        await mic.stop();
        if (session.state === 'active') return session.end();
        return [];
      })();
      return ending;
    },
  };
}
