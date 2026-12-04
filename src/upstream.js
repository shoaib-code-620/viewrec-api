'use strict';
// Sign-in through the website. When UPSTREAM_API is set (for example https://viewrec.com), a bearer token that is not ours is checked
// by asking the website who it belongs to (GET /api/v1/me, with that same token). If the website says yes, the person gets a matching
// account here, created the first time, and this server only ever holds the mobile-only data for it. The website stays the one place
// that knows passwords: nothing about them is stored here, and a token the website refuses is refused here too.
const crypto = require('crypto');
const { uid } = require('./db');

const TTL = 60 * 1000;
// There is no reviewer on this server yet, so website accounts get the blue tick here and can post in the Media tab. Set AUTO_VERIFY=0 to require a reviewer.
const autoVerify = () => process.env.AUTO_VERIFY !== '0';

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'business';
}

function makeUpstream({ db, url, fetchFn = fetch }) {
  const cache = new Map(); // sha256(token) -> { at, me }
  const base = String(url || '').replace(/\/+$/, '');

  function ensureAccount(u) {
    const userId = `up_${u.id}`;
    const businessId = `upb_${u.id}`;
    const existing = db.get('SELECT id, business_id FROM users WHERE id = ?', [userId]);
    if (existing) {
      if (autoVerify()) db.run('UPDATE businesses SET verified = 1 WHERE id = ?', [existing.business_id]);
      return { userId, businessId: existing.business_id };
    }
    const name = String(u.fullName || u.email || 'ViewRec user').slice(0, 120);
    const company = String(u.companyName || name).slice(0, 120);
    const handle = `${slug(company)}${crypto.createHash('sha256').update(String(u.id)).digest('hex').slice(0, 5)}`;
    // An email that already belongs to another account here keeps its own account, so this one gets a private alias.
    const taken = db.get('SELECT 1 x FROM users WHERE email = ?', [String(u.email).toLowerCase()]);
    const email = taken ? `${u.id}@upstream.invalid` : String(u.email).toLowerCase();
    db.run('INSERT INTO businesses (id, handle, name, category, about, verified, owner, email) VALUES (?,?,?,?,?,?,?,?)',
      [businessId, handle, company, '', '', autoVerify() ? 1 : 0, name, String(u.email).toLowerCase()]);
    // The password field can never match anything, so this account can only be reached through the website's token.
    db.run('INSERT INTO users (id, business_id, email, name, role, password_hash) VALUES (?,?,?,?,?,?)', [userId, businessId, email, name, 'account', '!upstream']);
    return { userId, businessId };
  }

  /** Resolves a website token to { userId, businessId }, or null when the website does not accept it. */
  async function resolve(token) {
    if (!base) return null;
    const key = crypto.createHash('sha256').update(token).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.at > Date.now() - TTL) return hit.me;
    let me = null;
    try {
      const r = await fetchFn(`${base}/api/v1/me`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const j = await r.json();
        if (j && j.user && j.user.id && j.user.email) me = ensureAccount(j.user);
      }
    } catch { me = null; }
    if (cache.size > 2000) cache.clear();
    cache.set(key, { at: Date.now(), me });
    return me;
  }

  return { resolve, uid };
}

module.exports = { makeUpstream };
