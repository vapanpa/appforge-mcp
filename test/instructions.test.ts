import { INSTRUCTIONS } from '../src/server.js';
import { allTools } from '../src/tools.js';

test('the instructions lead with ship and the App Review tools', () => {
  expect(INSTRUCTIONS).toContain('call ship');
  for (const name of ['ship', 'review_status', 'review_reply_prepare', 'testflight_status', 'profile_confirm', 'asc_search']) {
    expect(INSTRUCTIONS).toContain(name);
  }
});

test('every tool the instructions name exists', () => {
  const names = new Set(allTools.map((t) => t.name));
  const mentioned = INSTRUCTIONS.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
  expect(mentioned.length).toBeGreaterThan(5);
  expect(mentioned.filter((m) => !names.has(m))).toEqual([]);
});

test('tool names are unique', () => {
  const names = allTools.map((t) => t.name);
  expect(new Set(names).size).toBe(names.length);
});
