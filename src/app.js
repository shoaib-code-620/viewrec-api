'use strict';
// The mobile-only side of ViewRec: the Media tab (feed, stories, posts, likes, comments, follows, profiles, reports, blocks),
// Media insights, device registration for push, and the customer's avatar choice on a testimonial video.
// Everything the website already does (customers, testimonials, billing, ...) stays in the website's own backend.
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { openDb, uid, checkPassword, HOUR, DAY } = require('./db');
const { makeUpstream } = require('./upstream');

const REPORT_TARGETS = ['post', 'comment', 'profile', 'message'];
const REPORT_REASONS = ['spam', 'abusive', 'misleading', 'inappropriate', 'other'];

function createApp(opts = {}) {
  const db = opts.db || openDb(opts.dbFile || ':memory:');
  const secret = opts.secret || process.env.JWT_SECRET || 'viewrec-dev-secret-change-me';
  const uploads = opts.uploadsDir || process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');
  fs.mkdirSync(uploads, { recursive: true });
  const ACCESS_TTL = opts.accessTtl || Number(process.env.ACCESS_TTL) || 15 * 60; // seconds
  const REFRESH_TTL = 30 * DAY;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind the host's proxy: the real client address and https
  app.use(cors({ exposedHeaders: ['X-Next-Cursor', 'Retry-After'] }));
  app.use(express.json({ limit: '1mb' }));
  // A plain safety net for the public internet: 300 requests a minute for each address.
  const hitsByIp = new Map();
  app.use((req, res, next) => {
    if (opts.noLimit || req.path === '/api/health') return next();
    const now = Date.now();
    const list = (hitsByIp.get(req.ip) || []).filter((t) => t > now - 60000);
    if (list.length >= 300) { res.set('Retry-After', '30'); return fail(res, 429, 'Too many requests. Wait a moment.', 'rate_limited'); }
    list.push(now);
    hitsByIp.set(req.ip, list);
    if (hitsByIp.size > 5000) hitsByIp.clear();
    next();
  });
  app.use('/uploads', express.static(uploads));

  // ---------------------------------------------------------------- helpers
  const fail = (res, status, error, code) => res.status(status).json({ error, code: code || ({ 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 413: 'too_large', 422: 'invalid', 429: 'rate_limited' }[status] || 'error') });
  const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const sign = (payload) => {
    const head = b64({ alg: 'HS256', typ: 'JWT' });
    const body = b64(payload);
    return `${head}.${body}.${crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
  };
  const verify = (token) => {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const good = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
    const a = Buffer.from(parts[2]), b = Buffer.from(good);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      return p.exp * 1000 > Date.now() ? p : null;
    } catch { return null; }
  };
  const whenText = (ms) => {
    const m = Math.max(0, Math.floor((Date.now() - ms) / 60000));
    if (m < 1) return 'now';
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
  };
  const iso = (ms) => new Date(ms).toISOString();
  const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const mediaUrl = (req, u) => (!u ? null : /^https?:/.test(u) ? u : `${baseUrl(req)}${u}`);
  const intParam = (v, d, min, max) => Math.min(max, Math.max(min, Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d));
  const parseJson = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

  // ---------------------------------------------------------------- auth
  const upstreamUrl = opts.upstreamApi || process.env.UPSTREAM_API;
  const upstream = upstreamUrl ? makeUpstream({ db, url: upstreamUrl, fetchFn: opts.fetchFn }) : null;
  const auth = async (req, res, next) => {
    const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
    const p = m && verify(m[1]);
    if (!p) {
      // Not one of our own tokens: when a website is set, it decides whether this one is good.
      const up = m && upstream ? await upstream.resolve(m[1]) : null;
      if (!up) return fail(res, 401, 'Please sign in again', 'unauthorized');
      req.me = { userId: up.userId, businessId: up.businessId, sid: null };
      return next();
    }
    const s = db.get('SELECT revoked FROM sessions WHERE id = ?', [p.sid]);
    if (!s || s.revoked) return fail(res, 401, 'Please sign in again', 'unauthorized');
    req.me = { userId: p.sub, businessId: p.bid, sid: p.sid };
    const ws = req.get('x-workspace-id'); // act inside another business the person belongs to
    if (ws && ws !== p.bid) {
      if (!db.get('SELECT 1 x FROM workspace_members WHERE user_id = ? AND business_id = ?', [p.sub, ws])) return fail(res, 403, 'You do not have access to that business', 'forbidden');
      req.me.businessId = ws;
    }
    next();
  };

  const newSession = (user, platform) => {
    const sid = uid('ses');
    const refresh = crypto.randomBytes(32).toString('base64url');
    db.run('INSERT INTO sessions (id, user_id, refresh_hash, client, platform, created_at, expires_at) VALUES (?,?,?,?,?,?,?)',
      [sid, user.id, hash(refresh), 'mobile', platform || '', Date.now(), Date.now() + REFRESH_TTL]);
    return { sid, refresh };
  };
  const accessToken = (user, sid) => sign({ sub: user.id, bid: user.business_id, sid, exp: Math.floor(Date.now() / 1000) + ACCESS_TTL });

  const tries = new Map(); // simple limit: 5 wrong passwords a minute for each address and ip
  app.get('/api/v1/meta', (_req, res) => res.json({ minAppVersion: '1.0.0', latestAppVersion: '1.0.0', features: { media: true, inbox: true, supportChat: true, inAppCalls: false } }));
  app.get('/api/health', (_q, r) => r.json({ ok: true }));

  app.post('/api/v1/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string') return fail(res, 422, 'Enter your email and password', 'invalid');
    const key = `${req.ip}|${email.toLowerCase()}`;
    const t = (tries.get(key) || []).filter((x) => x > Date.now() - 60000);
    if (t.length >= 5) { res.set('Retry-After', '60'); return fail(res, 429, 'Too many tries. Wait a minute and try again.', 'rate_limited'); }
    const user = db.get('SELECT * FROM users WHERE email = ?', [email.trim().toLowerCase()]);
    if (!user || !checkPassword(password, user.password_hash)) {
      t.push(Date.now());
      tries.set(key, t);
      return fail(res, 401, 'Email or password is not right', 'unauthorized');
    }
    tries.delete(key);
    const s = newSession(user, req.get('x-app-platform'));
    res.json({ accessToken: accessToken(user, s.sid), refreshToken: s.refresh, expiresIn: ACCESS_TTL, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  });

  app.post('/api/v1/auth/refresh', (req, res) => {
    const token = req.body && req.body.refreshToken;
    if (typeof token !== 'string') return fail(res, 401, 'Please sign in again', 'unauthorized');
    const row = db.get('SELECT * FROM sessions WHERE refresh_hash = ?', [hash(token)]);
    if (!row || row.revoked || row.expires_at < Date.now()) return fail(res, 401, 'Please sign in again', 'unauthorized');
    const user = db.get('SELECT * FROM users WHERE id = ?', [row.user_id]);
    const next = crypto.randomBytes(32).toString('base64url'); // the refresh token is replaced every time it is used
    db.run('UPDATE sessions SET refresh_hash = ?, expires_at = ? WHERE id = ?', [hash(next), Date.now() + REFRESH_TTL, row.id]);
    res.json({ accessToken: accessToken(user, row.id), refreshToken: next, expiresIn: ACCESS_TTL });
  });

  app.post('/api/v1/auth/logout', auth, (req, res) => {
    if (req.me.sid) db.run('UPDATE sessions SET revoked = 1 WHERE id = ?', [req.me.sid]);
    res.status(204).end();
  });

  app.post('/api/v1/devices', auth, (req, res) => {
    const { platform, token, appVersion } = req.body || {};
    if (typeof token !== 'string' || token.length < 8 || token.length > 4096) return fail(res, 422, 'A device token is needed', 'invalid');
    db.run('INSERT OR REPLACE INTO devices (token, user_id, platform, app_version, created_at) VALUES (?,?,?,?,?)', [token, req.me.userId, String(platform || ''), String(appVersion || ''), Date.now()]);
    res.status(204).end();
  });
  app.delete('/api/v1/devices/:token', auth, (req, res) => {
    db.run('DELETE FROM devices WHERE token = ? AND user_id = ?', [req.params.token, req.me.userId]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- shared queries
  /** Either business has blocked the other. */
  const blockedBetween = (a, b) => !!db.get('SELECT 1 x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', [a, b, b, a]);
  const NOT_BLOCKED = (col) => `NOT EXISTS (SELECT 1 FROM blocks k WHERE (k.blocker_id = @me AND k.blocked_id = ${col}) OR (k.blocker_id = ${col} AND k.blocked_id = @me))`;
  // node-sqlite3-wasm takes positional or named parameters; named ones keep the queries readable.
  const POST_SELECT = `
    SELECT p.*, b.name AS business, b.handle AS handle, b.category AS category, b.verified AS verified,
      (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS likes,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id AND c.hidden = 0) AS comments,
      EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.business_id = @me) AS liked,
      EXISTS (SELECT 1 FROM saves s WHERE s.post_id = p.id AND s.business_id = @me) AS saved,
      EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = @me AND f.followee_id = p.business_id) AS following
    FROM posts p JOIN businesses b ON b.id = p.business_id`;
  const postItem = (req, r) => ({
    id: r.id, kind: r.kind, businessId: r.business_id, business: r.business, handle: r.handle, category: r.category,
    reviewer: r.reviewer, caption: r.caption, duration: r.duration, rating: r.rating, views: r.views, likes: r.likes, comments: r.comments,
    hue: r.hue, liked: !!r.liked, saved: !!r.saved, following: !!r.following, verified: !!r.verified,
    mediaUrl: mediaUrl(req, r.media_url), isVideo: !!r.is_video, thumbnailUrl: mediaUrl(req, r.thumb_url),
    edits: parseJson(r.edits), status: r.status, when: whenText(r.created_at), at: iso(r.created_at),
  });
  const getPost = (req, id) => db.get(`${POST_SELECT} WHERE p.id = @id AND p.hidden = 0 AND ${NOT_BLOCKED('p.business_id')}`, { '@me': req.me.businessId, '@id': id });
  const followers = (id) => db.get('SELECT COUNT(*) c FROM follows WHERE followee_id = ?', [id]).c;

  // ---------------------------------------------------------------- feed and stories
  app.get('/api/v1/feed', auth, (req, res) => {
    const limit = intParam(req.query.limit, 30, 1, 100);
    const offset = intParam(req.query.cursor, 0, 0, 1e6);
    const rows = db.all(`${POST_SELECT} WHERE p.hidden = 0 AND ${NOT_BLOCKED('p.business_id')} ORDER BY following DESC, p.created_at DESC LIMIT @limit OFFSET @offset`,
      { '@me': req.me.businessId, '@limit': limit + 1, '@offset': offset });
    if (rows.length > limit) res.set('X-Next-Cursor', String(offset + limit));
    res.json(rows.slice(0, limit).map((r) => postItem(req, r)));
  });

  const storyItem = (req, s) => ({ hue: s.hue, text: s.text, when: whenText(s.created_at), at: iso(s.created_at), mediaUrl: mediaUrl(req, s.media_url), isVideo: !!s.is_video, edits: parseJson(s.edits) });
  app.get('/api/v1/stories', auth, (req, res) => {
    const me = req.me.businessId;
    const since = Date.now() - DAY; // stories last 24 hours
    const rows = db.all(`SELECT s.*, b.name, b.category FROM stories s JOIN businesses b ON b.id = s.business_id
      WHERE s.created_at > @since AND ${NOT_BLOCKED('s.business_id')} ORDER BY s.created_at ASC`, { '@since': since, '@me': me });
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r.business_id)) groups.set(r.business_id, { id: r.business_id, business: r.name, category: r.category, mine: r.business_id === me, items: [], newest: 0 });
      const g = groups.get(r.business_id);
      g.items.push(storyItem(req, r));
      g.newest = Math.max(g.newest, r.created_at);
    }
    const mine = groups.get(me) || (() => {
      const b = db.get('SELECT name, category FROM businesses WHERE id = ?', [me]);
      return { id: me, business: 'Your story', category: b ? b.category : '', mine: true, items: [], newest: 0 };
    })();
    mine.business = 'Your story';
    const seen = new Set(db.all('SELECT business_id FROM story_seen WHERE viewer_id = ?', [me]).map((r) => r.business_id));
    const others = [...groups.values()].filter((g) => g.id !== me).sort((a, b) => (seen.has(a.id) - seen.has(b.id)) || (b.newest - a.newest));
    res.json([mine, ...others].map((g) => ({ id: g.id, business: g.business, category: g.category, seen: g.mine ? false : seen.has(g.id), mine: g.mine, items: g.items })));
  });
  app.post('/api/v1/stories/:groupId/seen', auth, (req, res) => {
    db.run('INSERT OR REPLACE INTO story_seen (business_id, viewer_id, seen_at) VALUES (?,?,?)', [req.params.groupId, req.me.businessId, Date.now()]);
    if (req.params.groupId !== req.me.businessId) db.run('INSERT INTO events (business_id, kind, viewer_id, at) VALUES (?,?,?,?)', [req.params.groupId, 'story_view', req.me.businessId, Date.now()]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- creating and deleting posts
  /** Checks what the file really is, not what its name says. */
  const sniff = (file) => {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(16);
    fs.readSync(fd, b, 0, 16, 0);
    fs.closeSync(fd);
    if (b[0] === 0xff && b[1] === 0xd8) return 'image';
    if (b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image';
    if (b.slice(0, 3).toString() === 'GIF') return 'image';
    if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'image';
    if (b.slice(4, 8).toString() === 'ftyp') return 'video'; // mp4, mov
    if (b.slice(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'video'; // webm
    return null;
  };
  const storage = multer.diskStorage({ destination: uploads, filename: (_r, f, cb) => cb(null, crypto.randomUUID() + (path.extname(f.originalname).toLowerCase().slice(0, 6) || '.bin')) });
  const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024 } });
  const dropFile = (f) => f && fs.unlink(f.path, () => {});
  const uploadOne = (field) => (req, res, next) => upload.single(field)(req, res, (err) => {
    if (!err) return next();
    return err.code === 'LIMIT_FILE_SIZE' ? fail(res, 413, 'That file is too big', 'too_large') : fail(res, 400, 'The upload failed', 'bad_request');
  });

  app.post('/api/v1/posts', auth, uploadOne('file'), (req, res) => {
    const { kind, caption = '', duration = '', isVideo, edits } = req.body || {};
    const f = req.file;
    if (!['post', 'reel', 'story'].includes(kind)) { dropFile(f); return fail(res, 422, 'Choose post, reel or story', 'invalid'); }
    if (String(caption).length > 2200) { dropFile(f); return fail(res, 422, 'The caption is too long (up to 2200 characters)', 'invalid'); }
    const biz = db.get('SELECT * FROM businesses WHERE id = ?', [req.me.businessId]);
    if (!biz.verified) { dropFile(f); return fail(res, 403, 'Verify your business to post', 'verification_required'); }
    let type = null;
    if (f) {
      type = sniff(f.path);
      if (!type) { dropFile(f); return fail(res, 422, 'Only photos and videos can be posted', 'invalid'); }
      if (type === 'image' && f.size > 15 * 1024 * 1024) { dropFile(f); return fail(res, 413, 'Photos can be up to 15 MB', 'too_large'); }
    } else if (kind !== 'story') {
      return fail(res, 422, 'Choose a photo or a video', 'invalid');
    }
    const url = f ? `/uploads/${f.filename}` : null;
    const video = type === 'video' || (!f && isVideo === 'true');
    let editsJson = null;
    if (edits) {
      editsJson = parseJson(edits) && typeof parseJson(edits) === 'object' ? String(edits).slice(0, 20000) : null;
    }
    const now = Date.now();
    if (kind === 'story') {
      const id = uid('s');
      db.run('INSERT INTO stories (id, business_id, text, hue, media_url, is_video, edits, created_at) VALUES (?,?,?,?,?,?,?,?)', [id, biz.id, String(caption), '#5B3FE0', url, video ? 1 : 0, editsJson, now]);
      return res.status(201).json(storyItem(req, db.get('SELECT * FROM stories WHERE id = ?', [id])));
    }
    const id = uid('p');
    db.run('INSERT INTO posts (id, business_id, kind, caption, duration, hue, media_url, is_video, edits, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [id, biz.id, kind, String(caption), String(duration), '#3E94F5', url, video ? 1 : 0, editsJson, 'ready', now]);
    res.status(201).json(postItem(req, getPost(req, id)));
  });

  app.delete('/api/v1/posts/:id', auth, (req, res) => {
    const p = db.get('SELECT business_id FROM posts WHERE id = ? AND hidden = 0', [req.params.id]);
    if (!p) return fail(res, 404, 'That post is not there any more', 'not_found');
    if (p.business_id !== req.me.businessId) return fail(res, 403, 'You can only delete your own posts', 'forbidden');
    db.run('UPDATE posts SET hidden = 1 WHERE id = ?', [req.params.id]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- like, save, comments
  const toggle = (table, noun) => ({
    put: (req, res) => {
      const p = getPost(req, req.params.id);
      if (!p) return fail(res, 404, 'That post is not there any more', 'not_found');
      db.run(`INSERT OR IGNORE INTO ${table} (post_id, business_id, created_at) VALUES (?,?,?)`, [p.id, req.me.businessId, Date.now()]);
      res.json(noun === 'liked' ? { liked: true, likes: db.get('SELECT COUNT(*) c FROM likes WHERE post_id = ?', [p.id]).c } : { saved: true });
    },
    del: (req, res) => {
      const p = getPost(req, req.params.id);
      if (!p) return fail(res, 404, 'That post is not there any more', 'not_found');
      db.run(`DELETE FROM ${table} WHERE post_id = ? AND business_id = ?`, [p.id, req.me.businessId]);
      res.json(noun === 'liked' ? { liked: false, likes: db.get('SELECT COUNT(*) c FROM likes WHERE post_id = ?', [p.id]).c } : { saved: false });
    },
  });
  const like = toggle('likes', 'liked'), save = toggle('saves', 'saved');
  app.put('/api/v1/posts/:id/like', auth, like.put);
  app.delete('/api/v1/posts/:id/like', auth, like.del);
  app.put('/api/v1/posts/:id/save', auth, save.put);
  app.delete('/api/v1/posts/:id/save', auth, save.del);

  const commentItem = (me, c) => ({ id: c.id, author: c.author, text: c.text, when: whenText(c.created_at), at: iso(c.created_at), mine: c.business_id === me });
  app.get('/api/v1/posts/:id/comments', auth, (req, res) => {
    if (!getPost(req, req.params.id)) return fail(res, 404, 'That post is not there any more', 'not_found');
    const rows = db.all(`SELECT c.* FROM comments c WHERE c.post_id = @id AND c.hidden = 0 AND ${NOT_BLOCKED('c.business_id')} ORDER BY c.created_at ASC`, { '@id': req.params.id, '@me': req.me.businessId });
    res.json(rows.map((c) => commentItem(req.me.businessId, c)));
  });
  app.post('/api/v1/posts/:id/comments', auth, (req, res) => {
    if (!getPost(req, req.params.id)) return fail(res, 404, 'That post is not there any more', 'not_found');
    const text = String((req.body && req.body.text) || '').trim();
    if (!text) return fail(res, 422, 'Write a comment first', 'invalid');
    if (text.length > 1000) return fail(res, 422, 'Comments can be up to 1000 characters', 'invalid');
    const biz = db.get('SELECT name FROM businesses WHERE id = ?', [req.me.businessId]);
    const id = uid('c');
    db.run('INSERT INTO comments (id, post_id, business_id, author, text, created_at) VALUES (?,?,?,?,?,?)', [id, req.params.id, req.me.businessId, biz.name, text, Date.now()]);
    res.status(201).json(commentItem(req.me.businessId, db.get('SELECT * FROM comments WHERE id = ?', [id])));
  });
  app.delete('/api/v1/comments/:id', auth, (req, res) => {
    const c = db.get('SELECT c.*, p.business_id AS owner FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ? AND c.hidden = 0', [req.params.id]);
    if (!c) return fail(res, 404, 'That comment is not there any more', 'not_found');
    if (c.business_id !== req.me.businessId && c.owner !== req.me.businessId) return fail(res, 403, 'You can only delete your own comments', 'forbidden');
    db.run('UPDATE comments SET hidden = 1 WHERE id = ?', [req.params.id]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- follow, profiles, lists
  app.put('/api/v1/accounts/:businessId/follow', auth, (req, res) => {
    const id = req.params.businessId, me = req.me.businessId;
    if (id === me) return fail(res, 422, 'You cannot follow yourself', 'invalid');
    if (!db.get('SELECT 1 x FROM businesses WHERE id = ?', [id]) || blockedBetween(me, id)) return fail(res, 404, 'That business is not there', 'not_found');
    db.run('INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)', [me, id, Date.now()]);
    res.json({ following: true, followers: followers(id) });
  });
  app.delete('/api/v1/accounts/:businessId/follow', auth, (req, res) => {
    const id = req.params.businessId, me = req.me.businessId;
    const had = db.run('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?', [me, id]).changes;
    if (had) db.run('INSERT INTO events (business_id, kind, viewer_id, at) VALUES (?,?,?,?)', [id, 'unfollow', me, Date.now()]);
    res.json({ following: false, followers: followers(id) });
  });

  const findBusiness = (key) => {
    const k = decodeURIComponent(key);
    return db.get('SELECT * FROM businesses WHERE id = ? OR handle = ? OR handle = ?', [k, k, `@${k.replace(/^@/, '')}`]);
  };
  app.get('/api/v1/profiles/:handle', auth, (req, res) => {
    const me = req.me.businessId;
    const b = findBusiness(req.params.handle);
    if (!b) return fail(res, 404, 'That profile is not there', 'not_found');
    const iBlocked = !!db.get('SELECT 1 x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [me, b.id]);
    const blockedMe = !!db.get('SELECT 1 x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [b.id, me]);
    if (blockedMe) return fail(res, 404, 'That profile is not there', 'not_found');
    if (b.id !== me) db.run('INSERT INTO events (business_id, kind, viewer_id, follower, at) VALUES (?,?,?,?,?)', [b.id, 'profile_visit', me, db.get('SELECT 1 x FROM follows WHERE follower_id = ? AND followee_id = ?', [me, b.id]) ? 1 : 0, Date.now()]);
    // A business you blocked still opens (so you can unblock it), but shows none of its content.
    const posts = iBlocked ? [] : db.all(`${POST_SELECT} WHERE p.business_id = @b AND p.hidden = 0 ORDER BY p.created_at DESC`, { '@me': me, '@b': b.id }).map((r) => postItem(req, r));
    const highlights = iBlocked ? [] : db.all('SELECT * FROM highlights WHERE business_id = ? ORDER BY pos', [b.id]).map((h) => ({
      id: h.id, title: h.title, hue: h.hue,
      items: db.all('SELECT * FROM highlight_items WHERE highlight_id = ? ORDER BY pos', [h.id]).map((i) => ({ text: i.text, hue: i.hue, mediaUrl: mediaUrl(req, i.media_url), isVideo: !!i.is_video })),
    }));
    res.json({
      businessId: b.id, handle: b.handle, name: b.name, category: b.category, about: b.about, verified: !!b.verified, mine: b.id === me,
      followers: followers(b.id), followingCount: db.get('SELECT COUNT(*) c FROM follows WHERE follower_id = ?', [b.id]).c,
      following: !!db.get('SELECT 1 x FROM follows WHERE follower_id = ? AND followee_id = ?', [me, b.id]),
      blocked: iBlocked, avatarUrl: mediaUrl(req, b.avatar_url), testimonials: b.testimonials, rating: b.rating, posts, highlights,
    });
  });

  const refs = (req, rows) => rows.map((r) => ({
    businessId: r.id, name: r.name, handle: r.handle, category: r.category, verified: !!r.verified,
    following: !!db.get('SELECT 1 x FROM follows WHERE follower_id = ? AND followee_id = ?', [req.me.businessId, r.id]),
  }));
  const listOf = (col, other) => (req, res) => {
    const b = findBusiness(req.params.handle);
    if (!b || blockedBetween(req.me.businessId, b.id)) return fail(res, 404, 'That profile is not there', 'not_found');
    const rows = db.all(`SELECT bz.* FROM follows f JOIN businesses bz ON bz.id = f.${other} WHERE f.${col} = @b AND ${NOT_BLOCKED('bz.id')} ORDER BY f.created_at DESC`, { '@b': b.id, '@me': req.me.businessId });
    res.json(refs(req, rows));
  };
  app.get('/api/v1/profiles/:handle/followers', auth, listOf('followee_id', 'follower_id'));
  app.get('/api/v1/profiles/:handle/following', auth, listOf('follower_id', 'followee_id'));

  // ---------------------------------------------------------------- reports and blocks
  app.post('/api/v1/reports', auth, (req, res) => {
    const { targetType, targetId, reason, note = '' } = req.body || {};
    if (!REPORT_TARGETS.includes(targetType) || !REPORT_REASONS.includes(reason) || typeof targetId !== 'string' || !targetId) return fail(res, 422, 'Choose what you are reporting and why', 'invalid');
    const id = uid('rep');
    db.run('INSERT INTO reports (id, reporter_id, target_type, target_id, reason, note, created_at) VALUES (?,?,?,?,?,?,?)', [id, req.me.businessId, targetType, targetId, reason, String(note).slice(0, 1000), Date.now()]);
    res.status(201).json({ id });
  });
  app.get('/api/v1/blocks', auth, (req, res) => {
    const rows = db.all('SELECT bz.* FROM blocks k JOIN businesses bz ON bz.id = k.blocked_id WHERE k.blocker_id = ? ORDER BY k.created_at DESC', [req.me.businessId]);
    res.json(rows.map((r) => ({ businessId: r.id, name: r.name, handle: r.handle, category: r.category })));
  });
  app.put('/api/v1/blocks/:businessId', auth, (req, res) => {
    const id = req.params.businessId, me = req.me.businessId;
    if (id === me) return fail(res, 422, 'You cannot block yourself', 'invalid');
    if (!db.get('SELECT 1 x FROM businesses WHERE id = ?', [id])) return fail(res, 404, 'That business is not there', 'not_found');
    db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)', [me, id, Date.now()]);
    db.run('DELETE FROM follows WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)', [me, id, id, me]);
    res.status(204).end();
  });
  app.delete('/api/v1/blocks/:businessId', auth, (req, res) => {
    db.run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [req.me.businessId, req.params.businessId]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- Media insights
  const hueOf = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 210;
    const n = parseInt(m[1], 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (d === 0) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return Math.round((h * 60 + 360) % 360);
  };
  app.get('/api/v1/insights/media', auth, (req, res) => {
    const days = [7, 30, 90].includes(parseInt(req.query.days, 10)) ? parseInt(req.query.days, 10) : 7;
    const me = req.me.businessId, now = Date.now();
    const from = now - days * DAY, prevFrom = from - days * DAY;
    const count = (kind, a, b) => db.get('SELECT COUNT(*) c FROM events WHERE business_id = ? AND kind = ? AND at > ? AND at <= ?', [me, kind, a, b]).c;
    const reachOf = (a, b) => db.get("SELECT COUNT(DISTINCT viewer_id) c FROM events WHERE business_id = ? AND kind = 'view' AND at > ? AND at <= ?", [me, a, b]).c;
    const reach = reachOf(from, now), prev = reachOf(prevFrom, from);
    const views = count('view', from, now);
    const fv = db.get("SELECT COUNT(*) c FROM events WHERE business_id = ? AND kind = 'view' AND follower = 1 AND at > ? AND at <= ?", [me, from, now]).c;
    const inPeriod = (table, col = 'created_at') => db.get(`SELECT COUNT(*) c FROM ${table} t JOIN posts p ON p.id = t.post_id WHERE p.business_id = ? AND t.${col} > ?`, [me, from]).c;
    const dayCount = Math.min(days, 30);
    const daily = [];
    for (let i = dayCount - 1; i >= 0; i--) daily.push(db.get("SELECT COUNT(DISTINCT viewer_id) c FROM events WHERE business_id = ? AND kind = 'view' AND at > ? AND at <= ?", [me, now - (i + 1) * DAY, now - i * DAY]).c);
    const top = db.all("SELECT p.*, COUNT(DISTINCT e.viewer_id) AS reach FROM posts p JOIN events e ON e.post_id = p.id AND e.kind = 'view' AND e.at > ? WHERE p.business_id = ? AND p.hidden = 0 GROUP BY p.id ORDER BY reach DESC LIMIT 3", [from, me]);
    const places = db.all("SELECT source AS platform, COUNT(*) AS views FROM events WHERE business_id = ? AND kind = 'view' AND at > ? AND source != '' GROUP BY source ORDER BY views DESC", [me, from]);
    res.json({
      days, reach, reachDelta: prev === 0 ? 0 : Math.round(((reach - prev) * 100) / prev), impressions: views,
      profileVisits: count('profile_visit', from, now), linkTaps: count('link_tap', from, now),
      likes: inPeriod('likes'), comments: inPeriod('comments'), saves: inPeriod('saves'), shares: count('share', from, now),
      followers: followers(me), followersGained: db.get('SELECT COUNT(*) c FROM follows WHERE followee_id = ? AND created_at > ?', [me, from]).c, followersLost: count('unfollow', from, now),
      daily, pctFollowers: views === 0 ? 0 : Math.round((fv * 100) / views),
      topPosts: top.map((p) => ({
        title: (p.caption.split('#')[0].trim() || 'Post').slice(0, 60), kind: p.is_video ? 'reel' : 'post', reach: p.reach,
        likes: db.get('SELECT COUNT(*) c FROM likes WHERE post_id = ?', [p.id]).c,
        comments: db.get('SELECT COUNT(*) c FROM comments WHERE post_id = ? AND hidden = 0', [p.id]).c, hue: hueOf(p.hue),
      })),
      topPlaces: places,
    });
  });

  // ---------------------------------------------------------------- the business dashboard and the customer's side
  require('./business')(app, { db, auth, fail, uid, mediaUrl, baseUrl, uploadOne, dropFile, sniff });

  require('./tools')(app, { db, auth, fail, uid, mediaUrl, baseUrl, uploadOne, dropFile, sniff });

  app.use('/api/v1', (_req, res) => fail(res, 404, 'Not found', 'not_found'));
  // eslint-disable-next-line no-unused-vars
  app.use((e, _q, res, _n) => fail(res, 500, 'Something went wrong. Try again.', 'server_error'));
  app.db = db;
  return app;
}

module.exports = { createApp };
