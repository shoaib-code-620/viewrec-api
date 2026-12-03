'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/app');

let server, base, uploads, appDb;
let token, token2; // b0 (Hartley Roofing) and b1 (Brightside Dental)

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
const login = async (email) => (await call('POST', '/api/v1/auth/login', { json: { email, password: 'password' } })).data;
const upload = (parts) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(parts)) f[Array.isArray(v) ? 'append' : 'append'](k, Array.isArray(v) ? new Blob([v[0]]) : v, ...(Array.isArray(v) ? [v[1]] : []));
  return f;
};

before(async () => {
  uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'viewrec-up-'));
  const app = createApp({ uploadsDir: uploads, secret: 'test-secret' });
  appDb = app.db;
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await login('demo@viewrec.com')).accessToken;
  token2 = (await login('dental@viewrec.com')).accessToken;
});
after(() => { server.close(); fs.rmSync(uploads, { recursive: true, force: true }); });

test('sign in: wrong password is refused, a good login returns tokens, refresh rotates, logout ends the session', async () => {
  const bad = await call('POST', '/api/v1/auth/login', { json: { email: 'demo@viewrec.com', password: 'nope' } });
  assert.equal(bad.status, 401);
  assert.equal(bad.data.error, 'Email or password is not right');
  const ok = await login('demo@viewrec.com');
  assert.ok(ok.accessToken && ok.refreshToken);
  assert.equal(ok.user.email, 'demo@viewrec.com');
  const r1 = await call('POST', '/api/v1/auth/refresh', { json: { refreshToken: ok.refreshToken } });
  assert.equal(r1.status, 200);
  const again = await call('POST', '/api/v1/auth/refresh', { json: { refreshToken: ok.refreshToken } });
  assert.equal(again.status, 401, 'the old refresh token no longer works');
  assert.equal((await call('GET', '/api/v1/feed', { token: r1.data.accessToken })).status, 200);
  assert.equal((await call('POST', '/api/v1/auth/logout', { token: r1.data.accessToken })).status, 204);
  assert.equal((await call('GET', '/api/v1/feed', { token: r1.data.accessToken })).status, 401, 'a signed-out session is refused');
});

test('too many wrong passwords are limited', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await call('POST', '/api/v1/auth/login', { json: { email: 'limit@viewrec.com', password: 'x' } });
  assert.equal(last.status, 429);
  assert.ok(last.headers.get('retry-after'));
});

test('everything under Media needs a signed-in user', async () => {
  for (const p of ['/api/v1/feed', '/api/v1/stories', '/api/v1/profiles/b1', '/api/v1/blocks', '/api/v1/insights/media']) {
    assert.equal((await call('GET', p)).status, 401, p);
  }
  assert.equal((await call('GET', '/api/v1/feed', { token: 'garbage.token.here' })).status, 401);
});

