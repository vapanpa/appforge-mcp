import { z } from 'zod';
import { defineTool, MAX_RESULT_CHARS, rawResult } from '../src/core/tool.js';
import { ctx, raw, text } from './helpers/ctx.js';

let calls = 0;
beforeEach(() => {
  calls = 0;
});
const input = z.object({ id: z.string() });
const readTool = defineTool({
  name: 'r', description: 'd', effect: 'read', input,
  handler: async (a) => ({ id: a.id, demoAccountPassword: 'x' }),
});
const draftTool = defineTool({
  name: 'dr', description: 'd', effect: 'draft', input,
  handler: async () => { calls++; return { ok: true }; },
});
const liveTool = defineTool({
  name: 'l', description: 'Submits.', effect: 'live', input,
  preview: async (a) => ({ willSubmit: a.id }),
  handler: async () => { calls++; return { ok: true }; },
});

test('a read tool runs and returns redacted JSON', async () => {
  expect(text(await readTool.run({ id: '1' }, ctx()))).toEqual({ id: '1', demoAccountPassword: '[REDACTED]' });
  expect(readTool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false });
});
test('bad arguments are an error naming the field, and unknown fields are refused', async () => {
  const r = await readTool.run({ id: 5, extra: 1 }, ctx());
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('id');
  expect(raw(r)).toContain('extra');
});
test('a live tool previews first and changes nothing', async () => {
  const r = text(await liveTool.run({ id: '1' }, ctx()));
  expect(r).toMatchObject({
    needsConfirm: true,
    preview: { willSubmit: '1' },
    instruction:
      'Nothing has changed yet. Show this preview to the user. Only after they agree, call again with the same arguments plus this confirm value.',
  });
  expect(typeof r.confirm).toBe('string');
  expect(calls).toBe(0);
});
test('a live tool runs with a valid confirm and refuses a reused one', async () => {
  const c = ctx();
  const { confirm } = text(await liveTool.run({ id: '1' }, c));
  expect((await liveTool.run({ id: '1', confirm }, c)).isError).toBeUndefined();
  expect(calls).toBe(1);
  const again = await liveTool.run({ id: '1', confirm }, c);
  expect(again.isError).toBe(true);
  expect(raw(again)).toBe(
    'That confirm value is not valid any more. Call again without confirm to get a fresh preview.',
  );
  expect(calls).toBe(1);
});
test('a confirm for other arguments is refused', async () => {
  const c = ctx();
  const { confirm } = text(await liveTool.run({ id: '1' }, c));
  const r = await liveTool.run({ id: '2', confirm }, c);
  expect(raw(r)).toBe(
    'That confirm value was issued for different arguments. Call again without confirm to preview this exact change.',
  );
  expect(calls).toBe(0);
});
test('live tools advertise confirm and say so', () => {
  expect(liveTool.inputSchema).toMatchObject({ properties: { confirm: { type: 'string' } } });
  expect(
    liveTool.description.endsWith(
      ' Changes something live or reaches other people, so it previews first and needs a confirm.',
    ),
  ).toBe(true);
  expect(liveTool.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
});
test('read-only mode blocks draft and live tools', async () => {
  for (const t of [draftTool, liveTool]) {
    const r = await t.run({ id: '1' }, ctx({ APPFORGE_READ_ONLY: '1' }));
    expect(r.isError).toBe(true);
    expect(raw(r)).toBe('Read-only mode is on (APPFORGE_READ_ONLY), and this would change App Store Connect.');
  }
  expect(calls).toBe(0);
});
test('a draft tool runs without a confirm', async () => {
  expect(text(await draftTool.run({ id: '1' }, ctx()))).toEqual({ ok: true });
  expect(calls).toBe(1);
  expect(draftTool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false });
});
test('a tool whose effect depends on its arguments uses the live path only when it is live', async () => {
  const t = defineTool({
    name: 'dyn', description: 'd', input,
    effect: (a) => (a.id === 'L' ? 'live' : 'read'),
    preview: async (a) => ({ will: a.id }),
    handler: async () => { calls++; return { ok: true }; },
  });
  expect(text(await t.run({ id: 'R' }, ctx()))).toEqual({ ok: true });
  expect(text(await t.run({ id: 'L' }, ctx())).needsConfirm).toBe(true);
  expect(calls).toBe(1);
  expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
});
test('defining a live tool without a preview throws', () => {
  expect(() =>
    defineTool({ name: 'x', description: 'd', effect: 'live', input: z.object({}), handler: async () => 1 }),
  ).toThrow('x can be live, so it needs a preview');
});
test('a result over the limit is cut short with advice', async () => {
  const big = defineTool({
    name: 'b', description: 'd', effect: 'read', input: z.object({}),
    handler: async () => ({ s: 'x'.repeat(200_000) }),
  });
  const out = raw(await big.run({}, ctx()));
  expect(out.length).toBeLessThanOrEqual(MAX_RESULT_CHARS + 300);
  expect(out).toContain(
    'Result cut at 100,000 characters. Ask for less: use fields[...] to pick attributes, a smaller limit, or a filter.',
  );
});
test('a thrown error becomes a redacted error result', async () => {
  const t = defineTool({
    name: 'e', description: 'd', effect: 'read', input: z.object({}),
    handler: async () => { throw new Error('Bearer abcdefghijklmnopqrstuvwxyz'); },
  });
  const r = await t.run({}, ctx());
  expect(r.isError).toBe(true);
  expect(raw(r)).toBe('Bearer [REDACTED]');
});
test('a string result is returned as it is', async () => {
  const t = defineTool({ name: 's', description: 'd', effect: 'read', input: z.object({}), handler: async () => 'plain words' });
  expect(raw(await t.run({}, ctx()))).toBe('plain words');
});

