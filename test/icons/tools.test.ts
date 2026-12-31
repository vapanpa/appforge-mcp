import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { ToolContext } from '../../src/core/tool.js';
import { ICON_INSTRUCTIONS, iconTools } from '../../src/icons/tools.js';
import { ctx, raw } from '../helpers/ctx.js';

const NAMES = [
  'icon_create',
  'icon_add_layer',
  'icon_remove_layer',
  'icon_read',
  'icon_set_fill',
  'icon_set_glass_effects',
  'icon_set_appearances',
  'icon_set_layer_position',
  'icon_toggle_fx',
  'icon_export_preview',
  'icon_render_liquid_glass',
  'icon_export_marketing',
];
/** The names the source server used. None may be left in what a model reads. */
const SOURCE_NAMES = [
  'create_icon',
  'add_layer_to_icon',
  'remove_layer',
  'read_icon',
  'set_fill',
  'set_glass_effects',
  'set_appearances',
  'set_layer_position',
  'toggle_fx',
  'export_preview',
  'render_liquid_glass',
  'export_marketing',
];

const byName = (n: string) => iconTools.find((t) => t.name === n)!;

let c: ToolContext;
let dir: string;
let foreground: string;

/** A small PNG made on the spot: a white disc on a clear 64x64 canvas. */
async function writeForeground(path: string): Promise<void> {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="24" fill="white"/></svg>';
  await sharp(Buffer.from(svg)).png().toFile(path);
}

async function createBundle(extra: Record<string, unknown> = {}): Promise<string> {
  const r = await byName('icon_create').run(
    { foreground_path: foreground, output_dir: dir, bg_color: '#0A66C2', ...extra },
    c,
  );
  expect(r.isError).toBeUndefined();
  return join(dir, `${(extra.bundle_name as string | undefined) ?? 'AppIcon'}.icon`);
}

