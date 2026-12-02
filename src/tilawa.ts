import type { LoadProgress, Tilawa, TierName } from '@tilawa/core';
import { createTilawa, type NativeTilawaOptions } from '@tilawa/core/react-native';
import { Platform } from 'react-native';

import { ensureTilawaAssets, readReference, type DownloadProgress, type FileModelStorage } from './storage';

export class TilawaRuntimeError extends Error {
  constructor(readonly missing: string[]) {
    super(`This JavaScript runtime lacks what Tilawa needs: ${missing.join(', ')}. Use Hermes (the default) on React Native 0.74 or newer.`);
    this.name = 'TilawaRuntimeError';
  }
}

/** What Tilawa needs from the JS runtime and is missing here. Empty when everything is in place. */
export function checkRuntime(): string[] {
  const missing: string[] = [];
  if (typeof BigInt64Array === 'undefined') missing.push('BigInt64Array');
  if (typeof BigInt === 'undefined') missing.push('BigInt');
  if (typeof Float32Array === 'undefined') missing.push('Float32Array');
  const g = globalThis as any;
  if (typeof g.__onnxruntimeBindingInstalled === 'undefined' && typeof g.OrtApi === 'undefined') {
    // onnxruntime-react-native installs its JSI binding lazily on first use; nothing to check here.
  }
  return missing;
}

/**
 * Execution providers per platform. `cpu` is always last as the fallback.
 *
 * Android uses plain CPU. On a Galaxy S23 Ultra (Android 17) the lite model ran at a real-time factor of 0.25–0.42
 * on CPU and 0.90–1.20 with NNAPI (7 suites, docs/verification.md): NNAPI was 3–4 times slower, too slow to keep up
 * with a reciter. NNAPI is also deprecated from Android 15. Pass `providers: ["nnapi", "cpu"]` to compare.
 * iOS keeps CoreML, which has not been measured on a device yet.
 */
export function defaultProviders(): string[] {
  if (Platform.OS === 'ios') return ['coreml', 'cpu'];
  return ['cpu'];
}

export interface NativeLoadProgress {
  /** `download` covers the model and reference files; the rest come from Tilawa's own `onProgress`. */
  stage: 'download' | LoadProgress['stage'];
  /** For `download`: which file. */
  key?: string;
  loaded: number;
  total: number;
  fraction: number;
  fromCache: boolean;
}

export interface CreateNativeTilawaOptions
  extends Omit<NativeTilawaOptions, 'storage' | 'pathOf' | 'tier' | 'onProgress' | 'providers'> {
  /** Default "lite" (what Tilawa's `tier: "auto"` picks on React Native). */
  tier?: TierName;
  /** Default: `createFileStorage()` in the app's document directory. */
  storage?: FileModelStorage;
  /** ONNX execution providers. Default `defaultProviders()`: `["coreml","cpu"]` on iOS, `["cpu"]` on Android. */
  providers?: string[];
  onProgress?: (p: NativeLoadProgress) => void;
}

/**
 * `createTilawa` from `@tilawa/core/react-native`, with what it needs on a phone:
 * - checks the runtime (BigInt64Array) up front with a clear error,
 * - downloads the model and reference to persistent storage with resume and a native sha256 check,
 * - loads the model from its file path (its bytes never cross into JS) and the reference from disk,
 * - picks execution providers per platform.
 */
export async function createNativeTilawa(options: CreateNativeTilawaOptions = {}): Promise<Tilawa> {
  const missing = checkRuntime();
  if (missing.length) throw new TilawaRuntimeError(missing);
  const { storage, onProgress, tier = 'lite', providers, reference, ...rest } = options;

  const assets = await ensureTilawaAssets({
    tier,
    storage,
    assetBase: rest.assetBase,
    signal: rest.signal,
    reference: !reference,
    onProgress: (p: DownloadProgress) => onProgress?.({ stage: 'download', ...p }),
  });
  const ref = reference ?? (await readReference(assets));

  return createTilawa({
    ...rest,
    tier,
    reference: ref,
    storage: assets.storage,
    pathOf: assets.storage.pathOf,
    providers: providers ?? defaultProviders(),
    onProgress: (p) => onProgress?.(p),
  });
}
