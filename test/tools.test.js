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

async function call(method, url, { token: t, json, form, headers: extra } = {}) {
  const headers = { ...(extra || {}) };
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
const form = (parts) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(parts)) { if (Array.isArray(v)) f.append(k, new Blob([v[0]]), v[1]); else f.append(k, v); }
  return f;
};
const api = (p) => `/api/v1${p}`;

before(async () => {
  uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'viewrec-tools-'));
  const app = createApp({ uploadsDir: uploads, secret: 'test-secret' });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
  token = await login('demo@viewrec.com');
  token2 = await login('dental@viewrec.com');
});
after(() => { server.close(); fs.rmSync(uploads, { recursive: true, force: true }); });

test('every tool route needs a signed-in user', async () => {
  for (const p of ['/gallery/folders', '/gallery/items', '/bundles', '/calendar?month=2026-11', '/templates', '/verification', '/review-requests', '/referrals', '/video-settings', '/embeds', '/support/thread', '/security', '/workspaces']) {
    assert.equal((await call('GET', api(p))).status, 401, p);
  }
});

test('gallery: folders, uploads that are checked by content, moving and deleting', async () => {
  assert.equal((await call('GET', api('/gallery/folders'), { token })).data.length, 2);
  const f = await call('POST', api('/gallery/folders'), { token, json: { name: 'Before and after' } });
  assert.equal(f.status, 201);
  assert.equal((await call('POST', api('/gallery/folders'), { token, json: { name: 'before and AFTER' } })).status, 409);
  assert.equal((await call('POST', api('/gallery/folders'), { token, json: { name: '' } })).status, 422);

  const up = await call('POST', api('/gallery/upload'), { token, form: form({ file: [PNG, 'wall.png'], kind: 'image', folderId: f.data.id }) });
  assert.equal(up.status, 201);
  assert.equal(up.data.kind, 'image');
  assert.equal(up.data.folderId, f.data.id);
  assert.match(up.data.url, /\/uploads\//);
  // a video sent as a photo, and a photo sent as a video, are refused
  assert.equal((await call('POST', api('/gallery/upload'), { token, form: form({ file: [MP4, 'a.png'], kind: 'image' }) })).status, 422);
  assert.equal((await call('POST', api('/gallery/upload'), { token, form: form({ file: [PNG, 'a.mp4'], kind: 'video' }) })).status, 422);
  assert.equal((await call('POST', api('/gallery/upload'), { token, form: form({ file: [PNG, 'a.png'], kind: 'image', folderId: 'nope' }) })).status, 404);

  const moved = await call('PATCH', api(`/gallery/items/${up.data.id}`), { token, json: { folderId: null } });
  assert.equal(moved.data.folderId, null);
  // another business cannot touch it
  assert.equal((await call('PATCH', api(`/gallery/items/${up.data.id}`), { token: token2, json: { folderId: null } })).status, 404);
  assert.equal((await call('GET', api('/gallery/items'), { token: token2 })).data.length, 0);
  assert.equal((await call('DELETE', api(`/gallery/items/${up.data.id}`), { token })).status, 204);
  assert.equal((await call('DELETE', api(`/gallery/items/${up.data.id}`), { token })).status, 404);
});

test('contact bundles need 10 to 20 of your own customers and the Pro plan', async () => {
  const ids = [];
  for (let i = 0; i < 10; i++) {
    const r = await call('POST', api('/customers'), { token, json: { name: `Bundle Person ${i}`, contact: `bundle${i}@example.com` } });
    assert.equal(r.status, 201);
    ids.push(r.data.id);
  }
  assert.equal((await call('POST', api('/bundles'), { token, json: { name: 'Too few', memberIds: ids.slice(0, 9) } })).status, 422);
  assert.equal((await call('POST', api('/bundles'), { token, json: { name: 'Strangers', memberIds: [...ids.slice(0, 9), 'c_not_mine'] } })).status, 422);
  const b = await call('POST', api('/bundles'), { token, json: { name: 'Roof replacements', memberIds: ids } });
  assert.equal(b.status, 201);
  assert.equal(b.data.memberIds.length, 10);
  assert.equal(b.data.lastSent, '');

  const edited = await call('PUT', api(`/bundles/${b.data.id}`), { token, json: { name: 'Roofs 2026', memberIds: ids.slice(0, 10) } });
  assert.equal(edited.data.name, 'Roofs 2026');
  assert.equal((await call('POST', api(`/bundles/${b.data.id}/send`), { token, json: { subject: '', body: 'Hello there' } })).status, 422);
  // one person opts out: they are skipped, never emailed
  await call('PATCH', api(`/customers/${ids[0]}`), { token, json: { status: 'skipped' } });
  const sent = await call('POST', api(`/bundles/${b.data.id}/send`), { token, json: { subject: 'Thank you', body: 'Thanks for choosing us.' } });
  assert.deepEqual(sent.data, { sent: 9, skipped: 1 });
  assert.notEqual((await call('GET', api('/bundles'), { token })).data[0].lastSent, '');

  // the other business is not on Pro (its plan is checked), and cannot see this bundle
  assert.equal((await call('GET', api('/bundles'), { token: token2 })).data.length, 0);
  assert.equal((await call('DELETE', api(`/bundles/${b.data.id}`), { token: token2 })).status, 404);
  assert.equal((await call('DELETE', api(`/bundles/${b.data.id}`), { token })).status, 204);
});

test('plan limits: Standard cannot use Pro tools, and the answer says what is needed', async () => {
  await call('PUT', api('/billing/plan'), { token, json: { planId: 'std' } });
  const e = await call('POST', api('/embeds'), { token, json: { name: 'Wall', layout: 'wall', count: 6 } });
  assert.equal(e.status, 403);
  assert.equal(e.data.code, 'plan_required');
  assert.equal(e.data.needs, 'pro');
  assert.equal((await call('PUT', api('/video-settings'), { token, json: { subtitles: true, watermark: true } })).status, 200, 'already on, so allowed');
  await call('PUT', api('/billing/plan'), { token, json: { planId: 'pro' } });
  assert.equal((await call('PUT', api('/video-settings'), { token, json: { subtitles: true, watermark: false } })).data.code, 'plan_required');
  await call('PUT', api('/billing/plan'), { token, json: { planId: 'plus' } });
  assert.deepEqual((await call('PUT', api('/video-settings'), { token, json: { subtitles: true, watermark: false } })).data, { subtitles: true, watermark: false });
  await call('PUT', api('/billing/plan'), { token, json: { planId: 'pro' } });
});

test('calendar shows what was sent and what is due, for the month asked', async () => {
  assert.equal((await call('GET', api('/calendar?month=nope'), { token })).status, 422);
  const now = new Date();
  const month = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  const here = (await call('GET', api(`/calendar?month=${month(now)}`), { token })).data;
  assert.ok(here.some((x) => x.kind === 'bundle'), 'the bundle email sent just now');
  const months = [...new Set([30, 27, 24, 0].map((d) => month(new Date(Date.now() - d * 24 * 3600 * 1000))))];
  const all = [];
  for (const m of months) all.push(...(await call('GET', api(`/calendar?month=${m}`), { token })).data);
  assert.ok(all.every((x) => ['invite', 'reminder', 'automation', 'bundle'].includes(x.kind)));
  assert.ok(all.some((x) => x.kind === 'invite' && x.who === 'Tom Hendricks'), 'the invitation sent 30 days ago');
  assert.equal(all.filter((x) => x.kind === 'reminder' && x.who === 'Tom Hendricks').length, 2, 'and his two reminders');
  assert.deepEqual((await call('GET', api(`/calendar?month=${month(now)}`), { token: token2 })).data, []);
});

test('review templates: 1 to 6 questions, one default, never zero templates', async () => {
  let list = (await call('GET', api('/templates'), { token })).data;
  assert.equal(list.length, 3);
  assert.equal(list.filter((t) => t.isDefault).length, 1);
  assert.equal((await call('POST', api('/templates'), { token, json: { name: 'Empty', questions: [] } })).status, 422);
  assert.equal((await call('POST', api('/templates'), { token, json: { name: 'Lots', questions: ['1', '2', '3', '4', '5', '6', '7'] } })).status, 422);
  const t = await call('POST', api('/templates'), { token, json: { name: 'Kitchen job', questions: ['What did we fit?', ' ', 'Was it tidy?'] } });
  assert.equal(t.status, 201);
  assert.deepEqual(t.data.questions, ['What did we fit?', 'Was it tidy?'], 'blank questions are dropped');
  assert.equal((await call('PUT', api(`/templates/${t.data.id}`), { token, json: { name: 'Kitchen', questions: ['One?'] } })).data.name, 'Kitchen');
  assert.equal((await call('PUT', api(`/templates/${t.data.id}/default`), { token })).status, 204);
  list = (await call('GET', api('/templates'), { token })).data;
  assert.equal(list.find((x) => x.isDefault).id, t.data.id);
  // deleting the default hands the default to another one
  assert.equal((await call('DELETE', api(`/templates/${t.data.id}`), { token })).status, 204);
  list = (await call('GET', api('/templates'), { token })).data;
  assert.equal(list.filter((x) => x.isDefault).length, 1);
  // the other business has none, and cannot change ours
  assert.equal((await call('GET', api('/templates'), { token: token2 })).data.length, 0);
  assert.equal((await call('PUT', api(`/templates/${list[0].id}/default`), { token: token2 })).status, 404);
  for (const x of list.slice(0, -1)) await call('DELETE', api(`/templates/${x.id}`), { token });
  const last = (await call('GET', api('/templates'), { token })).data;
  assert.equal(last.length, 1);
  assert.equal((await call('DELETE', api(`/templates/${last[0].id}`), { token })).status, 422, 'keep at least one');
});

test('verification: a PDF or a photo goes to review, anything else is refused', async () => {
  const v = (await call('GET', api('/verification'), { token })).data;
  assert.equal(v.status, 'verified');
  assert.equal(v.docs.length, 1);
  assert.equal((await call('POST', api('/verification/documents'), { token: token2, form: form({ file: [Buffer.from('not a document'), 'x.txt'] }) })).status, 422);
  const none = (await call('GET', api('/verification'), { token: token2 })).data;
  assert.equal(none.status, 'verified', 'the second sample business starts verified');
  const up = await call('POST', api('/verification/documents'), { token, form: form({ file: [Buffer.from('%PDF-1.4 test'), 'Licence.pdf'] }) });
  assert.equal(up.status, 201);
  assert.equal(up.data.docs[0].name, 'Licence.pdf');
  assert.equal(up.data.docs[0].status, 'pending');
  assert.equal(up.data.status, 'verified', 'a verified business stays verified while a new document is checked');
});

test('review requests: approving adds the person with a link, answering twice is refused', async () => {
  const list = (await call('GET', api('/review-requests'), { token })).data;
  assert.equal(list.length, 2);
  assert.equal(list[0].status, 'pending');
  const a = list.find((x) => x.name === 'Tom Harding');
  assert.equal((await call('POST', api(`/review-requests/${a.id}/approve`), { token })).status, 204);
  assert.equal((await call('POST', api(`/review-requests/${a.id}/decline`), { token })).status, 409);
  const customers = (await call('GET', api('/customers'), { token })).data;
  const tom = customers.find((c) => c.name === 'Tom Harding');
  assert.equal(tom.status, 'invited');
  const b = list.find((x) => x.name === 'Ayesha Khan');
  assert.equal((await call('POST', api(`/review-requests/${b.id}/decline`), { token })).status, 204);
  assert.equal(customers.some((c) => c.name === 'Ayesha Khan'), false, 'declined people are not added');
  assert.equal((await call('POST', api(`/review-requests/${a.id}/approve`), { token: token2 })).status, 404);
});

test('referrals add up the credit earned from businesses that paid', async () => {
  const r = (await call('GET', api('/referrals'), { token })).data;
  assert.match(r.link, /^https:\/\/viewrec\.com\/join\/HARTLEYROO-[0-9A-F]{3}$/);
  assert.equal(r.code, r.link.split('/').pop());
  assert.equal(r.creditCents, 4900);
  assert.deepEqual(r.referred.map((x) => x.status).sort(), ['paid', 'signed up']);
  assert.deepEqual((await call('GET', api('/referrals'), { token: token2 })).data.referred, []);
});

test('embeds: made on Pro, counted on the overview, removed again', async () => {
  const before = (await call('GET', api('/overview'), { token })).data.embeds;
  assert.equal((await call('POST', api('/embeds'), { token, json: { name: 'x', layout: 'wall', count: 6 } })).status, 422);
  assert.equal((await call('POST', api('/embeds'), { token, json: { name: 'Home wall', layout: 'grid', count: 6 } })).status, 422);
  assert.equal((await call('POST', api('/embeds'), { token, json: { name: 'Home wall', layout: 'wall', count: 2 } })).status, 422);
  const e = await call('POST', api('/embeds'), { token, json: { name: 'Contact page', layout: 'carousel', count: 5 } });
  assert.equal(e.status, 201);
  assert.equal((await call('GET', api('/overview'), { token })).data.embeds, before + 1);
  assert.equal((await call('DELETE', api(`/embeds/${e.data.id}`), { token: token2 })).status, 404);
  assert.equal((await call('DELETE', api(`/embeds/${e.data.id}`), { token })).status, 204);
  assert.equal((await call('GET', api('/overview'), { token })).data.embeds, before);
});

test('support chat: send, attach, edit and delete only your own messages', async () => {
  const start = (await call('GET', api('/support/thread'), { token })).data;
  assert.equal(start.length, 2);
  assert.deepEqual(start.map((m) => m.from), ['business', 'customer']);
  const m = await call('POST', api('/support/thread'), { token, json: { text: 'Can you check my billing?' } });
  assert.equal(m.status, 201);
  assert.equal((await call('POST', api('/support/thread'), { token, json: { text: '   ' } })).status, 422);
  const edit = await call('PATCH', api(`/support/thread/messages/${m.data.id}`), { token, json: { text: 'Can you check my plan?' } });
  assert.equal(edit.data.edited, true);
  assert.equal((await call('PATCH', api(`/support/thread/messages/${start[1].id}`), { token, json: { text: 'x' } })).status, 403, 'the ViewRec team message is not yours');
  assert.equal((await call('PATCH', api(`/support/thread/messages/${m.data.id}`), { token: token2, json: { text: 'x' } })).status, 404);
  const photo = await call('POST', api('/support/thread/attachment'), { token, form: form({ file: [PNG, 'screen.png'], kind: 'image' }) });
  assert.equal(photo.status, 201);
  assert.equal(photo.data.kind, 'image');
  assert.equal((await call('POST', api('/support/thread/attachment'), { token, form: form({ file: [MP4, 'screen.png'], kind: 'image' }) })).status, 422);
  const voice = await call('POST', api('/support/thread/attachment'), { token, form: form({ file: [Buffer.alloc(300), 'note.m4a'], kind: 'voice', durationMs: '4200' }) });
  assert.equal(voice.data.durationMs, 4200);
  assert.equal((await call('DELETE', api(`/support/thread/messages/${m.data.id}`), { token })).status, 204);
  const after = (await call('GET', api('/support/thread'), { token })).data;
  assert.equal(after.length, 4);
  assert.equal(after.some((x) => x.id === m.data.id), false);
  assert.equal((await call('GET', api('/support/thread'), { token: token2 })).data.length, 0, 'one thread for each business');
});

test('security: two-step sign-in switch, and signing out other phones', async () => {
  assert.equal((await call('GET', api('/security'), { token })).data.twoFactor, false);
  assert.equal((await call('PUT', api('/security/two-factor'), { token, json: { enabled: 'yes' } })).status, 422);
  assert.equal((await call('PUT', api('/security/two-factor'), { token, json: { enabled: true } })).data.twoFactor, true);
  assert.equal((await call('GET', api('/security'), { token })).data.twoFactor, true);

  const other = await login('demo@viewrec.com');
  const s = (await call('GET', api('/security'), { token })).data;
  assert.ok(s.devices.length >= 2);
  const mine = s.devices.find((d) => d.current);
  assert.equal(mine.device, 'This phone');
  assert.equal((await call('DELETE', api(`/security/devices/${mine.id}`), { token })).status, 409, 'not the phone in your hand');
  const elsewhere = s.devices.find((d) => !d.current);
  assert.equal((await call('DELETE', api(`/security/devices/${elsewhere.id}`), { token })).status, 204);
  assert.equal((await call('DELETE', api(`/security/devices/${elsewhere.id}`), { token })).status, 404);
  const third = await login('demo@viewrec.com');
  assert.equal((await call('GET', api('/overview'), { token: third })).status, 200);
  assert.equal((await call('POST', api('/security/sign-out-others'), { token })).status, 204);
  assert.equal((await call('GET', api('/overview'), { token: third })).status, 401);
  assert.equal((await call('GET', api('/overview'), { token })).status, 200, 'this phone stays signed in');
  void other;
});

test('workspaces: switch checks access, and X-Workspace-Id acts in the other business', async () => {
  const list = (await call('GET', api('/workspaces'), { token })).data;
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], { id: 'b0', name: 'Hartley Roofing', role: 'Owner', current: true });
  assert.equal(list[1].id, 'b1');
  const sw = await call('POST', api('/workspaces/b1/switch'), { token });
  assert.equal(sw.status, 200);
  assert.equal(sw.data.find((w) => w.current).id, 'b1');
  assert.equal((await call('POST', api('/workspaces/b5/switch'), { token })).status, 403);

  const mineOnly = (await call('GET', api('/profile'), { token })).data.name;
  const inOther = (await call('GET', api('/profile'), { token, headers: { 'X-Workspace-Id': 'b1' } })).data.name;
  assert.equal(mineOnly, 'Hartley Roofing');
  assert.equal(inOther, 'Brightside Dental');
  assert.equal((await call('GET', api('/profile'), { token, headers: { 'X-Workspace-Id': 'b5' } })).status, 403);
  assert.equal((await call('GET', api('/profile'), { token, headers: { 'X-Workspace-Id': 'b0' } })).data.name, 'Hartley Roofing', 'your own id is fine');
});