beforeEach(async () => {
  c = ctx();
  dir = mkdtempSync(join(tmpdir(), 'appforge-icons-'));
  foreground = join(dir, 'glyph.png');
  await writeForeground(foreground);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('all 12 icon tools are there, each once', () => {
  const names = iconTools.map((t) => t.name);
  expect(names).toHaveLength(12);
  expect(new Set(names).size).toBe(12);
  expect([...names].sort()).toEqual([...NAMES].sort());
});

test('only icon_read is read-only, and none needs a confirm', () => {
  for (const t of iconTools) {
    expect(t.annotations.readOnlyHint).toBe(t.name === 'icon_read');
    expect(t.annotations.destructiveHint).toBe(false);
    expect((t.inputSchema.properties as Record<string, unknown>).confirm).toBeUndefined();
  }
});

test('descriptions and instructions use the new names only', () => {
  const texts = [ICON_INSTRUCTIONS, ...iconTools.map((t) => `${t.description} ${JSON.stringify(t.inputSchema)}`)];
  for (const old of SOURCE_NAMES) {
    const re = new RegExp(`(?<![a-z_])${old}(?![a-z_])`);
    for (const t of texts) expect(t).not.toMatch(re);
  }
  for (const name of NAMES.filter((n) => n !== 'icon_remove_layer')) {
    expect(ICON_INSTRUCTIONS).toContain(name);
  }
});

test('icon_create keeps the source defaults in its schema', () => {
  const props = byName('icon_create').inputSchema.properties as Record<string, { default?: unknown }>;
  expect(props.bundle_name!.default).toBe('AppIcon');
  expect(props.glyph_scale!.default).toBe(1.75);
  expect(props.shadow_kind!.default).toBe('layer-color');
  expect(byName('icon_create').inputSchema.required).toEqual(['foreground_path', 'output_dir', 'bg_color']);
});

test('a parameter with a default is never listed as required, and unknown ones are refused', () => {
  for (const t of iconTools) {
    const props = t.inputSchema.properties as Record<string, { default?: unknown }>;
    const required = (t.inputSchema.required ?? []) as string[];
    expect(required).toContain(t.name === 'icon_create' ? 'output_dir' : 'bundle_path');
    for (const name of required) expect(props[name]).not.toHaveProperty('default');
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect(t.inputSchema.$schema).toBeUndefined();
  }
});

test('icon_create writes a .icon bundle to disk', async () => {
  const r = await byName('icon_create').run(
    { foreground_path: foreground, output_dir: dir, bg_color: '#0A66C2' },
    c,
  );
  const bundle = join(dir, 'AppIcon.icon');
  expect(r.isError).toBeUndefined();
  expect(raw(r)).toBe(`Created .icon bundle at: ${bundle} (1 layer)`);
  expect(statSync(bundle).isDirectory()).toBe(true);
  expect(existsSync(join(bundle, 'Assets', 'foreground.png'))).toBe(true);

  const manifest = JSON.parse(readFileSync(join(bundle, 'icon.json'), 'utf8'));
  expect(manifest.fill).toEqual({ solid: 'srgb:0.03922,0.40000,0.76078,1.00000' });
  expect(manifest.groups).toHaveLength(1);
  expect(manifest.groups[0].specular).toBe(true);
  expect(manifest.groups[0].shadow).toEqual({ kind: 'layer-color', opacity: 0.5 });
  expect(manifest.groups[0].layers[0]).toMatchObject({
    'image-name': 'foreground.png',
    name: 'glyph',
    glass: true,
    position: { scale: 1.75, 'translation-in-points': [0, 0] },
  });
});

test('icon_read reads the bundle back', async () => {
  const bundle = await createBundle({ bundle_name: 'Mine' });
  const r = await byName('icon_read').run({ bundle_path: bundle }, c);
  expect(r.isError).toBeUndefined();
  const out = raw(r);
  expect(out.startsWith('Manifest:\n{')).toBe(true);
  expect(out).toContain('"image-name": "foreground.png"');
  expect(out).toMatch(/Assets:\n {2}foreground\.png \(\d+\.\d KB\)$/);
  const manifest = JSON.parse(out.slice('Manifest:\n'.length, out.indexOf('\n\nAssets:')));
  expect(manifest).toEqual(JSON.parse(readFileSync(join(bundle, 'icon.json'), 'utf8')));
});

test('icon_export_marketing writes a 1024x1024 PNG with no alpha channel', async () => {
  const bundle = await createBundle();
  const out = join(dir, 'marketing.png');
  const r = await byName('icon_export_marketing').run({ bundle_path: bundle, output_path: out }, c);
  expect(r.isError).toBeUndefined();
  expect(raw(r)).toContain(`Exported marketing icon to ${out} (1024x1024, no alpha,`);

  const meta = await sharp(readFileSync(out)).metadata();
  expect(meta.format).toBe('png');
  expect(meta.width).toBe(1024);
  expect(meta.height).toBe(1024);
  expect(meta.channels).toBe(3);
  expect(meta.hasAlpha).toBe(false);

  // The image comes back too, byte for byte the file that was written.
  expect(r.content).toHaveLength(2);
  const image = r.content[1]!;
  expect(image.type).toBe('image');
  if (image.type === 'image') {
    expect(image.mimeType).toBe('image/png');
    expect(Buffer.from(image.data, 'base64').equals(readFileSync(out))).toBe(true);
  }
}, 30_000);

test('return_image: false leaves the image out', async () => {
  const bundle = await createBundle();
  const out = join(dir, 'small.png');
  const r = await byName('icon_export_marketing').run(
    { bundle_path: bundle, output_path: out, size: 64, return_image: false },
    c,
  );
  expect(r.content).toHaveLength(1);
  expect((await sharp(readFileSync(out)).metadata()).width).toBe(64);
});

test('icon_export_preview with flat: true renders without ictool', async () => {
  const bundle = await createBundle();
  const out = join(dir, 'preview.png');
  const r = await byName('icon_export_preview').run(
    { bundle_path: bundle, output_path: out, size: 128, flat: true },
    c,
  );
  expect(r.isError).toBeUndefined();
  expect(raw(r)).toBe(`Exported preview to ${out} (128x128, flat, zoom: 1x, bg: none)`);
  expect(r.content[1]!.type).toBe('image');
  expect((await sharp(readFileSync(out)).metadata()).width).toBe(128);
});

test('the editing tools change the bundle on disk', async () => {
  const bundle = await createBundle();
  const manifest = () => JSON.parse(readFileSync(join(bundle, 'icon.json'), 'utf8'));
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await byName(name).run({ bundle_path: bundle, ...args }, c);
    expect(r.isError).toBeUndefined();
    return raw(r);
  };

  expect(await run('icon_set_fill', { fill_type: 'solid', color: '#FF0000' })).toBe(`Updated fill in ${bundle}`);
  expect(manifest().fill).toEqual({ solid: 'srgb:1.00000,0.00000,0.00000,1.00000' });

  await run('icon_set_glass_effects', { specular: false, blur_material: 0.5 });
  expect(manifest().groups[0].specular).toBe(false);
  expect(manifest().groups[0]['blur-material']).toBe(0.5);

  await run('icon_set_appearances', { target: 'fill', appearance: 'dark', bg_color: '#000000' });
  expect(manifest()['fill-specializations']).toEqual([
    { value: { solid: 'srgb:1.00000,0.00000,0.00000,1.00000' } },
    { appearance: 'dark', value: { solid: 'srgb:0.00000,0.00000,0.00000,1.00000' } },
  ]);

  await run('icon_set_layer_position', { scale: 0.5, offset_x: 10 });
  expect(manifest().groups[0].layers[0].position).toEqual({ scale: 0.5, 'translation-in-points': [10, 0] });

  await run('icon_toggle_fx', { enabled: false });
  expect(manifest().groups[0].shadow).toEqual({ kind: 'none', opacity: 0 });

  const badge = join(dir, 'badge.png');
  await writeForeground(badge);
  await run('icon_add_layer', { image_path: badge, layer_name: 'badge' });
  expect(manifest().groups[0].layers).toHaveLength(2);
  expect(existsSync(join(bundle, 'Assets', 'badge.png'))).toBe(true);

  await run('icon_remove_layer', { target: 'layer', group_index: 0, layer_index: 1 });
  expect(manifest().groups[0].layers).toHaveLength(1);
  expect(existsSync(join(bundle, 'Assets', 'badge.png'))).toBe(false);
});

test('a failure in the library comes back as an error result', async () => {
  const r = await byName('icon_read').run({ bundle_path: join(dir, 'missing.icon') }, c);
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('Error:');
});

test('arguments outside the source limits are refused before anything is written', async () => {
  const r = await byName('icon_create').run(
    { foreground_path: foreground, output_dir: dir, bg_color: '#0A66C2', glyph_scale: 9 },
    c,
  );
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('Those arguments are not right');
  expect(existsSync(join(dir, 'AppIcon.icon'))).toBe(false);
});
