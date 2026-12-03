'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { TESTERS } = require('../src/seed_testers');

let server, base;
const ready = (async () => {
  const app = createApp({ secret: 'test-secret' });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
})();
after(() => server.close());

async function call(method, url, token, json) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data };
}

test('there are ten test accounts, and each signs in and has something on every main screen', async () => {
  await ready;
  assert.equal(TESTERS.length, 10);
  const seen = new Set();
  for (let i = 1; i <= 10; i++) {
    const nn = String(i).padStart(2, '0');
    const login = await call('POST', '/api/v1/auth/login', null, { email: `test${nn}@viewrec.com`, password: 'password' });
    assert.equal(login.status, 200, `test${nn} can sign in`);
    const token = login.data.accessToken;
    const profile = (await call('GET', '/api/v1/profile', token)).data;
    assert.equal(profile.name, TESTERS[i - 1][0]);
    seen.add(profile.name);
    const customers = (await call('GET', '/api/v1/customers', token)).data;
    const videos = (await call('GET', '/api/v1/videos', token)).data;
    const leads = (await call('GET', '/api/v1/leads', token)).data;
    assert.equal(customers.length, 4, `${profile.name} has customers`);
    assert.equal(videos.length, 3, `${profile.name} has testimonials`);
    assert.equal(leads.length, 2, `${profile.name} has requests`);
    assert.ok(videos.every((v) => v.name !== 'Hannah Cole'), 'and none of the demo business data');
    for (const p of ['/overview', '/notifications', '/billing', '/verification', '/review-requests', '/embeds', '/support/thread', '/security', '/automations', '/insights']) {
      assert.equal((await call('GET', `/api/v1${p}`, token)).status, 200, `${profile.name}: ${p}`);
    }
  }
  assert.equal(seen.size, 10, 'ten different business names');
});

test('the test accounts are in different states, so each badge can be tried', async () => {
  await ready;
  const states = new Set();
  for (let i = 1; i <= 10; i++) {
    const nn = String(i).padStart(2, '0');
    const token = (await call('POST', '/api/v1/auth/login', null, { email: `test${nn}@viewrec.com`, password: 'password' })).data.accessToken;
    const v = (await call('GET', '/api/v1/verification', token)).data;
    states.add(v.status);
  }
  assert.deepEqual([...states].sort(), ['none', 'pending', 'verified']);
});
