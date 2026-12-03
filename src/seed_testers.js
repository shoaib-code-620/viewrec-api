'use strict';
// Ten test accounts for internal testing and demos: test01@viewrec.com to test10@viewrec.com, all with the password "password".
// Each has its own business name and a little of everything (customers, testimonials, requests, notifications), in different states,
// so every screen has something to show and the badges can be tried on businesses that are verified, waiting and not started.
const HOUR = 3600 * 1000, DAY = 24 * HOUR;

const TESTERS = [
  ['Oakridge Plumbing & Heating', 'Home & Trades', 'Callum Reid', 'Manchester and Salford', 'pro', 'verified'],
  ['Bright Smile Orthodontics', 'Health & Medical', 'Dr. Priya Shah', 'Leeds city centre', 'plus', 'verified'],
  ['Redwood Roofing Co', 'Home & Trades', 'Dan Whitfield', 'Sheffield and Rotherham', 'pro', 'pending'],
  ['Lumen Electrical Services', 'Home & Trades', 'Aisha Malik', 'Birmingham and the West Midlands', 'std', 'none'],
  ['Maple Lane Bakery', 'Food & Restaurants', 'Tom Hargreaves', 'Bath', 'std', 'none'],
  ['Peak Performance Physio', 'Health & Medical', 'Sara Lindqvist', 'Edinburgh', 'pro', 'verified'],
  ['Silverline Cleaning', 'Home & Trades', 'Marta Kowalski', 'London, zones 2 to 4', 'pro', 'pending'],
  ['Harbour View Estate Agents', 'Property & Real Estate', 'James Okoye', 'Bristol', 'plus', 'verified'],
  ['Urban Cuts Barbers', 'Beauty & Wellness', 'Leo Ferrari', 'Glasgow', 'std', 'none'],
  ['Northern Lights Photography', 'Creative & Media', 'Hannah Boyd', 'Newcastle', 'pro', 'pending'],
];

const CUSTOMERS = [
  ['Grace Turner', 'approved'], ['Ben Archer', 'invited'], ['Nina Patel', 'recorded'], ['Oscar Lane', 'suggested'],
];
const TESTIMONIALS = [
  ['Joy Bennett', 'Great service', 'Turned up on time, explained everything and left the place spotless. Would happily use them again.', 'published', 5, 1],
  ['Harry Cole', 'Follow-up visit', 'Quick, friendly and fair on price. Our neighbours are now customers too.', 'approved', 4, 1],
  ['Mei Zhang', 'First visit', '', 'pending', 5, 0],
];
const LEADS = [
  ['Rachel Dunn', 'Quote', 'Hi, can someone give me a quote this week? Happy to send photos.', 'Review page', 'new'],
  ['Sam Ellis', 'Call back', 'Please call me back about the work we spoke about last month.', 'Directory', 'contacted'],
];

