import { describe, it, expect } from 'vitest';
import { parseApache, parseSs, describeCommand, apacheSiteFor, isLocalAddress } from '../src/services/localSites.js';

describe('local sites', () => {
  it('parses vhosts: port, ssl, names, docroot, aliases; ignores comments', () => {
    const v = parseApache([{ file: 'a.conf', text: `
Listen 8081
<VirtualHost *:8081>
  # DocumentRoot /wrong
  DocumentRoot "/srv/www/orders/app"
</VirtualHost>
<VirtualHost [2001:db8::1]:8443>
  DocumentRoot "/srv/www/my site"
</VirtualHost>
<VirtualHost *:443>
  ServerName Buildbox.tail.ts.net
  ServerAlias other.local
  DocumentRoot /srv/www/notes/dashboard
  Alias /notes/dashboard /srv/www/notes/dashboard/
  SSLEngine on
</VirtualHost>` }]);
    expect(v).toHaveLength(3);
    expect(v[1]).toMatchObject({ port: 8443, docRoot: '/srv/www/my site' });
    expect(v[0]).toMatchObject({ port: 8081, ssl: false, docRoot: '/srv/www/orders/app' });
    expect(v[2]).toMatchObject({ port: 443, ssl: true, serverName: 'buildbox.tail.ts.net', aliases: ['other.local'], dirAliases: [{ urlPath: '/notes/dashboard', dir: '/srv/www/notes/dashboard' }] });
  });
  it('parses ss output with and without owners', () => {
    const out = [
      'LISTEN 0 511 0.0.0.0:5191 0.0.0.0:* users:(("node",pid=1234,fd=20))',
      'LISTEN 0 511 *:80 *:*',
      'LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*',
      'LISTEN 0 511 [::]:5191 [::]:*',
    ].join('\n');
    expect(parseSs(out)).toEqual([
      { port: 80, pid: undefined, proc: undefined, loopback: true, users: [], lines: [{ host: '*', users: [] }] },
      { port: 5191, pid: 1234, proc: 'node', loopback: true, users: [{ proc: 'node', pid: 1234 }], lines: [{ host: '0.0.0.0', users: [{ proc: 'node', pid: 1234 }] }, { host: '[::]', users: [] }] },
    ]);
    expect(parseSs('LISTEN 0 4096 100.64.0.9:48879 0.0.0.0:*')).toEqual([{ port: 48879, pid: undefined, proc: undefined, loopback: false, users: [], lines: [{ host: '100.64.0.9', users: [] }] }]);
  });
  it('names dev server commands', () => {
    expect(describeCommand('node /srv/www/x/node_modules/.bin/vite --port 5191')).toBe('Vite dev server');
    expect(describeCommand('php -S 0.0.0.0:8000 -t public')).toBe('PHP built-in server');
    expect(describeCommand('python3 -m http.server 9000')).toBe('Python http.server');
    expect(describeCommand('node server.js')).toBe('node server.js');
  });
});

describe('our servers', () => {
  it('reads ssh config hosts, skipping git hosts and wildcards', async () => {
    const { parseSshConfig } = await import('../src/services/localSites.js');
    expect(parseSshConfig('Host github.com\n  HostName github.com\nHost prodbox\n  HostName 100.64.0.10\n  User superadmin\nHost *\n  ServerAliveInterval 30')).toEqual([{ alias: 'prodbox', hostName: '100.64.0.10' }]);
  });
});

describe('which Apache site answers a local address', () => {
  const sites = parseApache([
    { file: 'a.conf', text: '<VirtualHost *:80>\nServerName one.test\nDocumentRoot /srv/one\n</VirtualHost>\n<VirtualHost *:80>\nServerName two.test\nServerAlias *.two.test www.other.test\nDocumentRoot /srv/two\n</VirtualHost>\n<VirtualHost *:9000>\nDocumentRoot /srv/nine\nAlias /m /srv/media\n</VirtualHost>' },
  ]);

  it('is the site named by the host, else the first site of the port, and none when no site has the port', () => {
    expect(apacheSiteFor(sites, 'two.test', 80)?.docRoot).toBe('/srv/two');
    expect(apacheSiteFor(sites, 'TWO.test.', 80)?.docRoot).toBe('/srv/two');
    expect(apacheSiteFor(sites, 'a.b.two.test', 80)?.docRoot).toBe('/srv/two');
    expect(apacheSiteFor(sites, 'www.other.test', 80)?.docRoot).toBe('/srv/two');
    expect(apacheSiteFor(sites, 'localhost', 80)?.docRoot).toBe('/srv/one');
    expect(apacheSiteFor(sites, '127.0.0.1', 80)?.docRoot).toBe('/srv/one');
    expect(apacheSiteFor(sites, 'two.test', 9000)?.docRoot).toBe('/srv/nine');
    expect(apacheSiteFor(sites, 'localhost', 8080)).toBeUndefined();
  });

  it('knows this machine\'s own addresses', () => {
    expect(isLocalAddress('127.0.0.1')).toBe(true);
    expect(isLocalAddress('127.4.4.4')).toBe(true);
    expect(isLocalAddress('::1')).toBe(true);
    expect(isLocalAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLocalAddress('203.0.113.9')).toBe(false);
    // An IPv4 address written inside IPv6, any way, is that IPv4 address.
    for (const a of ['::ffff:7f00:1', '::ffff:7f12:3456', '::127.0.0.1', '::7f00:1', '[::FFFF:7F00:1]', '0:0:0:0:0:ffff:7f00:1', '::ffff:127.9.9.9', '0.0.0.0', '0.1.2.3', '::ffff:0.0.0.0', '::', '0:0:0:0:0:0:0:1', '::1%lo']) expect(isLocalAddress(a), a).toBe(true);
    for (const a of ['::ffff:cb00:7109', '::cb00:7109', '::ffff:203.0.113.9', '2001:db8::1', '128.0.0.1', '1.0.0.1']) expect(isLocalAddress(a), a).toBe(false);
  });
});
