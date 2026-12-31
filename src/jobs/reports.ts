import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { callOperation } from '../api/op.js';
import { resolveAccount } from '../core/accounts.js';
import type { Deps } from '../core/deps.js';
import { AscHttpError } from '../core/errors.js';
import { defineTool, type Tool } from '../core/tool.js';
import { checkText } from '../profile/text.js';
import { stateWords, type Resource } from './lookup.js';
import { appInput, optionalProjectDir, resolveApp } from './release.js';

function vendorNumberFor(deps: Deps, given: string | undefined): string {
  let saved: string | undefined;
  try {
    saved = resolveAccount(deps).vendorNumber;
  } catch {
    saved = undefined;
  }
  const vendor = given ?? saved;
  if (!vendor) {
    throw new Error(
      'Reports need your vendor number (App Store Connect > Payments and Financial Reports, top left). Pass vendorNumber, or save it with accounts_add.',
    );
  }
  return vendor;
}

/** Reads one of Apple's tab-separated reports into rows keyed by column name. */
export function parseReport(tsv: string): Record<string, string>[] {
  const lines = tsv.split(/\r?\n/).filter((line) => line.trim() !== '');
  const header = lines[0]?.split('\t').map((h) => h.trim());
  if (!header) return [];
  return lines
    .slice(1)
    .map((line) => line.split('\t'))
    // Finance reports end with summary lines such as "Total_Rows"; they have too few columns to be data.
    .filter((cells) => cells.length >= Math.ceil(header.length / 2))
    .map((cells) => Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()])));
}

const MAX_REPORT_BYTES = 200 * 1024 * 1024;

/** Rows of the report, or what Apple said when it has none. */
async function download(deps: Deps, operation: string, query: Record<string, string>): Promise<{ rows: Record<string, string>[] } | { none: string }> {
  try {
    const { body } = await callOperation<Buffer>(deps, operation, { query, accept: 'application/a-gzip', raw: true });
    let text: string;
    try {
      text = gunzipSync(body, { maxOutputLength: MAX_REPORT_BYTES }).toString('utf8');
    } catch (err) {
      if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new Error('That report is larger than 200 MB unpacked, which is more than this tool reads.');
      text = body.toString('utf8');
    }
    return { rows: parseReport(text) };
  } catch (err) {
    if (err instanceof AscHttpError && err.status === 404) {
      const said = err.errors.map((e) => e.detail ?? e.title).find((t) => typeof t === 'string' && t !== '');
      return { none: said ? ` Apple said: "${said}"` : '' };
    }
    throw err;
  }
}

const round2 = (value: number) => Math.round(value * 100) / 100;

type RowKind = 'downloads' | 'redownloads' | 'updates' | 'in-app purchases' | 'other';

/** Apple's Product Type Identifier says what a row counts: 1F a download, 7F an update, 3F a redownload, IA1 a purchase. */
function kindOf(productType: string | undefined): RowKind {
  const type = (productType ?? '').toUpperCase();
  if (/^(IA|FI)/.test(type)) return 'in-app purchases';
  if (/^F?1/.test(type)) return 'downloads';
  if (/^F?7/.test(type)) return 'updates';
  if (/^3/.test(type)) return 'redownloads';
  return 'other';
}

function salesTotals(rows: Record<string, string>[]) {
  const counts: Record<RowKind, number> = { downloads: 0, redownloads: 0, updates: 0, 'in-app purchases': 0, other: 0 };
  const proceeds: Record<string, number> = {};
  const byTitle = new Map<string, { title: string; kind: RowKind; units: number }>();
  for (const row of rows) {
    const n = Number(row.Units ?? 0) || 0;
    const kind = kindOf(row['Product Type Identifier']);
    counts[kind] += n;
    const currency = row['Currency of Proceeds'];
    if (currency) proceeds[currency] = round2((proceeds[currency] ?? 0) + n * (Number(row['Developer Proceeds'] ?? 0) || 0));
    const title = row.Title || row.SKU || 'unknown';
    const key = `${title}\u0000${kind}`;
    const entry = byTitle.get(key) ?? { title, kind, units: 0 };
    entry.units += n;
    byTitle.set(key, entry);
  }
  return {
    downloads: counts.downloads,
    redownloads: counts.redownloads,
    updates: counts.updates,
    inAppPurchases: counts['in-app purchases'],
    ...(counts.other ? { other: counts.other } : {}),
    proceeds,
    byTitle: [...byTitle.values()].sort((a, b) => b.units - a.units).slice(0, 30),
  };
}

