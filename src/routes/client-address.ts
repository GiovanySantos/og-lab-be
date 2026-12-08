import { isIP } from 'node:net';
import type { ClientAddress } from '../domain/sessions.js';

/** An IPv6 address that ends in a dotted IPv4 quad, such as `::ffff:203.0.113.7`. */
const DOTTED_TAIL = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * The client's address from `req.ip` (E3, M6, N3). An IPv4-mapped IPv6
 * address (`::ffff:0:0/96`), which `req.ip` gives for an IPv4 client
 * whenever the server listens on `::`, becomes its IPv4 address, both for
 * the limiter keys and for `Sb-Forwarded-For`. Any other IPv6 address keys
 * the limiters by its /56, the smallest prefix an ISP commonly hands one
 * customer, so one subscriber cannot spread over 256 keys (M-1); GoTrue gets
 * it whole. `null` when there is no
 * address to read.
 */
export function clientAddressOf(ip: string | undefined): ClientAddress | null {
  const address: string = (ip ?? '').replace(/%.*$/s, '');
  const family: number = isIP(address);

  if (family === 4) {
    return { key: address, forwarded: address };
  }

  if (family !== 6) {
    return null;
  }

  const groups: number[] = hextets(address);

  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const ipv4: string = groups
      .slice(6)
      .flatMap((group) => [group >> 8, group & 0xff])
      .join('.');

    return { key: ipv4, forwarded: ipv4 };
  }

  const prefix: number[] = groups.slice(0, 4).map((group, index) => (index === 3 ? group & 0xff00 : group));

  return {
    key: `${prefix.map((group) => group.toString(16)).join(':')}::/56`,
    forwarded: address,
  };
}

/** The eight 16-bit groups of a valid IPv6 address. */
function hextets(address: string): number[] {
  const dotted: RegExpExecArray | null = DOTTED_TAIL.exec(address);
  const text: string =
    dotted === null
      ? address
      : `${String(dotted[1])}${pair(dotted[2], dotted[3])}:${pair(dotted[4], dotted[5])}`;
  const gap: number = text.indexOf('::');

  if (gap === -1) {
    return groupsOf(text);
  }

  const left: number[] = groupsOf(text.slice(0, gap));
  const right: number[] = groupsOf(text.slice(gap + 2));

  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

function pair(high: string | undefined, low: string | undefined): string {
  return ((Number(high) << 8) | Number(low)).toString(16);
}

function groupsOf(text: string): number[] {
  return text === '' ? [] : text.split(':').map((group) => Number.parseInt(group, 16));
}
