import {
  DEFAULTS,
  MODEL_REGISTRY,
  ModelIntegrityError,
  REFERENCES,
  withBase,
  type ModelStorage,
  type ModelTier,
  type ReferenceAssetV3,
  type ReferenceAsset,
  type TierName,
} from '@tilawa/core';
import { Directory, File, Paths } from 'expo-file-system';

import Native from './TilawaModule';

/** `ModelStorage` plus what `@tilawa/core/react-native` uses to skip reading a cached model into JS. */
export interface FileModelStorage extends ModelStorage {
  size(key: string): Promise<number | null>;
  /** Absolute filesystem path for a key (no `file://`). Pass it to `createTilawa` as `pathOf`. */
  pathOf(key: string): string;
  /** The directory everything is kept in. */
  readonly directory: Directory;
}

/**
 * Keys look like `tilawa-v2-lite-c16-l128-int8@1/model.onnx` or `reference/ref-v3.json`. One flat file per key, with a
 * reversible escape that keeps names free of characters a file URI would percent-encode (onnxruntime-react-native
 * strips `file://` but does not decode the rest).
 */
const ESC: Record<string, string> = { _: '_u', '/': '_s', '@': '_a' };
const UNESC: Record<string, string> = { u: '_', s: '/', a: '@' };
const fileName = (key: string) => key.replace(/[_/@]/g, (c) => ESC[c]);
const keyOf = (name: string) => name.replace(/_([usa])/g, (_, c: string) => UNESC[c]);
/** A plain filesystem path from a `file://` URI. */
export const pathFromUri = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, ''));
const PARTIAL = '.partial';

/**
 * A persistent `ModelStorage` on expo-file-system. Files live in `Paths.document/tilawa` by default, so the OS does not
 * clear them under storage pressure the way it may clear the cache directory.
 */
export function createFileStorage(directory?: Directory | string): FileModelStorage {
  const dir =
    directory instanceof Directory ? directory : directory ? new Directory(directory) : new Directory(Paths.document, 'tilawa');
  const ensure = () => {
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  };
  const file = (key: string) => new File(dir, fileName(key));
  return {
    directory: dir,
    async get(key) {
      const f = file(key);
      return f.exists ? f.bytes() : null;
    },
    async put(key, bytes) {
      ensure();
      const f = file(key);
      const tmp = new File(dir, fileName(key) + PARTIAL);
      if (tmp.exists) tmp.delete();
      tmp.create();
      // File.write is async from SDK 58: without the await, the move below can race the write.
      await tmp.write(bytes);
      if (f.exists) f.delete();
      tmp.move(f);
    },
    async delete(key) {
      const f = file(key);
      if (f.exists) f.delete();
    },
    async keys() {
      if (!dir.exists) return [];
      return dir
        .list()
        .filter((e): e is File => e instanceof File && !e.name.endsWith(PARTIAL))
        .map((f) => keyOf(f.name));
    },
    async size(key) {
      const f = file(key);
      return f.exists ? f.size : null;
    },
    pathOf(key) {
      return pathFromUri(file(key).uri);
    },
  };
}

export interface DownloadProgress {
  /** Which file. */
  key: string;
  loaded: number;
  total: number;
  fraction: number;
  /** True when the file was already complete on disk. */
  fromCache: boolean;
}

export interface DownloadFileOptions {
  url: string;
  bytes: number;
  sha256: string;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
  /** Bytes per HTTP range request. Each finished chunk is kept on disk, so an interrupted download resumes from it. */
  chunkBytes?: number;
}

const DEFAULT_CHUNK = 4 * 1024 * 1024;

/**
 * Downloads `url` into `storage` at `key`, resuming from whatever earlier attempts left on disk, then checks length
 * and sha256 natively (no bytes cross into JS for the check). Resolves once the file is in place.
 */
export function downloadToStorage(storage: FileModelStorage, key: string, o: DownloadFileOptions): Promise<'cached' | 'downloaded'> {
  // One download per file at a time: a second caller (a remount, a reload) waits, then finds the file complete.
  return withLock(storage.pathOf(key), () => download(storage, key, o));
}

const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  locks.set(id, run);
  try {
    return await run;
  } finally {
    if (locks.get(id) === run) locks.delete(id);
  }
}