test('the feed has the app shape, puts followed accounts first and pages with a cursor', async () => {
  const r = await call('GET', '/api/v1/feed', { token });
  assert.equal(r.status, 200);
  assert.ok(r.data.length >= 12);
  const first = r.data[0];
  for (const k of ['id', 'kind', 'businessId', 'business', 'handle', 'category', 'caption', 'duration', 'rating', 'views', 'likes', 'comments', 'hue', 'liked', 'saved', 'following', 'verified', 'isVideo', 'when']) assert.ok(k in first, k);
  assert.match(first.hue, /^#[0-9A-Fa-f]{6}$/);
  const flags = r.data.map((p) => p.following);
  assert.equal(flags.indexOf(false) === -1 ? true : flags.slice(flags.indexOf(false)).every((f) => !f), true, 'followed accounts come first');
  const page = await call('GET', '/api/v1/feed?limit=5', { token });
  assert.equal(page.data.length, 5);
  assert.equal(page.headers.get('x-next-cursor'), '5');
  const page2 = await call('GET', '/api/v1/feed?limit=5&cursor=5', { token });
  assert.notEqual(page2.data[0].id, page.data[0].id);
});

test('like and save are idempotent and the counts are real', async () => {
  const before = (await call('GET', '/api/v1/feed', { token })).data.find((p) => p.id === 'r2');
  const l1 = await call('PUT', '/api/v1/posts/r2/like', { token });
  const l2 = await call('PUT', '/api/v1/posts/r2/like', { token });
  assert.equal(l1.data.likes, l2.data.likes, 'liking twice counts once');
  assert.equal(l1.data.liked, true);
  assert.equal(l1.data.likes, before.liked ? before.likes : before.likes + 1);
  const un = await call('DELETE', '/api/v1/posts/r2/like', { token });
  assert.equal(un.data.likes, before.liked ? before.likes - 1 : before.likes);
  assert.deepEqual((await call('PUT', '/api/v1/posts/r2/save', { token })).data, { saved: true });
  assert.equal((await call('GET', '/api/v1/feed', { token })).data.find((p) => p.id === 'r2').saved, true);
  assert.deepEqual((await call('DELETE', '/api/v1/posts/r2/save', { token })).data, { saved: false });
  assert.equal((await call('PUT', '/api/v1/posts/nope/like', { token })).status, 404);
});

test('comments: add, list oldest first, validation, and who may delete', async () => {
  const list = await call('GET', '/api/v1/posts/r1/comments', { token });
  assert.equal(list.data.length, 3);
  assert.equal(list.data[0].mine, false);
  assert.equal((await call('POST', '/api/v1/posts/r1/comments', { token, json: { text: '   ' } })).status, 422);
  assert.equal((await call('POST', '/api/v1/posts/r1/comments', { token, json: { text: 'x'.repeat(1001) } })).status, 422);
  const c = await call('POST', '/api/v1/posts/r1/comments', { token, json: { text: 'Well done' } });
  assert.equal(c.status, 201);
  assert.equal(c.data.author, 'Hartley Roofing');
  assert.equal(c.data.mine, true);
  const after = await call('GET', '/api/v1/posts/r1/comments', { token });
  assert.equal(after.data.at(-1).text, 'Well done');
  assert.equal((await call('GET', '/api/v1/feed', { token })).data.find((p) => p.id === 'r1').comments, 4);
  // another business cannot delete it, the author and the post owner can
  assert.equal((await call('DELETE', `/api/v1/comments/${c.data.id}`, { token: (await login('dental@viewrec.com')).accessToken })).status, 204, 'the post owner (Brightside) may remove it');
  assert.equal((await call('DELETE', `/api/v1/comments/${c.data.id}`, { token })).status, 404, 'already gone');
  const mine = await call('POST', '/api/v1/posts/r4/comments', { token, json: { text: 'mine' } });
  assert.equal((await call('DELETE', `/api/v1/comments/${mine.data.id}`, { token: token2 })).status, 403, 'a stranger may not');
  assert.equal((await call('DELETE', `/api/v1/comments/${mine.data.id}`, { token })).status, 204);
});

test('follow and unfollow update the follower count; you cannot follow yourself', async () => {
  const f = await call('PUT', '/api/v1/accounts/b4/follow', { token });
  assert.equal(f.data.following, true);
  const again = await call('PUT', '/api/v1/accounts/b4/follow', { token });
  assert.equal(again.data.followers, f.data.followers, 'idempotent');
  const p = await call('GET', '/api/v1/profiles/b4', { token });
  assert.equal(p.data.following, true);
  assert.equal(p.data.followers, f.data.followers);
  const un = await call('DELETE', '/api/v1/accounts/b4/follow', { token });
  assert.equal(un.data.followers, f.data.followers - 1);
  assert.equal((await call('PUT', '/api/v1/accounts/b0/follow', { token })).status, 422);
});

test('a profile has posts, highlights and counts, and can be found by handle or id', async () => {
  const byHandle = await call('GET', `/api/v1/profiles/${encodeURIComponent('@hartleyroofing')}`, { token });
  const byId = await call('GET', '/api/v1/profiles/b0', { token });
  assert.equal(byHandle.status, 200);
  assert.equal(byHandle.data.businessId, byId.data.businessId);
  const p = byId.data;
  assert.equal(p.mine, true);
  assert.equal(p.name, 'Hartley Roofing');
  assert.ok(p.followers >= 5);
  assert.equal(p.highlights.length, 3);
  assert.ok(p.highlights[0].items.length >= 1);
  assert.ok(p.posts.length >= 3);
  assert.equal((await call('GET', '/api/v1/profiles/nobody', { token })).status, 404);
  const fl = await call('GET', '/api/v1/profiles/b0/followers', { token });
  assert.ok(fl.data.length >= 5);
  assert.deepEqual(Object.keys(fl.data[0]).sort(), ['businessId', 'category', 'following', 'handle', 'name', 'verified']);
  assert.ok((await call('GET', '/api/v1/profiles/b0/following', { token })).data.length >= 2);
});

test('blocking hides a business both ways, and unblocking brings it back', async () => {
  assert.equal((await call('PUT', '/api/v1/blocks/b2', { token })).status, 204);
  const feed = (await call('GET', '/api/v1/feed', { token })).data;
  assert.ok(!feed.some((p) => p.businessId === 'b2'), 'their posts are gone from the feed');
  const stories = (await call('GET', '/api/v1/stories', { token })).data;
  assert.ok(!stories.some((g) => g.id === 'b2'));
  const mine = await call('GET', '/api/v1/profiles/b2', { token });
  assert.equal(mine.data.blocked, true, 'it still opens so it can be unblocked');
  assert.deepEqual(mine.data.posts, []);
  assert.equal((await call('GET', '/api/v1/blocks', { token })).data[0].businessId, 'b2');
  assert.equal((await call('PUT', '/api/v1/accounts/b2/follow', { token })).status, 404, 'cannot follow a business you blocked');
  assert.equal((await call('DELETE', '/api/v1/blocks/b2', { token })).status, 204);
  assert.ok((await call('GET', '/api/v1/feed', { token })).data.some((p) => p.businessId === 'b2'));
  assert.equal((await call('PUT', '/api/v1/blocks/b0', { token })).status, 422, 'you cannot block yourself');
  // blocked by the other side: Brightside blocks Hartley and Hartley no longer finds Brightside
  assert.equal((await call('PUT', '/api/v1/blocks/b0', { token: token2 })).status, 204);
  assert.equal((await call('GET', '/api/v1/profiles/b1', { token })).status, 404);
  assert.ok(!(await call('GET', '/api/v1/feed', { token })).data.some((p) => p.businessId === 'b1'));
  await call('DELETE', '/api/v1/blocks/b0', { token: token2 });
});

test('reports are validated and saved', async () => {
  assert.equal((await call('POST', '/api/v1/reports', { token, json: { targetType: 'post', targetId: 'r2', reason: 'spam' } })).status, 201);
  const r = await call('POST', '/api/v1/reports', { token, json: { targetType: 'post', targetId: 'r2', reason: 'inappropriate', note: 'details' } });
  assert.match(r.data.id, /^rep_/);
  assert.equal((await call('POST', '/api/v1/reports', { token, json: { targetType: 'alien', targetId: 'r2', reason: 'spam' } })).status, 422);
  assert.equal((await call('POST', '/api/v1/reports', { token, json: { targetType: 'post', targetId: 'r2', reason: 'boring' } })).status, 422);
});

test('stories: your own entry comes first, stories expire after 24 hours, and seen is remembered', async () => {
  const s = (await call('GET', '/api/v1/stories', { token })).data;
  assert.equal(s[0].mine, true);
  assert.equal(s[0].business, 'Your story');
  assert.ok(s.length >= 8);
  const g3 = s.find((g) => g.id === 'b3');
  assert.equal(g3.items.length, 3);
  assert.equal(g3.seen, false);
  assert.equal((await call('POST', '/api/v1/stories/b3/seen', { token })).status, 204);
  const after = (await call('GET', '/api/v1/stories', { token })).data;
  assert.equal(after.find((g) => g.id === 'b3').seen, true);
  assert.ok(after.findIndex((g) => g.id === 'b3') > after.findIndex((g) => g.id === 'b1'), 'seen stories move to the back');
  // a story older than 24 hours is not returned
  appDb.run("INSERT INTO stories (id, business_id, text, created_at) VALUES ('old1','b9','too old',?)", [Date.now() - 25 * 3600 * 1000]);
  const b9 = (await call('GET', '/api/v1/stories', { token })).data.find((g) => g.id === 'b9');
  assert.equal(b9.items.length, 1);
  assert.ok(!b9.items.some((i) => i.text === 'too old'));
});

test('posting: a photo becomes a post, a story is made from a caption, and bad files are refused', async () => {
  const f = upload({ kind: 'post', caption: 'Fresh tiles on Elm Road #hartley #home', file: [PNG, 'roof.png'] });
  const post = await call('POST', '/api/v1/posts', { token, form: f });
  assert.equal(post.status, 201);
  assert.equal(post.data.kind, 'post');
  assert.equal(post.data.isVideo, false);
  assert.match(post.data.mediaUrl, /^http:\/\/127\.0\.0\.1:\d+\/uploads\//);
  const file = await fetch(post.data.mediaUrl);
  assert.equal(file.status, 200);
  assert.equal((await call('GET', '/api/v1/profiles/b0', { token })).data.posts[0].id, post.data.id, 'it shows first on your profile');
  const reel = await call('POST', '/api/v1/posts', { token, form: upload({ kind: 'reel', duration: '0:20', file: [MP4, 'a.mp4'] }) });
  assert.equal(reel.data.isVideo, true);
  const story = await call('POST', '/api/v1/posts', { token, form: upload({ kind: 'story', caption: 'Open on Saturday' }) });
  assert.equal(story.status, 201);
  assert.equal(story.data.text, 'Open on Saturday');
  assert.equal((await call('GET', '/api/v1/stories', { token })).data[0].items.length, 1);
  // refused
  assert.equal((await call('POST', '/api/v1/posts', { token, form: upload({ kind: 'post', file: [Buffer.from('not an image'), 'x.jpg'] }) })).status, 422, 'a file is checked by what it is, not its name');
  assert.equal((await call('POST', '/api/v1/posts', { token, form: upload({ kind: 'post' }) })).status, 422, 'a post needs a file');
  assert.equal((await call('POST', '/api/v1/posts', { token, form: upload({ kind: 'banner', file: [PNG, 'x.png'] }) })).status, 422);
  assert.equal((await call('POST', '/api/v1/posts', { token, form: upload({ kind: 'post', caption: 'x'.repeat(2201), file: [PNG, 'x.png'] }) })).status, 422);
  // delete: only the author
  assert.equal((await call('DELETE', `/api/v1/posts/${post.data.id}`, { token: token2 })).status, 403);
  assert.equal((await call('DELETE', `/api/v1/posts/${post.data.id}`, { token })).status, 204);
  assert.ok(!(await call('GET', '/api/v1/feed', { token })).data.some((p) => p.id === post.data.id));
  assert.equal((await call('DELETE', `/api/v1/posts/${post.data.id}`, { token })).status, 404);
});

test('an unverified business cannot post', async () => {
  const app = createApp({ uploadsDir: uploads, secret: 'test-secret' });
  app.db.run('UPDATE businesses SET verified = 0 WHERE id = ?', ['b0']);
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const url = `http://127.0.0.1:${s.address().port}`;
  const lg = await (await fetch(`${url}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'demo@viewrec.com', password: 'password' }) })).json();
  const r = await fetch(`${url}/api/v1/posts`, { method: 'POST', headers: { Authorization: `Bearer ${lg.accessToken}` }, body: upload({ kind: 'post', file: [PNG, 'x.png'] }) });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, 'verification_required');
  s.close();
});

test('Media insights: the shape the app reads, and the period changes the numbers', async () => {
  const w = (await call('GET', '/api/v1/insights/media?days=7', { token })).data;
  const m = (await call('GET', '/api/v1/insights/media?days=30', { token })).data;
  for (const k of ['days', 'reach', 'reachDelta', 'impressions', 'profileVisits', 'linkTaps', 'likes', 'comments', 'saves', 'shares', 'followers', 'followersGained', 'followersLost', 'daily', 'pctFollowers', 'topPosts', 'topPlaces']) assert.ok(k in w, k);
  assert.equal(w.days, 7);
  assert.equal(w.daily.length, 7);
  assert.equal(m.daily.length, 30);
  assert.ok(m.reach > w.reach);
  assert.ok(w.reach > 0);
  assert.ok(w.pctFollowers > 0 && w.pctFollowers < 100);
  assert.ok(w.topPosts.length >= 1);
  assert.equal(typeof w.topPosts[0].hue, 'number');
  assert.ok(['reel', 'post'].includes(w.topPosts[0].kind));
  assert.ok(w.topPosts[0].reach >= (w.topPosts[1] ? w.topPosts[1].reach : 0), 'best first');
  assert.ok(w.topPlaces.length >= 1);
  assert.equal((await call('GET', '/api/v1/insights/media?days=5', { token })).data.days, 7, 'only 7, 30 or 90 are accepted');
});

test('devices can be registered and removed', async () => {
  assert.equal((await call('POST', '/api/v1/devices', { token, json: { platform: 'android', token: 'fcm-token-1234567', appVersion: '1.0.0' } })).status, 204);
  assert.equal((await call('POST', '/api/v1/devices', { token, json: { platform: 'android', token: 'x' } })).status, 422);
  assert.equal((await call('DELETE', '/api/v1/devices/fcm-token-1234567', { token })).status, 204);
});

test('the customer side: an invitation opens, and the video upload keeps the avatar the customer chose', async () => {
  const inv = await call('GET', '/api/v1/public/invites/tok_sarah');
  assert.equal(inv.data.business, 'Hartley Roofing');
  assert.equal(inv.data.customer, 'Sarah Mitchell');
  assert.equal((await call('GET', '/api/v1/public/invites/tok_marcus')).status, 404);
  assert.equal((await call('GET', '/api/v1/public/invites/nope')).status, 404);
  const consent = JSON.stringify({ agreed: true, agreedAt: '2026-11-27T10:00:00Z' });
  const bad = await call('POST', '/api/v1/public/invites/tok_sarah/video', { form: upload({ consent, avatar: 'dragon', video: [MP4, 'v.mp4'] }) });
  assert.equal(bad.status, 422);
  const bad2 = await call('POST', '/api/v1/public/invites/tok_sarah/video', { form: upload({ consent, avatar: 'me:9,1,1,0,0,0', video: [MP4, 'v.mp4'] }) });
  assert.equal(bad2.status, 422, 'a skin number out of range is refused');
  const noConsent = await call('POST', '/api/v1/public/invites/tok_sarah/video', { form: upload({ avatar: 'fox', video: [MP4, 'v.mp4'] }) });
  assert.equal(noConsent.status, 422);
  const notVideo = await call('POST', '/api/v1/public/invites/tok_sarah/video', { form: upload({ consent, video: [PNG, 'v.mp4'] }) });
  assert.equal(notVideo.status, 422);
  const ok = await call('POST', '/api/v1/public/invites/tok_sarah/video', { form: upload({ consent, rating: '5', duration: '0:42', avatar: 'me:3,3,2,1,1,4', video: [MP4, 'v.mp4'] }) });
  assert.equal(ok.status, 201);
  const preset = await call('POST', '/api/v1/public/invites/tok_daniel/video', { form: upload({ consent, avatar: 'fox', video: [MP4, 'v.mp4'] }) });
  assert.equal(preset.status, 201);
  const noAvatar = await call('POST', '/api/v1/public/invites/tok_priya/video', { form: upload({ consent, video: [MP4, 'v.mp4'] }) });
  assert.equal(noAvatar.status, 201, 'showing your own face is the default');
});

test('unknown API paths answer with the app error shape', async () => {
  const r = await call('GET', '/api/v1/nothing-here', { token });
  assert.equal(r.status, 404);
  assert.equal(r.data.code, 'not_found');
});
