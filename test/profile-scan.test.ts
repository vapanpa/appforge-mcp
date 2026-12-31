import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlist } from '../src/profile/plist.js';
import { scanProject } from '../src/profile/scan.js';
import { matchSdks } from '../src/profile/sdk-table.js';
import { tempDir } from './helpers/deps.js';

const plist = (inner: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${inner}\n</plist>`;

test('parsePlist reads dicts, arrays, strings, numbers and booleans', () => {
  expect(
    parsePlist(plist('<dict><key>A</key><string>x &amp; y</string><key>B</key><true/><key>C</key><array><integer>3</integer><false/></array><key>D</key><dict><key>E</key><real>1.5</real></dict></dict>')),
  ).toEqual({ A: 'x & y', B: true, C: [3, false], D: { E: 1.5 } });
  expect(parsePlist('not a plist')).toBeUndefined();
});

test('matchSdks recognises known packages and ignores the rest', () => {
  const found = matchSdks(['react', 'posthog-react-native', '@anthropic-ai/sdk', 'react-native-purchases', '@react-native-firebase/analytics']);
  expect(found.map((s) => [s.name, s.kind])).toEqual([
    ['PostHog', 'analytics'],
    ['Anthropic (Claude)', 'ai'],
    ['RevenueCat', 'purchases'],
    ['Firebase Analytics', 'analytics'],
  ]);
  expect(found[0]).toMatchObject({ package: 'posthog-react-native', dataTypes: expect.arrayContaining(['Product Interaction']) });
});

test('scans an Expo project', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'app.json'), JSON.stringify({
    expo: { name: 'Lettra', version: '1.2.0', ios: { bundleIdentifier: 'com.example.lettra', buildNumber: '7', config: { usesNonExemptEncryption: false },
      infoPlist: { NSMicrophoneUsageDescription: 'To record your voice.' } } },
  }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { expo: '57.0.0', 'posthog-react-native': '4.0.0' }, devDependencies: { openai: '5.0.0' } }));
  expect(scanProject(dir)).toEqual({
    kind: 'expo',
    name: 'Lettra',
    bundleId: 'com.example.lettra',
    version: '1.2.0',
    buildNumber: '7',
    usesNonExemptEncryption: false,
    permissions: [{ key: 'NSMicrophoneUsageDescription', text: 'To record your voice.' }],
    sdks: [expect.objectContaining({ name: 'PostHog', package: 'posthog-react-native' })],
    sources: ['app.json', 'package.json'],
  });
});

test('scans a plain Xcode project, including its privacy manifest', () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'MyApp.xcodeproj'));
  writeFileSync(join(dir, 'MyApp.xcodeproj', 'project.pbxproj'), 'PRODUCT_BUNDLE_IDENTIFIER = com.example.myapp;\nMARKETING_VERSION = 2.0;\nCURRENT_PROJECT_VERSION = 12;\n');
  mkdirSync(join(dir, 'MyApp'));
  writeFileSync(join(dir, 'MyApp', 'Info.plist'), plist('<dict><key>CFBundleDisplayName</key><string>My App</string><key>ITSAppUsesNonExemptEncryption</key><false/><key>NSCameraUsageDescription</key><string>Scan codes.</string></dict>'));
  writeFileSync(join(dir, 'MyApp', 'PrivacyInfo.xcprivacy'), plist('<dict><key>NSPrivacyTracking</key><false/><key>NSPrivacyCollectedDataTypes</key><array><dict><key>NSPrivacyCollectedDataType</key><string>NSPrivacyCollectedDataTypeCrashData</string><key>NSPrivacyCollectedDataTypeLinked</key><false/><key>NSPrivacyCollectedDataTypeTracking</key><false/><key>NSPrivacyCollectedDataTypePurposes</key><array><string>NSPrivacyCollectedDataTypePurposeAppFunctionality</string></array></dict></array></dict>'));
  writeFileSync(join(dir, 'Podfile.lock'), 'PODS:\n  - Sentry (8.0.0)\n  - Sentry/Core (8.0.0)\n  - SomethingElse (1.0)\n');
  expect(scanProject(dir)).toEqual({
    kind: 'xcode',
    name: 'My App',
    bundleId: 'com.example.myapp',
    version: '2.0',
    buildNumber: '12',
    usesNonExemptEncryption: false,
    permissions: [{ key: 'NSCameraUsageDescription', text: 'Scan codes.' }],
    sdks: [expect.objectContaining({ name: 'Sentry', package: 'Sentry' })],
    privacyManifest: {
      tracking: false,
      dataTypes: [{ type: 'Crash Data', linkedToUser: false, usedForTracking: false, purposes: ['App Functionality'] }],
    },
    sources: ['MyApp.xcodeproj/project.pbxproj', 'MyApp/Info.plist', 'MyApp/PrivacyInfo.xcprivacy', 'Podfile.lock'],
  });
});

test('an empty folder scans as unknown, and a missing folder is an error', () => {
  expect(scanProject(tempDir())).toEqual({ kind: 'unknown', permissions: [], sdks: [], sources: [] });
  expect(() => scanProject(join(tempDir(), 'nope'))).toThrow('There is no folder at');
});

test('never runs project code: an app.config.js is read as text only', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'app.config.js'), "throw new Error('ran');\nmodule.exports = { ios: { bundleIdentifier: 'com.example.cfg' }, version: '3.1.0', name: \"Cfg App\" };");
  expect(scanProject(dir)).toMatchObject({ kind: 'expo', bundleId: 'com.example.cfg', version: '3.1.0', name: 'Cfg App', sources: ['app.config.js'] });
});
