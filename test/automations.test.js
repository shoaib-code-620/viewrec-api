'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/app');

let app, server, base, uploads, token, token2;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(40)]);

async function call(method, url, { token: t, json, form } = {}) {
  const headers = {};
  if (t) headers.Authorization = `Bearer ${t}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const r = await fetch(base + url, { method, headers, body });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data };
}
const login = async (email) => (await call('POST', '/api/v1/auth/login', { json: { email, password: 'password' } })).data.accessToken;
const api = (p) => `/api/v1${p}`;
const HOUR = 3600 * 1000;

// Set up once, and make every test wait for it.
const ready = (async () => {
  uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'viewrec-auto-'));
  app = createApp({ uploadsDir: uploads, secret: 'test-secret' });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
  token = await login('demo@viewrec.com');
  token2 = await login('dental@viewrec.com');
})();
before(() => ready);
after(() => { server.close(); fs.rmSync(uploads, { recursive: true, force: true }); });

const baseSettings = { requestAfterJob: true, autoInvite: true, thankYou: true, reminders: true, autoPublish: false, politeHours: false, reminderCount: 2, gapDays: 3, channel: 'sms_email' };

test('adding a logo ticks the checklist, and only for that business', async () => {
  await ready;
  assert.equal((await call('GET', api('/overview'), { token })).data.hasLogo, false);
  const none = await call('POST', api('/profile/logo'), { token });
  assert.equal(none.status, 422);
  const notPicture = new FormData();
  notPicture.append('file', new Blob([Buffer.from('just text')]), 'logo.png');
  assert.equal((await call('POST', api('/profile/logo'), { token, form: notPicture })).status, 422, 'a file is checked by what it is, not its name');
  const f = new FormData();
  f.append('file', new Blob([PNG]), 'logo.png');
  const ok = await call('POST', api('/profile/logo'), { token, form: f });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.hasLogo, true);
  assert.match(ok.data.logoUrl, /\/uploads\//);
  assert.equal((await call('GET', api('/overview'), { token })).data.hasLogo, true);
  assert.equal((await call('GET', api('/overview'), { token: token2 })).data.hasLogo, false);
  assert.equal((await call('GET', api('/profile'), { token })).data.hasLogo, true);
});

test('billing tells the app exactly when the trial ends', async () => {
  await ready;
  const b = (await call('GET', api('/billing'), { token })).data;
  assert.ok(!Number.isNaN(Date.parse(b.trialEndsAt)), 'an ISO time');
  assert.ok(Date.parse(b.trialEndsAt) > 0);
});

test('automation settings: new ones have defaults, validate, and an older app still saves', async () => {
  await ready;
  const got = (await call('GET', api('/automations'), { token })).data;
  assert.equal(got.followUpUnrecorded, true);
  assert.equal(got.sendAfterHours, 2);
  assert.equal(got.lowRatingMax, 3);
  assert.equal(got._saved, undefined, 'internal fields are never sent');
  assert.equal((await call('PUT', api('/automations'), { token, json: { ...baseSettings, sendAfterHours: 99 } })).status, 422);
  assert.equal((await call('PUT', api('/automations'), { token, json: { ...baseSettings, followUpHours: 0 } })).status, 422);
  assert.equal((await call('PUT', api('/automations'), { token, json: { ...baseSettings, lowRatingMax: 5 } })).status, 422);
  assert.equal((await call('PUT', api('/automations'), { token, json: { ...baseSettings, leadAutoReply: true, leadReplyText: ' ' } })).status, 422);
  const older = await call('PUT', api('/automations'), { token, json: baseSettings }); // an older app sends none of the new keys
  assert.equal(older.status, 200);
  assert.equal(older.data.followUpUnrecorded, true);
});

test('the automations run: delayed invitation, follow-up, instant lead reply, and an activity log', async () => {
  await ready;
  // Business 2 starts from nothing, so the effects are easy to see.
  const s = await call('PUT', api('/automations'), { token: token2, json: { ...baseSettings, sendAfterHours: 2, followUpUnrecorded: true, followUpHours: 24, reminderCount: 2, leadAutoReply: true, leadReplyText: 'Thanks, we will call you within the hour.' } });
  assert.equal(s.status, 200);
  const c = await call('POST', api('/customers'), { token: token2, json: { name: 'Mia Clarke', job: 'Check-up', contact: '+44 7700 900999' } });
  assert.equal(c.status, 201);
  const id = c.data.id;
  const status = async () => (await call('GET', api('/customers'), { token: token2 })).data.find((x) => x.id === id).status;
  const before = await status();

  app.runAutomations(Date.now() + 1 * HOUR);
  assert.equal(await status(), before, 'still inside the two-hour wait');
  app.runAutomations(Date.now() + 3 * HOUR);
  assert.equal(await status(), 'invited', 'invited once the wait is over');
  app.runAutomations(Date.now() + 3 * HOUR);
  const log1 = (await call('GET', api('/automations/log'), { token: token2 })).data;
  assert.equal(log1.filter((l) => l.kind === 'invite').length, 1, 'only once');

  app.runAutomations(Date.now() + 30 * HOUR);
  const log2 = (await call('GET', api('/automations/log'), { token: token2 })).data;
  assert.equal(log2.filter((l) => l.kind === 'follow_up').length, 1, 'one follow-up a day after the invitation');
  app.runAutomations(Date.now() + 31 * HOUR);
  assert.equal((await call('GET', api('/automations/log'), { token: token2 })).data.filter((l) => l.kind === 'follow_up').length, 1, 'never twice for the same person');

  // The first business has leads, but they are from before its automations were turned on, so they are left alone.
  const lead = (await call('GET', api('/leads'), { token })).data[0];
  const thread = (await call('GET', api(`/leads/${lead.id}/messages`), { token })).data;
  app.runAutomations(Date.now() + 4 * HOUR);
  assert.equal((await call('GET', api(`/leads/${lead.id}/messages`), { token })).data.length, thread.length, 'older requests get no automatic reply');

  // Another business never sees this log.
  assert.equal((await call('GET', api('/automations/log'), { token })).data.filter((l) => /Mia Clarke/.test(l.text)).length, 0);
  assert.equal((await call('GET', api('/automations/log'))).status, 401);
});

test('polite hours: nothing is sent at night', async () => {
  await ready;
  const c = await call('POST', api('/customers'), { token: token2, json: { name: 'Noah Reid', job: 'Filling', contact: '+44 7700 900888' } });
  await call('PUT', api('/automations'), { token: token2, json: { ...baseSettings, politeHours: true, sendAfterHours: 0 } });
  const night = new Date(); night.setHours(23, 30, 0, 0);
  app.runAutomations(night.getTime() + 24 * HOUR);
  const row = (await call('GET', api('/customers'), { token: token2 })).data.find((x) => x.id === c.data.id);
  assert.notEqual(row.status, 'invited', 'a customer is not invited at 11:30 at night');
  const day = new Date(); day.setHours(10, 0, 0, 0);
  app.runAutomations(day.getTime() + 24 * HOUR);
  assert.equal((await call('GET', api('/customers'), { token: token2 })).data.find((x) => x.id === c.data.id).status, 'invited');
});

test('low ratings can be kept private', async () => {
  await ready;
  await call('PUT', api('/automations'), { token, json: { ...baseSettings, lowRatingPrivate: true, lowRatingMax: 3 } });
  const consent = JSON.stringify({ agreed: true, website: true, social: true, marketing: true });
  const f = new FormData();
  f.append('consent', consent); f.append('rating', '2'); f.append('duration', '0:30'); f.append('avatar', ''); f.append('video', new Blob([MP4]), 'v.mp4');
  const rec = await call('POST', api('/public/invites/tok_tom/video'), { form: f });
  assert.equal(rec.status, 201);
  const note = (await call('GET', api('/notifications'), { token })).data.find((n) => /Private feedback/.test(n.title));
  assert.ok(note, 'the owner is told');
  const log = (await call('GET', api('/automations/log'), { token })).data.find((l) => l.kind === 'low_rating');
  assert.match(log.text, /Kept private/);
});