function seedTestersOnce(db) {
  if (db.get("SELECT 1 x FROM users WHERE email = 'test01@viewrec.com'")) return;
  const { hashPassword } = require('./db');
  const now = Date.now();
  db.exec('BEGIN');
  try {
    TESTERS.forEach((t, i) => {
      const n = i + 1, nn = String(n).padStart(2, '0');
      const b = `bt${nn}`, u = `ut${nn}`;
      const handle = '@' + t[0].toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24);
      const email = `hello@${handle.slice(1)}.example.com`;
      db.run('INSERT INTO businesses (id, handle, name, category, about, verified, rating, testimonials, owner, phone, email, website, area, has_logo, embeds, avg_watch) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [b, handle, t[0], t[1], `${t[0]}. A test business for trying out ViewRec.`, t[5] === 'verified' ? 1 : 0, 4.5 + (n % 5) / 10, 2, t[2], `+44 7700 9${nn}${nn}0`, email, `https://${handle.slice(1)}.example.com`, t[3], 0, 0, 70 + n]);
      db.run('INSERT INTO users (id, business_id, email, name, role, password_hash) VALUES (?,?,?,?,?,?)', [u, b, `test${nn}@viewrec.com`, t[0], 'account', hashPassword('password')]);
      db.run("INSERT INTO billing (business_id, plan_id, status, trial_start, trial_length, billing_email, card_label, stopped, ends_on, posts_used, rewards_used) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        [b, t[4], 'trial', now - (n % 6) * DAY - n * HOUR, 15, `test${nn}@viewrec.com`, '', 0, '', n % 4, 0]);
      db.run('INSERT INTO verification (business_id, status) VALUES (?,?)', [b, t[5]]);
      if (t[5] !== 'none') db.run('INSERT INTO verification_docs (id, business_id, name, status, created_at) VALUES (?,?,?,?,?)', [`dt${nn}`, b, 'Insurance certificate.pdf', t[5] === 'verified' ? 'approved' : 'pending', now - 10 * DAY]);
      db.run('INSERT INTO video_settings (business_id, subtitles, watermark) VALUES (?,?,?)', [b, n % 2, 1]);

      CUSTOMERS.forEach((c, k) => db.run('INSERT INTO customers (id, business_id, name, job, phone, email, reason, status, created_at, sent_at, nudges, token) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [`tc${nn}${k}`, b, c[0], 'Recent job', `+44 7700 8${nn}${k}00`, '', 'Recent customer', c[1], now - (10 + k * 7) * DAY, c[1] === 'invited' || c[1] === 'recorded' ? now - (5 + k) * DAY : null, 0, `tok_t${nn}_${k}`]));

      TESTIMONIALS.forEach((v, k) => {
        const written = v[5] === 1;
        const text = written ? v[2] : 'Lovely to deal with from start to finish.';
        db.run('INSERT INTO videos (id, business_id, customer_name, job, duration, quote, transcript, status, views, hue, platforms, rating, written, consent, template, capture_verified, capture_signals, capture_notes, ai_summary, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          [`vt${nn}${k}`, b, v[0], v[1], written ? '' : '0:52', text, text, v[3], v[3] === 'published' ? 120 + n * 9 : 0, ['#0A2E66', '#1F4A5C', '#5C2A3B'][k], JSON.stringify(v[3] === 'published' ? ['Google', 'Website'] : []), v[4], written ? 1 : 0,
            JSON.stringify(['Website', 'Social media', 'Marketing']), 'Friendly', 1, '[]', '[]', '', now - (k + 1) * 3 * DAY]);
      });

      LEADS.forEach((l, k) => {
        db.run('INSERT INTO leads (id, business_id, name, service, message, source, status, phone, created_at) VALUES (?,?,?,?,?,?,?,?,?)', [`lt${nn}${k}`, b, l[0], l[1], l[2], l[3], l[4], `+44 7700 7${nn}${k}00`, now - (k + 1) * 6 * HOUR]);
        db.run('INSERT INTO lead_messages (id, lead_id, sender, kind, text, created_at) VALUES (?,?,?,?,?,?)', [`mt${nn}${k}`, `lt${nn}${k}`, 'customer', 'text', l[2], now - (k + 1) * 6 * HOUR]);
      });

      db.run("INSERT INTO review_requests (id, business_id, name, email, message, status, created_at) VALUES (?,?,?,?,?,?,?)", [`at${nn}`, b, 'Lucy Marsh', 'lucy@example.com', 'I would like to leave a review.', 'pending', now - 2 * DAY]);
      db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, is_read, created_at) VALUES (?,?,?,?,?,?,?,?)', [`nt${nn}0`, b, 'lead', `${LEADS[0][0]} sent a request`, 'Quote · 6h ago', `lt${nn}0`, 0, now - 6 * HOUR]);
      db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, is_read, created_at) VALUES (?,?,?,?,?,?,?,?)', [`nt${nn}1`, b, 'video', `${TESTIMONIALS[2][0]} recorded a video`, 'Ready for your approval · 3d ago', `vt${nn}2`, 0, now - 3 * DAY]);
    });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { seedTestersOnce, TESTERS };
