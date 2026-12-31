/** Checks text against the limits and plain-text rules of the App Store Connect field it is for. */

export const FIELD_LIMITS = {
  'review-notes': 4000,
  'review-reply': 4000,
  description: 4000,
  'whats-new': 4000,
  'promotional-text': 170,
  keywords: 100,
  name: 30,
  subtitle: 30,
  'testflight-what-to-test': 4000,
  'testflight-description': 4000,
  'customer-review-reply': 5970,
} as const;
export type TextField = keyof typeof FIELD_LIMITS;
export const TEXT_FIELDS = Object.keys(FIELD_LIMITS) as TextField[];

export interface TextCheck {
  field: TextField;
  length: number;
  limit: number;
  ok: boolean;
  problems: string[];
  /** The same text with markdown taken out. */
  cleaned: string;
}

const MARKDOWN: { label: string; test: RegExp }[] = [
  { label: 'headings', test: /^#{1,6}[ \t]+\S/m },
  { label: 'bold or italic marks', test: /\*\*[^*\n]+\*\*|__[^_\n]+__|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*])/ },
  { label: 'code marks', test: /`[^`\n]+`|^```/m },
  { label: 'links', test: /\[[^\]\n]+\]\([^)\s]+\)/ },
  { label: 'bullet marks', test: /^[ \t]*\*[ \t]+\S/m },
];

export function stripMarkdown(text: string): string {
  return text
    .replace(/^([ \t]*)\*([ \t]+)(?=\S)/gm, '$1-$2')
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/^```.*\n?/gm, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(?<![\w*])\*([^*\s][^*\n]*)\*(?![\w*])/g, '$1')
    .replace(/^#{1,6}[ \t]+(?=\S)/gm, '')
    .trimEnd();
}

const n = (value: number) => value.toLocaleString('en-US');

export function checkText(text: string, field: TextField): TextCheck {
  const limit = FIELD_LIMITS[field];
  const problems: string[] = [];
  const found = MARKDOWN.filter((m) => m.test.test(text)).map((m) => m.label);
  if (found.length > 0) problems.push(`Contains markdown, which Apple shows literally: ${found.join(', ')}.`);
  if (text.length > limit) {
    problems.push(`${n(text.length)} characters; the limit is ${n(limit)}. Cut ${n(text.length - limit)}.`);
  }
  return { field, length: text.length, limit, ok: problems.length === 0, problems, cleaned: stripMarkdown(text) };
}
