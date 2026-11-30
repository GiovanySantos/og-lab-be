import { clientAddressOf } from '../client-address.js';

describe('clientAddressOf (E3, N3)', () => {
  it('keeps an IPv4 address as both the key and the forwarded value', () => {
    expect(clientAddressOf('203.0.113.7')).toEqual({ key: '203.0.113.7', forwarded: '203.0.113.7' });
  });

  it.each([
    { ip: '::ffff:203.0.113.7', ipv4: '203.0.113.7' },
    { ip: '::ffff:203.0.113.8', ipv4: '203.0.113.8' },
    { ip: '::FFFF:127.0.0.1', ipv4: '127.0.0.1' },
    { ip: '::ffff:cb00:7107', ipv4: '203.0.113.7' },
    { ip: '0:0:0:0:0:ffff:cb00:7107', ipv4: '203.0.113.7' },
  ])('turns the IPv4-mapped $ip into $ipv4, for the keys and Sb-Forwarded-For', ({ ip, ipv4 }) => {
    expect(clientAddressOf(ip)).toEqual({ key: ipv4, forwarded: ipv4 });
  });

  it('keeps two distinct IPv4-mapped addresses apart', () => {
    expect(clientAddressOf('::ffff:203.0.113.7')?.key).not.toBe(clientAddressOf('::ffff:203.0.113.8')?.key);
  });

  it('keys any other IPv6 address by its /64 and forwards it whole', () => {
    expect(clientAddressOf('2001:db8:1:2::7')).toEqual({ key: '2001:db8:1:2::/64', forwarded: '2001:db8:1:2::7' });
    expect(clientAddressOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toEqual({
      key: '2001:db8:1:2::/64',
      forwarded: '2001:db8:1:2:aaaa:bbbb:cccc:dddd',
    });
  });

  it('gives two addresses in one /64 the same key, and other /64s their own', () => {
    expect(clientAddressOf('2001:db8:1:2::7')?.key).toBe(clientAddressOf('2001:db8:1:2:ffff::1')?.key);
    expect(clientAddressOf('2001:db8:1:3::7')?.key).not.toBe(clientAddressOf('2001:db8:1:2::7')?.key);
  });

  it.each([
    { ip: '::1', key: '0:0:0:0::/64' },
    { ip: '::', key: '0:0:0:0::/64' },
    { ip: 'fe80::1%eth0', key: 'fe80:0:0:0::/64' },
    { ip: '64:ff9b::203.0.113.7', key: '64:ff9b:0:0::/64' },
    { ip: '2001:db8::', key: '2001:db8:0:0::/64' },
  ])('expands $ip to the key $key', ({ ip, key }) => {
    expect(clientAddressOf(ip)?.key).toBe(key);
  });

  it('forwards an address without its zone', () => {
    expect(clientAddressOf('fe80::1%eth0')?.forwarded).toBe('fe80::1');
  });

  it.each([undefined, '', 'localhost', '203.0.113', '2001:db8::1::2'])('has no address for %j', (ip) => {
    expect(clientAddressOf(ip)).toBeNull();
  });
});
