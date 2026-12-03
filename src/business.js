'use strict';
// The business dashboard of the mobile API: overview, customers, testimonials, leads and their conversations, notifications,
// Insights, publishing, connected accounts, automations, profile and billing, plus the customer's side of an invitation.
// Request and response shapes are the ones the app reads (see MOBILE_API.md and the app's lib/models.dart).
const crypto = require('crypto');
const fs = require('fs');

const AVATARS = ['fox', 'owl', 'bear', 'robot', 'star', 'leaf'];
const SCRIPT = ['They turned up when they said they would,', 'cleaned up after themselves,', 'and the roof has been perfect since.'];
const CUSTOMER_STATUS = ['suggested', 'approved', 'invited', 'recorded', 'skipped'];
const VIDEO_STATUS = ['pending', 'approved', 'published'];
const LEAD_STATUS = ['new', 'contacted', 'won', 'lost'];
const PLATFORM_IDS = ['google', 'web', 'fb', 'ig', 'yt', 'tt', 'li', 'pin'];
const PLANS = { std: ['Standard', 49], pro: ['Pro', 149], plus: ['Pro Plus', 299] };
const CHANNELS = ['sms_email', 'sms', 'email', 'whatsapp'];
const DAY = 24 * 3600 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "12 min ago", "Yesterday", "3 weeks ago": the words the screens show. */
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 2) return 'Yesterday';
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.floor(d / 7)} weeks ago`;
  return `${Math.floor(d / 30)} months ago`;
}
const dayText = (ms) => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const clock = (ms) => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const list = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const luhn = (d) => { let sum = 0, alt = false; for (let i = d.length - 1; i >= 0; i--) { let n = d.charCodeAt(i) - 48; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; } return sum % 10 === 0; };

module.exports = function registerBusiness(app, c) {
  const { db, auth, fail, uid, mediaUrl, baseUrl, uploadOne, dropFile, sniff } = c;
  const me = (req) => req.me.businessId;
  const bad = (res, msg) => fail(res, 422, msg, 'invalid');

  // ---------------------------------------------------------------- overview
  app.get('/api/v1/overview', auth, (req, res) => {
    const b = me(req);
    const n = (sql, p = []) => db.get(sql, [b, ...p]).c;
    const biz = db.get('SELECT * FROM businesses WHERE id = ?', [b]);
    const avg = db.get('SELECT AVG(rating) a FROM videos WHERE business_id = ? AND rating > 0', [b]).a || 0;
    const billing = db.get('SELECT card_label FROM billing WHERE business_id = ?', [b]);
    res.json({
      testimonials: n('SELECT COUNT(*) c FROM videos WHERE business_id = ?'),
      videos: n('SELECT COUNT(*) c FROM videos WHERE business_id = ? AND written = 0'),
      waiting: n("SELECT COUNT(*) c FROM videos WHERE business_id = ? AND status = 'pending'"),
      averageRating: Math.round(avg * 10) / 10,
      customers: n("SELECT COUNT(*) c FROM customers WHERE business_id = ? AND status IN ('approved','suggested')"),
      invitesSent: n("SELECT COUNT(*) c FROM customers WHERE business_id = ? AND status IN ('invited','recorded')"),
      reviewPages: 1,
      linkedAccounts: n('SELECT COUNT(*) c FROM connected_accounts WHERE business_id = ?'),
      embeds: biz.embeds,
      videoLink: `https://viewrec.com/r/${biz.handle.replace('@', '')}`,
      approved: n("SELECT COUNT(*) c FROM videos WHERE business_id = ? AND status IN ('approved','published')"),
      published: n("SELECT COUNT(*) c FROM videos WHERE business_id = ? AND status = 'published'"),
      hasLogo: !!biz.has_logo,
      verified: !!biz.verified,
      hasGroup: true,
      remindersSet: !!db.get('SELECT 1 x FROM automation_settings WHERE business_id = ?', [b]),
      hasCard: !!(billing && billing.card_label),
    });
  });

  // ---------------------------------------------------------------- customers
  const customerJson = (r) => ({ id: r.id, name: r.name, job: r.job, date: ago(r.created_at), reason: r.reason, status: r.status, phone: r.phone, sentOn: r.sent_at ? dayText(r.sent_at) : '', nudges: r.nudges });
  const getCustomer = (req) => db.get('SELECT * FROM customers WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);

  app.get('/api/v1/customers', auth, (req, res) => {
    res.json(db.all('SELECT * FROM customers WHERE business_id = ? ORDER BY created_at DESC', [me(req)]).map(customerJson));
  });
  app.post('/api/v1/customers', auth, (req, res) => {
    const { name, job = '', contact = '' } = req.body || {};
    const nm = String(name || '').trim();
    const ct = String(contact || '').trim();
    if (nm.length < 2 || nm.length > 120) return bad(res, 'Enter the customer\'s name');
    if (!ct) return bad(res, 'Add a phone number or an email address');
    const isEmail = ct.includes('@');
    if (isEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ct)) return bad(res, 'That email address does not look right');
    if (!isEmail && ct.replace(/\D/g, '').length < 7) return bad(res, 'That phone number does not look right');
    const dup = db.get('SELECT 1 x FROM customers WHERE business_id = ? AND ((? != \'\' AND email = ?) OR (? != \'\' AND phone = ?))', [me(req), isEmail ? ct : '', ct, isEmail ? '' : ct, ct]);
    if (dup) return fail(res, 409, 'This customer is already in your phonebook', 'conflict');
    const id = uid('c');
    db.run('INSERT INTO customers (id, business_id, name, job, phone, email, reason, status, created_at, token) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [id, me(req), nm, String(job).slice(0, 160), isEmail ? '' : ct, isEmail ? ct : '', 'Added by you', 'approved', Date.now(), crypto.randomBytes(16).toString('base64url')]);
    res.status(201).json(customerJson(db.get('SELECT * FROM customers WHERE id = ?', [id])));
  });
  app.patch('/api/v1/customers/:id', auth, (req, res) => {
    const cu = getCustomer(req);
    if (!cu) return fail(res, 404, 'That customer is not there any more', 'not_found');
    const { status, name, job, contact } = req.body || {};
    if (status !== undefined) {
      if (!CUSTOMER_STATUS.includes(status)) return bad(res, 'Choose a valid status');
      db.run('UPDATE customers SET status = ?, sent_at = CASE WHEN ? = \'invited\' AND sent_at IS NULL THEN ? ELSE sent_at END WHERE id = ?', [status, status, Date.now(), cu.id]);
    }
    if (name !== undefined) {
      if (String(name).trim().length < 2) return bad(res, 'Enter the customer\'s name');
      db.run('UPDATE customers SET name = ? WHERE id = ?', [String(name).trim().slice(0, 120), cu.id]);
    }
    if (job !== undefined) db.run('UPDATE customers SET job = ? WHERE id = ?', [String(job).slice(0, 160), cu.id]);
    if (contact !== undefined) {
      const ct = String(contact).trim();
      if (ct.includes('@')) db.run('UPDATE customers SET email = ? WHERE id = ?', [ct, cu.id]);
      else db.run('UPDATE customers SET phone = ? WHERE id = ?', [ct, cu.id]);
    }
    res.json(customerJson(db.get('SELECT * FROM customers WHERE id = ?', [cu.id])));
  });
  // Sends invitations. Nothing leaves this server: it records them. A 200 does not mean sent: check `sent` and `skipped`.
  app.post('/api/v1/invitations', auth, (req, res) => {
    const ids = req.body && req.body.customerIds;
    const channel = (req.body && req.body.channel) || 'sms_email';
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50) return bad(res, 'Choose 1 to 50 customers');
    if (!['sms_email', 'sms', 'email'].includes(channel)) return bad(res, 'That way of sending is not available yet');
    const skipped = [];
    let sent = 0;
    for (const id of ids) {
      const cu = db.get('SELECT * FROM customers WHERE id = ? AND business_id = ?', [String(id), me(req)]);
      if (!cu) return fail(res, 404, 'That customer is not there any more', 'not_found');
      const reach = channel === 'sms' ? cu.phone : channel === 'email' ? cu.email : (cu.phone || cu.email);
      if (cu.status === 'skipped') skipped.push({ customerId: cu.id, reason: 'opted_out' });
      else if (!reach) skipped.push({ customerId: cu.id, reason: 'no_contact_details' });
      else if (cu.status === 'invited' || cu.status === 'recorded') skipped.push({ customerId: cu.id, reason: 'recently_contacted' });
      else { db.run("UPDATE customers SET status = 'invited', sent_at = ? WHERE id = ?", [Date.now(), cu.id]); sent++; }
    }
    res.json({ sent, queued: 0, skipped });
  });
  app.post('/api/v1/customers/:id/remind', auth, (req, res) => {
    const cu = getCustomer(req);
    if (!cu) return fail(res, 404, 'That customer is not there any more', 'not_found');
    if (cu.status !== 'invited') return fail(res, 409, 'Send an invitation first', 'conflict');
    if (cu.nudges >= 5) return fail(res, 409, 'You have sent the most reminders allowed', 'conflict');
    db.run('UPDATE customers SET nudges = nudges + 1 WHERE id = ?', [cu.id]); // recorded only: nothing leaves this server
    res.json({ sent: 1, queued: 0, skipped: [], nudges: cu.nudges + 1 });
  });
  app.delete('/api/v1/customers/:id', auth, (req, res) => {
    const cu = getCustomer(req);
    if (!cu) return fail(res, 404, 'That customer is not there any more', 'not_found');
    db.run('DELETE FROM customers WHERE id = ?', [cu.id]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- testimonials
  const videoJson = (req, v) => ({
    id: v.id, name: v.customer_name, job: v.job, duration: v.duration, quote: v.quote, status: v.status, views: v.views, hue: v.hue, platforms: list(v.platforms),
    rating: v.rating, written: !!v.written, consent: list(v.consent), template: v.template, submitted: clock(v.created_at), captureVerified: !!v.capture_verified,
    captureSignals: list(v.capture_signals), captureNotes: list(v.capture_notes), transcript: v.transcript, aiSummary: v.ai_summary, url: mediaUrl(req, v.media_url),
  });
  const getVideo = (req) => db.get('SELECT * FROM videos WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);

  app.get('/api/v1/videos', auth, (req, res) => {
    res.json(db.all('SELECT * FROM videos WHERE business_id = ? ORDER BY created_at DESC', [me(req)]).map((v) => videoJson(req, v)));
  });
  app.patch('/api/v1/videos/:id', auth, (req, res) => {
    const v = getVideo(req);
    if (!v) return fail(res, 404, 'That testimonial is not there any more', 'not_found');
    const { status, platforms, transcript } = req.body || {};
    if (status !== undefined) {
      if (!VIDEO_STATUS.includes(status)) return bad(res, 'Choose a valid status');
      db.run('UPDATE videos SET status = ? WHERE id = ?', [status, v.id]);
    }
    if (platforms !== undefined) {
      if (!Array.isArray(platforms) || platforms.length > 12 || platforms.some((p) => typeof p !== 'string' || p.length > 24)) return bad(res, 'Choose where it should go');
      db.run('UPDATE videos SET platforms = ? WHERE id = ?', [JSON.stringify(platforms), v.id]);
    }
    if (transcript !== undefined) {
      if (typeof transcript !== 'string' || transcript.length > 6000) return bad(res, 'The transcript is too long');
      db.run('UPDATE videos SET transcript = ? WHERE id = ?', [transcript, v.id]);
    }
    res.json(videoJson(req, db.get('SELECT * FROM videos WHERE id = ?', [v.id])));
  });

  // ---------------------------------------------------------------- leads and their conversations
  const lastNote = (leadId) => {
    const rows = db.all('SELECT * FROM lead_messages WHERE lead_id = ? AND deleted = 0 ORDER BY created_at ASC, rowid ASC', [leadId]);
    if (rows.length < 2) return null;
    const m = rows[rows.length - 1];
    const mm = Math.floor(m.duration_ms / 60000), ss = String(Math.floor((m.duration_ms % 60000) / 1000)).padStart(2, '0');
    if (m.kind === 'voice') return `${m.sender === 'business' ? 'You: ' : ''}Voice note ${mm}:${ss}`;
    if (m.kind === 'image') return `${m.sender === 'business' ? 'You: ' : ''}Photo`;
    if (m.kind === 'file') return `${m.sender === 'business' ? 'You: ' : ''}${m.file_name || 'File'}`;
    if (m.kind === 'call') return 'Call';
    return m.sender === 'business' ? `You: ${m.text}` : m.text;
  };
  const leadJson = (l) => ({ id: l.id, name: l.name, service: l.service, message: l.message, when: ago(l.created_at), source: l.source, status: l.status, phone: l.phone, lastNote: lastNote(l.id) });
  const getLead = (req) => db.get('SELECT * FROM leads WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
  const msgJson = (req, m) => ({
    id: m.id, from: m.sender, text: m.text, when: ago(m.created_at), kind: m.kind, fileName: m.file_name, url: mediaUrl(req, m.url), size: m.size, durationMs: m.duration_ms,
    status: m.status, edited: !!m.edited, reactions: { ...(m.my_reaction ? { you: m.my_reaction } : {}), ...(m.their_reaction ? { them: m.their_reaction } : {}) },
  });
  const getMsg = (req) => {
    const l = getLead(req);
    if (!l) return {};
    return { lead: l, msg: db.get('SELECT * FROM lead_messages WHERE id = ? AND lead_id = ? AND deleted = 0', [req.params.mid, l.id]) };
  };
  /** A business reply moves a new lead to "contacted". Won and lost are never overwritten. */
  const touched = (lead) => { if (lead.status === 'new') db.run("UPDATE leads SET status = 'contacted' WHERE id = ?", [lead.id]); };
  const addMsg = (lead, fields) => {
    const id = uid('m');
    db.run('INSERT INTO lead_messages (id, lead_id, sender, kind, text, file_name, url, size, duration_ms, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [id, lead.id, 'business', fields.kind || 'text', fields.text || '', fields.fileName || '', fields.url || null, fields.size || 0, fields.durationMs || 0, 'sent', Date.now()]);
    touched(lead);
    return db.get('SELECT * FROM lead_messages WHERE id = ?', [id]);
  };

  app.get('/api/v1/leads', auth, (req, res) => {
    res.json(db.all('SELECT * FROM leads WHERE business_id = ? ORDER BY created_at DESC', [me(req)]).map(leadJson));
  });
  app.patch('/api/v1/leads/:id', auth, (req, res) => {
    const l = getLead(req);
    if (!l) return fail(res, 404, 'That request is not there any more', 'not_found');
    const { status } = req.body || {};
    if (!LEAD_STATUS.includes(status)) return bad(res, 'Choose a valid status');
    db.run('UPDATE leads SET status = ? WHERE id = ?', [status, l.id]);
    res.json(leadJson(db.get('SELECT * FROM leads WHERE id = ?', [l.id])));
  });
  app.get('/api/v1/leads/:id/messages', auth, (req, res) => {
    const l = getLead(req);
    if (!l) return fail(res, 404, 'That request is not there any more', 'not_found');
    res.json(db.all('SELECT * FROM lead_messages WHERE lead_id = ? AND deleted = 0 ORDER BY created_at ASC, rowid ASC', [l.id]).map((m) => msgJson(req, m)));
  });
  app.post('/api/v1/leads/:id/messages', auth, (req, res) => {
    const l = getLead(req);
    if (!l) return fail(res, 404, 'That request is not there any more', 'not_found');
    const text = String((req.body && req.body.text) || '').trim();
    if (!text) return bad(res, 'Write a message first');
    if (text.length > 2000) return bad(res, 'Messages can be up to 2000 characters');
    res.status(201).json(msgJson(req, addMsg(l, { text })));
  });
  app.patch('/api/v1/leads/:id/messages/:mid', auth, (req, res) => {
    const { msg } = getMsg(req);
    if (!msg) return fail(res, 404, 'That message is not there any more', 'not_found');
    if (msg.sender !== 'business' || msg.kind !== 'text') return fail(res, 403, 'You can only edit your own text messages', 'forbidden');
    const text = String((req.body && req.body.text) || '').trim();
    if (!text || text.length > 2000) return bad(res, 'Write a message first');
    db.run('UPDATE lead_messages SET text = ?, edited = 1 WHERE id = ?', [text, msg.id]);
    res.json(msgJson(req, db.get('SELECT * FROM lead_messages WHERE id = ?', [msg.id])));
  });
  app.delete('/api/v1/leads/:id/messages/:mid', auth, (req, res) => {
    const { msg } = getMsg(req);
    if (!msg) return fail(res, 404, 'That message is not there any more', 'not_found');
    if (msg.sender !== 'business') return fail(res, 403, 'You can only delete your own messages', 'forbidden');
    db.run('UPDATE lead_messages SET deleted = 1 WHERE id = ?', [msg.id]);
    res.status(204).end();
  });
  app.put('/api/v1/leads/:id/messages/:mid/reaction', auth, (req, res) => {
    const { msg } = getMsg(req);
    if (!msg) return fail(res, 404, 'That message is not there any more', 'not_found');
    const emoji = String((req.body && req.body.emoji) || '');
    if (!emoji || [...emoji].length > 4) return bad(res, 'Choose an emoji');
    db.run('UPDATE lead_messages SET my_reaction = ? WHERE id = ?', [emoji, msg.id]);
    res.json(msgJson(req, db.get('SELECT * FROM lead_messages WHERE id = ?', [msg.id])));
  });
  app.delete('/api/v1/leads/:id/messages/:mid/reaction', auth, (req, res) => {
    const { msg } = getMsg(req);
    if (!msg) return fail(res, 404, 'That message is not there any more', 'not_found');
    db.run('UPDATE lead_messages SET my_reaction = NULL WHERE id = ?', [msg.id]);
    res.status(204).end();
  });
  app.post('/api/v1/leads/:id/calls', auth, (req, res) => {
    const l = getLead(req);
    if (!l) return fail(res, 404, 'That request is not there any more', 'not_found');
    res.status(201).json(msgJson(req, addMsg(l, { kind: 'call', text: 'Call' })));
  });
  app.post('/api/v1/leads/:id/messages/attachment', auth, uploadOne('file'), (req, res) => {
    const f = req.file;
    const l = getLead(req);
    if (!l) { dropFile(f); return fail(res, 404, 'That request is not there any more', 'not_found'); }
    const kind = String(req.body.kind || '');
    if (!f || !['image', 'file', 'voice'].includes(kind)) { dropFile(f); return bad(res, 'Choose a photo, a file or a voice note'); }
    if (kind === 'image' && sniff(f.path) !== 'image') { dropFile(f); return bad(res, 'That is not a photo'); }
    if (kind !== 'voice' && f.size > 25 * 1024 * 1024) { dropFile(f); return fail(res, 413, 'Files can be up to 25 MB', 'too_large'); }
    if (kind === 'voice' && f.size > 10 * 1024 * 1024) { dropFile(f); return fail(res, 413, 'Voice notes can be up to 10 MB', 'too_large'); }
    const m = addMsg(l, { kind, fileName: String(f.originalname || '').slice(0, 120), url: `/uploads/${f.filename}`, size: f.size, durationMs: Math.max(0, parseInt(req.body.durationMs, 10) || 0) });
    res.status(201).json(msgJson(req, m));
  });

  // ---------------------------------------------------------------- notifications
  app.get('/api/v1/notifications', auth, (req, res) => {
    res.json(db.all('SELECT * FROM notifications WHERE business_id = ? ORDER BY created_at DESC LIMIT 50', [me(req)]).map((n) => ({ id: n.id, kind: n.kind, title: n.title, subtitle: n.subtitle, refId: n.ref_id, read: !!n.is_read })));
  });
  app.post('/api/v1/notifications/read', auth, (req, res) => {
    const b = req.body || {};
    if (b.all === true) db.run('UPDATE notifications SET is_read = 1 WHERE business_id = ?', [me(req)]);
    else if (Array.isArray(b.ids) && b.ids.length >= 1 && b.ids.length <= 200) for (const id of b.ids) db.run('UPDATE notifications SET is_read = 1 WHERE id = ? AND business_id = ?', [String(id), me(req)]);
    else return bad(res, 'Choose which notifications to mark');
    res.status(204).end();
  });
  app.post('/api/v1/notifications/read-all', auth, (req, res) => {
    db.run('UPDATE notifications SET is_read = 1 WHERE business_id = ?', [me(req)]);
    res.status(204).end();
  });
  app.post('/api/v1/notifications/:id/read', auth, (req, res) => {
    const r = db.run('UPDATE notifications SET is_read = 1 WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
    if (!r.changes) return fail(res, 404, 'That notification is not there', 'not_found');
    res.status(204).end();
  });

  // ---------------------------------------------------------------- Insights (how the testimonials are watched)
  app.get('/api/v1/insights', auth, (req, res) => {
    const b = me(req), now = Date.now(), WEEK = 7 * DAY;
    const cnt = (kind, a, z) => db.get('SELECT COUNT(*) c FROM events WHERE business_id = ? AND kind = ? AND at > ? AND at <= ?', [b, kind, a, z]).c;
    const weeklyViews = [];
    for (let i = 7; i >= 0; i--) weeklyViews.push(cnt('tview', now - (i + 1) * WEEK, now - i * WEEK));
    const all = (kind) => db.get('SELECT COUNT(*) c FROM events WHERE business_id = ? AND kind = ?', [b, kind]).c;
    const biz = db.get('SELECT avg_watch FROM businesses WHERE id = ?', [b]);
    const sent = db.get("SELECT COUNT(*) c FROM customers WHERE business_id = ? AND status IN ('invited','recorded')", [b]).c;
    const rec = db.get("SELECT COUNT(*) c FROM customers WHERE business_id = ? AND status = 'recorded'", [b]).c;
    res.json({
      weeklyViews, totalViews: all('tview'), plays: all('tplay'), linkClicks: all('tlink'), avgWatchPercent: biz.avg_watch,
      responseRate: sent === 0 ? 0 : Math.round((rec / sent) * 100) / 100,
      byPlatform: db.all("SELECT source AS platform, COUNT(*) AS views FROM events WHERE business_id = ? AND kind = 'tview' AND source != '' GROUP BY source ORDER BY views DESC", [b]),
    });
  });

  // ---------------------------------------------------------------- publishing (the list of posts)
  app.get('/api/v1/posts', auth, (req, res) => {
    const bl = db.get('SELECT posts_used FROM billing WHERE business_id = ?', [me(req)]);
    res.json({
      posts: db.all('SELECT * FROM pub_posts WHERE business_id = ? ORDER BY pos', [me(req)]).map((p) => ({ id: p.id, title: p.title, platform: p.platform, when: p.when_text, status: p.status, reactions: p.reactions })),
      usedThisMonth: bl ? bl.posts_used : 0, monthlyLimit: 22,
    });
  });

  // ---------------------------------------------------------------- connected accounts
  app.get('/api/v1/accounts', auth, (req, res) => {
    const out = {};
    for (const a of db.all('SELECT * FROM connected_accounts WHERE business_id = ?', [me(req)])) out[a.platform_id] = a.label;
    res.json(out);
  });
  app.put('/api/v1/accounts/:platform', auth, (req, res) => {
    const p = req.params.platform;
    if (!PLATFORM_IDS.includes(p)) return fail(res, 404, 'That account type is not available', 'not_found');
    const biz = db.get('SELECT name, handle FROM businesses WHERE id = ?', [me(req)]);
    db.run('INSERT OR REPLACE INTO connected_accounts (business_id, platform_id, label, connected_at) VALUES (?,?,?,?)', [me(req), p, p === 'ig' ? biz.handle : biz.name, Date.now()]);
    res.status(204).end();
  });
  app.delete('/api/v1/accounts/:platform', auth, (req, res) => {
    db.run('DELETE FROM connected_accounts WHERE business_id = ? AND platform_id = ?', [me(req), req.params.platform]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- automations and the business profile
  const DEFAULT_AUTO = {
    requestAfterJob: true, autoInvite: true, thankYou: true, reminders: true, autoPublish: false, politeHours: true, reminderCount: 2, gapDays: 3, channel: 'sms_email',
    // The five automations added with the activity log.
    sendAfterHours: 2, // wait this long after a job before inviting
    followUpUnrecorded: true, followUpHours: 24, // nudge someone who was invited but has not recorded
    lowRatingPrivate: true, lowRatingMax: 3, // keep 1 to 3 star feedback private
    leadAutoReply: true, leadReplyText: 'Thanks for getting in touch. We have your request and will come back to you within the hour.',
    weeklySummary: true,
  };
  const HOUR = 3600 * 1000;
  /** The business's automation settings, with defaults filled in. `_saved` says whether the business has ever saved them (nothing runs until it has). */
  function autoSettings(b) {
    const r = db.get('SELECT settings FROM automation_settings WHERE business_id = ?', [b]);
    const stored = r ? JSON.parse(r.settings) : {};
    return { ...DEFAULT_AUTO, ...stored, _saved: !!r, _since: stored._since || 0 };
  }
  function logAuto(b, kind, text, ref) {
    db.run('INSERT INTO automation_log (id, business_id, kind, text, ref, created_at) VALUES (?,?,?,?,?,?)', [uid('al'), b, kind, text, ref || null, Date.now()]);
  }
  const publicAuto = (s) => Object.fromEntries(Object.keys(DEFAULT_AUTO).map((k) => [k, s[k]]));
  app.get('/api/v1/automations', auth, (req, res) => res.json(publicAuto(autoSettings(me(req)))));
  app.put('/api/v1/automations', auth, (req, res) => {
    const s = req.body || {};
    const cur = autoSettings(me(req));
    for (const k of ['requestAfterJob', 'autoInvite', 'thankYou', 'reminders', 'autoPublish', 'politeHours']) if (typeof s[k] !== 'boolean') return bad(res, 'Check the switches and try again');
    if (!Number.isInteger(s.reminderCount) || s.reminderCount < 0 || s.reminderCount > 5) return bad(res, 'Reminders can be 0 to 5');
    if (!Number.isInteger(s.gapDays) || s.gapDays < 1 || s.gapDays > 30) return bad(res, 'The gap can be 1 to 30 days');
    if (!CHANNELS.includes(s.channel)) return bad(res, 'Choose how to reach your customers');
    // The newer settings are optional, so an older app keeps working: anything left out keeps its current value.
    const next = { ...publicAuto(cur), ...Object.fromEntries(Object.keys(DEFAULT_AUTO).filter((k) => s[k] !== undefined).map((k) => [k, s[k]])) };
    for (const k of ['followUpUnrecorded', 'lowRatingPrivate', 'leadAutoReply', 'weeklySummary']) if (typeof next[k] !== 'boolean') return bad(res, 'Check the switches and try again');
    if (!Number.isInteger(next.sendAfterHours) || next.sendAfterHours < 0 || next.sendAfterHours > 72) return bad(res, 'Wait between 0 and 72 hours before inviting');
    if (!Number.isInteger(next.followUpHours) || next.followUpHours < 1 || next.followUpHours > 168) return bad(res, 'Follow up after 1 to 168 hours');
    if (!Number.isInteger(next.lowRatingMax) || next.lowRatingMax < 1 || next.lowRatingMax > 3) return bad(res, 'Keep ratings of 1, 2 or 3 stars and below private');
    next.leadReplyText = String(next.leadReplyText || '').trim().slice(0, 300);
    if (next.leadAutoReply && next.leadReplyText.length < 5) return bad(res, 'Write the reply new requests should get');
    // Remember when the business first turned these on: only customers and requests from then on are handled.
    db.run('INSERT OR REPLACE INTO automation_settings (business_id, settings) VALUES (?,?)', [me(req), JSON.stringify({ ...next, _since: cur._since || Date.now() })]);
    res.json(next);
  });
  app.get('/api/v1/automations/log', auth, (req, res) => res.json(db.all('SELECT * FROM automation_log WHERE business_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 40', [me(req)])
    .map((l) => ({ id: l.id, kind: l.kind, text: l.text, when: ago(l.created_at), at: new Date(l.created_at).toISOString() }))));

  /**
   * Checks every business that has saved its automations and does what is due. Run once a minute by the server.
   * Nothing leaves this server: invitations, replies and follow-ups are recorded and counted, like the rest of this stand-in backend.
   */
  function runAutomations(now = Date.now()) {
    const hour = new Date(now).getHours();
    for (const row of db.all('SELECT business_id FROM automation_settings')) {
      const b = row.business_id;
      const s = autoSettings(b);
      if (!s._saved) continue;
      const polite = !s.politeHours || (hour >= 8 && hour < 20); // no customer is contacted at night
      const logged = (kind, ref) => !!db.get('SELECT 1 x FROM automation_log WHERE business_id = ? AND kind = ? AND ref = ?', [b, kind, ref]);

      // 1. Invite approved customers once the wait after the job is over.
      if (polite && s.requestAfterJob && s.autoInvite) {
        for (const c of db.all("SELECT * FROM customers WHERE business_id = ? AND status = 'approved' AND created_at >= ?", [b, s._since])) {
          if (now - c.created_at < s.sendAfterHours * HOUR) continue;
          db.run("UPDATE customers SET status = 'invited', sent_at = ? WHERE id = ?", [now, c.id]);
          logAuto(b, 'invite', `Invitation sent to ${c.name}${s.sendAfterHours ? ` after waiting ${s.sendAfterHours} ${s.sendAfterHours === 1 ? 'hour' : 'hours'}` : ''}.`, c.id);
        }
      }
      // 2. Follow up when someone was invited but has not recorded.
      if (polite && s.followUpUnrecorded && s.reminders) {
        for (const c of db.all("SELECT * FROM customers WHERE business_id = ? AND status = 'invited' AND sent_at IS NOT NULL AND sent_at >= ?", [b, s._since])) {
          if (now - c.sent_at < s.followUpHours * HOUR || c.nudges >= s.reminderCount || logged('follow_up', c.id)) continue;
          db.run('UPDATE customers SET nudges = nudges + 1 WHERE id = ?', [c.id]);
          logAuto(b, 'follow_up', `Follow-up sent to ${c.name}: "Need a hand? It takes two minutes."`, c.id);
        }
      }
      // 3. Answer a new request straight away.
      if (s.leadAutoReply) {
        for (const l of db.all("SELECT * FROM leads WHERE business_id = ? AND status = 'new' AND created_at >= ?", [b, s._since])) {
          if (logged('lead_reply', l.id)) continue;
          addMsg(l, { text: s.leadReplyText });
          logAuto(b, 'lead_reply', `Replied to ${l.name}'s request straight away.`, l.id);
        }
      }
      // 4. One short summary a week.
      if (s.weeklySummary && now - s._since >= 7 * 24 * HOUR) {
        const last = db.get("SELECT created_at FROM automation_log WHERE business_id = ? AND kind = 'weekly_summary' ORDER BY created_at DESC LIMIT 1", [b]);
        if (!last || now - last.created_at >= 7 * 24 * HOUR) {
          const since = now - 7 * 24 * HOUR;
          const count = (kind) => db.get('SELECT COUNT(*) c FROM automation_log WHERE business_id = ? AND kind = ? AND created_at >= ?', [b, kind, since]).c;
          const got = db.get('SELECT COUNT(*) c FROM videos WHERE business_id = ? AND created_at >= ?', [b, since]).c;
          const text = `This week: ${count('invite')} invited, ${count('follow_up')} followed up, ${got} testimonials received.`;
          db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, created_at) VALUES (?,?,?,?,?,?,?)', [uid('n'), b, 'video', 'Your weekly summary', text, null, now]);
          logAuto(b, 'weekly_summary', text, null);
        }
      }
    }
  }
  app.runAutomations = runAutomations;

  const profileJson = (b, req) => ({ owner: b.owner, name: b.name, category: b.category, phone: b.phone, email: b.email, website: b.website, area: b.area, about: b.about, hasLogo: !!b.has_logo, logoUrl: req && b.has_logo ? mediaUrl(req, b.avatar_url) : null });
  app.get('/api/v1/profile', auth, (req, res) => res.json(profileJson(db.get('SELECT * FROM businesses WHERE id = ?', [me(req)]), req)));
  // The logo: a photo, up to 5 MB. Saving it ticks "Add your logo" on the Get started checklist.
  app.post('/api/v1/profile/logo', auth, uploadOne('file'), (req, res) => {
    const f = req.file;
    if (!f) return bad(res, 'Choose a picture for your logo');
    if (sniff(f.path) !== 'image') { dropFile(f); return bad(res, 'That is not a picture'); }
    if (f.size > 5 * 1024 * 1024) { dropFile(f); return fail(res, 413, 'Logos can be up to 5 MB', 'too_large'); }
    db.run('UPDATE businesses SET has_logo = 1, avatar_url = ? WHERE id = ?', [`/uploads/${f.filename}`, me(req)]);
    res.status(201).json(profileJson(db.get('SELECT * FROM businesses WHERE id = ?', [me(req)]), req));
  });
  app.put('/api/v1/profile', auth, (req, res) => {
    const p = req.body || {};
    const name = String(p.name || '').trim();
    if (name.length < 2 || name.length > 120) return bad(res, 'Enter your business name');
    if (p.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(p.email))) return bad(res, 'That email address does not look right');
    if (p.website && !/^https?:\/\/\S+\.\S+/.test(String(p.website))) return bad(res, 'Enter the full web address, starting with https://');
    const s = (v, n) => String(v || '').slice(0, n);
    db.run('UPDATE businesses SET name = ?, category = ?, phone = ?, email = ?, website = ?, area = ?, about = ? WHERE id = ?',
      [name, s(p.category, 60), s(p.phone, 40), s(p.email, 190), s(p.website, 300), s(p.area, 160), s(p.about, 1200), me(req)]);
    res.json(profileJson(db.get('SELECT * FROM businesses WHERE id = ?', [me(req)]), req));
  });

  // ---------------------------------------------------------------- billing (nothing is charged here: it records the choices)
  const billingJson = (b) => {
    const bl = db.get('SELECT * FROM billing WHERE business_id = ?', [b]);
    if (!bl) return { plan: '', status: 'trial', trialDay: 0, trialLength: 15, afterTrialNote: '', billingEmail: '', hasCard: false, cardLabel: '', stopped: false, endsOn: '', usage: [], invoices: [] };
    const [name, price] = PLANS[bl.plan_id];
    const day = Math.min(bl.trial_length, Math.floor((Date.now() - bl.trial_start) / DAY) + 1);
    const used = (sql) => db.get(sql, [b]).c;
    return {
      plan: name, status: bl.status, trialDay: day, trialLength: bl.trial_length, trialEndsAt: new Date(bl.trial_start + bl.trial_length * DAY).toISOString(),
      afterTrialNote: bl.stopped ? 'Your subscription is stopped. Nothing more will be charged.' : `then $${price} a month on ${name}, on the same card.`,
      billingEmail: bl.billing_email, hasCard: !!bl.card_label, cardLabel: bl.card_label, stopped: !!bl.stopped, endsOn: bl.ends_on,
      usage: [
        { label: 'Invitations sent', used: used("SELECT COUNT(*) c FROM customers WHERE business_id = ? AND status IN ('invited','recorded')"), limit: 'unlimited' },
        { label: 'Reminders', used: used('SELECT COALESCE(SUM(nudges),0) c FROM customers WHERE business_id = ?'), limit: '5 per invitation' },
        { label: 'Social posts', used: bl.posts_used, limit: 22 },
        { label: 'Loyalty rewards', used: bl.rewards_used, limit: 15 },
      ],
      invoices: db.all('SELECT * FROM payments WHERE business_id = ? ORDER BY created_at DESC', [b]).map((p) => ({ title: p.title, amount: p.amount, date: p.date_text, status: p.status })),
    };
  };
  app.get('/api/v1/billing', auth, (req, res) => res.json(billingJson(me(req))));
  app.put('/api/v1/billing/plan', auth, (req, res) => {
    const id = req.body && req.body.planId;
    if (id === 'managed') return fail(res, 422, 'Managed Services is arranged with our team', 'invalid');
    if (!PLANS[id]) return bad(res, 'Choose Standard, Pro or Pro Plus');
    db.run('UPDATE billing SET plan_id = ? WHERE business_id = ?', [id, me(req)]);
    res.json(billingJson(me(req)));
  });
  app.post('/api/v1/billing/stop', auth, (req, res) => {
    const bl = db.get('SELECT * FROM billing WHERE business_id = ?', [me(req)]);
    const end = bl ? bl.trial_start + bl.trial_length * DAY : Date.now() + 30 * DAY;
    db.run('UPDATE billing SET stopped = 1, ends_on = ? WHERE business_id = ?', [`${dayText(end)} ${new Date(end).getFullYear()}`, me(req)]);
    res.json(billingJson(me(req)));
  });
  app.post('/api/v1/billing/resume', auth, (req, res) => {
    db.run("UPDATE billing SET stopped = 0, ends_on = '' WHERE business_id = ?", [me(req)]);
    res.json(billingJson(me(req)));
  });
  // A card is checked and then only its brand and last four digits are kept. The number and the code are never stored or logged.
  app.post('/api/v1/billing/card', auth, (req, res) => {
    const { number = '', name = '', expiry = '', cvc = '' } = req.body || {};
    const digits = String(number).replace(/\D/g, '');
    if (String(name).trim().length < 2) return bad(res, 'Enter the name on the card');
    if (digits.length < 13 || digits.length > 19 || !luhn(digits)) return bad(res, 'That card number does not look right');
    const m = /^(\d{2})\s*\/\s*(\d{2})$/.exec(String(expiry).trim());
    if (!m || +m[1] < 1 || +m[1] > 12) return bad(res, 'Enter the expiry as MM/YY');
    const now = new Date();
    if (2000 + +m[2] < now.getFullYear() || (2000 + +m[2] === now.getFullYear() && +m[1] < now.getMonth() + 1)) return bad(res, 'This card has expired');
    if (!/^\d{3,4}$/.test(String(cvc).trim())) return bad(res, 'The security code is 3 or 4 digits');
    const brand = digits.startsWith('4') ? 'Visa' : digits.startsWith('5') ? 'Mastercard' : digits.startsWith('3') ? 'Amex' : 'Card';
    db.run('UPDATE billing SET card_label = ? WHERE business_id = ?', [`${brand} ending ${digits.slice(-4)}`, me(req)]);
    res.json(billingJson(me(req)));
  });
  app.get('/api/v1/billing/checkout-link', auth, (req, res) => res.json({ url: `${baseUrl(req)}/api/v1/checkout/stand-in` }));
  app.get('/api/v1/checkout/:ticket', (_req, res) => res.type('html').send('<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Payment page</title><body style="font-family:sans-serif;padding:24px"><h1>Payment page</h1><p>This is the stand-in server. The real payment page comes from the payment provider. Nothing was charged.</p></body>'));
  app.post('/api/v1/billing/card-setup', auth, (_req, res) => res.json({ url: null })); // a hosted payment page will come from the payment provider
  app.delete('/api/v1/billing/card', auth, (req, res) => {
    db.run("UPDATE billing SET card_label = '' WHERE business_id = ?", [me(req)]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- the customer's side: invitation, recording, written review
  const inviteOf = (token) => db.get('SELECT c.*, b.name AS business FROM customers c JOIN businesses b ON b.id = c.business_id WHERE c.token = ?', [token]);
  const usable = (i) => i && i.status !== 'skipped';
  const avatarOk = (a) => {
    if (a === '' || AVATARS.includes(a)) return true;
    const m = /^me:(\d),(\d),(\d),(\d),(\d),(\d)$/.exec(a);
    if (!m) return false;
    const n = m.slice(1).map(Number);
    return n[0] <= 5 && n[1] <= 5 && n[2] <= 6 && n[3] <= 3 && n[4] <= 3 && n[5] <= 5;
  };
  const received = (i, vid, written, rating = 5) => {
    db.run("UPDATE customers SET status = 'recorded' WHERE id = ?", [i.id]);
    const auto = autoSettings(i.business_id);
    // A low rating can be kept private: it is never offered for the website, social media or marketing, and the owner is told straight away.
    const priv = auto._saved && auto.lowRatingPrivate && rating <= auto.lowRatingMax;
    if (priv) {
      db.run('UPDATE videos SET consent = ? WHERE id = ?', ['[]', vid]);
      logAuto(i.business_id, 'low_rating', `${i.name} left ${rating} ${rating === 1 ? 'star' : 'stars'}. Kept private and not offered for your public pages.`, vid);
    }
    db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, created_at) VALUES (?,?,?,?,?,?,?)',
      [uid('n'), i.business_id, 'video', priv ? `Private feedback from ${i.name} (${rating} ${rating === 1 ? 'star' : 'stars'})` : `${i.name} ${written ? 'wrote a review' : 'recorded a video'}`,
        priv ? 'Kept private, not shown on your public pages · just now' : 'Ready for your approval · just now', vid, Date.now()]);
  };
  app.post('/api/v1/public/invites/:token/session', (req, res) => {
    const i = inviteOf(req.params.token);
    if (!usable(i)) return fail(res, 404, 'This link is not valid any more', 'not_found');
    res.status(201).json({ captureSessionId: uid('cs'), openedAt: new Date().toISOString(), script: [] });
  });
  app.get('/api/v1/public/invites/:token', (req, res) => {
    const i = inviteOf(req.params.token);
    if (!usable(i)) return fail(res, 404, 'This link is not valid any more', 'not_found');
    res.json({ business: i.business, customer: i.name, script: SCRIPT });
  });
  app.post('/api/v1/public/invites/:token/video', uploadOne('video'), (req, res) => {
    const f = req.file;
    const i = inviteOf(req.params.token);
    if (!usable(i)) { dropFile(f); return fail(res, 404, 'This link is not valid any more', 'not_found'); }
    if (!f) return bad(res, 'A video is needed');
    let consent = {};
    try { consent = JSON.parse(req.body.consent || '{}') || {}; } catch { consent = {}; }
    if (!consent.agreed) { dropFile(f); return bad(res, 'Please agree before sending'); }
    const avatar = String(req.body.avatar || '');
    if (!avatarOk(avatar)) { dropFile(f); return bad(res, 'That avatar is not valid'); }
    if (sniff(f.path) !== 'video') { dropFile(f); return bad(res, 'Please send a video'); }
    const rating = Math.min(5, Math.max(1, parseInt(req.body.rating, 10) || 5));
    const id = uid('v');
    db.run('INSERT INTO videos (id, business_id, customer_id, customer_name, job, duration, quote, transcript, status, rating, written, consent, media_url, avatar, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, i.business_id, i.id, i.name, i.job, String(req.body.duration || '').slice(0, 10), '', '', 'pending', rating, 0, JSON.stringify(['Website', 'Social media', 'Marketing']), `/uploads/${f.filename}`, avatar, Date.now()]);
    received(i, id, false, rating);
    res.status(201).json({ id });
  });
  app.post('/api/v1/public/invites/:token/written', (req, res) => {
    const i = inviteOf(req.params.token);
    if (!usable(i)) return fail(res, 404, 'This link is not valid any more', 'not_found');
    const { rating, text, consent } = req.body || {};
    if (!consent || consent.agreed !== true) return bad(res, 'Please agree before sending');
    const t = String(text || '').trim();
    if (t.length < 10) return bad(res, 'Write at least a sentence or two');
    if (t.length > 4000) return bad(res, 'That is a little long. Keep it under 4000 characters');
    const id = uid('v');
    const stars = Math.min(5, Math.max(1, parseInt(rating, 10) || 5));
    db.run('INSERT INTO videos (id, business_id, customer_id, customer_name, job, duration, quote, transcript, status, rating, written, consent, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, i.business_id, i.id, i.name, i.job, '', t, t, 'pending', stars, 1, JSON.stringify(['Website', 'Social media', 'Marketing']), Date.now()]);
    received(i, id, true, stars);
    res.status(201).json({ id });
  });
  void fs;
};