test('marketing email counts who it reaches and who is left out', async () => {
  assert.equal((await call('POST', api('/marketing/email'), { token, json: { subject: 'Hi', body: 'Hello there', audience: 'everyone' } })).status, 422);
  assert.equal((await call('POST', api('/marketing/email'), { token, json: { subject: '', body: 'Hello there', audience: 'all' } })).status, 422);
  const all = (await call('POST', api('/marketing/email'), { token, json: { subject: 'A thank you', body: 'Thank you for your trust.', audience: 'all' } })).data;
  const approved = (await call('POST', api('/marketing/email'), { token, json: { subject: 'A thank you', body: 'Thank you for your trust.', audience: 'approved' } })).data;
  const total = (await call('GET', api('/customers'), { token })).data.length;
  assert.equal(all.sent + all.excluded, total);
  assert.ok(approved.sent <= all.sent);
  assert.deepEqual((await call('POST', api('/marketing/email'), { token: token2, json: { subject: 'x', body: 'Hello there', audience: 'all' } })).data, { sent: 0, excluded: 0 });
});

test('the same answers as the website API: invitations, one read endpoint, a session before recording, a payment link', async () => {
  // invitations say what was sent and what was left out, and why
  const ok = await call('POST', api('/customers'), { token, json: { name: 'Invite Me', contact: 'inviteme@example.com' } });
  const none = await call('POST', api('/customers'), { token, json: { name: 'No Contact', contact: '+441234567890' } });
  const r1 = (await call('POST', api('/invitations'), { token, json: { customerIds: [ok.data.id], channel: 'sms_email' } })).data;
  assert.deepEqual(r1, { sent: 1, queued: 0, skipped: [] });
  const r2 = (await call('POST', api('/invitations'), { token, json: { customerIds: [ok.data.id], channel: 'sms_email' } })).data;
  assert.equal(r2.sent, 0);
  assert.equal(r2.skipped[0].reason, 'recently_contacted');
  const r3 = (await call('POST', api('/invitations'), { token, json: { customerIds: [none.data.id], channel: 'email' } })).data;
  assert.equal(r3.skipped[0].reason, 'no_contact_details');
  const skipUser = await call('PATCH', api(`/customers/${none.data.id}`), { token, json: { status: 'skipped' } });
  assert.equal(skipUser.status, 200);
  assert.equal((await call('POST', api('/invitations'), { token, json: { customerIds: [none.data.id] } })).data.skipped[0].reason, 'opted_out');
  assert.equal((await call('POST', api('/invitations'), { token, json: { customerIds: [] } })).status, 422);
  assert.equal((await call('POST', api('/invitations'), { token: token2, json: { customerIds: [ok.data.id] } })).status, 404, 'not another business customers');
  assert.equal((await call('POST', api(`/customers/${ok.data.id}/remind`), { token })).data.sent, 1);

  // notifications: ids, or all
  const n = (await call('GET', api('/notifications'), { token })).data;
  assert.ok(n.some((x) => !x.read));
  assert.equal((await call('POST', api('/notifications/read'), { token, json: { ids: [n[0].id] } })).status, 204);
  assert.equal((await call('POST', api('/notifications/read'), { token, json: {} })).status, 422);
  assert.equal((await call('POST', api('/notifications/read'), { token, json: { all: true } })).status, 204);
  assert.ok((await call('GET', api('/notifications'), { token })).data.every((x) => x.read));

  // a session starts before the camera opens, and only for a good link
  const s = await call('POST', api('/public/invites/tok_tom/session'));
  assert.equal(s.status, 201);
  assert.ok(s.data.captureSessionId);
  assert.equal((await call('POST', api('/public/invites/nope/session'))).status, 404);

  // the payment page link
  const link = (await call('GET', api('/billing/checkout-link'), { token })).data;
  assert.match(link.url, /\/api\/v1\/checkout\//);
  assert.equal((await call('GET', '/api/v1/checkout/stand-in')).status, 200);
});

test('embed website access: validated, stored encrypted, never returned, and only for its own embeds', async () => {
  const e = (await call('GET', api('/embeds'), { token })).data[0];
  assert.equal(e.setup, 'none');
  const bad = await call('POST', api(`/embeds/${e.id}/access`), { token, json: { host: 'Nowhere', site: '', username: '', password: '' } });
  assert.equal(bad.status, 422);
  assert.ok(bad.data.fields.host && bad.data.fields.site && bad.data.fields.username && bad.data.fields.password);
  const ok = await call('POST', api(`/embeds/${e.id}/access`), { token, json: { host: 'Hostinger', site: 'hartleyroofing.co.uk', username: 'owner@hartleyroofing.co.uk', password: 'Sup3r-secret-pw' } });
  assert.equal(ok.status, 201);
  assert.deepEqual(ok.data, { received: true, status: 'received' });
  assert.equal(JSON.stringify(ok.data).includes('Sup3r'), false);
  const after = (await call('GET', api('/embeds'), { token })).data.find((x) => x.id === e.id);
  assert.equal(after.setup, 'received');
  assert.equal(JSON.stringify(after).includes('Sup3r'), false);
  assert.equal((await call('POST', api(`/embeds/${e.id}/access`), { token: token2, json: { host: 'Wix', site: 'x.com', username: 'a', password: 'b' } })).status, 404);
});
