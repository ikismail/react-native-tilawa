/**
 * Expo config plugin for react-native-tilawa.
 *
 * - Microphone permission strings (iOS `NSMicrophoneUsageDescription`, Android `RECORD_AUDIO`).
 * - The four fixes `onnxruntime-react-native` 1.24.3 needs to build and load on React Native 0.88 / Expo SDK 58, as
 *   documented in Tilawa's docs/support.md ("Building onnxruntime-react-native 1.24.3"). Tilawa's reference app applies
 *   them from its own `plugins/with-ort.js`; this plugin does the same, without patching node_modules.
 * - A fifth, for Google Play: build ORT's JSI library with 16 KB-aligned pages.
 *
 * Every fix defaults to "auto": it is applied only while the installed packages still show the problem, so each one
 * switches itself off once upstream fixes it. Pass `true` to force a fix on, or `false` to turn it off.
 */
import {
  AndroidConfig,
  ConfigPlugin,
  createRunOncePlugin,
  withDangerousMod,
  withInfoPlist,
  withMainApplication,
  withProjectBuildGradle,
} from 'expo/config-plugins';
import fs from 'fs';
import path from 'path';

type Toggle = boolean | 'auto';

export interface TilawaPluginProps {
  /** iOS microphone prompt. Set `false` to leave `NSMicrophoneUsageDescription` alone. */
  microphonePermission?: string | false;
  ort?: {
    /** Fix 1, iOS: pin the `onnxruntime-c` pod to a hash-checked mirror of the 1.24.3 archive (upstream host 404s). */
    iosPodMirror?: Toggle;
    /** Fix 2, iOS: declare `RCTCxxBridge` for OnnxruntimeModule.mm on React Native 0.88+. */
    iosCxxBridgeShim?: Toggle;
    /** Fix 3, Android: `VersionNumber` on Gradle 9, and pin `onnxruntime-android` to the JS package's version. */
    androidGradle?: Toggle;
    /** Fix 4, Android: register `OnnxruntimePackage`, which Expo autolinking leaves out because of `unimodule.json`. */
    androidRegisterPackage?: Toggle;
    /** Fix 5, Android: build `libonnxruntimejsi.so` 16 KB page-aligned, which Google Play requires for Android 15+. */
    android16KbPages?: Toggle;
  };
}

const pkg = require('../../package.json');

const DEFAULT_MIC = 'Allow $(PRODUCT_NAME) to use the microphone to listen to your recitation.';
const ORT = 'onnxruntime-react-native';
const MIRRORED_ORT_C = new Set(['1.24.3']);
const ASSETS = path.join(__dirname, '..', 'ort');
const IOS_DIR = 'tilawa-ort';

function resolvePackageDir(projectRoot: string, name: string): string | null {
  try {
    return path.dirname(require.resolve(`${name}/package.json`, { paths: [projectRoot] }));
  } catch {
    return null;
  }
}

function readIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function log(msg: string) {
  // Shown during `expo prebuild`; keeps it obvious which fixes are still applied.
  console.log(`› react-native-tilawa: ${msg}`);
}

