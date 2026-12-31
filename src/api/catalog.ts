import { readFileSync } from 'node:fs';
import type { Catalog, CatalogOperation } from './catalog-build.js';

export type { Catalog, CatalogOperation, CatalogParam, HttpMethod } from './catalog-build.js';

let catalog: Catalog | undefined;
let byName: Map<string, CatalogOperation> | undefined;

/** The generated catalog, read once on first use. */
export function loadCatalog(): Catalog {
  if (!catalog) {
    const file = new URL('../../catalog/catalog.generated.json', import.meta.url);
    catalog = JSON.parse(readFileSync(file, 'utf8')) as Catalog;
    byName = new Map(catalog.operations.map((o) => [o.name, o]));
  }
  return catalog;
}

export function findOperation(name: string): CatalogOperation | undefined {
  loadCatalog();
  return byName!.get(name);
}
