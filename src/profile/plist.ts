/** A small reader for XML property lists (Info.plist, PrivacyInfo.xcprivacy). */

type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m] ?? m);

export function parsePlist(xml: string): PlistValue | undefined {
  const start = xml.indexOf('<plist');
  if (start < 0) return undefined;
  const tokens = xml
    .slice(xml.indexOf('>', start) + 1)
    .match(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g);
  if (!tokens) return undefined;
  let i = 0;

  const skip = () => {
    while (i < tokens.length && (/^\s*$/.test(tokens[i]!) || tokens[i]!.startsWith('<!--'))) i++;
  };
  const text = (close: string): string => {
    let out = '';
    while (i < tokens.length && tokens[i] !== close) out += tokens[i++];
    i++;
    return decode(out);
  };
  const value = (): PlistValue | undefined => {
    skip();
    const tag = tokens[i++];
    switch (tag) {
      case '<true/>': return true;
      case '<false/>': return false;
      case '<string/>': return '';
      case '<string>': return text('</string>');
      case '<integer>': return parseInt(text('</integer>'), 10);
      case '<real>': return parseFloat(text('</real>'));
      case '<date>': return text('</date>');
      case '<data>': return text('</data>').replace(/\s+/g, '');
      case '<array/>': return [];
      case '<dict/>': return {};
      case '<array>': {
        const items: PlistValue[] = [];
        for (;;) {
          skip();
          if (i >= tokens.length) return undefined;
          if (tokens[i] === '</array>') { i++; return items; }
          const item = value();
          if (item === undefined) return undefined;
          items.push(item);
        }
      }
      case '<dict>': {
        const dict: { [key: string]: PlistValue } = {};
        for (;;) {
          skip();
          if (i >= tokens.length) return undefined;
          if (tokens[i] === '</dict>') { i++; return dict; }
          if (tokens[i++] !== '<key>') return undefined;
          const key = text('</key>');
          const item = value();
          if (item === undefined) return undefined;
          dict[key] = item;
        }
      }
      default: return undefined;
    }
  };
  return value();
}
