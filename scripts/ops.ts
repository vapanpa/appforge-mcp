/**
 * Developer helper: look things up in the generated catalog.
 *   node --import tsx scripts/ops.ts search beta groups
 *   node --import tsx scripts/ops.ts describe apps_get_collection
 *   node --import tsx scripts/ops.ts schema ScreenshotDisplayType
 */
import { loadCatalog, findOperation } from '../src/api/catalog.js';
import { resolveSchema } from '../src/api/describe.js';
import { searchOperations } from '../src/api/search.js';

const [command, ...rest] = process.argv.slice(2);
if (command === 'search') {
  for (const o of searchOperations({ query: rest.join(' '), limit: 50 })) {
    console.log(`${o.method.padEnd(6)} ${o.name}  ${o.path}  [${o.effect}]`);
  }
} else if (command === 'describe') {
  for (const name of rest) {
    const op = findOperation(name);
    if (!op) { console.log(`no operation ${name}`); continue; }
    console.log(`${op.method} ${op.path}  (${op.name})`);
    for (const p of op.params.filter((x) => !x.name.startsWith('fields['))) {
      console.log(`  ${p.in} ${p.name}${p.required ? '*' : ''}: ${p.type}${p.enum ? ' ' + JSON.stringify(p.enum) : ''}`);
    }
    if (op.bodySchema) {
      const body = resolveSchema(loadCatalog(), op.bodySchema, 3) as any;
      const data = body?.properties?.data;
      const d = data?.items ?? data;
      console.log(`  body ${op.bodySchema}: type=${JSON.stringify(d?.properties?.type?.enum)}`);
      console.log(`    attributes: ${JSON.stringify(Object.keys(d?.properties?.attributes?.properties ?? {}))} required=${JSON.stringify(d?.properties?.attributes?.required ?? [])}`);
      const rels = d?.properties?.relationships?.properties ?? {};
      console.log(`    relationships: ${JSON.stringify(Object.keys(rels))} required=${JSON.stringify(d?.properties?.relationships?.required ?? [])}`);
    }
  }
} else if (command === 'schema') {
  console.log(JSON.stringify(resolveSchema(loadCatalog(), rest[0]!, Number(rest[1] ?? 2)), null, 1));
} else {
  console.log('usage: ops.ts search <words> | describe <operation...> | schema <Name> [depth]');
}
