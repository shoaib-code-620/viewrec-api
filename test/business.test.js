'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/app');

let server, base, uploads, token, token2;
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
  return { status: r.status, data, headers: r.headers };
}
const login = async (email) => (await call('POST', '/api/v1/auth/login', { json: { email, password: 'password' } })).data.accessToken;
const upload = (parts) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(parts)) {
    if (Array.isArray(v)) f.append(k, new Blob([v[0]]), v[1]);
    else f.append(k, v);
  }
  return f;
};

before(async () => {
  uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'viewrec-biz-'));
  const app = createApp({ uploadsDir: uploads, secret: 'test-secret' });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
  token = await login('demo@viewrec.com');
  token2 = await login('dental@viewrec.com');
});
after(() => { server.close(); fs.rmSync(uploads, { recursive: true, force: true }); });

test('every dashboard route needs a signed-in user', async () => {
  for (const p of ['/overview', '/customers', '/videos', '/leads', '/notifications', '/insights', '/posts', '/accounts', '/automations', '/profile', '/billing']) {
    assert.equal((await call('GET', `/api/v1${p}`)).status, 401, p);
  }
});

test('overview counts the real rows and has the checklist fields', async () => {
  const o = (await call('GET', '/api/v1/overview', { token })).data;
  assert.equal(o.testimonials, 6);
  assert.equal(o.videos, 5, 'one of the six is written');
  assert.equal(o.waiting, 1);
  assert.equal(o.customers, 3, 'suggested and approved: the people still to ask');
  assert.equal(o.invitesSent, 2);
  assert.equal(o.linkedAccounts, 4);
  assert.ok(o.averageRating > 4 && o.averageRating <= 5);
  assert.match(o.videoLink, /viewrec\.com\/r\/hartleyroofing/);
  assert.equal(o.approved, 5);
  assert.equal(o.published, 3);
  assert.equal(o.verified, true);
  assert.equal(typeof o.hasCard, 'boolean');
  const empty = (await call('GET', '/api/v1/overview', { token: token2 })).data;
  assert.equal(empty.testimonials, 0, 'another business sees only its own data');
  assert.equal(empty.averageRating, 0);
});

test('customers: list, add with checks, edit, status, remind rules, delete, and nobody else can touch them', async () => {
  const list = (await call('GET', '/api/v1/customers', { token })).data;
  assert.equal(list.length, 6);
  assert.deepEqual(Object.keys(list[0]).sort(), ['date', 'id', 'job', 'name', 'nudges', 'phone', 'reason', 'sentOn', 'status']);
  assert.match(list[0].date, /ago|just now|Yesterday/);
  assert.equal((await call('POST', '/api/v1/customers', { token, json: { name: 'A', contact: 'x' } })).status, 422);
  assert.equal((await call('POST', '/api/v1/customers', { token, json: { name: 'No Contact', job: '' } })).status, 422);
  assert.equal((await call('POST', '/api/v1/customers', { token, json: { name: 'Bad Mail', contact: 'not@mail' } })).status, 422);
  const made = await call('POST', '/api/v1/customers', { token, json: { name: 'New Person', job: 'Fascia boards', contact: 'new.person@example.com' } });
  assert.equal(made.status, 201);
  assert.equal(made.data.status, 'approved');
  assert.equal(made.data.date, 'just now');
  assert.equal((await call('POST', '/api/v1/customers', { token, json: { name: 'Again', contact: 'new.person@example.com' } })).status, 409, 'already in the phonebook');
  const id = made.data.id;
  assert.equal((await call('POST', `/api/v1/customers/${id}/remind`, { token })).status, 409, 'invite first');
  const inv = await call('PATCH', `/api/v1/customers/${id}`, { token, json: { status: 'invited' } });
  assert.equal(inv.data.status, 'invited');
  assert.ok(inv.data.sentOn, 'the invitation date is kept');
  assert.equal((await call('POST', `/api/v1/customers/${id}/remind`, { token })).data.nudges, 1);
  assert.equal((await call('PATCH', `/api/v1/customers/${id}`, { token, json: { status: 'flying' } })).status, 422);
  assert.equal((await call('PATCH', `/api/v1/customers/${id}`, { token, json: { name: 'Renamed Person', job: 'Roof', contact: '+44 7700 900999' } })).data.name, 'Renamed Person');
  assert.equal((await call('PATCH', `/api/v1/customers/${id}`, { token: token2, json: { status: 'skipped' } })).status, 404, 'not theirs');
  assert.equal((await call('DELETE', `/api/v1/customers/${id}`, { token: token2 })).status, 404);
  assert.equal((await call('DELETE', `/api/v1/customers/${id}`, { token })).status, 204);
  assert.equal((await call('GET', '/api/v1/customers', { token })).data.length, 6);
});

