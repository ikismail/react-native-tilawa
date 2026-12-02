import type { CheckerEvent, Tilawa, WordRef } from '@tilawa/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useMemorizationSession, type QuranText, type StateEventPayload } from 'react-native-tilawa';

import { listClips, pickClip, type Clip } from './clips';
import { JUZ_30, surahByNumber } from './juz30';
import { Button, Card, Chip, colors, Meter, Row, styles } from './ui';

const CLASS_LABEL: Record<string, string> = {
  wrong_word: 'Wrong word',
  omitted_word: 'Omitted word',
  added_word: 'Added word',
  skipped_passage: 'Skipped passage',
};

const STATE_COLOR: Record<string, string> = {
  suspected: colors.warn,
  confirmed: colors.bad,
  resolved: colors.ok,
  uncertain: colors.muted,
};

export function RecitePane({ tilawa, text }: { tilawa: Tilawa | null; text: QuranText | null }) {
  const [surah, setSurah] = useState(112);
  const s = surahByNumber(surah)!;
  const [fromAyah, setFrom] = useState(1);
  const [toAyah, setTo] = useState(s.ayahs);
  const passage = useMemo(() => ({ surah, fromAyah, toAyah }), [surah, fromAyah, toAyah]);
  // Microphone state changes (interruptions, route changes, stop), newest first, for checking them on a device.
  const [micLog, setMicLog] = useState<string[]>([]);
  // Tilawa's session clock counts audio delivered to it, so it should stand still during an interruption.
  const sessionRef = useRef<{ now(): number } | null>(null);
  const microphone = useMemo(
    () => ({
      onStateChange: (e: StateEventPayload) => {
        const clock = sessionRef.current ? ` · session ${(sessionRef.current.now() / 1000).toFixed(1)} s` : '';
        const line = `${new Date().toLocaleTimeString()} ${e.state}${e.reason ? ` · ${e.reason}` : ''}${e.input ? ` · ${e.input}` : ''}${e.route ? ` · ${e.route}` : ''}${clock}`;
        console.log('[mic] ' + line);
        setMicLog((l) => [line, ...l].slice(0, 6));
      },
      onError: (message: string) => {
        console.log('[mic] error ' + message);
        setMicLog((l) => [`error · ${message}`, ...l].slice(0, 6));
      },
    }),
    []
  );
  const take = useMemorizationSession(tilawa, passage, { keepEvents: false, microphone });
  useEffect(() => {
    sessionRef.current = take.session;
  }, [take.session]);
  const cutOffMs = take.interruptions.reduce((t, i) => t + ((i.endedAt ?? Date.now()) - i.startedAt), 0);
  const [clips, setClips] = useState<Clip[]>([]);
  const [realtime, setRealtime] = useState(true);
  const busy = take.status === 'listening' || take.status === 'playing' || take.status === 'ending';

  useEffect(() => setClips(listClips()), []);

  const choose = (n: number) => {
    const next = surahByNumber(n)!;
    setSurah(n);
    setFrom(1);
    setTo(next.ayahs);
  };

  // Setting the passage re-renders and resets the take, so start the clip from an effect once the passage is in place.
  const [pending, setPending] = useState<Clip | null>(null);
  const playClip = (c: Clip) => {
    if (c.passage) {
      setSurah(c.passage.surah);
      setFrom(c.passage.fromAyah);
      setTo(c.passage.toAyah);
    }
    setPending(c);
  };
  useEffect(() => {
    if (!pending) return;
    setPending(null);
    take.startWav(pending.uri, { realtime });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, passage]);

  const pos = take.position;
  const current: WordRef | null = pos?.expected ?? pos?.observed[0]?.word ?? null;
  const mistakesAt = new Map<string, CheckerEvent>();
  for (const c of take.checks) mistakesAt.set(`${c.location.ayah}:${c.location.word}`, c);

  return (
    <View style={{ gap: 12 }}>
      <Card title="Passage">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {JUZ_30.map((x) => (
            <Chip key={x.number} label={`${x.number} ${x.name}`} selected={x.number === surah} onPress={() => !busy && choose(x.number)} />
          ))}
        </ScrollView>
        <Row>
          <Text style={styles.body}>
            {s.name} ({s.arabic}) · ayahs
          </Text>
          <Button kind="secondary" title="−" onPress={() => setFrom(Math.max(1, fromAyah - 1))} disabled={busy} />
          <Text style={styles.body}>{fromAyah}</Text>
          <Button kind="secondary" title="+" onPress={() => setFrom(Math.min(toAyah, fromAyah + 1))} disabled={busy} />
          <Text style={styles.body}>to</Text>
          <Button kind="secondary" title="−" onPress={() => setTo(Math.max(fromAyah, toAyah - 1))} disabled={busy} />
          <Text style={styles.body}>{toAyah}</Text>
          <Button kind="secondary" title="+" onPress={() => setTo(Math.min(s.ayahs, toAyah + 1))} disabled={busy} />
        </Row>
      </Card>

      <Card title="Recite" right={<Text style={styles.small}>{take.status}</Text>}>
        <Row wrap>
          {take.status === 'listening' || take.status === 'playing' ? (
            <Button testID="stop" kind="danger" title="Stop" onPress={take.stop} />
          ) : (
            <Button testID="start-mic" title="Start reciting" onPress={take.startListening} disabled={!tilawa || busy} />
          )}
          <Button kind="secondary" title="Reset" onPress={take.reset} disabled={busy} />
        </Row>
        {take.status === 'listening' && <Meter db={take.level} floor={null} />}
        {take.error && <Text style={{ color: colors.bad }}>{take.error.message}</Text>}
        {take.micState === 'interrupted' && (
          <Text style={{ color: colors.bad }}>The system has paused the microphone. What you recite now isn't heard.</Text>
        )}
        {take.micState !== 'interrupted' && take.interruptions.length > 0 && (
          <Text style={{ color: colors.warn }}>
            The microphone was paused {take.interruptions.length === 1 ? 'once' : `${take.interruptions.length} times`} ({(cutOffMs / 1000).toFixed(1)} s). Words said then weren't checked.
          </Text>
        )}
        {micLog.length > 0 && <Text style={styles.small}>Mic: {micLog.join('\n')}</Text>}
        <Text style={styles.small}>
          {pos
            ? `Tracker ${pos.state}${current ? ` · at ${current.surah}:${current.ayah}:${current.word}` : ''} · ${(pos.timeMs / 1000).toFixed(1)} s`
            : take.session
              ? 'Waiting for recitation…'
              : 'Not started'}
        </Text>
      </Card>

      <Card title="Text">
        {text ? (
          Array.from({ length: toAyah - fromAyah + 1 }, (_, i) => fromAyah + i).map((a) => (
            <Text key={a} style={{ writingDirection: 'rtl', textAlign: 'right', fontSize: 24, lineHeight: 44, color: colors.ink }}>
              {text.ayahWords(surah, a).map((w, wi) => {
                const here = current && current.ayah === a && current.word === wi + 1;
                const m = mistakesAt.get(`${a}:${wi + 1}`);
                return (
                  <Text
                    key={wi}
                    style={{
                      backgroundColor: here ? colors.accentSoft : m ? (m.state === 'confirmed' ? colors.badSoft : colors.warnSoft) : undefined,
                      color: m && m.state !== 'resolved' ? STATE_COLOR[m.state] : colors.ink,
                    }}>
                    {w}{' '}
                  </Text>
                );
              })}
              <Text style={{ fontSize: 14, color: colors.muted }}> ﴿{a}﴾</Text>
            </Text>
          ))
        ) : (
          <Text style={styles.small}>The text appears once the model and reference are loaded.</Text>
        )}
      </Card>

      <Card title={`Mistakes (${take.mistakes.length} confirmed)`}>
        {take.checks.length === 0 ? (
          <Text style={styles.small}>None so far.</Text>
        ) : (
          take.checks.map((c) => (
            <Row key={c.id}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: STATE_COLOR[c.state] }} />
              <Text testID="mistake" style={styles.body}>
                {CLASS_LABEL[c.errorClass] ?? c.errorClass} at {c.location.surah}:{c.location.ayah}:{c.location.word} · {c.state} ·{' '}
                {(c.timeMs / 1000).toFixed(1)} s · conf {c.confidence.toFixed(2)}
              </Text>
            </Row>
          ))
        )}
      </Card>

      <Card title="Test with a WAV file" right={<Chip label={realtime ? 'real time' : 'fast'} selected={realtime} onPress={() => setRealtime(!realtime)} />}>
        <Text style={styles.small}>
          Clips in Documents/wav named like 112_1-4_label.wav set the passage from their name. scripts/make-test-clips.sh builds some.
        </Text>
        {clips.map((c) => (
          <Button key={c.uri} kind="secondary" title={`▶ ${c.name}`} onPress={() => playClip(c)} disabled={!tilawa || busy} />
        ))}
        <Row>
          <Button kind="secondary" title="Pick a WAV…" onPress={async () => (await pickClip().then((c) => c && playClip(c)))} disabled={!tilawa || busy} />
          <Button kind="secondary" title="Rescan" onPress={() => setClips(listClips())} />
        </Row>
      </Card>
    </View>
  );
}
