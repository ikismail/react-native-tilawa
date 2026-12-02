import { NativeModule, requireNativeModule } from 'expo';

export type PermissionStatus = 'granted' | 'denied' | 'undetermined';

export interface PermissionResponse {
  status: PermissionStatus;
  granted: boolean;
  canAskAgain: boolean;
  expires: 'never' | number;
}

export interface NativeStartOptions {
  /** Rate the native side converts to (iOS) or records at (Android). Default 16000. */
  sampleRate?: number;
  /** iOS: frames per hardware tap buffer at the device rate. Android: frames per read at `sampleRate`. */
  bufferFrames?: number;
  /** iOS: allow Bluetooth HFP headset microphones. Default false. */
  allowBluetooth?: boolean;
  /** Android: "voice_recognition" (default, no AGC/NS by spec), "unprocessed" (where supported) or "mic". */
  source?: 'voice_recognition' | 'unprocessed' | 'mic';
}

export interface NativeStartResult {
  sampleRate: number;
  deviceSampleRate: number;
}

export interface AudioEventPayload {
  /** Little-endian Float32 PCM, base64. */
  data: string;
  frames: number;
  sampleRate: number;
}

export interface LevelEventPayload {
  /** RMS level of the last buffer, dBFS. */
  db: number;
  peakDb: number;
}

export type MicrophoneState = 'recording' | 'interrupted' | 'stopped';

export interface StateEventPayload {
  state: MicrophoneState;
  /** e.g. "interruption", "interruptionEnded", "routeChange", "mediaServicesReset", "stopped". */
  reason?: string;
  route?: string;
  input?: string;
}

export type TilawaModuleEvents = {
  onAudio: (e: AudioEventPayload) => void;
  onLevel: (e: LevelEventPayload) => void;
  onStateChange: (e: StateEventPayload) => void;
  onError: (e: { message: string }) => void;
};

export interface MemoryUsage {
  /** iOS: phys_footprint (what jetsam counts). Android: total PSS. Bytes. */
  footprint?: number;
  resident?: number;
  pss?: number;
  nativeHeap?: number;
  javaHeap?: number;
}

declare class TilawaNativeModule extends NativeModule<TilawaModuleEvents> {
  getPermissionsAsync(): Promise<PermissionResponse>;
  requestPermissionsAsync(): Promise<PermissionResponse>;
  startAsync(options: NativeStartOptions): Promise<NativeStartResult>;
  stopAsync(): Promise<void>;
  isRecording(): boolean;
  sha256FileAsync(uri: string): Promise<string>;
  getMemoryUsage(): MemoryUsage;
  getCpuTimeMs(): number;
}

export default requireNativeModule<TilawaNativeModule>('Tilawa');
