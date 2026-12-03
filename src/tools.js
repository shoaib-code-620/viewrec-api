'use strict';
// The website tools in the mobile API (items 55 to 94 of MOBILE_API.md): gallery, contact bundles, calendar, review templates,
// verification, review requests, referrals, video settings, embeds, support chat, security, workspaces and marketing email.
// Nothing is sent from this server: sends are recorded and counted, as in the rest of this stand-in backend.
const crypto = require('crypto');

const DAY = 24 * 3600 * 1000;
const RANK = { std: 0, pro: 1, plus: 2 };
const list = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const iso = (ms) => new Date(ms).toISOString();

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

module.exports = function registerTools(app, c) {
  const { db, auth, fail, uid, mediaUrl, uploadOne, dropFile, sniff } = c;
  const me = (req) => req.me.businessId;
  const bad = (res, msg, fields) => res.status(422).json({ error: msg, code: 'invalid', ...(fields ? { fields } : {}) });
  const rank = (b) => { const r = db.get('SELECT plan_id FROM billing WHERE business_id = ?', [b]); return r ? RANK[r.plan_id] : 1; };
  /** Sends `403 plan_required` when the business's plan is below `needs` ("pro" or "plus"). */
  const needPlan = (req, res, needs) => {
    if (rank(me(req)) >= RANK[needs === 'plus' ? 'plus' : 'pro']) return false;
    res.status(403).json({ error: `This is part of ${needs === 'plus' ? 'Pro Plus' : 'Pro'}. Change your plan to use it.`, code: 'plan_required', needs });
    return true;
  };
  const isId = (v) => typeof v === 'string' && v.length > 0 && v.length < 80;

  // ---------------------------------------------------------------- gallery (55 to 60)
  const GB = 1024 * 1024 * 1024;
  const folderJson = (f) => ({ id: f.id, name: f.name });
  const itemJson = (req, g) => ({ id: g.id, name: g.name, kind: g.kind, bytes: g.bytes, folderId: g.folder_id, url: mediaUrl(req, g.url) || '', when: ago(g.created_at), at: iso(g.created_at) });
  app.get('/api/v1/gallery/folders', auth, (req, res) => res.json(db.all('SELECT * FROM gallery_folders WHERE business_id = ? ORDER BY name', [me(req)]).map(folderJson)));
  app.post('/api/v1/gallery/folders', auth, (req, res) => {
    const name = String((req.body && req.body.name) || '').trim();
    if (name.length < 1 || name.length > 60) return bad(res, 'Give the folder a name');
    if (db.get('SELECT 1 x FROM gallery_folders WHERE business_id = ? AND lower(name) = lower(?)', [me(req), name])) return fail(res, 409, 'You already have a folder with that name', 'conflict');
    const id = uid('f');
    db.run('INSERT INTO gallery_folders (id, business_id, name) VALUES (?,?,?)', [id, me(req), name]);
    res.status(201).json({ id, name });
  });
  app.get('/api/v1/gallery/items', auth, (req, res) => res.json(db.all('SELECT * FROM gallery_items WHERE business_id = ? ORDER BY created_at DESC', [me(req)]).map((g) => itemJson(req, g))));
  app.post('/api/v1/gallery/upload', auth, uploadOne('file'), (req, res) => {
    const f = req.file;
    const kind = String(req.body.kind || '');
    if (!f || !['image', 'video', 'document'].includes(kind)) { dropFile(f); return bad(res, 'Choose a photo, a video or a document'); }
    const real = sniff(f.path);
    if ((kind === 'image' || kind === 'video') && real !== kind) { dropFile(f); return bad(res, kind === 'image' ? 'That is not a photo' : 'That is not a video'); }
    if (kind === 'document' && real) { dropFile(f); return bad(res, 'Send photos and videos as photos and videos'); }
    const folder = req.body.folderId ? String(req.body.folderId) : null;
    if (folder && !db.get('SELECT 1 x FROM gallery_folders WHERE id = ? AND business_id = ?', [folder, me(req)])) { dropFile(f); return fail(res, 404, 'That folder is not there any more', 'not_found'); }
    const used = db.get('SELECT COALESCE(SUM(bytes),0) c FROM gallery_items WHERE business_id = ?', [me(req)]).c;
    if (used + f.size > 2 * GB) { dropFile(f); return fail(res, 413, 'Your gallery is full (2 GB)', 'too_large'); }
    const id = uid('g');
    db.run('INSERT INTO gallery_items (id, business_id, name, kind, bytes, folder_id, url, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, me(req), String(f.originalname || 'file').slice(0, 120), kind, f.size, folder, `/uploads/${f.filename}`, Date.now()]);
    res.status(201).json(itemJson(req, db.get('SELECT * FROM gallery_items WHERE id = ?', [id])));
  });
  app.patch('/api/v1/gallery/items/:id', auth, (req, res) => {
    const g = db.get('SELECT * FROM gallery_items WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
    if (!g) return fail(res, 404, 'That file is not there any more', 'not_found');
    const body = req.body || {};
    if (!('folderId' in body)) return bad(res, 'Choose a folder');
    const folder = body.folderId === null ? null : String(body.folderId);
    if (folder && !db.get('SELECT 1 x FROM gallery_folders WHERE id = ? AND business_id = ?', [folder, me(req)])) return fail(res, 404, 'That folder is not there any more', 'not_found');
    db.run('UPDATE gallery_items SET folder_id = ? WHERE id = ?', [folder, g.id]);
    res.json(itemJson(req, db.get('SELECT * FROM gallery_items WHERE id = ?', [g.id])));
  });
  app.delete('/api/v1/gallery/items/:id', auth, (req, res) => {
    const r = db.run('DELETE FROM gallery_items WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
    if (!r.changes) return fail(res, 404, 'That file is not there any more', 'not_found');
    res.status(204).end();
  });

  // ---------------------------------------------------------------- contact bundles (61 to 65)
  const bundleJson = (b) => ({
    id: b.id, name: b.name, memberIds: db.all('SELECT customer_id FROM bundle_members WHERE bundle_id = ? ORDER BY customer_id', [b.id]).map((m) => m.customer_id),
    lastSent: b.last_sent ? ago(b.last_sent) : '',
  });
  const getBundle = (req) => db.get('SELECT * FROM bundles WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
  /** Checks the name and members of a bundle; returns the clean values or sends the error. */
  const bundleInput = (req, res) => {
    const name = String((req.body && req.body.name) || '').trim();
    const ids = Array.isArray(req.body && req.body.memberIds) ? [...new Set(req.body.memberIds.map(String))] : null;
    if (name.length < 2 || name.length > 80) { bad(res, 'Give the group a name'); return null; }
    if (!ids || ids.length < 10 || ids.length > 20) { bad(res, 'A group needs 10 to 20 customers'); return null; }
    const mine = db.all(`SELECT id FROM customers WHERE business_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [me(req), ...ids]).length;
    if (mine !== ids.length) { bad(res, 'Some of those customers are not in your phonebook'); return null; }
    return { name, ids };
  };
  const saveMembers = (id, ids) => {
    db.run('DELETE FROM bundle_members WHERE bundle_id = ?', [id]);
    for (const m of ids) db.run('INSERT INTO bundle_members (bundle_id, customer_id) VALUES (?,?)', [id, m]);
  };
  app.get('/api/v1/bundles', auth, (req, res) => res.json(db.all('SELECT * FROM bundles WHERE business_id = ? ORDER BY created_at DESC', [me(req)]).map(bundleJson)));
  app.post('/api/v1/bundles', auth, (req, res) => {
    if (needPlan(req, res, 'pro')) return;
    const v = bundleInput(req, res);
    if (!v) return;
    const id = uid('b');
    db.run('INSERT INTO bundles (id, business_id, name, created_at) VALUES (?,?,?,?)', [id, me(req), v.name, Date.now()]);
    saveMembers(id, v.ids);
    res.status(201).json(bundleJson(db.get('SELECT * FROM bundles WHERE id = ?', [id])));
  });
  app.put('/api/v1/bundles/:id', auth, (req, res) => {
    if (needPlan(req, res, 'pro')) return;
    const b = getBundle(req);
    if (!b) return fail(res, 404, 'That group is not there any more', 'not_found');
    const v = bundleInput(req, res);
    if (!v) return;
    db.run('UPDATE bundles SET name = ? WHERE id = ?', [v.name, b.id]);
    saveMembers(b.id, v.ids);
    res.json(bundleJson(db.get('SELECT * FROM bundles WHERE id = ?', [b.id])));
  });
  app.delete('/api/v1/bundles/:id', auth, (req, res) => {
    const b = getBundle(req);
    if (!b) return fail(res, 404, 'That group is not there any more', 'not_found');
    db.run('DELETE FROM bundle_members WHERE bundle_id = ?', [b.id]);
    db.run('DELETE FROM bundles WHERE id = ?', [b.id]);
    res.status(204).end();
  });
  app.post('/api/v1/bundles/:id/send', auth, (req, res) => {
    if (needPlan(req, res, 'pro')) return;
    const b = getBundle(req);
    if (!b) return fail(res, 404, 'That group is not there any more', 'not_found');
    const subject = String((req.body && req.body.subject) || '').trim();
    const body = String((req.body && req.body.body) || '').trim();
    if (!subject || subject.length > 150) return bad(res, 'Write a subject');
    if (body.length < 5 || body.length > 5000) return bad(res, 'Write the message');
    const members = db.all('SELECT c.* FROM customers c JOIN bundle_members m ON m.customer_id = c.id WHERE m.bundle_id = ?', [b.id]);
    const reachable = members.filter((m) => m.status !== 'skipped' && m.email);
    const now = Date.now();
    db.run('INSERT INTO bundle_sends (id, bundle_id, business_id, subject, sent, at) VALUES (?,?,?,?,?,?)', [uid('bs'), b.id, me(req), subject, reachable.length, now]);
    db.run('UPDATE bundles SET last_sent = ? WHERE id = ?', [now, b.id]);
    res.json({ sent: reachable.length, skipped: members.length - reachable.length }); // recorded only: nothing leaves this server
  });

  // ---------------------------------------------------------------- calendar (66)
  app.get('/api/v1/calendar', auth, (req, res) => {
    const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ''));
    if (!m || +m[2] < 1 || +m[2] > 12) return bad(res, 'Choose a month like 2026-11');
    const from = Date.UTC(+m[1], +m[2] - 1, 1), to = Date.UTC(+m[1], +m[2], 1);
    const b = me(req);
    const items = [];
    const add = (id, at, title, kind, who) => { if (at >= from && at < to) items.push({ id, date: iso(Date.UTC(new Date(at).getUTCFullYear(), new Date(at).getUTCMonth(), new Date(at).getUTCDate())), at: iso(at), title, kind, who }); };
    const gap = (() => { const r = db.get('SELECT settings FROM automation_settings WHERE business_id = ?', [b]); try { return (r && JSON.parse(r.settings).gapDays) || 3; } catch { return 3; } })();
    const total = (() => { const r = db.get('SELECT settings FROM automation_settings WHERE business_id = ?', [b]); try { return r ? JSON.parse(r.settings).reminderCount : 2; } catch { return 2; } })();
    for (const cu of db.all("SELECT * FROM customers WHERE business_id = ? AND sent_at IS NOT NULL", [b])) {
      add(`inv_${cu.id}`, cu.sent_at, 'Invitation sent', 'invite', cu.name);
      for (let n = 1; n <= cu.nudges; n++) add(`rem_${cu.id}_${n}`, cu.sent_at + n * gap * DAY, `Reminder ${n} sent`, 'reminder', cu.name);
      if (cu.status === 'invited') for (let n = cu.nudges + 1; n <= total; n++) add(`due_${cu.id}_${n}`, cu.sent_at + n * gap * DAY, `Reminder ${n} due`, 'automation', cu.name);
    }
    for (const s of db.all("SELECT s.*, COALESCE(bu.name, 'A group you deleted') AS bname FROM bundle_sends s LEFT JOIN bundles bu ON bu.id = s.bundle_id WHERE s.business_id = ?", [b])) add(s.id, s.at, s.subject, 'bundle', s.bname);
    for (const s of db.all('SELECT * FROM marketing_sends WHERE business_id = ?', [b])) add(s.id, s.at, s.subject, 'bundle', 'Marketing email');
    items.sort((x, y) => x.at.localeCompare(y.at));
    res.json(items);
  });

  // ---------------------------------------------------------------- review templates (67 to 71)
  const templateJson = (t) => ({ id: t.id, name: t.name, questions: list(t.questions), isDefault: !!t.is_default });
  const getTemplate = (req) => db.get('SELECT * FROM templates WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
  const templateInput = (req, res) => {
    const name = String((req.body && req.body.name) || '').trim();
    const q = Array.isArray(req.body && req.body.questions) ? req.body.questions.map((x) => String(x).trim()).filter(Boolean) : null;
    if (name.length < 2 || name.length > 60) { bad(res, 'Give the template a name'); return null; }
    if (!q || q.length < 1 || q.length > 6) { bad(res, 'A template needs 1 to 6 questions'); return null; }
    if (q.some((x) => x.length > 200)) { bad(res, 'Keep each question under 200 characters'); return null; }
    return { name, q };
  };
  app.get('/api/v1/templates', auth, (req, res) => res.json(db.all('SELECT * FROM templates WHERE business_id = ? ORDER BY pos, rowid', [me(req)]).map(templateJson)));
  app.post('/api/v1/templates', auth, (req, res) => {
    const v = templateInput(req, res);
    if (!v) return;
    const id = uid('t');
    const first = !db.get('SELECT 1 x FROM templates WHERE business_id = ?', [me(req)]);
    const pos = db.get('SELECT COALESCE(MAX(pos),-1)+1 p FROM templates WHERE business_id = ?', [me(req)]).p;
    db.run('INSERT INTO templates (id, business_id, name, questions, is_default, pos) VALUES (?,?,?,?,?,?)', [id, me(req), v.name, JSON.stringify(v.q), first ? 1 : 0, pos]);
    res.status(201).json(templateJson(db.get('SELECT * FROM templates WHERE id = ?', [id])));
  });
  app.put('/api/v1/templates/:id', auth, (req, res) => {
    const t = getTemplate(req);
    if (!t) return fail(res, 404, 'That template is not there any more', 'not_found');
    const v = templateInput(req, res);
    if (!v) return;
    db.run('UPDATE templates SET name = ?, questions = ? WHERE id = ?', [v.name, JSON.stringify(v.q), t.id]);
    res.json(templateJson(db.get('SELECT * FROM templates WHERE id = ?', [t.id])));
  });
  app.delete('/api/v1/templates/:id', auth, (req, res) => {
    const t = getTemplate(req);
    if (!t) return fail(res, 404, 'That template is not there any more', 'not_found');
    if (db.get('SELECT COUNT(*) c FROM templates WHERE business_id = ?', [me(req)]).c <= 1) return bad(res, 'Keep at least one template');
    db.run('DELETE FROM templates WHERE id = ?', [t.id]);
    if (t.is_default) db.run('UPDATE templates SET is_default = 1 WHERE id = (SELECT id FROM templates WHERE business_id = ? ORDER BY pos, rowid LIMIT 1)', [me(req)]);
    res.status(204).end();
  });
  app.put('/api/v1/templates/:id/default', auth, (req, res) => {
    const t = getTemplate(req);
    if (!t) return fail(res, 404, 'That template is not there any more', 'not_found');
    db.run('UPDATE templates SET is_default = 0 WHERE business_id = ?', [me(req)]);
    db.run('UPDATE templates SET is_default = 1 WHERE id = ?', [t.id]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- verification (72, 73)
  const verificationJson = (b) => {
    const row = db.get('SELECT status FROM verification WHERE business_id = ?', [b]);
    const biz = db.get('SELECT verified FROM businesses WHERE id = ?', [b]);
    const status = row ? row.status : (biz && biz.verified ? 'verified' : 'none');
    const note = { none: 'Add a document and a ViewRec reviewer will check it.', in_review: 'A ViewRec reviewer will check your documents.', verified: 'Your business is verified.', rejected: 'We could not verify your documents. Add a clearer one and try again.' }[status];
    return { status, note, docs: db.all('SELECT * FROM verification_docs WHERE business_id = ? ORDER BY created_at DESC', [b]).map((d) => ({ id: d.id, name: d.name, status: d.status, when: ago(d.created_at) })) };
  };
  app.get('/api/v1/verification', auth, (req, res) => res.json(verificationJson(me(req))));
  app.post('/api/v1/verification/documents', auth, uploadOne('file'), (req, res) => {
    const f = req.file;
    if (!f) return bad(res, 'Choose a document to send');
    const real = sniff(f.path);
    const head = require('fs').readFileSync(f.path).subarray(0, 5).toString();
    if (!(real === 'image' || head === '%PDF-')) { dropFile(f); return bad(res, 'Send a PDF or a photo of the document'); }
    db.run('INSERT INTO verification_docs (id, business_id, name, status, created_at) VALUES (?,?,?,?,?)', [uid('d'), me(req), String(f.originalname || 'document').slice(0, 120), 'pending', Date.now()]);
    const cur = verificationJson(me(req)).status;
    if (cur !== 'verified') db.run('INSERT OR REPLACE INTO verification (business_id, status) VALUES (?,?)', [me(req), 'in_review']);
    res.status(201).json(verificationJson(me(req)));
  });

  // ---------------------------------------------------------------- review requests (74 to 76)
  const requestJson = (r) => ({ id: r.id, name: r.name, email: r.email, message: r.message, when: ago(r.created_at), at: iso(r.created_at), status: r.status });
  app.get('/api/v1/review-requests', auth, (req, res) => res.json(db.all('SELECT * FROM review_requests WHERE business_id = ? ORDER BY created_at DESC', [me(req)]).map(requestJson)));
  const decide = (status) => (req, res) => {
    const r = db.get('SELECT * FROM review_requests WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
    if (!r) return fail(res, 404, 'That request is not there any more', 'not_found');
    if (r.status !== 'pending') return fail(res, 409, 'You already answered that one', 'conflict');
    if (status === 'approved' && !db.get('SELECT 1 x FROM customers WHERE business_id = ? AND email = ?', [me(req), r.email])) {
      // approving adds the person as a customer who has been invited, so their recording link exists
      db.run('INSERT INTO customers (id, business_id, name, job, phone, email, reason, status, created_at, sent_at, token) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [uid('c'), me(req), r.name, '', '', r.email, 'Asked to leave a review', 'invited', Date.now(), Date.now(), crypto.randomBytes(16).toString('base64url')]);
    }
    db.run('UPDATE review_requests SET status = ? WHERE id = ?', [status, r.id]);
    res.status(204).end();
  };
  app.post('/api/v1/review-requests/:id/approve', auth, decide('approved'));
  app.post('/api/v1/review-requests/:id/decline', auth, decide('declined'));

  // ---------------------------------------------------------------- review links
  // Two ways to get a customer reviewing: the business sends them a personal link, or the customer asks the business for one from its public profile.
  const contactOk = (v) => {
    const c = String(v || '').trim();
    if (!c) return 'Add a phone number or an email address';
    if (c.includes('@')) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c) ? '' : 'That email address does not look right';
    return c.replace(/\D/g, '').length >= 7 ? '' : 'That phone number does not look right';
  };
  const linkJson = (l) => ({
    id: l.id, name: l.name, contact: l.contact, link: `https://viewrec.com/review/${l.token}`,
    status: l.reviewed_at ? 'reviewed' : l.opened_at ? 'opened' : 'sent', when: ago(l.created_at), at: iso(l.created_at),
  });
  app.get('/api/v1/review-links', auth, (req, res) => res.json(db.all('SELECT * FROM review_links WHERE business_id = ? ORDER BY created_at DESC LIMIT 100', [me(req)]).map(linkJson)));
  app.post('/api/v1/review-links', auth, (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const contact = String(b.contact || '').trim();
    const fields = {};
    if (name.length < 2 || name.length > 120) fields.name = "Enter the customer's name";
    const why = contactOk(contact);
    if (why) fields.contact = why;
    if (Object.keys(fields).length) return bad(res, 'Check the details and try again', fields);
    // Sending the same person a second link while the first is still waiting would only confuse them.
    const open = db.get('SELECT * FROM review_links WHERE business_id = ? AND contact = ? AND reviewed_at IS NULL', [me(req), contact]);
    if (open) return fail(res, 409, `${open.name} already has a link waiting for a review`, 'conflict');
    const id = uid('rl');
    db.run('INSERT INTO review_links (id, business_id, name, contact, token, created_at) VALUES (?,?,?,?,?,?)', [id, me(req), name, contact, crypto.randomBytes(12).toString('base64url'), Date.now()]);
    res.status(201).json(linkJson(db.get('SELECT * FROM review_links WHERE id = ?', [id])));
  });

  // The customer's side of a review link: opening it is noted, and leaving a review answers it.
  const linkOf = (token) => db.get('SELECT l.*, b.name AS business FROM review_links l JOIN businesses b ON b.id = l.business_id WHERE l.token = ?', [String(token || '')]);
  app.get('/api/v1/public/review-links/:token', (req, res) => {
    const l = linkOf(req.params.token);
    if (!l) return fail(res, 404, 'This link is not valid any more', 'not_found');
    if (!l.opened_at) db.run('UPDATE review_links SET opened_at = ? WHERE id = ?', [Date.now(), l.id]);
    res.json({ business: l.business, customer: l.name, alreadyReviewed: !!l.reviewed_at });
  });
  app.post('/api/v1/public/review-links/:token/written', (req, res) => {
    const l = linkOf(req.params.token);
    if (!l) return fail(res, 404, 'This link is not valid any more', 'not_found');
    if (l.reviewed_at) return fail(res, 409, 'Thank you, you have already left a review', 'conflict');
    const { rating, text, consent } = req.body || {};
    if (!consent || consent.agreed !== true) return bad(res, 'Please agree before sending');
    const t = String(text || '').trim();
    if (t.length < 10) return bad(res, 'Write at least a sentence or two');
    if (t.length > 4000) return bad(res, 'That is a little long. Keep it under 4000 characters');
    const id = uid('v');
    const stars = Math.min(5, Math.max(1, parseInt(rating, 10) || 5));
    db.run('INSERT INTO videos (id, business_id, customer_name, job, duration, quote, transcript, status, rating, written, consent, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, l.business_id, l.name, '', '', t, t, 'pending', stars, 1, JSON.stringify(['Website', 'Social media', 'Marketing']), Date.now()]);
    db.run('UPDATE review_links SET reviewed_at = ? WHERE id = ?', [Date.now(), l.id]);
    db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, created_at) VALUES (?,?,?,?,?,?,?)', [uid('n'), l.business_id, 'video', `${l.name} wrote a review`, 'Ready for your approval · just now', id, Date.now()]);
    res.status(201).json({ id });
  });

  // A customer asking a business for a review link, from the business's public profile. It lands in the business's Review requests.
  app.post('/api/v1/public/businesses/:handle/review-link-request', (req, res) => {
    const key = String(req.params.handle || '').replace(/^@/, '');
    const biz = db.get('SELECT * FROM businesses WHERE id = ? OR handle = ?', [key, `@${key}`]);
    if (!biz) return fail(res, 404, 'We could not find that business', 'not_found');
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const contact = String(b.contact || '').trim();
    const message = String(b.message || '').trim().slice(0, 500);
    const fields = {};
    if (name.length < 2 || name.length > 120) fields.name = 'Enter your name';
    const why = contactOk(contact);
    if (why) fields.contact = why;
    if (Object.keys(fields).length) return bad(res, 'Check the details and try again', fields);
    if (db.get("SELECT 1 x FROM review_requests WHERE business_id = ? AND email = ? AND status = 'pending'", [biz.id, contact])) return fail(res, 409, 'You have already asked. They will get back to you soon.', 'conflict');
    db.run('INSERT INTO review_requests (id, business_id, name, email, message, status, created_at) VALUES (?,?,?,?,?,?,?)', [uid('a'), biz.id, name, contact, message || 'I would like to leave a review.', 'pending', Date.now()]);
    db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, created_at) VALUES (?,?,?,?,?,?,?)', [uid('n'), biz.id, 'invite', `${name} asked for a review link`, 'In your Review requests · just now', null, Date.now()]);
    res.status(201).json({ received: true });
  });

  // A customer asking a business for information (a quote, a booking, a question) from its public profile. It arrives as a hot lead,
  // which the business is not charged for. The contact goes in the lead's phone field, which holds a phone number or an email address.
  app.post('/api/v1/public/businesses/:handle/information-request', (req, res) => {
    const key = String(req.params.handle || '').replace(/^@/, '');
    const biz = db.get('SELECT * FROM businesses WHERE id = ? OR handle = ?', [key, `@${key}`]);
    if (!biz) return fail(res, 404, 'We could not find that business', 'not_found');
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const contact = String(b.contact || '').trim();
    const topic = String(b.topic || '').trim();
    const message = String(b.message || '').trim();
    const fields = {};
    if (name.length < 2 || name.length > 120) fields.name = 'Enter your name';
    const why = contactOk(contact);
    if (why) fields.contact = why;
    if (!['A quote', 'A booking', 'Opening hours', 'Something else'].includes(topic)) fields.topic = 'Choose what you need';
    if (message.length < 5 || message.length > 1000) fields.message = 'Write a short message (5 to 1000 characters)';
    if (Object.keys(fields).length) return bad(res, 'Check the details and try again', fields);
    if (db.get("SELECT 1 x FROM leads WHERE business_id = ? AND phone = ? AND source = 'Request information' AND status = 'new'", [biz.id, contact])) return fail(res, 409, 'You have already asked. They will get back to you soon.', 'conflict');
    const id = uid('l');
    db.run('INSERT INTO leads (id, business_id, name, service, message, source, status, phone, created_at) VALUES (?,?,?,?,?,?,?,?,?)', [id, biz.id, name, topic, message, 'Request information', 'new', contact, Date.now()]);
    db.run('INSERT INTO lead_messages (id, lead_id, sender, kind, text, created_at) VALUES (?,?,?,?,?,?)', [uid('m'), id, 'customer', 'text', message, Date.now()]);
    db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, created_at) VALUES (?,?,?,?,?,?,?)', [uid('n'), biz.id, 'lead', `${name} asked for information`, `${topic} · hot lead, no charge · just now`, id, Date.now()]);
    res.status(201).json({ received: true, hotLead: true });
  });

  // ---------------------------------------------------------------- referrals (77)
  app.get('/api/v1/referrals', auth, (req, res) => {
    const biz = db.get('SELECT handle FROM businesses WHERE id = ?', [me(req)]);
    const code = `${biz.handle.replace('@', '').toUpperCase().slice(0, 10)}-${crypto.createHash('sha1').update(me(req)).digest('hex').slice(0, 3).toUpperCase()}`;
    const referred = db.all('SELECT * FROM referred WHERE business_id = ? ORDER BY created_at DESC', [me(req)]);
    res.json({
      link: `https://viewrec.com/join/${code}`, code, creditCents: referred.reduce((n, r) => n + r.credit_cents, 0),
      referred: referred.map((r) => ({ name: r.name, status: r.status, creditCents: r.credit_cents, when: ago(r.created_at) })),
    });
  });

  // ---------------------------------------------------------------- video settings (78, 79)
  const settingsJson = (b) => { const r = db.get('SELECT * FROM video_settings WHERE business_id = ?', [b]); return { subtitles: r ? !!r.subtitles : false, watermark: r ? !!r.watermark : true }; };
  app.get('/api/v1/video-settings', auth, (req, res) => res.json(settingsJson(me(req))));
  app.put('/api/v1/video-settings', auth, (req, res) => {
    const { subtitles, watermark } = req.body || {};
    if (typeof subtitles !== 'boolean' || typeof watermark !== 'boolean') return bad(res, 'Check the switches and try again');
    const cur = settingsJson(me(req));
    if (subtitles && !cur.subtitles && needPlan(req, res, 'pro')) return;
    if (!watermark && cur.watermark && needPlan(req, res, 'plus')) return;
    db.run('INSERT OR REPLACE INTO video_settings (business_id, subtitles, watermark) VALUES (?,?,?)', [me(req), subtitles ? 1 : 0, watermark ? 1 : 0]);
    res.json({ subtitles, watermark });
  });

  // ---------------------------------------------------------------- embeds (80 to 82)
  const embedJson = (e) => ({ id: e.id, name: e.name, layout: e.layout, count: e.count, created: ago(e.created_at), setup: db.get('SELECT 1 AS x FROM embed_access WHERE embed_id = ?', [e.id]) ? 'received' : 'none' });
  const syncEmbeds = (b) => db.run('UPDATE businesses SET embeds = (SELECT COUNT(*) FROM embeds WHERE business_id = ?) WHERE id = ?', [b, b]);
  app.get('/api/v1/embeds', auth, (req, res) => res.json(db.all('SELECT * FROM embeds WHERE business_id = ? ORDER BY created_at DESC', [me(req)]).map(embedJson)));
  app.post('/api/v1/embeds', auth, (req, res) => {
    if (needPlan(req, res, 'pro')) return;
    const { name, layout, count } = req.body || {};
    const nm = String(name || '').trim();
    if (nm.length < 2 || nm.length > 60) return bad(res, 'Give the embed a name');
    if (!['wall', 'carousel'].includes(layout)) return bad(res, 'Choose a wall or a carousel');
    if (!Number.isInteger(count) || count < 3 || count > 12) return bad(res, 'Show between 3 and 12 testimonials');
    const id = uid('e');
    db.run('INSERT INTO embeds (id, business_id, name, layout, count, created_at) VALUES (?,?,?,?,?,?)', [id, me(req), nm, layout, count, Date.now()]);
    syncEmbeds(me(req));
    res.status(201).json(embedJson(db.get('SELECT * FROM embeds WHERE id = ?', [id])));
  });
  app.delete('/api/v1/embeds/:id', auth, (req, res) => {
    const r = db.run('DELETE FROM embeds WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
    if (!r.changes) return fail(res, 404, 'That embed is not there any more', 'not_found');
    syncEmbeds(me(req));
    res.status(204).end();
  });

  // The business sends the login for its website so our team can put the embed on it. The login is encrypted (AES-256-GCM) before it is stored,
  // is never returned by any endpoint, and is never written to a log. The key comes from EMBED_ACCESS_KEY, or from a key file created next to the database.
  const accessKey = (() => {
    if (process.env.EMBED_ACCESS_KEY) return crypto.createHash('sha256').update(process.env.EMBED_ACCESS_KEY).digest();
    const fs = require('fs');
    const path = require('path');
    const file = path.join(__dirname, '..', '.embed_access_key');
    try { return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex'); } catch { /* first run */ }
    const k = crypto.randomBytes(32);
    fs.writeFileSync(file, k.toString('hex'), { mode: 0o600 });
    return k;
  })();
  const seal = (obj) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', accessKey, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), body].map((x) => x.toString('base64')).join('.');
  };
  const HOSTS = ['Hostinger', 'GoDaddy', 'Wix', 'Squarespace', 'WordPress', 'Namecheap', 'Bluehost', 'Other'];
  app.post('/api/v1/embeds/:id/access', auth, (req, res) => {
    const e = db.get('SELECT * FROM embeds WHERE id = ? AND business_id = ?', [req.params.id, me(req)]);
    if (!e) return fail(res, 404, 'That embed is not there any more', 'not_found');
    const b = req.body || {};
    const host = String(b.host || '').trim();
    const site = String(b.site || '').trim().slice(0, 200);
    const username = String(b.username || '').trim().slice(0, 200);
    const password = String(b.password || '').slice(0, 300);
    const note = String(b.note || '').trim().slice(0, 500);
    const fields = {};
    if (!HOSTS.includes(host)) fields.host = 'Choose where your website is hosted';
    if (site.length < 3) fields.site = 'Enter your website address';
    if (!username) fields.username = 'Enter the login email or username';
    if (!password) fields.password = 'Enter the password';
    if (Object.keys(fields).length) return bad(res, 'Check the details and try again', fields);
    const id = uid('ea');
    db.run('DELETE FROM embed_access WHERE embed_id = ?', [e.id]); // a new submission replaces the old one
    db.run('INSERT INTO embed_access (id, embed_id, business_id, host, site, login_enc, note, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, e.id, me(req), host, site, seal({ username, password }), note, 'received', Date.now()]);
    res.status(201).json({ received: true, status: 'received' });
  });

  // ---------------------------------------------------------------- support chat (83 to 87)
  const supportJson = (req, m) => ({
    id: m.id, from: m.sender, text: m.text, when: ago(m.created_at), at: iso(m.created_at), kind: m.kind, fileName: m.file_name, url: mediaUrl(req, m.url), size: m.size,
    durationMs: m.duration_ms, status: m.status, edited: !!m.edited, reactions: {},
  });
  const addSupport = (b, f) => {
    const id = uid('sm');
    db.run('INSERT INTO support_messages (id, business_id, sender, kind, text, file_name, url, size, duration_ms, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [id, b, 'business', f.kind || 'text', f.text || '', f.fileName || '', f.url || null, f.size || 0, f.durationMs || 0, 'sent', Date.now()]);
    return db.get('SELECT * FROM support_messages WHERE id = ?', [id]);
  };
  app.get('/api/v1/support/thread', auth, (req, res) => res.json(db.all('SELECT * FROM support_messages WHERE business_id = ? AND deleted = 0 ORDER BY created_at ASC, rowid ASC', [me(req)]).map((m) => supportJson(req, m))));
  app.post('/api/v1/support/thread', auth, (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    if (!text || text.length > 2000) return bad(res, 'Write a message first');
    res.status(201).json(supportJson(req, addSupport(me(req), { text })));
  });
  app.post('/api/v1/support/thread/attachment', auth, uploadOne('file'), (req, res) => {
    const f = req.file;
    const kind = String(req.body.kind || '');
    if (!f || !['image', 'file', 'voice'].includes(kind)) { dropFile(f); return bad(res, 'Choose a photo, a file or a voice note'); }
    if (kind === 'image' && sniff(f.path) !== 'image') { dropFile(f); return bad(res, 'That is not a photo'); }
    if (kind === 'image' && f.size > 15 * 1024 * 1024) { dropFile(f); return fail(res, 413, 'Photos can be up to 15 MB', 'too_large'); }
    if (kind === 'file' && f.size > 25 * 1024 * 1024) { dropFile(f); return fail(res, 413, 'Files can be up to 25 MB', 'too_large'); }
    if (kind === 'voice' && f.size > 10 * 1024 * 1024) { dropFile(f); return fail(res, 413, 'Voice notes can be up to 10 MB', 'too_large'); }
    res.status(201).json(supportJson(req, addSupport(me(req), { kind, fileName: String(f.originalname || '').slice(0, 120), url: `/uploads/${f.filename}`, size: f.size, durationMs: Math.max(0, parseInt(req.body.durationMs, 10) || 0) })));
  });
  const ownSupport = (req) => db.get("SELECT * FROM support_messages WHERE id = ? AND business_id = ? AND deleted = 0", [req.params.id, me(req)]);
  app.patch('/api/v1/support/thread/messages/:id', auth, (req, res) => {
    const m = ownSupport(req);
    if (!m) return fail(res, 404, 'That message is not there any more', 'not_found');
    if (m.sender !== 'business' || m.kind !== 'text') return fail(res, 403, 'You can only edit your own text messages', 'forbidden');
    const text = String((req.body && req.body.text) || '').trim();
    if (!text || text.length > 2000) return bad(res, 'Write a message first');
    db.run('UPDATE support_messages SET text = ?, edited = 1 WHERE id = ?', [text, m.id]);
    res.json(supportJson(req, db.get('SELECT * FROM support_messages WHERE id = ?', [m.id])));
  });
  app.delete('/api/v1/support/thread/messages/:id', auth, (req, res) => {
    const m = ownSupport(req);
    if (!m) return fail(res, 404, 'That message is not there any more', 'not_found');
    if (m.sender !== 'business') return fail(res, 403, 'You can only delete your own messages', 'forbidden');
    db.run('UPDATE support_messages SET deleted = 1 WHERE id = ?', [m.id]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- security (88 to 91)
  app.get('/api/v1/security', auth, (req, res) => {
    const tf = db.get('SELECT enabled FROM two_factor WHERE user_id = ?', [req.me.userId]);
    const devices = db.all('SELECT * FROM sessions WHERE user_id = ? AND revoked = 0 ORDER BY created_at DESC', [req.me.userId]).map((s) => ({
      id: s.id, device: s.id === req.me.sid ? 'This phone' : (s.platform === 'ios' ? 'iPhone' : s.platform === 'android' ? 'Android phone' : 'Another device'),
      place: '', when: s.id === req.me.sid ? 'Active now' : ago(s.created_at), current: s.id === req.me.sid,
    }));
    res.json({ twoFactor: !!(tf && tf.enabled), devices });
  });
  app.put('/api/v1/security/two-factor', auth, (req, res) => {
    const on = req.body && req.body.enabled;
    if (typeof on !== 'boolean') return bad(res, 'Choose on or off');
    db.run('INSERT OR REPLACE INTO two_factor (user_id, enabled) VALUES (?,?)', [req.me.userId, on ? 1 : 0]);
    res.json({ twoFactor: on });
  });
  app.delete('/api/v1/security/devices/:id', auth, (req, res) => {
    if (req.params.id === req.me.sid) return fail(res, 409, 'This is the phone you are using. Sign out from Settings instead.', 'conflict');
    const r = db.run('UPDATE sessions SET revoked = 1 WHERE id = ? AND user_id = ? AND revoked = 0', [req.params.id, req.me.userId]);
    if (!r.changes) return fail(res, 404, 'That device is not signed in any more', 'not_found');
    res.status(204).end();
  });
  app.post('/api/v1/security/sign-out-others', auth, (req, res) => {
    db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ? AND id != ?', [req.me.userId, req.me.sid]);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- workspaces (92, 93)
  const workspacesJson = (req) => {
    const user = db.get('SELECT * FROM users WHERE id = ?', [req.me.userId]);
    const home = db.get('SELECT name FROM businesses WHERE id = ?', [user.business_id]);
    const out = [{ id: user.business_id, name: home.name, role: 'Owner', current: me(req) === user.business_id }];
    for (const w of db.all('SELECT w.*, b.name AS bname FROM workspace_members w JOIN businesses b ON b.id = w.business_id WHERE w.user_id = ?', [req.me.userId])) {
      out.push({ id: w.business_id, name: w.bname, role: w.role, current: me(req) === w.business_id });
    }
    return out;
  };
  app.get('/api/v1/workspaces', auth, (req, res) => res.json(workspacesJson(req)));
  app.post('/api/v1/workspaces/:id/switch', auth, (req, res) => {
    const user = db.get('SELECT business_id FROM users WHERE id = ?', [req.me.userId]);
    const ok = req.params.id === user.business_id || db.get('SELECT 1 x FROM workspace_members WHERE user_id = ? AND business_id = ?', [req.me.userId, req.params.id]);
    if (!ok) return fail(res, 403, 'You do not have access to that business', 'forbidden');
    // Nothing is saved here: the app sends X-Workspace-Id with every call after this one.
    res.json(workspacesJson(req).map((w) => ({ ...w, current: w.id === req.params.id })));
  });

  // ---------------------------------------------------------------- marketing email (94)
  app.post('/api/v1/marketing/email', auth, (req, res) => {
    const { subject, body, audience } = req.body || {};
    const s = String(subject || '').trim(), t = String(body || '').trim();
    if (!s || s.length > 150) return bad(res, 'Write a subject');
    if (t.length < 5 || t.length > 5000) return bad(res, 'Write the message');
    if (!['all', 'approved'].includes(audience)) return bad(res, 'Choose who to send it to');
    const rows = db.all('SELECT * FROM customers WHERE business_id = ?', [me(req)]);
    const day = Date.now() - 180 * DAY;
    const ok = rows.filter((r) => r.email && r.status !== 'skipped' && !(r.sent_at && r.sent_at > day) && (audience === 'all' || r.status === 'approved'));
    db.run('INSERT INTO marketing_sends (id, business_id, subject, audience, sent, at) VALUES (?,?,?,?,?,?)', [uid('ms'), me(req), s, audience, ok.length, Date.now()]);
    res.json({ sent: ok.length, excluded: rows.length - ok.length }); // recorded only: nothing leaves this server
  });
};
