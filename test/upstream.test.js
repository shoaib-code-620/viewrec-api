'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');

process.env.AUTO_VERIFY = '0'; // these tests start with no automatic blue tick
let site, server, base, hits = 0;
const ready = (async () => {
  // A stand-in for the website: it knows one token.
  site = http.createServer((req, res) => {
    hits++;
    if (req.url === '/api/v1/me' && req.headers.authorization === 'Bearer web-good') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ user: { id: '11111111-aaaa-bbbb-cccc-222222222222', fullName: 'Jo Web', email: 'Jo@Example.com', companyName: 'Jo Plumbing', logoUrl: null, brandColor: '#123456' } }));
    }
    res.statusCode = 401;
    res.end('{"error":"no"}');
  });
  await new Promise((ok) => site.listen(0, ok));
  const app = createApp({ secret: 'test-secret', upstreamApi: `http://127.0.0.1:${site.address().port}` });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
})();
after(() => { server.close(); site.close(); });

const get = async (url, token) => {
  const r = await fetch(base + url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const t = await r.text();
  return { status: r.status, data: t ? JSON.parse(t) : null };
};

test('a token the website accepts works here, and one it refuses does not', async () => {
  await ready;
  assert.equal((await get('/api/v1/profile', 'web-bad')).status, 401);
  assert.equal((await get('/api/v1/profile')).status, 401);
  const p = await get('/api/v1/profile', 'web-good');
  assert.equal(p.status, 200);
  assert.equal(p.data.name, 'Jo Plumbing');
});

test('the website is asked once, then remembered for a minute', async () => {
  await ready;
  const before = hits;
  await get('/api/v1/overview', 'web-good');
  await get('/api/v1/notifications', 'web-good');
  assert.equal(hits, before, 'no new call to the website');
});

test('the mobile-only screens work for a website account that starts empty', async () => {
  await ready;
  for (const url of ['/api/v1/overview', '/api/v1/automations', '/api/v1/automations/log', '/api/v1/billing', '/api/v1/feed', '/api/v1/stories', '/api/v1/insights/media?days=7',
    '/api/v1/embeds', '/api/v1/review-links', '/api/v1/review-requests', '/api/v1/verification', '/api/v1/templates', '/api/v1/bundles', '/api/v1/referrals', '/api/v1/video-settings', '/api/v1/security']) {
    const r = await get(url, 'web-good');
    assert.ok(r.status === 200, `${url} gave ${r.status} ${JSON.stringify(r.data)}`);
  }
});

test('the same website person always gets the same account', async () => {
  await ready;
  const a = (await get('/api/v1/profile', 'web-good')).data;
  const b = (await get('/api/v1/profile', 'web-good')).data;
  assert.deepEqual(a, b);
});

test('a website account cannot post in Media until it is verified, and AUTO_VERIFY=1 lets a test server skip that', async () => {
  await ready;
  const post = (b, token) => {
    const f = new FormData();
    f.append('kind', 'post');
    f.append('caption', 'hello');
    f.append('file', new Blob([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')], { type: 'image/png' }), 'a.png');
    return fetch(b + '/api/v1/posts', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: f });
  };
  const before = await post(base, 'web-good');
  assert.equal(before.status, 403, 'not verified yet');
  assert.equal((await before.json()).code, 'verification_required');

  process.env.AUTO_VERIFY = '1';
  let other, otherBase;
  try {
    other = createApp({ secret: 'test-secret-2', upstreamApi: `http://127.0.0.1:${site.address().port}` });
    await new Promise((ok) => { const s2 = other.listen(0, function () { otherBase = `http://127.0.0.1:${this.address().port}`; other.server = this; ok(); }); });
    const r = await post(otherBase, 'web-good');
    assert.notEqual(r.status, 403, 'a verified account gets past the verification check');
  } finally {
    process.env.AUTO_VERIFY = '0';
    if (other && other.server) other.server.close();
  }
});
