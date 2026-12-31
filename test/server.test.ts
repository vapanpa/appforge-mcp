import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import { testDeps } from './helpers/deps.js';

let client: Client;
beforeEach(async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(testDeps()).connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
});

test('lists the core tools, with annotations', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const n of ['accounts_add', 'accounts_list', 'accounts_remove', 'accounts_use', 'asc_call', 'asc_describe', 'asc_search', 'auth_status']) {
    expect(names).toContain(n);
  }
  expect(new Set(names).size).toBe(names.length);
  expect(tools.find((t) => t.name === 'asc_search')!.annotations).toMatchObject({ readOnlyHint: true });
  for (const t of tools) expect(t.name.length).toBeLessThanOrEqual(48);
});
test('calls a tool end to end', async () => {
  const r = await client.callTool({ name: 'asc_search', arguments: { query: 'apps', limit: 1 } });
  expect(JSON.parse((r.content as any)[0].text).found).toBe(1);
});
test('an unknown tool is an error result', async () => {
  const r = await client.callTool({ name: 'nope', arguments: {} });
  expect(r.isError).toBe(true);
});
test('tells the client how to use it', () => {
  expect(client.getInstructions()).toContain('asc_search to find the operation');
});