test('a local tool changes only this computer: it runs in read-only mode and is not marked read-only', async () => {
  const t = defineTool({
    name: 'loc', description: 'd', effect: 'local', input: z.object({}),
    handler: async () => { calls++; return { wrote: 'file' }; },
  });
  expect(text(await t.run({}, ctx({ APPFORGE_READ_ONLY: '1' })))).toEqual({ wrote: 'file' });
  expect(calls).toBe(1);
  expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: false });
});
test('a tool can return ready-made content such as an image', async () => {
  const t = defineTool({
    name: 'img', description: 'd', effect: 'read', input: z.object({}),
    handler: async () => rawResult({ content: [{ type: 'text', text: 'done' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] }),
  });
  expect((await t.run({}, ctx())).content).toEqual([
    { type: 'text', text: 'done' },
    { type: 'image', data: 'AAAA', mimeType: 'image/png' },
  ]);
});

test('a local tool can still ask for a confirm, and is not blocked by read-only mode', async () => {
  const t = defineTool({
    name: 'rm', description: 'Forgets a thing.', effect: 'local', confirmFirst: true, input,
    preview: async (a) => ({ removes: a.id }),
    handler: async () => { calls++; return { ok: true }; },
  });
  const c = ctx({ APPFORGE_READ_ONLY: '1' });
  const p = text(await t.run({ id: '1' }, c));
  expect(p.preview).toEqual({ removes: '1' });
  expect(calls).toBe(0);
  expect(text(await t.run({ id: '1', confirm: p.confirm }, c))).toEqual({ ok: true });
  expect(t.description).toBe('Forgets a thing. Previews first and needs a confirm.');
  expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: false });
});

test('a parameter with a default is advertised as optional', () => {
  const t = defineTool({
    name: 'dflt', description: 'd', effect: 'read',
    input: z.object({ size: z.number().default(3), id: z.string() }),
    handler: async (a) => a,
  });
  expect(t.inputSchema.required).toEqual(['id']);
});

test('a confirm is refused when what it would do has changed since the preview', async () => {
  let build = '42';
  let ran: string[] = [];
  const t = defineTool({
    name: 'send_build', description: 'Sends.', effect: 'live', input,
    preview: async () => ({ sends: `build ${build}` }),
    handler: async () => { ran.push(build); return { sent: build }; },
  });
  const c = ctx();
  const first = text(await t.run({ id: '1' }, c));
  build = '43';
  const second = text(await t.run({ id: '1', confirm: first.confirm }, c));
  expect(ran).toEqual([]);
  expect(second).toMatchObject({
    needsConfirm: true,
    changed: 'What this would do has changed since the preview, so nothing was done. Show the new preview to the user and confirm again.',
    preview: { sends: 'build 43' },
  });
  expect(second.confirm).not.toBe(first.confirm);
  expect(text(await t.run({ id: '1', confirm: second.confirm }, c))).toEqual({ sent: '43' });
  expect(ran).toEqual(['43']);
});

test('a confirm issued by another tool is held to the preview that tool showed', async () => {
  let build = '42';
  let ran = 0;
  const t = defineTool({
    name: 'send_build2', description: 'Sends.', effect: 'live', input,
    preview: async () => ({ sends: `build ${build}` }),
    handler: async () => { ran++; return { sent: build }; },
  });
  const c = ctx();
  const issued = c.confirms.issue('send_build2', { id: '1' }, { sends: 'build 42' });
  build = '43';
  const r = text(await t.run({ id: '1', confirm: issued.confirm }, c));
  expect(ran).toBe(0);
  expect(r.changed).toContain('has changed since the preview');
  const same = c.confirms.issue('send_build2', { id: '1' }, { sends: 'build 43' });
  expect(text(await t.run({ id: '1', confirm: same.confirm }, c))).toEqual({ sent: '43' });
});
