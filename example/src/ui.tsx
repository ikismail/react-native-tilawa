import type { ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';

export const colors = {
  bg: '#f4f1ea',
  card: '#ffffff',
  ink: '#1d2321',
  muted: '#6b726f',
  line: '#e3ded3',
  accent: '#1f6f5c',
  accentSoft: '#d8ebe5',
  warn: '#b7791f',
  warnSoft: '#fbefd9',
  bad: '#b42318',
  badSoft: '#fde4e1',
  ok: '#2f7d32',
};

export function Card({ title, right, children, style }: { title?: string; right?: ReactNode; children: ReactNode; style?: ViewStyle }) {
  return (
    <View style={[styles.card, style]}>
      {(title || right) && (
        <View style={styles.cardHead}>
          {title ? <Text style={styles.cardTitle}>{title}</Text> : <View />}
          {right}
        </View>
      )}
      {children}
    </View>
  );
}

export function Button({
  title,
  onPress,
  disabled,
  kind = 'primary',
  testID,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  kind?: 'primary' | 'secondary' | 'danger';
  testID?: string;
}) {
  const bg = kind === 'primary' ? colors.accent : kind === 'danger' ? colors.bad : colors.accentSoft;
  const fg = kind === 'secondary' ? colors.accent : '#fff';
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, { backgroundColor: bg, opacity: disabled ? 0.4 : pressed ? 0.8 : 1 }]}>
      <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function Chip({ label, selected, onPress }: { label: string; selected?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={[styles.chip, selected && { backgroundColor: colors.accent, borderColor: colors.accent }]}>
      <Text style={[styles.chipText, selected && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

export function Row({ children, gap = 8, wrap }: { children: ReactNode; gap?: number; wrap?: boolean }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap, flexWrap: wrap ? 'wrap' : 'nowrap' }}>{children}</View>;
}

export function Meter({ db, floor }: { db: number | null; floor: number | null }) {
  // -70 dBFS .. 0 dBFS
  const pct = db == null ? 0 : Math.max(0, Math.min(1, (db + 70) / 70));
  const noisy = floor != null && floor > -45;
  return (
    <View style={{ gap: 4 }}>
      <View style={styles.meterTrack}>
        <View style={[styles.meterFill, { width: `${pct * 100}%`, backgroundColor: pct > 0.9 ? colors.bad : colors.accent }]} />
      </View>
      <Text style={[styles.small, noisy && { color: colors.warn }]}>
        {db == null ? 'No input yet' : `Level ${db.toFixed(0)} dBFS`}
        {floor != null ? ` · noise floor ${floor.toFixed(0)} dBFS${noisy ? ' · room may be too noisy' : ''}` : ''}
      </Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: colors.line },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontSize: 15, fontWeight: '700', color: colors.ink },
  button: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
  buttonText: { fontWeight: '600', fontSize: 15 },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.line, backgroundColor: '#fff' },
  chipText: { fontSize: 13, color: colors.ink },
  small: { fontSize: 12, color: colors.muted },
  body: { fontSize: 14, color: colors.ink },
  mono: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 11, color: colors.ink },
  meterTrack: { height: 8, borderRadius: 4, backgroundColor: colors.line, overflow: 'hidden' },
  meterFill: { height: 8 },
});
