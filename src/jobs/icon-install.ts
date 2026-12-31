import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { expandPath } from '../core/accounts.js';
import { defineTool, type Tool } from '../core/tool.js';
import { sanitizeFilename } from '../icons/lib/sanitize.js';
import { findFiles } from '../profile/scan.js';

const EXPO_NEXT = 'The icon ships with the next build (it needs Expo SDK 54 or later). If the project has an ios folder, run npx expo prebuild first.';

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Copies the icon into place. An icon already there is replaced only once the new copy is complete. */
function copyIcon(from: string, to: string, replace: boolean): void {
  if (existsSync(to)) {
    // Installing an icon that already sits where it belongs: nothing to copy, and nothing to delete.
    if (realpathSync.native(from) === realpathSync.native(to)) return;
    if (!replace) throw new Error(`${to} already exists. Pass replace: true to replace it.`);
  }
  mkdirSync(dirname(to), { recursive: true });
  const incoming = `${to}.incoming-${process.pid}`;
  try {
    cpSync(from, incoming, {
      recursive: true,
      filter: (source) => {
        if (lstatSync(source).isSymbolicLink()) throw new Error(`${source} is a link. An icon should hold only files, so nothing was installed.`);
        return true;
      },
    });
  } catch (err) {
    rmSync(incoming, { recursive: true, force: true });
    throw err;
  }
  if (existsSync(to)) rmSync(to, { recursive: true });
  renameSync(incoming, to);
}

export const iconInstallTools: Tool[] = [
  defineTool({
    name: 'icon_install',
    description:
      "Put a finished .icon (from icon_create) into an app project. Expo: copies it into assets and sets ios.icon in app.json. Xcode: copies it next to the asset catalog and says what to set in Xcode. App Store Connect has no way to upload an icon; it always comes from the build.",
    effect: 'local',
    input: z.object({
      iconPath: z.string().describe('The .icon folder to install'),
      projectDir: z.string().describe("The app project's folder"),
      name: z.string().optional().describe('Name for the installed icon, without ".icon". Default: the name it has now'),
      replace: z.boolean().optional().describe('Replace an icon already installed under that name'),
    }),
    handler: async (args, deps) => {
      const icon = expandPath(deps, args.iconPath).replace(/\/+$/, '');
      const project = expandPath(deps, args.projectDir);
      if (!icon.endsWith('.icon') || !isDir(icon)) throw new Error(`${icon} is not a .icon folder.`);
      if (!existsSync(join(icon, 'icon.json'))) {
        throw new Error(`${icon} is not an Icon Composer icon: it has no icon.json. Make one with icon_create.`);
      }
      const name = sanitizeFilename((args.name ?? basename(icon)).replace(/\.icon$/, ''));
      const file = `${name}.icon`;
      const replace = args.replace === true;

      const appJson = join(project, 'app.json');
      const codeConfig = ['app.config.ts', 'app.config.js', 'app.config.mjs'].find((f) => existsSync(join(project, f)));
      let expoConfig: Record<string, any> | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (existsSync(appJson)) {
        try {
          const parsed = JSON.parse(readFileSync(appJson, 'utf8'));
          if (parsed && typeof parsed === 'object' && parsed.expo && typeof parsed.expo === 'object') expoConfig = parsed;
        } catch {
          throw new Error(`${appJson} is not valid JSON, so it was left alone and nothing was installed.`);
        }
      }

      if (expoConfig || codeConfig) {
        const installed = join(project, 'assets', file);
        const value = `./assets/${file}`;
        copyIcon(icon, installed, replace);
        // A config written in code wins over app.json in Expo, and is not ours to edit.
        if (codeConfig) {
          return { project: 'expo', installed, changed: [], next: `Add this to ${codeConfig} yourself, under ios: icon: "${value}". ${EXPO_NEXT}` };
        }
        const changed: string[] = [];
        const ios = (expoConfig!.expo.ios ??= {});
        if (ios.icon !== value) {
          ios.icon = value;
          writeFileSync(appJson, `${JSON.stringify(expoConfig, null, 2)}\n`);
          changed.push(`app.json: expo.ios.icon is now "${value}"`);
        }
        return { project: 'expo', installed, changed, next: EXPO_NEXT };
      }

      const hasXcodeProject = findFiles(project, (n, d) => d && n.endsWith('.xcodeproj')).length > 0;
      if (!hasXcodeProject) {
        throw new Error(`${project} does not look like an Expo or Xcode project (no app.json, app.config file or .xcodeproj).`);
      }
      const catalog = findFiles(project, (n, d) => d && n === 'Assets.xcassets')[0];
      const installed = join(catalog ? dirname(catalog) : project, file);
      copyIcon(icon, installed, replace);
      return {
        project: 'xcode',
        installed,
        changed: [],
        next: `In Xcode 26 or later: drag ${file} into the app target in the project navigator, then set the target's General > App Icons and Launch Screen > App Icon to "${name}".`,
      };
    },
  }),
];
