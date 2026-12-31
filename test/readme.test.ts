import { readFileSync } from 'node:fs';
import { allTools } from '../src/tools.js';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('the README lists every tool, and no tool that does not exist', () => {
  const names = new Set(allTools.map((t) => t.name));
  const section = readme.slice(readme.indexOf('## Tools'), readme.indexOf('## Development'));
  const listed = new Set([...section.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!));
  expect([...names].filter((n) => !listed.has(n))).toEqual([]);
  expect([...listed].filter((n) => !names.has(n))).toEqual([]);
});
