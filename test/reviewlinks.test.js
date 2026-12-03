'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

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
const login = async (email) => (await call('POST', '/api/v1/auth/login', null, { email, password: 'password' })).data.accessToken;
const api = (p) => `/api/v1${p}`;

test('a business sends a review link: validated, listed, and one at a time per person', async () => {
  await ready;
  const t = await login('test01@viewrec.com');
  assert.deepEqual((await call('GET', api('/review-links'), t)).data, []);
  const bad = await call('POST', api('/review-links'), t, { name: 'A', contact: 'nope' });
  assert.equal(bad.status, 422);
  assert.ok(bad.data.fields.name && bad.data.fields.contact);
  const ok = await call('POST', api('/review-links'), t, { name: 'Maya Brooks', contact: 'maya@example.com' });
  assert.equal(ok.status, 201);
  assert.match(ok.data.link, /^https:\/\/viewrec\.com\/review\/[\w-]{10,}$/);
  assert.equal(ok.data.status, 'sent');
  assert.equal((await call('POST', api('/review-links'), t, { name: 'Maya Brooks', contact: 'maya@example.com' })).status, 409, 'not twice while one is waiting');
  assert.equal((await call('GET', api('/review-links'), t)).data.length, 1);
  assert.equal((await call('GET', api('/review-links'))).status, 401);
  // another business never sees it
  const other = await login('test02@viewrec.com');
  assert.deepEqual((await call('GET', api('/review-links'), other)).data, []);
});

test('the customer opens the link and leaves a review; the status follows, and it works once', async () => {
  await ready;
  const t = await login('test03@viewrec.com');
  const made = (await call('POST', api('/review-links'), t, { name: 'Ollie Park', contact: '+44 7700 900555' })).data;
  const token = made.link.split('/').pop();
  assert.equal((await call('GET', api('/public/review-links/nope'))).status, 404);
  const opened = await call('GET', api(`/public/review-links/${token}`));
  assert.equal(opened.status, 200);
  assert.equal(opened.data.business, 'Redwood Roofing Co');
  assert.equal((await call('GET', api('/review-links'), t)).data[0].status, 'opened');
  assert.equal((await call('POST', api(`/public/review-links/${token}/written`), null, { rating: 5, text: 'short', consent: { agreed: true } })).status, 422);
  assert.equal((await call('POST', api(`/public/review-links/${token}/written`), null, { rating: 5, text: 'Great crew, tidy work and a fair price.', consent: { agreed: false } })).status, 422);
  const done = await call('POST', api(`/public/review-links/${token}/written`), null, { rating: 4, text: 'Great crew, tidy work and a fair price.', consent: { agreed: true } });
  assert.equal(done.status, 201);
  assert.equal((await call('GET', api('/review-links'), t)).data[0].status, 'reviewed');
  assert.equal((await call('POST', api(`/public/review-links/${token}/written`), null, { rating: 4, text: 'Great crew, tidy work and a fair price.', consent: { agreed: true } })).status, 409);
  const videos = (await call('GET', api('/videos'), t)).data;
  assert.ok(videos.some((v) => v.id === done.data.id), 'the review is waiting for approval');
  const notes = (await call('GET', api('/notifications'), t)).data;
  assert.ok(notes.some((n) => /Ollie Park wrote a review/.test(n.title)));
});

test('a customer asks a business for a review link, and the business sees it in its Review requests', async () => {
  await ready;
  const t = await login('test04@viewrec.com');
  const before = (await call('GET', api('/review-requests'), t)).data.length;
  assert.equal((await call('POST', api('/public/businesses/nobody/review-link-request'), null, { name: 'Zed', contact: 'zed@example.com' })).status, 404);
  assert.equal((await call('POST', api('/public/businesses/lumenelectricalservices/review-link-request'), null, { name: '', contact: 'x' })).status, 422);
  const ok = await call('POST', api('/public/businesses/@lumenelectricalservices/review-link-request'), null, { name: 'Zed Carter', contact: 'zed@example.com', message: 'Could you send me a link?' });
  assert.equal(ok.status, 201);
  assert.equal((await call('POST', api('/public/businesses/lumenelectricalservices/review-link-request'), null, { name: 'Zed Carter', contact: 'zed@example.com' })).status, 409, 'not twice while waiting');
  const list = (await call('GET', api('/review-requests'), t)).data;
  assert.equal(list.length, before + 1);
  assert.equal(list[0].name, 'Zed Carter');
  const notes = (await call('GET', api('/notifications'), t)).data;
  assert.ok(notes.some((n) => /Zed Carter asked for a review link/.test(n.title)));
});

test('a customer asks for information: it arrives as a hot lead with its message, and the business is told', async () => {
  await ready;
  const t = await login('test05@viewrec.com');
  const before = (await call('GET', api('/leads'), t)).data.length;
  assert.equal((await call('POST', api('/public/businesses/nobody/information-request'), null, { name: 'Zed Carter', contact: 'zed@example.com', topic: 'A quote', message: 'How much for a birthday cake?' })).status, 404);
  const bad = await call('POST', api('/public/businesses/maplelanebakery/information-request'), null, { name: '', contact: 'x', topic: 'Nothing', message: 'hi' });
  assert.equal(bad.status, 422);
  assert.ok(bad.data.fields.name && bad.data.fields.contact && bad.data.fields.topic && bad.data.fields.message);
  const ok = await call('POST', api('/public/businesses/@maplelanebakery/information-request'), null, { name: 'Zed Carter', contact: 'zed@example.com', topic: 'A quote', message: 'How much for a birthday cake for 20?' });
  assert.equal(ok.status, 201);
  assert.deepEqual(ok.data, { received: true, hotLead: true });
  assert.equal((await call('POST', api('/public/businesses/maplelanebakery/information-request'), null, { name: 'Zed Carter', contact: 'zed@example.com', topic: 'A quote', message: 'How much for a birthday cake for 20?' })).status, 409, 'not twice while waiting');
  const leads = (await call('GET', api('/leads'), t)).data;
  assert.equal(leads.length, before + 1);
  const hot = leads.find((l) => l.name === 'Zed Carter');
  assert.equal(hot.source, 'Request information');
  assert.equal(hot.status, 'new');
  const notes = (await call('GET', api('/notifications'), t)).data;
  assert.ok(notes.some((n) => /Zed Carter asked for information/.test(n.title) && /no charge/.test(n.subtitle)));
});

