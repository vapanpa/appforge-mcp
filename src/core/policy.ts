/**
 * The safety policy: what runs at once, and what must be previewed and confirmed.
 *
 *   read   only looks
 *   local  changes files on this computer only, never App Store Connect
 *   draft  changes something in App Store Connect that is not live and reaches nobody
 *   live   changes a live app or reaches other people: preview, then confirm
 */
import { createHash, randomBytes } from 'node:crypto';

export type Effect = 'read' | 'local' | 'draft' | 'live';

/**
 * Writes that are safe to run through asc_call without a confirm.
 * Deliberately short: listing text, build settings and test groups are left
 * out because the same operation can also change something live.
 */
export const DRAFT_OPERATIONS: ReadonlySet<string> = new Set([
  'app_store_review_details_create_instance',
  'app_store_review_details_update_instance',
  'app_store_review_attachments_create_instance',
  'app_store_review_attachments_update_instance',
  // Seen by App Review only, and only once the purchase is submitted.
  'in_app_purchase_app_store_review_screenshots_create_instance',
  'in_app_purchase_app_store_review_screenshots_update_instance',
  'subscription_app_store_review_screenshots_create_instance',
  'subscription_app_store_review_screenshots_update_instance',
  'age_rating_declarations_update_instance',
  'app_store_versions_create_instance',
  'app_store_versions_build_update_to_one_relationship',
  'app_screenshot_sets_create_instance',
  'app_screenshots_create_instance',
  'app_screenshots_update_instance',
  'app_preview_sets_create_instance',
  'app_previews_create_instance',
  'app_previews_update_instance',
  'beta_app_localizations_create_instance',
  'beta_app_localizations_update_instance',
  'beta_build_localizations_create_instance',
  'beta_build_localizations_update_instance',
  'beta_app_review_details_update_instance',
  'beta_license_agreements_update_instance',
]);

export function effectOfOperation(op: { name: string; method: string }): Effect {
  if (op.method === 'GET') return 'read';
  if (op.method === 'DELETE') return 'live';
  return DRAFT_OPERATIONS.has(op.name) ? 'draft' : 'live';
}

export function isReadOnly(env: Record<string, string | undefined>): boolean {
  // A safety switch should fail closed: any value turns it on except an explicit "off".
  const value = (env.APPFORGE_READ_ONLY ?? '').trim().toLowerCase();
  return value !== '' && !['0', 'false', 'no', 'off'].includes(value);
}

export class ConfirmError extends Error {
  constructor(readonly code: 'unknown' | 'expired' | 'mismatch') {
    super(`confirm ${code}`);
    this.name = 'ConfirmError';
  }
}

const TTL_MS = 600_000;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonical(v);
    }
    return out;
  }
  return value;
}

function fingerprint(tool: string, args: unknown): string {
  const { confirm: _confirm, ...rest } = (args && typeof args === 'object' ? args : {}) as Record<
    string,
    unknown
  >;
  return createHash('sha256')
    .update(tool)
    .update('\0')
    .update(JSON.stringify(canonical(rest)))
    .digest('hex');
}

/** A stable hash of a preview, to tell whether the situation changed after the user saw it. */
export function previewHash(preview: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(preview)) ?? '').digest('hex');
}

/** One-time confirm values, each tied to one tool and one exact set of arguments. */
export class ConfirmStore {
  private readonly entries = new Map<string, { fingerprint: string; expiresAt: number; shown?: string }>();

  constructor(private readonly now: () => number) {}

  /** `preview` is what the user is shown; the confirm then holds only while the same preview still applies. */
  issue(tool: string, args: unknown, preview?: unknown): { confirm: string; expiresAt: string } {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt + TTL_MS < now) this.entries.delete(key);
    }
    const confirm = randomBytes(16).toString('base64url');
    const expiresAt = now + TTL_MS;
    this.entries.set(confirm, {
      fingerprint: fingerprint(tool, args),
      expiresAt,
      ...(preview !== undefined ? { shown: previewHash(preview) } : {}),
    });
    return { confirm, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Uses up the confirm. Returns the hash of the preview it was issued for, when one was given. */
  redeem(tool: string, args: unknown, confirm: string): string | undefined {
    const entry = this.entries.get(confirm);
    if (!entry) throw new ConfirmError('unknown');
    if (entry.expiresAt < this.now()) {
      this.entries.delete(confirm);
      throw new ConfirmError('expired');
    }
    if (entry.fingerprint !== fingerprint(tool, args)) throw new ConfirmError('mismatch');
    this.entries.delete(confirm);
    return entry.shown;
  }
}