/** What the installed packages need. Each check looks for the problem itself, not just a version number. */
export function detectOrtNeeds(projectRoot: string) {
  const ortDir = resolvePackageDir(projectRoot, ORT);
  if (!ortDir) return null;
  const ortVersion: string = JSON.parse(fs.readFileSync(path.join(ortDir, 'package.json'), 'utf8')).version;
  const rnDir = resolvePackageDir(projectRoot, 'react-native');

  const moduleMm = readIfExists(path.join(ortDir, 'ios', 'OnnxruntimeModule.mm')) ?? '';
  const rnDeclaresCxxBridge = rnDir
    ? ['React/Base/RCTBridge+Private.h', 'React/CxxBridge/RCTCxxBridge.h', 'React/CxxBridge/RCTCxxBridge.mm'].some((f) =>
        /@interface\s+RCTCxxBridge\b/.test(readIfExists(path.join(rnDir, f)) ?? '')
      )
    : true;

  const gradle = readIfExists(path.join(ortDir, 'android', 'build.gradle')) ?? '';
  const cmake = readIfExists(path.join(ortDir, 'android', 'CMakeLists.txt')) ?? '';

  return {
    ortVersion,
    iosPodMirror: MIRRORED_ORT_C.has(ortVersion),
    iosCxxBridgeShim: /RCTCxxBridge/.test(moduleMm) && !rnDeclaresCxxBridge,
    androidVersionNumber: /\bVersionNumber\b/.test(gradle),
    androidFloatingOrt: /onnxruntime-android[^"']*:latest\.integration/.test(gradle),
    androidRegisterPackage: fs.existsSync(path.join(ortDir, 'unimodule.json')),
    // NDK r27 (React Native 0.88's) still links with 4 KB pages unless asked; ORT's build doesn't ask.
    android16KbPages: !/ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES|max-page-size=16384/.test(gradle + cmake),
  };
}

/**
 * Replaces (or removes, when `newSrc` is empty) a tagged block placed `offset` lines after the first line matching
 * `anchor`. Idempotent across repeated prebuilds.
 */
export function mergeContents(o: { src: string; tag: string; newSrc: string; anchor: RegExp; offset: number; comment: string }) {
  const begin = `${o.comment} @generated begin ${o.tag}`;
  const end = `${o.comment} @generated end ${o.tag}`;
  const lines = o.src.split('\n');
  const b = lines.findIndex((l) => l.trim() === begin);
  const e = lines.findIndex((l) => l.trim() === end);
  if (b !== -1 && e > b) lines.splice(b, e - b + 1);
  if (o.newSrc) {
    const a = lines.findIndex((l) => o.anchor.test(l));
    if (a === -1) throw new Error(`react-native-tilawa: cannot find ${o.anchor} to add ${o.tag}`);
    const indent = (lines[a + o.offset] ?? lines[a]).match(/^\s*/)?.[0] ?? '';
    lines.splice(a + o.offset, 0, indent + begin, o.newSrc, indent + end);
  }
  return { contents: lines.join('\n') };
}

const on = (t: Toggle | undefined, detected: boolean) => (t === undefined || t === 'auto' ? detected : t);

const withIosOrtFixes: ConfigPlugin<TilawaPluginProps> = (config, props) =>
  withDangerousMod(config, [
    'ios',
    (config) => {
      const { projectRoot, platformProjectRoot } = config.modRequest;
      const needs = detectOrtNeeds(projectRoot);
      if (!needs) return config;
      const mirror = on(props.ort?.iosPodMirror, needs.iosPodMirror);
      const shim = on(props.ort?.iosCxxBridgeShim, needs.iosCxxBridgeShim);
      const podfilePath = path.join(platformProjectRoot, 'Podfile');
      let podfile = fs.readFileSync(podfilePath, 'utf8');
      const dir = path.join(platformProjectRoot, IOS_DIR);
      fs.mkdirSync(dir, { recursive: true });

      if (mirror) {
        const spec = path.join(ASSETS, `onnxruntime-c-${needs.ortVersion}.podspec.json`);
        if (!fs.existsSync(spec)) {
          throw new Error(
            `react-native-tilawa: no onnxruntime-c mirror podspec for ${needs.ortVersion}. Set ort.iosPodMirror to false.`
          );
        }
        fs.copyFileSync(spec, path.join(dir, 'onnxruntime-c.podspec.json'));
        log(`iOS fix 1: onnxruntime-c ${needs.ortVersion} from a sha256-pinned mirror`);
      }
      podfile = mergeContents({
        src: podfile,
        tag: 'react-native-tilawa-ort-pod-mirror',
        newSrc: mirror ? `  pod 'onnxruntime-c', :podspec => File.join(__dir__, '${IOS_DIR}', 'onnxruntime-c.podspec.json')` : '',
        anchor: /use_expo_modules!/,
        offset: 1,
        comment: '#',
      }).contents;

      if (shim) {
        fs.copyFileSync(path.join(ASSETS, 'ort-rn-compat.h'), path.join(dir, 'ort-rn-compat.h'));
        log('iOS fix 2: RCTCxxBridge declaration for OnnxruntimeModule.mm');
      }
      podfile = mergeContents({
        src: podfile,
        tag: 'react-native-tilawa-ort-cxxbridge',
        newSrc: shim
          ? [
              `    installer.pods_project.targets.select { |t| t.name == '${ORT}' }.each do |t|`,
              `      t.build_configurations.each do |c|`,
              `        c.build_settings['OTHER_CFLAGS'] = "$(inherited) -include #{File.join(__dir__, '${IOS_DIR}', 'ort-rn-compat.h')}"`,
              `      end`,
              `    end`,
            ].join('\n')
          : '',
        anchor: /post_install do \|installer\|/,
        offset: 1,
        comment: '#',
      }).contents;

      fs.writeFileSync(podfilePath, podfile);
      return config;
    },
  ]);

const withAndroidOrtFixes: ConfigPlugin<TilawaPluginProps> = (config, props) => {
  config = withProjectBuildGradle(config, (config) => {
    const needs = detectOrtNeeds(config.modRequest.projectRoot);
    if (!needs || config.modResults.language !== 'groovy') return config;
    const gradleFix = on(props.ort?.androidGradle, needs.androidVersionNumber || needs.androidFloatingOrt);
    const pages = on(props.ort?.android16KbPages, needs.android16KbPages);
    const lines: string[] = [];
    if (gradleFix || pages) lines.push(`subprojects { p ->`, `  if (p.name == '${ORT}') {`);
    if (gradleFix) {
      if (props.ort?.androidGradle === true || needs.androidVersionNumber) {
        lines.push(`    p.ext.VersionNumber = org.gradle.util.internal.VersionNumber`);
      }
      lines.push(
        `    p.configurations.configureEach { resolutionStrategy.force 'com.microsoft.onnxruntime:onnxruntime-android:${needs.ortVersion}' }`
      );
      log(`Android fix 3: Gradle 9 VersionNumber, onnxruntime-android pinned to ${needs.ortVersion}`);
    }
    if (pages) {
      // Runs when ORT applies the Android plugin, before its own android {} block, whose arguments add to this one.
      lines.push(
        `    p.plugins.withId('com.android.library') {`,
        `      p.android.defaultConfig.externalNativeBuild.cmake.arguments '-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON'`,
        `    }`
      );
      log('Android fix 5: libonnxruntimejsi.so built with 16 KB pages');
    }
    if (gradleFix || pages) lines.push(`  }`, `}`);
    config.modResults.contents = mergeContents({
      src: config.modResults.contents,
      tag: 'react-native-tilawa-ort-gradle',
      newSrc: lines.join('\n'),
      anchor: /^allprojects\s*\{/m,
      offset: 0,
      comment: '//',
    }).contents;
    return config;
  });

  config = withMainApplication(config, (config) => {
    const needs = detectOrtNeeds(config.modRequest.projectRoot);
    if (!needs) return config;
    const apply = on(props.ort?.androidRegisterPackage, needs.androidRegisterPackage);
    const kotlin = config.modResults.language === 'kt';
    if (apply) log('Android fix 4: registering OnnxruntimePackage');
    config.modResults.contents = mergeContents({
      src: config.modResults.contents,
      tag: 'react-native-tilawa-ort-package',
      newSrc: apply ? (kotlin ? `          add(ai.onnxruntime.reactnative.OnnxruntimePackage())` : `      packages.add(new ai.onnxruntime.reactnative.OnnxruntimePackage());`) : '',
      anchor: kotlin ? /PackageList\(this\)\.packages\.apply\s*\{/ : /new PackageList\(this\)\.getPackages\(\);/,
      offset: 1,
      comment: '//',
    }).contents;
    return config;
  });
  return config;
};

const withTilawa: ConfigPlugin<TilawaPluginProps | void> = (config, props) => {
  const p: TilawaPluginProps = props ?? {};
  if (p.microphonePermission !== false) {
    config = withInfoPlist(config, (config) => {
      config.modResults.NSMicrophoneUsageDescription =
        p.microphonePermission || config.modResults.NSMicrophoneUsageDescription || DEFAULT_MIC;
      return config;
    });
  }
  config = AndroidConfig.Permissions.withPermissions(config, ['android.permission.RECORD_AUDIO']);
  config = withIosOrtFixes(config, p);
  config = withAndroidOrtFixes(config, p);
  return config;
};

export default createRunOncePlugin(withTilawa, pkg.name, pkg.version);
