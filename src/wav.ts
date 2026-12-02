import type { EngineEvent, TilawaSession } from '@tilawa/core';
import { File } from 'expo-file-system';

export interface DecodedWav {
  sampleRate: number;
  /** Mono, [-1, 1]. Multichannel files are averaged. */
  samples: Float32Array;
  durationMs: number;
}

/** PCM WAV (8/16/24/32-bit integer, 32/64-bit float, WAVE_FORMAT_EXTENSIBLE) to mono floats. */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let data: { offset: number; size: number } | null = null;
  for (let o = 12; o + 8 <= bytes.length; ) {
    const id = tag(o);
    const size = dv.getUint32(o + 4, true);
    if (id === 'fmt ') {
      let format = dv.getUint16(o + 8, true);
      if (format === 0xfffe && size >= 40) format = dv.getUint16(o + 32, true);
      fmt = { format, channels: dv.getUint16(o + 10, true), rate: dv.getUint32(o + 12, true), bits: dv.getUint16(o + 22, true) };
    } else if (id === 'data') {
      data = { offset: o + 8, size: Math.min(size, bytes.length - o - 8) };
      break;
    }
    o += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV is missing its fmt or data chunk');
  const { format, channels, rate, bits } = fmt;
  const bps = bits >> 3;
  const frames = Math.floor(data.size / (bps * channels));
  const out = new Float32Array(frames);
  const read = (p: number): number => {
    if (format === 3) return bits === 64 ? dv.getFloat64(p, true) : dv.getFloat32(p, true);
    if (format !== 1) throw new Error(`Unsupported WAV format ${format}`);
    switch (bits) {
      case 8:
        return (bytes[p] - 128) / 128;
      case 16:
        return dv.getInt16(p, true) / 32768;
      case 24: {
        const v = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16);
        return ((v << 8) >> 8) / 8388608;
      }
      case 32:
        return dv.getInt32(p, true) / 2147483648;
      default:
        throw new Error(`Unsupported WAV bit depth ${bits}`);
    }
  };
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    const base = data.offset + i * bps * channels;
    for (let c = 0; c < channels; c++) sum += read(base + c * bps);
    out[i] = sum / channels;
  }
  return { sampleRate: rate, samples: out, durationMs: (frames / rate) * 1000 };
}

/** Reads and decodes a WAV from a `file://` URI (for example from expo-document-picker or a bundled asset). */
export async function readWav(uri: string): Promise<DecodedWav> {
  return decodeWav(await new File(uri).bytes());
}

export interface PushWavOptions {
  /** Pace pushes like a live microphone (default true). False pushes as fast as the model takes them. */
  realtime?: boolean;
  /** Chunk size, ms. Default 100, about what the native microphone delivers. */
  chunkMs?: number;
  signal?: AbortSignal;
  /** Called once per chunk with the audio position, ms. */
  onChunk?: (positionMs: number, samples: Float32Array) => void;
  /** End the session after the last chunk (default true). */
  end?: boolean;
}

/**
 * Feeds decoded audio into a session in microphone-sized chunks, so a WAV file can stand in for a reciter.
 * Resolves with the session's final events when `end` is true.
 */
export async function pushWav(session: TilawaSession, wav: DecodedWav, o: PushWavOptions = {}): Promise<EngineEvent[]> {
  const chunk = Math.max(1, Math.round((wav.sampleRate * (o.chunkMs ?? 100)) / 1000));
  const start = Date.now();
  for (let i = 0; i < wav.samples.length; i += chunk) {
    if (o.signal?.aborted || session.state !== 'active') break;
    const part = wav.samples.subarray(i, Math.min(i + chunk, wav.samples.length));
    const pos = (i / wav.sampleRate) * 1000;
    o.onChunk?.(pos, part);
    if (o.realtime === false) {
      await session.pushAudio(part, wav.sampleRate);
    } else {
      session.pushAudio(part, wav.sampleRate).catch(() => {});
      const due = start + pos + (part.length / wav.sampleRate) * 1000;
      const wait = due - Date.now();
      if (wait > 0) await new Promise<void>((r) => setTimeout(r, wait));
    }
  }
  if (o.end === false || session.state !== 'active') return [];
  return session.end();
}