test('testimonials: the shape the app reads, and status, places and transcript can be changed', async () => {
  const vids = (await call('GET', '/api/v1/videos', { token })).data;
  assert.equal(vids.length, 6);
  const v3 = vids.find((v) => v.id === 'v3');
  for (const k of ['id', 'name', 'job', 'duration', 'quote', 'status', 'views', 'hue', 'platforms', 'rating', 'written', 'consent', 'template', 'submitted', 'captureVerified', 'captureSignals', 'captureNotes', 'transcript', 'aiSummary']) assert.ok(k in v3, k);
  assert.match(v3.hue, /^#[0-9A-Fa-f]{6}$/);
  assert.equal(v3.captureVerified, false);
  assert.ok(v3.captureSignals.length >= 3);
  assert.equal(vids.find((v) => v.id === 'v5').written, true);
  const ok = await call('PATCH', '/api/v1/videos/v1', { token, json: { status: 'approved', platforms: ['Website', 'Google'], transcript: 'Corrected words.' } });
  assert.equal(ok.data.status, 'approved');
  assert.deepEqual(ok.data.platforms, ['Website', 'Google']);
  assert.equal(ok.data.transcript, 'Corrected words.');
  assert.equal((await call('PATCH', '/api/v1/videos/v1', { token, json: { status: 'deleted' } })).status, 422);
  assert.equal((await call('PATCH', '/api/v1/videos/v1', { token, json: { platforms: 'Website' } })).status, 422);
  assert.equal((await call('PATCH', '/api/v1/videos/v1', { token: token2, json: { status: 'published' } })).status, 404);
  assert.equal((await call('GET', '/api/v1/overview', { token })).data.waiting, 0, 'the count follows');
});

test('leads: list with the last note, status, and a whole conversation', async () => {
  const leads = (await call('GET', '/api/v1/leads', { token })).data;
  assert.equal(leads.length, 5);
  assert.equal(leads[0].id, 'l1', 'newest first');
  assert.equal(leads[0].lastNote, null, 'only the first message so far');
  assert.equal((await call('PATCH', '/api/v1/leads/l2', { token, json: { status: 'won' } })).data.status, 'won');
  assert.equal((await call('PATCH', '/api/v1/leads/l2', { token, json: { status: 'maybe' } })).status, 422);
  // conversation
  const thread = (await call('GET', '/api/v1/leads/l1/messages', { token })).data;
  assert.equal(thread.length, 1);
  assert.equal(thread[0].from, 'customer');
  assert.equal((await call('POST', '/api/v1/leads/l1/messages', { token, json: { text: '  ' } })).status, 422);
  const sent = await call('POST', '/api/v1/leads/l1/messages', { token, json: { text: 'On my way Thursday' } });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.from, 'business');
  assert.equal(sent.data.status, 'sent');
  assert.equal((await call('GET', '/api/v1/leads', { token })).data.find((l) => l.id === 'l1').status, 'contacted', 'a reply moves a new lead on');
  assert.equal((await call('GET', '/api/v1/leads', { token })).data.find((l) => l.id === 'l1').lastNote, 'You: On my way Thursday');
  // won is not overwritten by a later reply
  await call('POST', '/api/v1/leads/l2/messages', { token, json: { text: 'Thanks' } });
  assert.equal((await call('GET', '/api/v1/leads', { token })).data.find((l) => l.id === 'l2').status, 'won');
  // edit, react, call, delete
  const mid = sent.data.id;
  const edited = await call('PATCH', `/api/v1/leads/l1/messages/${mid}`, { token, json: { text: 'On my way Friday' } });
  assert.equal(edited.data.edited, true);
  assert.equal((await call('PATCH', `/api/v1/leads/l1/messages/${thread[0].id}`, { token, json: { text: 'hack' } })).status, 403, 'you cannot edit their words');
  const react = await call('PUT', `/api/v1/leads/l1/messages/${thread[0].id}/reaction`, { token, json: { emoji: '👍' } });
  assert.equal(react.data.reactions.you, '👍');
  assert.equal((await call('DELETE', `/api/v1/leads/l1/messages/${thread[0].id}/reaction`, { token })).status, 204);
  const call1 = await call('POST', '/api/v1/leads/l1/calls', { token });
  assert.equal(call1.data.kind, 'call');
  assert.equal((await call('DELETE', `/api/v1/leads/l1/messages/${mid}`, { token })).status, 204);
  assert.equal((await call('DELETE', `/api/v1/leads/l1/messages/${thread[0].id}`, { token })).status, 403, 'only your own');
  assert.equal((await call('GET', '/api/v1/leads/l1/messages', { token: token2 })).status, 404, 'not theirs');
});

