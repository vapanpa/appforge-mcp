import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { iconInstallTools } from '../src/jobs/icon-install.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { specFake } from './helpers/spec-fake.js';

const tool = iconInstallTools[0]!;
const run = (args: Record<string, unknown>) => tool.run(args, ctxWith(specFake({})));

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'appforge-icon-'));
}
function iconBundle(name = 'Lettra'): string {
  const dir = join(tmp(), `${name}.icon`);
  mkdirSync(join(dir, 'Assets'), { recursive: true });
  writeFileSync(join(dir, 'icon.json'), '{"groups":[]}');
  writeFileSync(join(dir, 'Assets', 'glyph.svg'), '<svg/>');
  return dir;
}

test('Expo: copies the icon into assets and points ios.icon at it', async () => {
  const project = tmp();
  writeFileSync(join(project, 'app.json'), JSON.stringify({ expo: { name: 'Lettra', icon: './assets/icon.png', ios: { bundleIdentifier: 'com.example.lettra' } } }, null, 2));
  const r = text(await run({ iconPath: iconBundle(), projectDir: project }));
  expect(r).toEqual({
    project: 'expo',
    installed: join(project, 'assets', 'Lettra.icon'),
    changed: ['app.json: expo.ios.icon is now "./assets/Lettra.icon"'],
    next: 'The icon ships with the next build (it needs Expo SDK 54 or later). If the project has an ios folder, run npx expo prebuild first.',
  });
  expect(readFileSync(join(project, 'assets', 'Lettra.icon', 'Assets', 'glyph.svg'), 'utf8')).toBe('<svg/>');
  const config = JSON.parse(readFileSync(join(project, 'app.json'), 'utf8'));
  expect(config.expo).toEqual({ name: 'Lettra', icon: './assets/icon.png', ios: { bundleIdentifier: 'com.example.lettra', icon: './assets/Lettra.icon' } });
});

test('Expo with a config written in code: copies the icon and gives the line to add by hand', async () => {
  const project = tmp();
  writeFileSync(join(project, 'app.config.ts'), 'export default { name: "Lettra" };');
  const r = text(await run({ iconPath: iconBundle(), projectDir: project, name: 'AppIcon' }));
  expect(r.installed).toBe(join(project, 'assets', 'AppIcon.icon'));
  expect(r.changed).toEqual([]);
  expect(r.next).toBe('Add this to app.config.ts yourself, under ios: icon: "./assets/AppIcon.icon". The icon ships with the next build (it needs Expo SDK 54 or later). If the project has an ios folder, run npx expo prebuild first.');
  expect(readFileSync(join(project, 'app.config.ts'), 'utf8')).toBe('export default { name: "Lettra" };');
});

test('Xcode: copies the icon next to the asset catalog and says what to set in Xcode', async () => {
  const project = tmp();
  mkdirSync(join(project, 'Lettra.xcodeproj'));
  mkdirSync(join(project, 'Lettra', 'Assets.xcassets'), { recursive: true });
  mkdirSync(join(project, 'Pods', 'Thing', 'Assets.xcassets'), { recursive: true });
  const r = text(await run({ iconPath: iconBundle(), projectDir: project }));
  expect(r).toEqual({
    project: 'xcode',
    installed: join(project, 'Lettra', 'Lettra.icon'),
    changed: [],
    next: 'In Xcode 26 or later: drag Lettra.icon into the app target in the project navigator, then set the target\'s General > App Icons and Launch Screen > App Icon to "Lettra".',
  });
  expect(existsSync(join(project, 'Lettra', 'Lettra.icon', 'icon.json'))).toBe(true);
});

test('never overwrites an installed icon unless told to', async () => {
  const project = tmp();
  writeFileSync(join(project, 'app.json'), JSON.stringify({ expo: { name: 'Lettra' } }));
  await run({ iconPath: iconBundle(), projectDir: project });
  writeFileSync(join(project, 'assets', 'Lettra.icon', 'old.txt'), 'old');
  expect(raw(await run({ iconPath: iconBundle(), projectDir: project }))).toBe(
    `${join(project, 'assets', 'Lettra.icon')} already exists. Pass replace: true to replace it.`,
  );
  expect(existsSync(join(project, 'assets', 'Lettra.icon', 'old.txt'))).toBe(true);
  await run({ iconPath: iconBundle(), projectDir: project, replace: true });
  expect(existsSync(join(project, 'assets', 'Lettra.icon', 'old.txt'))).toBe(false);
  expect(existsSync(join(project, 'assets', 'Lettra.icon', 'icon.json'))).toBe(true);
});

test('refuses something that is not an icon, or a folder that is not a project', async () => {
  const notIcon = join(tmp(), 'thing.icon');
  mkdirSync(notIcon);
  expect(raw(await run({ iconPath: notIcon, projectDir: tmp() }))).toBe(`${notIcon} is not an Icon Composer icon: it has no icon.json. Make one with icon_create.`);
  const empty = tmp();
  expect(raw(await run({ iconPath: iconBundle(), projectDir: empty }))).toBe(
    `${empty} does not look like an Expo or Xcode project (no app.json, app.config file or .xcodeproj).`,
  );
});

test('installing an icon that is already in place never deletes it, and still sets the config', async () => {
  const project = tmp();
  writeFileSync(join(project, 'app.json'), JSON.stringify({ expo: { name: 'Lettra' } }));
  const inPlace = join(project, 'assets', 'Lettra.icon');
  mkdirSync(join(inPlace, 'Assets'), { recursive: true });
  writeFileSync(join(inPlace, 'icon.json'), '{"groups":[]}');
  for (const replace of [false, true]) {
    const r = text(await run({ iconPath: inPlace, projectDir: project, replace }));
    expect(r.installed).toBe(inPlace);
    expect(existsSync(join(inPlace, 'icon.json'))).toBe(true);
  }
  expect(JSON.parse(readFileSync(join(project, 'app.json'), 'utf8')).expo.ios.icon).toBe('./assets/Lettra.icon');
});

test('replace keeps the old icon when the copy fails', async () => {
  const project = tmp();
  writeFileSync(join(project, 'app.json'), JSON.stringify({ expo: { name: 'Lettra' } }));
  await run({ iconPath: iconBundle(), projectDir: project });
  const source = iconBundle();
  // A link that points nowhere makes the copy fail partway.
  symlinkSync(join(source, 'missing-target'), join(source, 'Assets', 'broken'));
  const result = await run({ iconPath: source, projectDir: project, replace: true });
  expect(result.isError).toBe(true);
  expect(existsSync(join(project, 'assets', 'Lettra.icon', 'icon.json'))).toBe(true);
  expect(readdirSync(join(project, 'assets'))).toEqual(['Lettra.icon']);
});
