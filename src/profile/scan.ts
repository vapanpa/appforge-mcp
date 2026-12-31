/**
 * Reads what can be known about an app from its project folder, without
 * running any of the project's code.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parsePlist } from './plist.js';
import { dataTypeFromManifest, purposeFromManifest } from './privacy.js';
import { matchSdks, type SdkMatch } from './sdk-table.js';

export interface ProjectScan {
  kind: 'expo' | 'xcode' | 'unknown';
  name?: string;
  bundleId?: string;
  version?: string;
  buildNumber?: string;
  usesNonExemptEncryption?: boolean;
  permissions: { key: string; text: string }[];
  sdks: SdkMatch[];
  privacyManifest?: {
    tracking: boolean;
    dataTypes: { type: string; linkedToUser: boolean; usedForTracking: boolean; purposes: string[] }[];
  };
  /** Files the facts came from, relative to the project folder. */
  sources: string[];
}

const SKIP_DIRS = new Set(['node_modules', 'Pods', 'build', 'dist', 'DerivedData', 'vendor', 'Carthage']);
const MAX_DEPTH = 3;
const MAX_FILE_BYTES = 2_000_000;

function readText(file: string): string | undefined {
  try {
    if (statSync(file).size > MAX_FILE_BYTES) return undefined;
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

export function findFiles(root: string, wanted: (name: string, isDir: boolean) => boolean): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const path = join(dir, e.name);
      if (wanted(e.name, e.isDirectory())) found.push(path);
      else if (e.isDirectory() && depth < MAX_DEPTH && !/Tests$/.test(e.name)) walk(path, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

const literal = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' && !v.includes('$(') ? v : undefined;

export function scanProject(projectDir: string): ProjectScan {
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    throw new Error(`There is no folder at ${projectDir}.`);
  }
  const scan: ProjectScan = { kind: 'unknown', permissions: [], sdks: [], sources: [] };
  const rel = (file: string) => relative(projectDir, file);
  const addPermissions = (dict: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(dict)) {
      if (/^NS.*UsageDescription$/.test(key) && typeof value === 'string' && !scan.permissions.some((p) => p.key === key)) {
        scan.permissions.push({ key, text: value });
      }
    }
  };

  // Expo: app.json, or app.config.* read as text.
  const appJson = readText(join(projectDir, 'app.json'));
  if (appJson) {
    try {
      const parsed = JSON.parse(appJson);
      const expo = parsed.expo ?? parsed;
      const ios = expo.ios ?? {};
      scan.kind = 'expo';
      scan.sources.push('app.json');
      scan.name = literal(expo.name);
      scan.bundleId = literal(ios.bundleIdentifier);
      scan.version = literal(expo.version);
      scan.buildNumber = literal(ios.buildNumber);
      const flag = ios.config?.usesNonExemptEncryption ?? ios.infoPlist?.ITSAppUsesNonExemptEncryption;
      if (typeof flag === 'boolean') scan.usesNonExemptEncryption = flag;
      if (ios.infoPlist && typeof ios.infoPlist === 'object') addPermissions(ios.infoPlist);
    } catch {
      // Not JSON: leave it out.
    }
  } else {
    for (const name of ['app.config.js', 'app.config.ts', 'app.config.mjs']) {
      const text = readText(join(projectDir, name));
      if (!text) continue;
      scan.kind = 'expo';
      scan.sources.push(name);
      const pick = (key: string) => new RegExp(`${key}\\s*:\\s*['"\`]([^'"\`$]+)['"\`]`).exec(text)?.[1];
      scan.bundleId = pick('bundleIdentifier');
      scan.version = pick('version');
      scan.buildNumber = pick('buildNumber');
      scan.name = pick('name');
      const flag = /usesNonExemptEncryption\s*:\s*(true|false)/.exec(text)?.[1];
      if (flag) scan.usesNonExemptEncryption = flag === 'true';
      break;
    }
  }

  // Xcode project settings.
  const pbx = findFiles(projectDir, (n, d) => d && n.endsWith('.xcodeproj'))
    .map((p) => join(p, 'project.pbxproj'))
    .find((p) => existsSync(p));
  const pbxText = pbx ? readText(pbx) : undefined;
  if (pbx && pbxText) {
    scan.sources.push(rel(pbx));
    if (scan.kind === 'unknown') scan.kind = 'xcode';
    const all = (key: string) =>
      [...pbxText.matchAll(new RegExp(`${key} = "?([^";\\n]+)"?;`, 'g'))].map((m) => m[1]!.trim());
    scan.bundleId ??= all('PRODUCT_BUNDLE_IDENTIFIER').find((v) => !v.includes('$(') && !/tests?$/i.test(v));
    scan.version ??= all('MARKETING_VERSION').find((v) => !v.includes('$('));
    scan.buildNumber ??= all('CURRENT_PROJECT_VERSION').find((v) => !v.includes('$('));
  }

  // Info.plist of the app target.
  const infoPath = findFiles(projectDir, (n, d) => !d && n === 'Info.plist')[0];
  const info = infoPath ? parsePlist(readText(infoPath) ?? '') : undefined;
  if (infoPath && info && typeof info === 'object' && !Array.isArray(info)) {
    scan.sources.push(rel(infoPath));
    if (scan.kind === 'unknown') scan.kind = 'xcode';
    scan.name ??= literal(info.CFBundleDisplayName) ?? literal(info.CFBundleName);
    scan.bundleId ??= literal(info.CFBundleIdentifier);
    scan.version ??= literal(info.CFBundleShortVersionString);
    scan.buildNumber ??= literal(info.CFBundleVersion);
    if (scan.usesNonExemptEncryption === undefined && typeof info.ITSAppUsesNonExemptEncryption === 'boolean') {
      scan.usesNonExemptEncryption = info.ITSAppUsesNonExemptEncryption;
    }
    addPermissions(info);
  }

  // The app's own privacy manifest.
  const manifestPath = findFiles(projectDir, (n, d) => !d && n === 'PrivacyInfo.xcprivacy')[0];
  const manifest = manifestPath ? parsePlist(readText(manifestPath) ?? '') : undefined;
  if (manifestPath && manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
    scan.sources.push(rel(manifestPath));
    const collected = Array.isArray(manifest.NSPrivacyCollectedDataTypes) ? manifest.NSPrivacyCollectedDataTypes : [];
    scan.privacyManifest = {
      tracking: manifest.NSPrivacyTracking === true,
      dataTypes: collected.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const type = dataTypeFromManifest(String(entry.NSPrivacyCollectedDataType ?? ''));
        if (!type) return [];
        const purposes = Array.isArray(entry.NSPrivacyCollectedDataTypePurposes) ? entry.NSPrivacyCollectedDataTypePurposes : [];
        return [{
          type,
          linkedToUser: entry.NSPrivacyCollectedDataTypeLinked === true,
          usedForTracking: entry.NSPrivacyCollectedDataTypeTracking === true,
          purposes: purposes.flatMap((p) => purposeFromManifest(String(p)) ?? []),
        }];
      }),
    };
  }

  // Dependencies.
  const packages: string[] = [];
  const pkgText = readText(join(projectDir, 'package.json'));
  if (pkgText) {
    try {
      packages.push(...Object.keys(JSON.parse(pkgText).dependencies ?? {}));
      scan.sources.push('package.json');
    } catch {
      // Ignore a broken package.json.
    }
  }
  const podfile = ['Podfile.lock', 'ios/Podfile.lock'].find((p) => existsSync(join(projectDir, p)));
  const podText = podfile ? readText(join(projectDir, podfile)) : undefined;
  if (podfile && podText) {
    scan.sources.push(podfile);
    for (const m of podText.matchAll(/^ {2}- "?([A-Za-z0-9_+-]+)(?:\/[^ "]+)? \(/gm)) packages.push(m[1]!);
  }
  scan.sdks = matchSdks(packages);

  for (const key of ['name', 'bundleId', 'version', 'buildNumber'] as const) {
    if (scan[key] === undefined) delete scan[key];
  }
  return scan;
}
