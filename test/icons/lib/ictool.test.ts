// Ported from ethbak/icon-composer-mcp src/__tests__/lib/ictool.test.ts (MIT).
import * as path from 'node:path';
import { _resetCache, ictoolAvailable, getIctoolVersion, CLEAR_RENDITIONS } from '../../../src/icons/lib/ictool.js';

// Tests that run Apple's ictool skip themselves where it is not installed.
// ictool is a command-line renderer: it opens no window and plays no sound.
const HAS_ICTOOL = await ictoolAvailable();
const ICTOOL_TIMEOUT = 60_000;

beforeEach(() => { _resetCache(); });

// ── CLEAR_RENDITIONS ──────────────────────────────────────────────────────────

test('CLEAR_RENDITIONS contains ClearLight', () => {
  expect(CLEAR_RENDITIONS.has('ClearLight')).toBe(true);
});

test('CLEAR_RENDITIONS contains ClearDark', () => {
  expect(CLEAR_RENDITIONS.has('ClearDark')).toBe(true);
});

test('CLEAR_RENDITIONS does not contain Default', () => {
  expect(CLEAR_RENDITIONS.has('Default')).toBe(false);
});

// ── ictoolAvailable ───────────────────────────────────────────────────────────

test('ictoolAvailable returns a boolean', async () => {
  const result = await ictoolAvailable();
  expect(typeof result).toBe('boolean');
});

// ── getIctoolVersion ─────────────────────────────────────────────────────────

test.skipIf(!HAS_ICTOOL)('getIctoolVersion returns version info when ictool is available', async () => {
  const info = await getIctoolVersion();
  expect(info).not.toBeNull();
  expect(info!.path).toContain('ictool');
  expect(info!.version).toMatch(/^\d+\.\d+$/);
  expect(info!.build).toMatch(/^\d+(\.\d+)*$/); // Apple build strings can be dotted (e.g. "99.1")
});

// ── renderWithIctool ──────────────────────────────────────────────────────────

test.skipIf(!HAS_ICTOOL)('renderWithIctool builds correct args and renders', async () => {
  const { renderWithIctool } = await import('../../../src/icons/lib/ictool.js');
  const { makeTempDir, cleanTempDir } = await import('../helpers/test-helpers.js');
  const { createFixtureBundle } = await import('../helpers/test-helpers.js');
  const fs = await import('node:fs/promises');
  const sharp = (await import('sharp')).default;

  const tmpDir = await makeTempDir('ictool-render-');
  try {
    const bundlePath = await createFixtureBundle(tmpDir, 'RenderTest');
    const outputPath = `${tmpDir}/output.png`;

    await renderWithIctool({
      bundlePath,
      outputPath,
    });

    const stat = await fs.stat(outputPath);
    expect(stat.isFile()).toBe(true);
    expect(stat.size).toBeGreaterThan(0);

    const meta = await sharp(outputPath).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(1024);
    expect(meta.height).toBe(1024);
  } finally {
    await cleanTempDir(tmpDir);
  }
}, ICTOOL_TIMEOUT);

test.skipIf(!HAS_ICTOOL)('renderWithIctool respects optional params', async () => {
  const { renderWithIctool } = await import('../../../src/icons/lib/ictool.js');
  const { makeTempDir, cleanTempDir } = await import('../helpers/test-helpers.js');
  const { createFixtureBundle } = await import('../helpers/test-helpers.js');
  const sharp = (await import('sharp')).default;

  const tmpDir = await makeTempDir('ictool-opts-');
  try {
    const bundlePath = await createFixtureBundle(tmpDir, 'OptsTest');
    const outputPath = `${tmpDir}/output.png`;

    await renderWithIctool({
      bundlePath,
      outputPath,
      platform: 'iOS',
      rendition: 'Default',
      width: 512,
      height: 512,
      scale: 2,
      lightAngle: 0,
    });

    const meta = await sharp(outputPath).metadata();
    // ictool --width 512 --scale 2 outputs 1024px (width * scale)
    expect(meta.width).toBe(1024);
    expect(meta.height).toBe(1024);
  } finally {
    await cleanTempDir(tmpDir);
  }
}, ICTOOL_TIMEOUT);

test.skipIf(!HAS_ICTOOL)('renderWithIctool throws on invalid bundle', async () => {
  const { renderWithIctool } = await import('../../../src/icons/lib/ictool.js');
  const { makeTempDir, cleanTempDir } = await import('../helpers/test-helpers.js');

  const tmpDir = await makeTempDir('ictool-invalid-');
  try {
    await expect(
      renderWithIctool({ bundlePath: '/nonexistent/bundle.icon', outputPath: path.join(tmpDir, 'out.png') })
    ).rejects.toThrow();
  } finally {
    await cleanTempDir(tmpDir);
  }
}, ICTOOL_TIMEOUT);
