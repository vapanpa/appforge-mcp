/**
 * Turns Apple's OpenAPI spec into the compact catalog the server ships with:
 * every operation, its parameters, and the schemas its request bodies use.
 */

export interface CatalogParam {
  name: string;
  in: 'path' | 'query';
  required: boolean;
  type: 'string' | 'integer' | 'boolean' | 'array';
  enum?: string[];
  description?: string;
}

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface CatalogOperation {
  /** snake_case of Apple's operationId */
  name: string;
  operationId: string;
  method: HttpMethod;
  path: string;
  tag: string;
  summary: string;
  params: CatalogParam[];
  /** Component name of the request body, such as "AppStoreVersionCreateRequest". */
  bodySchema?: string;
}

export interface Catalog {
  specVersion: string;
  operations: CatalogOperation[];
  schemas: Record<string, unknown>;
}

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const METHODS: HttpMethod[] = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];

/** From devinwang/app-store-connect-mcp scripts/codegen.ts (MIT). */
export function toSnakeCase(id: string): string {
  return id
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/_+/g, '_')
    .toLowerCase();
}

function words(camel: string): string {
  return toSnakeCase(camel).replace(/_/g, ' ');
}

function summarize(operationId: string, method: string, path: string): string {
  const parts = operationId.split('_');
  const ending = parts[parts.length - 1];
  const r = words(parts[0] ?? '');
  const s = parts.length === 3 ? words(parts[1] ?? '') : '';
  if (parts.length === 2) {
    switch (ending) {
      case 'getCollection': return `List ${r}`;
      case 'getInstance': return `Get one of ${r} by id`;
      case 'createInstance': return `Create one of ${r}`;
      case 'updateInstance': return `Update one of ${r}`;
      case 'deleteInstance': return `Delete one of ${r}`;
    }
  }
  if (parts.length === 3) {
    switch (ending) {
      case 'getToManyRelated': return `List the ${s} of one of ${r}`;
      case 'getToOneRelated': return `Get the ${s} of one of ${r}`;
      case 'getToManyRelationship': return `List the ids of the ${s} of one of ${r}`;
      case 'getToOneRelationship': return `Get the id of the ${s} of one of ${r}`;
      case 'updateToOneRelationship': return `Set the ${s} of one of ${r}`;
      case 'createToManyRelationship': return `Add ${s} to one of ${r}`;
      case 'replaceToManyRelationship': return `Replace the ${s} of one of ${r}`;
      case 'deleteToManyRelationship': return `Remove ${s} from one of ${r}`;
      case 'getMetrics': return `Get ${s} metrics for one of ${r}`;
    }
  }
  return `${method} ${path}`;
}

function toParam(p: Any): CatalogParam | null {
  if (p?.in !== 'path' && p?.in !== 'query') return null;
  const schema = p.schema ?? {};
  const type: CatalogParam['type'] =
    schema.type === 'array' || schema.type === 'integer' || schema.type === 'boolean'
      ? schema.type
      : schema.type === 'number'
        ? 'integer'
        : 'string';
  const values = type === 'array' ? schema.items?.enum : schema.enum;
  return {
    name: String(p.name),
    in: p.in,
    required: p.required === true,
    type,
    ...(Array.isArray(values) ? { enum: values.map(String) } : {}),
    ...(p.description ? { description: String(p.description) } : {}),
  };
}

function refName(ref: unknown): string | undefined {
  return typeof ref === 'string' ? ref.split('/').pop() : undefined;
}

function* refsIn(value: unknown): Generator<string> {
  if (Array.isArray(value)) {
    for (const item of value) yield* refsIn(item);
  } else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (key === '$ref') {
        const name = refName(v);
        if (name) yield name;
      } else {
        yield* refsIn(v);
      }
    }
  }
}

export function buildCatalog(spec: unknown): Catalog {
  const doc = spec as Any;
  const allSchemas: Record<string, unknown> = doc.components?.schemas ?? {};
  const operations: CatalogOperation[] = [];

  for (const [path, item] of Object.entries<Any>(doc.paths ?? {})) {
    const shared: Any[] = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = item[method.toLowerCase()];
      if (!op?.operationId) continue;
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])]
        .map(toParam)
        .filter((p): p is CatalogParam => p !== null);
      const bodySchema = refName(op.requestBody?.content?.['application/json']?.schema?.$ref);
      operations.push({
        name: toSnakeCase(op.operationId),
        operationId: op.operationId,
        method,
        path,
        tag: Array.isArray(op.tags) && op.tags[0] ? String(op.tags[0]) : '',
        summary: summarize(op.operationId, method, path),
        params,
        ...(bodySchema ? { bodySchema } : {}),
      });
    }
  }

  operations.sort(
    (a, b) =>
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      METHODS.indexOf(a.method) - METHODS.indexOf(b.method),
  );

  const schemas: Record<string, unknown> = {};
  const queue = operations.flatMap((o) => (o.bodySchema ? [o.bodySchema] : []));
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (name in schemas || !(name in allSchemas)) continue;
    schemas[name] = allSchemas[name];
    queue.push(...refsIn(allSchemas[name]));
  }

  return { specVersion: String(doc.info?.version ?? ''), operations, schemas };
}