function cut(rows: Record<string, string>[], maxRows: number) {
  return {
    table: rows.slice(0, maxRows),
    ...(rows.length > maxRows ? { note: `Showing the first ${maxRows} of ${rows.length} rows. Raise maxRows to see more.` } : {}),
  };
}

const maxRows = z.number().int().min(1).max(2000).optional().describe('Most rows of the report to return. Default 200');

const replyInput = z.object({
  reviewId: z.string().describe('From customer_reviews_list'),
  text: z.string().min(1).describe('The public reply, plain text'),
});

function checkedReply(text: string): string {
  const check = checkText(text, 'customer-review-reply');
  if (!check.ok) throw new Error(`Nothing was sent. ${check.problems.join(' ')} text_check returns a cleaned copy.`);
  return text.trim();
}

export const reportTools: Tool[] = [
  defineTool({
    name: 'sales_report',
    description:
      "Download one of Apple's sales and trends reports and total it: first-time downloads, redownloads, updates and in-app purchases counted apart, proceeds by currency, and units per title. Daily reports appear the day after, Pacific time. Needs the vendor number, from the saved account or passed in.",
    effect: 'read',
    input: z.object({
      date: z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).optional().describe('YYYY-MM-DD for daily or weekly, YYYY-MM for monthly, YYYY for yearly. Default: two days ago'),
      frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']).optional().describe('Default DAILY'),
      reportType: z.enum(['SALES', 'PRE_ORDER', 'NEWSSTAND', 'SUBSCRIPTION', 'SUBSCRIPTION_EVENT', 'SUBSCRIBER', 'SUBSCRIPTION_OFFER_CODE_REDEMPTION', 'INSTALLS', 'FIRST_ANNUAL', 'WIN_BACK_ELIGIBILITY']).optional().describe('Default SALES'),
      reportSubType: z.enum(['SUMMARY', 'DETAILED', 'SUMMARY_INSTALL_TYPE', 'SUMMARY_TERRITORY', 'SUMMARY_CHANNEL']).optional().describe('Default SUMMARY'),
      version: z.string().optional().describe("Apple's report version, such as 1_0 or 1_3. Leave out unless Apple asks for one"),
      vendorNumber: z.string().optional(),
      maxRows,
    }),
    handler: async (args, deps) => {
      const vendor = vendorNumberFor(deps, args.vendorNumber);
      const frequency = args.frequency ?? 'DAILY';
      const reportType = args.reportType ?? 'SALES';
      const reportSubType = args.reportSubType ?? 'SUMMARY';
      const date = args.date ?? new Date(deps.now() - 2 * 86_400_000).toISOString().slice(0, 10);
      const report = `${reportType} ${reportSubType} ${frequency} ${date}`;
      const result = await download(deps, 'sales_reports_get_collection', {
        'filter[vendorNumber]': vendor,
        'filter[reportType]': reportType,
        'filter[reportSubType]': reportSubType,
        'filter[frequency]': frequency,
        'filter[reportDate]': date,
        ...(args.version ? { 'filter[version]': args.version } : {}),
      });
      if ('none' in result) {
        return { report, rows: 0, note: `Apple has no report for that date: either there were no sales, or it is not ready yet (daily reports appear the next day, Pacific time).${result.none}` };
      }
      const { rows } = result;
      return { report, rows: rows.length, ...(reportType === 'SALES' ? { totals: salesTotals(rows) } : {}), ...cut(rows, args.maxRows ?? 200) };
    },
  }),
  defineTool({
    name: 'finance_report',
    description:
      "Download one of Apple's monthly financial reports (what Apple pays out) for a region. Months follow Apple's fiscal calendar. Needs the vendor number, from the saved account or passed in.",
    effect: 'read',
    input: z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/).describe("Apple's fiscal month, YYYY-MM"),
      regionCode: z.string().optional().describe('Such as US, EU, GB or ZZ for all regions together. Default ZZ'),
      reportType: z.enum(['FINANCIAL', 'FINANCE_DETAIL']).optional().describe('Default FINANCIAL. FINANCE_DETAIL needs regionCode Z1'),
      vendorNumber: z.string().optional(),
      maxRows,
    }),
    handler: async (args, deps) => {
      const vendor = vendorNumberFor(deps, args.vendorNumber);
      const reportType = args.reportType ?? 'FINANCIAL';
      const regionCode = args.regionCode ?? (reportType === 'FINANCE_DETAIL' ? 'Z1' : 'ZZ');
      const report = `${reportType} ${regionCode} ${args.month}`;
      const result = await download(deps, 'finance_reports_get_collection', {
        'filter[vendorNumber]': vendor,
        'filter[reportType]': reportType,
        'filter[regionCode]': regionCode,
        'filter[reportDate]': args.month,
      });
      if ('none' in result) return { report, rows: 0, note: `Apple has no financial report for that month and region yet. They appear after the fiscal month closes.${result.none}` };
      const { rows } = result;
      return { report, rows: rows.length, ...cut(rows, args.maxRows ?? 200) };
    },
  }),
  defineTool({
    name: 'customer_reviews_list',
    description: 'Recent App Store customer reviews for an app, the ones without a reply first, with any reply already given.',
    effect: 'read',
    input: z.object({
      app: appInput,
      projectDir: optionalProjectDir,
      limit: z.number().int().min(1).max(200).optional().describe('Default 20'),
      rating: z.number().int().min(1).max(5).optional().describe('Only reviews with this many stars'),
      unansweredOnly: z.boolean().optional(),
    }),
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const { body } = await callOperation(deps, 'apps_customer_reviews_get_to_many_related', {
        pathParams: { id: app.id },
        query: {
          sort: '-createdDate',
          limit: args.limit ?? 20,
          include: 'response',
          ...(args.rating ? { 'filter[rating]': String(args.rating) } : {}),
          ...(args.unansweredOnly ? { 'exists[publishedResponse]': false } : {}),
        },
      });
      const included: Resource[] = body.included ?? [];
      const reviews = ((body.data ?? []) as Resource[]).map((r) => {
        const link = r.relationships?.response?.data;
        const responseId = link && !Array.isArray(link) ? link.id : undefined;
        const reply = responseId ? included.find((i) => i.id === responseId)?.attributes?.responseBody : undefined;
        return {
          id: r.id,
          rating: r.attributes?.rating,
          title: r.attributes?.title,
          body: r.attributes?.body,
          by: r.attributes?.reviewerNickname,
          date: r.attributes?.createdDate,
          territory: r.attributes?.territory,
          answered: responseId !== undefined,
          ...(typeof reply === 'string' ? { reply } : {}),
        };
      });
      reviews.sort((a, b) => Number(a.answered) - Number(b.answered));
      return { app: app.name, reviews, unanswered: reviews.filter((r) => !r.answered).length };
    },
  }),
  defineTool({
    name: 'customer_review_reply',
    description: 'Post a public reply to an App Store customer review. A review has one reply; posting again replaces it.',
    effect: 'live',
    input: replyInput,
    preview: async (args, deps) => {
      const reply = checkedReply(args.text);
      const { body } = await callOperation(deps, 'customer_reviews_get_instance', { pathParams: { id: args.reviewId } });
      const a = body.data?.attributes ?? {};
      return {
        repliesTo: { rating: a.rating, title: a.title, body: a.body, by: a.reviewerNickname },
        reply,
        note: 'The reply is public on the App Store, and the reviewer is notified.',
      };
    },
    handler: async (args, deps) => {
      const reply = checkedReply(args.text);
      const { body } = await callOperation(deps, 'customer_review_responses_create_instance', {
        body: {
          data: {
            type: 'customerReviewResponses',
            attributes: { responseBody: reply },
            relationships: { review: { data: { type: 'customerReviews', id: args.reviewId } } },
          },
        },
      });
      return { replied: args.reviewId, state: stateWords(String(body.data?.attributes?.state ?? 'PENDING_PUBLISH')) };
    },
  }),
];