test('lead attachments: a photo and a voice note are stored, a fake photo is refused', async () => {
  const photo = await call('POST', '/api/v1/leads/l3/messages/attachment', { token, form: upload({ kind: 'image', file: [PNG, 'roof.png'] }) });
  assert.equal(photo.status, 201);
  assert.equal(photo.data.kind, 'image');
  assert.equal(photo.data.fileName, 'roof.png');
  assert.match(photo.data.url, /^http:\/\/127\.0\.0\.1:\d+\/uploads\//);
  assert.equal((await fetch(photo.data.url)).status, 200);
  const voice = await call('POST', '/api/v1/leads/l3/messages/attachment', { token, form: upload({ kind: 'voice', durationMs: '12000', file: [Buffer.from('voice-bytes'), 'note.m4a'] }) });
  assert.equal(voice.data.durationMs, 12000);
  assert.equal((await call('GET', '/api/v1/leads', { token })).data.find((l) => l.id === 'l3').lastNote, 'You: Voice note 0:12');
  assert.equal((await call('POST', '/api/v1/leads/l3/messages/attachment', { token, form: upload({ kind: 'image', file: [Buffer.from('not a photo'), 'x.png'] }) })).status, 422);
  assert.equal((await call('POST', '/api/v1/leads/l3/messages/attachment', { token, form: upload({ kind: 'sticker', file: [PNG, 'x.png'] }) })).status, 422);
});

test('notifications: list, mark one, mark all', async () => {
  const n = (await call('GET', '/api/v1/notifications', { token })).data;
  assert.equal(n.length >= 5, true);
  assert.deepEqual(Object.keys(n[0]).sort(), ['id', 'kind', 'read', 'refId', 'subtitle', 'title']);
  assert.equal(n.filter((x) => !x.read).length >= 3, true);
  assert.equal((await call('POST', '/api/v1/notifications/n0/read', { token })).status, 204);
  assert.equal((await call('POST', '/api/v1/notifications/nope/read', { token })).status, 404);
  assert.equal((await call('POST', '/api/v1/notifications/read-all', { token })).status, 204);
  assert.ok((await call('GET', '/api/v1/notifications', { token })).data.every((x) => x.read));
});

test('Insights: eight weeks of real counts, by place', async () => {
  const i = (await call('GET', '/api/v1/insights', { token })).data;
  assert.equal(i.weeklyViews.length, 8);
  assert.ok(i.weeklyViews.every((v) => v > 0));
  assert.ok(i.weeklyViews[7] > i.weeklyViews[0], 'it is growing in the sample');
  assert.equal(i.totalViews, i.weeklyViews.reduce((a, b) => a + b, 0), 'the total is the eight weeks added up');
  assert.ok(i.plays > 0 && i.plays < i.totalViews);
  assert.ok(i.linkClicks > 0);
  assert.equal(i.avgWatchPercent, 72);
  assert.ok(i.responseRate > 0 && i.responseRate <= 1);
  assert.deepEqual(i.byPlatform.map((p) => p.platform).sort(), ['Facebook', 'Google', 'Instagram', 'Website']);
  assert.equal((await call('GET', '/api/v1/insights', { token: token2 })).data.totalViews, 0);
});

test('publishing list, connected accounts', async () => {
  const p = (await call('GET', '/api/v1/posts', { token })).data;
  assert.equal(p.posts.length, 6);
  assert.equal(p.usedThisMonth, 9);
  assert.equal(p.monthlyLimit, 22);
  assert.equal(p.posts[0].status, 'scheduled');
  const a = (await call('GET', '/api/v1/accounts', { token })).data;
  assert.deepEqual(Object.keys(a).sort(), ['fb', 'google', 'ig', 'yt']);
  assert.equal((await call('PUT', '/api/v1/accounts/li', { token })).status, 204);
  assert.ok('li' in (await call('GET', '/api/v1/accounts', { token })).data);
  assert.equal((await call('PUT', '/api/v1/accounts/myspace', { token })).status, 404);
  assert.equal((await call('DELETE', '/api/v1/accounts/google', { token })).status, 204);
  assert.ok(!('google' in (await call('GET', '/api/v1/accounts', { token })).data));
  assert.equal((await call('GET', '/api/v1/overview', { token })).data.linkedAccounts, 4);
});

test('automations and the business profile are saved and checked', async () => {
  const before = (await call('GET', '/api/v1/automations', { token })).data;
  assert.equal(before.reminderCount, 2);
  assert.equal((await call('GET', '/api/v1/overview', { token })).data.remindersSet, false);
  const next = { ...before, reminders: false, reminderCount: 4, gapDays: 7, channel: 'email', autoPublish: true };
  assert.deepEqual((await call('PUT', '/api/v1/automations', { token, json: next })).data, next);
  assert.deepEqual((await call('GET', '/api/v1/automations', { token })).data, next);
  assert.equal((await call('GET', '/api/v1/overview', { token })).data.remindersSet, true);
  assert.equal((await call('PUT', '/api/v1/automations', { token, json: { ...next, reminderCount: 9 } })).status, 422);
  assert.equal((await call('PUT', '/api/v1/automations', { token, json: { ...next, gapDays: 0 } })).status, 422);
  assert.equal((await call('PUT', '/api/v1/automations', { token, json: { ...next, channel: 'pigeon' } })).status, 422);
  assert.equal((await call('PUT', '/api/v1/automations', { token, json: { ...next, thankYou: 'yes' } })).status, 422);

  const prof = (await call('GET', '/api/v1/profile', { token })).data;
  assert.equal(prof.name, 'Hartley Roofing');
  assert.equal(prof.owner, 'Jordan Hartley');
  const saved = await call('PUT', '/api/v1/profile', { token, json: { ...prof, phone: '+44 161 000 1111', about: 'New words.' } });
  assert.equal(saved.data.phone, '+44 161 000 1111');
  assert.equal((await call('GET', '/api/v1/profile', { token })).data.about, 'New words.');
  assert.equal((await call('PUT', '/api/v1/profile', { token, json: { ...prof, name: '' } })).status, 422);
  assert.equal((await call('PUT', '/api/v1/profile', { token, json: { ...prof, email: 'nope' } })).status, 422);
  assert.equal((await call('PUT', '/api/v1/profile', { token, json: { ...prof, website: 'hartley' } })).status, 422);
  assert.equal((await call('GET', '/api/v1/profile', { token: token2 })).data.name, 'Brightside Dental');
});

test('billing: plan, stop and resume, payments, and a card keeps only its brand and last four digits', async () => {
  const b = (await call('GET', '/api/v1/billing', { token })).data;
  assert.equal(b.plan, 'Pro');
  assert.equal(b.status, 'trial');
  assert.ok(b.trialDay >= 1 && b.trialDay <= 15);
  assert.equal(b.usage.length, 4);
  assert.equal(b.invoices.length, 4);
  assert.ok(b.invoices.some((i) => i.status === 'pending'));
  assert.equal(b.hasCard, false);
  assert.match(b.afterTrialNote, /\$149 a month on Pro/);
  assert.equal((await call('PUT', '/api/v1/billing/plan', { token, json: { planId: 'plus' } })).data.plan, 'Pro Plus');
  assert.equal((await call('PUT', '/api/v1/billing/plan', { token, json: { planId: 'managed' } })).status, 422);
  assert.equal((await call('PUT', '/api/v1/billing/plan', { token, json: { planId: 'free' } })).status, 422);
  const stopped = (await call('POST', '/api/v1/billing/stop', { token })).data;
  assert.equal(stopped.stopped, true);
  assert.ok(stopped.endsOn);
  assert.match(stopped.afterTrialNote, /stopped/);
  assert.equal((await call('POST', '/api/v1/billing/resume', { token })).data.stopped, false);
  // card checks
  const good = { number: '4242 4242 4242 4242', name: 'A Person', expiry: '12/30', cvc: '123' };
  assert.equal((await call('POST', '/api/v1/billing/card', { token, json: { ...good, number: '4242 4242 4242 4241' } })).status, 422);
  assert.equal((await call('POST', '/api/v1/billing/card', { token, json: { ...good, expiry: '01/20' } })).status, 422);
  assert.equal((await call('POST', '/api/v1/billing/card', { token, json: { ...good, cvc: '12' } })).status, 422);
  const card = await call('POST', '/api/v1/billing/card', { token, json: good });
  assert.equal(card.data.cardLabel, 'Visa ending 4242');
  assert.ok(!JSON.stringify(card.data).includes('4242 4242 4242'), 'the number is never sent back');
  assert.equal((await call('GET', '/api/v1/overview', { token })).data.hasCard, true);
  assert.equal((await call('DELETE', '/api/v1/billing/card', { token })).status, 204);
  assert.equal((await call('GET', '/api/v1/billing', { token })).data.hasCard, false);
});

test('the customer side: a recording and a written review become testimonials and tell the business', async () => {
  const before = (await call('GET', '/api/v1/videos', { token })).data.length;
  const consent = JSON.stringify({ agreed: true });
  const rec = await call('POST', '/api/v1/public/invites/tok_priya/video', { form: upload({ consent, rating: '4', duration: '0:42', avatar: 'fox', video: [MP4, 'v.mp4'] }) });
  assert.equal(rec.status, 201);
  const vids = (await call('GET', '/api/v1/videos', { token })).data;
  assert.equal(vids.length, before + 1);
  const made = vids.find((v) => v.id === rec.data.id);
  assert.equal(made.name, 'Priya Nair');
  assert.equal(made.job, 'Full re-roof');
  assert.equal(made.status, 'pending');
  assert.equal(made.rating, 4);
  assert.equal(made.written, false);
  assert.match(made.url, /\/uploads\//);
  assert.equal((await call('GET', '/api/v1/customers', { token })).data.find((c) => c.name === 'Priya Nair').status, 'recorded');
  const n = (await call('GET', '/api/v1/notifications', { token })).data;
  assert.ok(n.some((x) => x.title === 'Priya Nair recorded a video' && x.refId === rec.data.id && !x.read), 'the business is told');
  // written
  assert.equal((await call('POST', '/api/v1/public/invites/tok_daniel/written', { json: { rating: 5, text: 'short', consent: { agreed: true } } })).status, 422);
  assert.equal((await call('POST', '/api/v1/public/invites/tok_daniel/written', { json: { rating: 5, text: 'Great gutters, tidy crew, fair price.', consent: { agreed: false } } })).status, 422);
  const wr = await call('POST', '/api/v1/public/invites/tok_daniel/written', { json: { rating: 5, text: 'Great gutters, tidy crew, fair price.', consent: { agreed: true } } });
  assert.equal(wr.status, 201);
  const w = (await call('GET', '/api/v1/videos', { token })).data.find((v) => v.id === wr.data.id);
  assert.equal(w.written, true);
  assert.equal(w.quote, 'Great gutters, tidy crew, fair price.');
  assert.equal((await call('POST', '/api/v1/public/invites/tok_marcus/written', { json: { rating: 5, text: 'Great gutters, tidy crew, fair price.', consent: { agreed: true } } })).status, 404, 'a skipped customer has no link');
  assert.equal((await call('POST', '/api/v1/public/invites/nope/written', { json: { text: 'x' } })).status, 404);
});
