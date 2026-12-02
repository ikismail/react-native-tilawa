import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { clearTilawaAssets, defaultProviders, useTilawaModel, type UseTilawaModel } from 'react-native-tilawa';

import { BenchmarkPane } from './src/BenchmarkPane';
import { RecitePane } from './src/RecitePane';
import { Button, Card, Chip, colors, Row, styles } from './src/ui';

type Tab = 'recite' | 'bench';
type ProviderChoice = 'platform' | 'cpu';

const autorunPending = () => {
  try {
    return __DEV__ && new File(Paths.document, 'autorun.json').exists;
  } catch {
    return false;
  }
};

/** Development: autorun.json can also pick the model setup, e.g. { "suite": true, "provider": "cpu", "threads": 4 }. */
const autorunSetup = (): { provider?: ProviderChoice; threads?: number } => {
  try {
    if (!autorunPending()) return {};
    const spec = JSON.parse(new File(Paths.document, 'autorun.json').textSync());
    return {
      provider: spec.provider === 'cpu' || spec.provider === 'platform' ? spec.provider : undefined,
      threads: [1, 2, 4].includes(spec.threads) ? spec.threads : undefined,
    };
  } catch {
    return {};
  }
};

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const [tab, setTab] = useState<Tab>(() => (autorunPending() ? 'bench' : 'recite'));
  const [setup] = useState(autorunSetup);
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>(setup.provider ?? 'platform');
  const [threads, setThreads] = useState(setup.threads ?? 1);
  const providers = providerChoice === 'cpu' ? ['cpu'] : defaultProviders();
  const model = useTilawaModel({ tier: 'lite', providers, threads, withText: true });

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
        <View style={{ gap: 2 }}>
          <Text style={{ fontSize: 22, fontWeight: '800', color: colors.ink }}>Tilawa on {Platform.OS === 'ios' ? 'iOS' : 'Android'}</Text>
          <Text style={styles.small}>react-native-tilawa example · model and reference by Tilawa (tilawa.dev), CC BY 4.0</Text>
        </View>

        <ModelCard
          model={model}
          providerChoice={providerChoice}
          setProviderChoice={setProviderChoice}
          threads={threads}
          setThreads={setThreads}
          providers={providers}
        />

        <Row>
          <Chip label="Recite" selected={tab === 'recite'} onPress={() => setTab('recite')} />
          <Chip label="Benchmark" selected={tab === 'bench'} onPress={() => setTab('bench')} />
        </Row>

        {tab === 'recite' ? (
          <RecitePane tilawa={model.tilawa} text={model.text} />
        ) : (
          <BenchmarkPane tilawa={model.tilawa} loadMs={model.loadMs} providers={providers} threads={threads} />
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ModelCard(p: {
  model: UseTilawaModel;
  providerChoice: ProviderChoice;
  setProviderChoice: (c: ProviderChoice) => void;
  threads: number;
  setThreads: (n: number) => void;
  providers: string[];
}) {
  const { model } = p;
  const pr = model.progress;
  const mb = (n: number) => (n / 1e6).toFixed(1);
  let line = 'Idle';
  if (model.status === 'loading' && pr) {
    line =
      pr.stage === 'download'
        ? `${pr.fromCache ? 'Cached' : 'Downloading'} ${pr.key?.startsWith('reference') ? 'reference' : 'model'} ${mb(pr.loaded)} / ${mb(pr.total)} MB`
        : `Loading ${pr.stage} ${(pr.fraction * 100).toFixed(0)}%`;
  } else if (model.status === 'loading') line = 'Starting…';
  else if (model.status === 'ready' && model.tilawa)
    line = `Ready in ${((model.loadMs ?? 0) / 1000).toFixed(1)} s · ${model.tilawa.model.id} · ${model.tilawa.model.backend}`;
  else if (model.status === 'error') line = `Error: ${model.error?.message}`;

  return (
    <Card
      title="Model"
      right={<Text style={[styles.small, { color: model.status === 'error' ? colors.bad : colors.muted }]}>{model.status}</Text>}>
      <Text testID="model-status" style={[styles.body, model.status === 'error' && { color: colors.bad }]}>
        {line}
      </Text>
      {model.status === 'loading' && pr && (
        <View style={{ height: 6, backgroundColor: colors.line, borderRadius: 3, overflow: 'hidden' }}>
          <View style={{ height: 6, width: `${pr.fraction * 100}%`, backgroundColor: colors.accent }} />
        </View>
      )}
      <Row wrap>
        <Text style={styles.small}>Providers</Text>
        <Chip label={p.providers.length > 1 && p.providerChoice === 'platform' ? p.providers.join('+') : defaultProviders().join('+')} selected={p.providerChoice === 'platform'} onPress={() => p.setProviderChoice('platform')} />
        <Chip label="cpu" selected={p.providerChoice === 'cpu'} onPress={() => p.setProviderChoice('cpu')} />
        <Text style={styles.small}>Threads</Text>
        {[1, 2, 4].map((n) => (
          <Chip key={n} label={String(n)} selected={p.threads === n} onPress={() => p.setThreads(n)} />
        ))}
      </Row>
      <Row>
        <Button kind="secondary" title="Reload" onPress={model.reload} />
        <Button
          kind="secondary"
          title="Delete downloaded files"
          onPress={async () => {
            await clearTilawaAssets();
            model.reload();
          }}
        />
      </Row>
    </Card>
  );
}
