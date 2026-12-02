import { Directory, File, Paths } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';

/**
 * Test recordings. The example ships none (recitation audio has its own licences); `scripts/make-test-clips.sh`
 * builds some and copies them into the app's `Documents/wav/` folder on a simulator or emulator. Name a clip
 * `<surah>_<fromAyah>-<toAyah>_<label>.wav` and the app picks the passage from the name.
 */
export interface Clip {
  uri: string;
  name: string;
  passage: { surah: number; fromAyah: number; toAyah: number } | null;
}

export function parsePassage(name: string): Clip['passage'] {
  const m = /^(\d{1,3})_(\d{1,3})-(\d{1,3})/.exec(name);
  return m ? { surah: +m[1], fromAyah: +m[2], toAyah: +m[3] } : null;
}

export const clipsDir = () => new Directory(Paths.document, 'wav');

export function listClips(): Clip[] {
  const dir = clipsDir();
  if (!dir.exists) return [];
  return dir
    .list()
    .filter((e): e is File => e instanceof File && /\.wav$/i.test(e.name))
    .map((f) => ({ uri: f.uri, name: f.name, passage: parsePassage(f.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function pickClip(): Promise<Clip | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ['audio/wav', 'audio/x-wav', 'audio/*'], copyToCacheDirectory: true });
  if (r.canceled || !r.assets?.[0]) return null;
  const a = r.assets[0];
  return { uri: a.uri, name: a.name, passage: parsePassage(a.name) };
}
