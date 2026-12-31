/** Builds catalog/catalog.generated.json from Apple's spec. Run with: npm run catalog */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildCatalog } from '../src/api/catalog-build.js';

const spec = JSON.parse(readFileSync('spec/app-store-connect-openapi.json', 'utf8'));
const catalog = buildCatalog(spec);
mkdirSync('catalog', { recursive: true });
writeFileSync('catalog/catalog.generated.json', JSON.stringify(catalog));
console.log(`${catalog.operations.length} operations, ${Object.keys(catalog.schemas).length} schemas`);
