/**
 * A fake App Store Connect that knows Apple's spec. Every request must match a
 * real operation, use only that operation's query parameters, and (for writes)
 * carry a body that fits Apple's schema. Anything else lands in `problems`,
 * which tests assert is empty.
 */
import { Ajv, type ValidateFunction } from 'ajv';
import { loadCatalog, type CatalogOperation } from '../../src/api/catalog.js';
import { fakeAsc, type Fake, type FakeResponse } from './fake-asc.js';

export interface SpecRequest {
  op: string;
  pathParams: Record<string, string>;
  query: URLSearchParams;
  body: any;
}
export type SpecHandler = (req: SpecRequest) => unknown;
export interface SpecFake extends Fake {
  problems: string[];
  /** Operation names in the order they were called. */
  ops: string[];
  /** Bodies of write calls, by operation name, in order. */
  bodies: Record<string, any[]>;
}

let routes: { op: CatalogOperation; re: RegExp; names: string[] }[] | undefined;
let ajv: Ajv | undefined;
const validators = new Map<string, ValidateFunction>();

function setUp(): void {
  if (routes) return;
  const catalog = loadCatalog();
  routes = catalog.operations.map((op) => {
    const names: string[] = [];
    const pattern = op.path.replace(/\{([^}]+)\}/g, (_m, n: string) => {
      names.push(n);
      return '([^/]+)';
    });
    return { op, re: new RegExp(`^${pattern}$`), names };
  });
  ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
  ajv.addSchema({ $id: 'asc.json', components: { schemas: forAjv(catalog.schemas) } });
}

/** Apple writes OpenAPI 3.0 "nullable"; turn it into something a JSON Schema validator accepts. */
function forAjv(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(forAjv);
  if (!value || typeof value !== 'object') return value;
  const { nullable, ...rest } = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) out[k] = forAjv(v);
  if (nullable === true) return { anyOf: [out, { type: 'null' }] };
  return out;
}

function validator(schemaName: string): ValidateFunction {
  let v = validators.get(schemaName);
  if (!v) {
    v = ajv!.compile({ $ref: `asc.json#/components/schemas/${schemaName}` });
    validators.set(schemaName, v);
  }
  return v;
}

function isResponse(value: unknown): value is FakeResponse {
  return typeof value === 'object' && value !== null && typeof (value as FakeResponse).status === 'number';
}

export function specFake(handlers: Record<string, SpecHandler>): SpecFake {
  setUp();
  const problems: string[] = [];
  const ops: string[] = [];
  const bodies: Record<string, any[]> = {};
  const fake = fakeAsc(async (req) => {
    const path = decodeURI(req.url.pathname);
    const route = routes!.find((r) => r.op.method === req.method && r.re.test(path));
    if (!route) {
      problems.push(`no such operation: ${req.method} ${path}`);
      return { status: 404, body: { errors: [{ code: 'NOT_FOUND' }] } };
    }
    const { op } = route;
    ops.push(op.name);
    const match = route.re.exec(path)!;
    const pathParams = Object.fromEntries(route.names.map((n, i) => [n, decodeURIComponent(match[i + 1]!)]));
    const allowed = new Set(op.params.filter((p) => p.in === 'query').map((p) => p.name));
    for (const key of req.url.searchParams.keys()) {
      if (key !== 'cursor' && !allowed.has(key)) problems.push(`${op.name}: unknown query parameter ${key}`);
    }
    for (const p of op.params) {
      const value = req.url.searchParams.get(p.name);
      if (value !== null && p.enum) {
        for (const item of value.split(',')) {
          if (!p.enum.includes(item)) problems.push(`${op.name}: ${p.name} does not allow ${item}`);
        }
      }
    }
    if (op.bodySchema) {
      (bodies[op.name] ??= []).push(req.body);
      const validate = validator(op.bodySchema);
      if (!validate(req.body)) {
        problems.push(`${op.name}: body does not fit ${op.bodySchema}: ${ajv!.errorsText(validate.errors)}`);
      }
    } else if (req.body !== undefined) {
      problems.push(`${op.name}: sent a body but takes none`);
    }
    const handler = handlers[op.name];
    if (!handler) {
      problems.push(`unhandled operation: ${op.name}`);
      return { status: 500, body: { errors: [{ code: 'TEST_UNHANDLED' }] } };
    }
    const result = await handler({ op: op.name, pathParams, query: req.url.searchParams, body: req.body });
    if (isResponse(result)) return result;
    if (result === undefined) return { status: 204 };
    return { status: req.method === 'POST' ? 201 : 200, body: result };
  });
  return Object.assign(fake, { problems, ops, bodies });
}

/** A JSON:API resource for fake responses. */
export function res(type: string, id: string, attributes: Record<string, unknown> = {}, relationships?: Record<string, unknown>) {
  return { type, id, attributes, ...(relationships ? { relationships } : {}) };
}
