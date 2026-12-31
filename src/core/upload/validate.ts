/**
 * Checks on where file data may be sent.
 *
 * App Store Connect answers an asset "create" call with upload addresses.
 * Before any bytes go to one, the address must be plain https on port 443 with
 * a real DNS name, and every address that name resolves to must be public.
 * Design after zelentsov-dev/asc-mcp (MIT): AssetPinnedUploadTransport.swift
 * and AssetDNSResolver.swift.
 */
import { isIP } from 'node:net';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type DnsLookup = (host: string) => Promise<ResolvedAddress[]>;

const MAX_URL_LENGTH = 32 * 1024;
const MAX_ADDRESSES = 32;
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function refuse(reason: string): never {
  throw new Error(`Refusing to upload: ${reason}`);
}

export function validateUploadUrl(raw: string): URL {
  if (raw.length > MAX_URL_LENGTH) refuse('the address is too long');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    refuse('the address is not a valid URL');
  }
  if (url.protocol !== 'https:') refuse('the address is not https');
  if (url.username || url.password) refuse('the address contains a username or password');
  if (url.port && url.port !== '443') refuse('the address uses a port other than 443');
  if (url.hash) refuse('the address has a fragment');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || isIP(host) !== 0) refuse('the host is an IP address, not a name');
  const labels = host.split('.');
  if (
    labels.length < 2 ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    refuse('the host is a local name');
  }
  if (host.length > 253 || !labels.every((l) => LABEL_RE.test(l))) {
    refuse('the host is not a valid DNS name');
  }
  return url;
}

function ipv4Parts(address: string): number[] | null {
  const parts = address.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return parts;
}

function isPublicV4(address: string): boolean {
  const p = ipv4Parts(address);
  if (!p) return false;
  const [a, b, c] = p as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  if (a >= 224) return false; // multicast and reserved
  return true;
}

/** Expands an IPv6 address to its 8 groups, or null if it is not one. */
function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase().split('%')[0] ?? '';
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = ipv4Parts(tail);
    if (!v4) return null;
    const [a, b, c, d] = v4 as [number, number, number, number];
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest].map((g) =>
    /^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN,
  );
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : null;
}

function isPublicV6(address: string): boolean {
  const g = ipv6Groups(address);
  if (!g) return false;
  const [g0, g1] = g as [number, number, ...number[]];
  // Only global unicast 2000::/3 can be public; everything else is local, mapped or reserved.
  if ((g0 & 0xe000) !== 0x2000) return false;
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // documentation
  if (g0 === 0x2001 && g1 < 0x0200) return false; // Teredo, benchmarking and other special blocks
  if (g0 === 0x2002) return false; // 6to4, which can wrap a private IPv4 address
  return true;
}

export function isPublicAddress(address: string, family: 4 | 6): boolean {
  return family === 4 ? isPublicV4(address) : isPublicV6(address);
}

/** Resolves a host once and insists that every address it has is public. */
export async function resolvePublic(host: string, lookup: DnsLookup): Promise<ResolvedAddress[]> {
  const addresses = await lookup(host);
  if (addresses.length === 0) refuse(`${host} did not resolve to any address`);
  if (addresses.length > MAX_ADDRESSES) refuse(`${host} resolves to too many addresses`);
  if (!addresses.every((a) => isPublicAddress(a.address, a.family))) {
    refuse(`${host} resolves to a private or local address`);
  }
  return addresses;
}