async function download(storage: FileModelStorage, key: string, o: DownloadFileOptions): Promise<'cached' | 'downloaded'> {
  const dir = storage.directory;
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const final = new File(dir, fileName(key));
  if (final.exists && sizeOf(final) === o.bytes) {
    o.onProgress?.(o.bytes, o.bytes);
    return 'cached';
  }
  if (final.exists) final.delete();

  const partial = new File(dir, fileName(key) + PARTIAL);
  if (partial.exists && sizeOf(partial) > o.bytes) partial.delete();
  if (!partial.exists) partial.create();
  const chunkBytes = o.chunkBytes ?? DEFAULT_CHUNK;
  let offset = sizeOf(partial);
  o.onProgress?.(offset, o.bytes);

  while (offset < o.bytes) {
    if (o.signal?.aborted) throw abortError();
    const end = Math.min(offset + chunkBytes, o.bytes) - 1;
    const chunk = new File(Paths.cache, `tilawa-${fileName(key)}-${offset}.chunk`);
    if (chunk.exists) chunk.delete();
    const base = offset;
    await File.downloadFileAsync(o.url, chunk, {
      headers: { Range: `bytes=${offset}-${end}`, 'Accept-Encoding': 'identity' },
      idempotent: true,
      signal: o.signal,
      onProgress: (p) => o.onProgress?.(base + p.bytesWritten, o.bytes),
    });
    if (o.signal?.aborted) {
      chunk.delete();
      throw abortError();
    }
    const got = sizeOf(chunk);
    if (got === o.bytes && offset === 0 && end !== o.bytes - 1) {
      // The server ignored the range and sent the whole file.
      chunk.move(partial);
      offset = got;
      break;
    }
    if (got !== end - offset + 1) {
      chunk.delete();
      throw new ModelIntegrityError(`Range ${offset}-${end} of ${o.url}: got ${got} bytes, expected ${end - offset + 1}`);
    }
    if (sizeOf(partial) !== base) {
      // Something else wrote to the partial file since this chunk started: start over rather than corrupt it.
      chunk.delete();
      partial.delete();
      partial.create();
      offset = 0;
      continue;
    }
    // File.write is async from SDK 58. Unawaited, the last chunk was still being appended when the size check ran.
    await partial.write(await chunk.bytes(), { append: true });
    chunk.delete();
    offset = base + got;
    o.onProgress?.(offset, o.bytes);
  }

  const size = sizeOf(partial);
  if (size !== o.bytes) {
    partial.delete();
    throw new ModelIntegrityError(`Truncated ${key}: ${size} of ${o.bytes} bytes`);
  }
  const digest = await Native.sha256FileAsync(partial.uri);
  if (digest !== o.sha256) {
    partial.delete();
    throw new ModelIntegrityError(`Checksum mismatch for ${key}: ${digest}`);
  }
  partial.move(final);
  return 'downloaded';
}

/** Size from a fresh File instance, so no cached attributes are read. */
const sizeOf = (f: File) => {
  const fresh = new File(f.uri);
  return fresh.exists ? fresh.size : 0;
};

function abortError() {
  const e = new Error('The download was aborted');
  e.name = 'AbortError';
  return e;
}

export interface EnsureAssetsOptions {
  /** Default "lite": what `tier: "auto"` picks on React Native. */
  tier?: TierName;
  /** Mirror of https://tilawa.dev/v2/. */
  assetBase?: string;
  storage?: FileModelStorage;
  onProgress?: (p: DownloadProgress) => void;
  signal?: AbortSignal;
  /** Also download the reference (8.5 MB). Default true. */
  reference?: boolean;
}

export interface TilawaAssets {
  storage: FileModelStorage;
  tier: ModelTier;
  modelKey: string;
  /** Filesystem path of the model. */
  modelPath: string;
  referenceKey: string;
  /** Filesystem path of the reference. */
  referencePath: string;
}

export const modelKeyOf = (t: ModelTier) => `${t.id}@${t.version}/${t.manifest.file}`;

/**
 * Makes sure the model tier and its reference are on disk, verified. Downloads what is missing (with resume), and
 * deletes older versions of the same model. Safe to call on every launch: a complete cache costs two `stat`s.
 */
export async function ensureTilawaAssets(o: EnsureAssetsOptions = {}): Promise<TilawaAssets> {
  const storage = o.storage ?? createFileStorage();
  const base = (o.assetBase ?? DEFAULTS.assetBase).replace(/\/?$/, '/');
  const registry = withBase(MODEL_REGISTRY, base);
  const tierName = o.tier ?? 'lite';
  const tier = registry.tiers.find((t) => t.tier === tierName);
  if (!tier) throw new Error(`No ${tierName} tier in the model registry`);
  const ref = REFERENCES[tier.manifest.inventory as keyof typeof REFERENCES];
  if (!ref) throw new Error(`No reference for model inventory ${tier.manifest.inventory}`);
  const modelKey = modelKeyOf(tier);

  const jobs: { key: string; url: string; bytes: number; sha256: string }[] = [
    { key: modelKey, url: tier.base + tier.manifest.file, bytes: tier.bytes, sha256: tier.sha256 },
  ];
  if (o.reference !== false) jobs.push({ key: ref.path, url: base + ref.path, bytes: ref.bytes, sha256: ref.sha256 });

  // Sequential: one connection is as fast on a phone, and progress is easier to read.
  for (const j of jobs) {
    const result = await downloadToStorage(storage, j.key, {
      url: j.url,
      bytes: j.bytes,
      sha256: j.sha256,
      signal: o.signal,
      onProgress: (loaded, total) =>
        o.onProgress?.({ key: j.key, loaded, total, fraction: total > 0 ? Math.min(1, loaded / total) : 1, fromCache: false }),
    });
    if (result === 'cached') o.onProgress?.({ key: j.key, loaded: j.bytes, total: j.bytes, fraction: 1, fromCache: true });
  }

  // Older versions of this model id are stale once the new one is in (same rule as Tilawa's fetchModel).
  for (const k of await storage.keys()) {
    if (k !== modelKey && k.startsWith(`${tier.id}@`)) await storage.delete(k);
  }

  return { storage, tier, modelKey, modelPath: storage.pathOf(modelKey), referenceKey: ref.path, referencePath: storage.pathOf(ref.path) };
}

/** Reads and parses the reference natively decoded as text, avoiding a TextDecoder pass over 8.5 MB in JS. */
export async function readReference(assets: TilawaAssets): Promise<ReferenceAsset | ReferenceAssetV3> {
  const f = new File(assets.storage.directory, fileName(assets.referenceKey));
  return JSON.parse(await f.text());
}

/** Removes every downloaded model and reference, and partial downloads. */
export async function clearTilawaAssets(storage: FileModelStorage = createFileStorage()) {
  if (storage.directory.exists) storage.directory.delete();
}
