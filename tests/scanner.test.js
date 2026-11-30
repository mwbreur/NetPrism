import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePrivateCidr, netmaskToPrefix, detectDefaultSubnet } from '../server/scanner.js';

test('parsePrivateCidr parses valid private subnets and rejects public/out-of-range', () => {
  const ips24 = parsePrivateCidr('192.168.1.0/24');
  assert.equal(ips24.length, 254);
  assert.equal(ips24[0], '192.168.1.1');
  assert.equal(ips24.at(-1), '192.168.1.254');

  const ips25 = parsePrivateCidr('10.20.30.128/25');
  assert.equal(ips25.length, 126);
  assert.equal(ips25[0], '10.20.30.129');
  assert.equal(ips25.at(-1), '10.20.30.254');

  assert.throws(() => parsePrivateCidr('8.8.8.0/24'), /private LAN/i);
  assert.throws(() => parsePrivateCidr('192.168.0.0/16'), /between \/22 and \/30/i);
  assert.throws(() => parsePrivateCidr('not-a-cidr'), /Invalid CIDR/i);
});

test('netmaskToPrefix converts valid masks and rejects non-contiguous masks', () => {
  assert.equal(netmaskToPrefix('255.255.252.0'), 22);
  assert.equal(netmaskToPrefix('255.255.254.0'), 23);
  assert.equal(netmaskToPrefix('255.255.255.0'), 24);
  assert.equal(netmaskToPrefix('255.255.255.128'), 25);
  assert.equal(netmaskToPrefix('255.255.1.0'), null);
  assert.equal(netmaskToPrefix('invalid'), null);
});

test('detectDefaultSubnet respects /22, /23, /24, /25 and skips loopback/public interfaces', () => {
  assert.equal(
    detectDefaultSubnet({
      lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1', netmask: '255.0.0.0' }],
      wan: [{ family: 'IPv4', internal: false, address: '203.0.113.5', netmask: '255.255.255.0' }],
      lan: [{ family: 'IPv4', internal: false, address: '10.0.5.42', netmask: '255.255.252.0' }],
    }),
    '10.0.4.0/22'
  );

  assert.equal(
    detectDefaultSubnet({
      eth0: [{ family: 'IPv4', internal: false, address: '192.168.11.77', netmask: '255.255.254.0' }],
    }),
    '192.168.10.0/23'
  );

  assert.equal(
    detectDefaultSubnet({
      eth0: [{ family: 'IPv4', internal: false, address: '172.16.4.200', netmask: '255.255.255.128' }],
    }),
    '172.16.4.128/25'
  );

  // Non-contiguous mask falls back safely
  assert.equal(
    detectDefaultSubnet({
      eth0: [{ family: 'IPv4', internal: false, address: '192.168.5.10', netmask: '255.255.1.0' }],
    }),
    '192.168.1.0/24'
  );
});

test('detectDefaultSubnet accepts numeric IPv4 family values', () => {
  assert.equal(
    detectDefaultSubnet({
      eth0: [{ family: 4, internal: false, address: '10.20.30.42', netmask: '255.255.254.0' }],
    }),
    '10.20.30.0/23'
  );
});
