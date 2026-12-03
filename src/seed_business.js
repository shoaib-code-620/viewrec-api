'use strict';
// Sample data for the business dashboard of the demo business (b0, Hartley Roofing), copied from the app's own sample data
// so the screens look the same against the server as they do offline.
const crypto = require('crypto');
const HOUR = 3600 * 1000, DAY = 24 * HOUR;

function seedBusiness(db, now) {
  db.run("UPDATE businesses SET owner = 'Jordan Hartley', phone = '+44 161 496 0123', email = 'hello@hartleyroofing.co.uk', website = 'https://hartleyroofing.co.uk', area = 'Manchester and 30 miles around', has_logo = 0, embeds = 0, avg_watch = 72 WHERE id = 'b0'");
  db.run("UPDATE businesses SET owner = 'Dr. Ann Hall' WHERE id = 'b1'");

  // ---- customers (token = the customer's invitation link)
  const C = [
    ['c1', 'Sarah Mitchell', 'Roof replacement', '+44 7700 900137', 'Recent job, replied to your last email', 'suggested', 12, null, 0, 'tok_sarah'],
    ['c2', 'Daniel Okafor', 'Gutter repair', '+44 7700 900274', 'Left a 5-star Google review', 'suggested', 21, null, 0, 'tok_daniel'],
    ['c3', 'Priya Nair', 'Full re-roof', '+44 7700 900411', 'Repeat customer', 'approved', 30, null, 0, 'tok_priya'],
    ['c4', 'Tom Hendricks', 'Chimney flashing', '+44 7700 900548', 'Recent job', 'invited', 35, 30, 2, 'tok_tom'],
    ['c5', 'Lena Fischer', 'Skylight install', '+44 7700 900685', 'Referred two neighbours', 'recorded', 42, 44, 0, 'tok_lena'],
    ['c6', 'Marcus Webb', 'Storm damage repair', '+44 7700 900822', 'Job went badly - dispute open', 'skipped', 60, null, 0, 'tok_marcus'],
  ];
  for (const c of C) {
    db.run('INSERT INTO customers (id, business_id, name, job, phone, email, reason, status, created_at, sent_at, nudges, token) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [c[0], 'b0', c[1], c[2], c[3], '', c[4], c[5], now - c[6] * DAY, c[7] ? now - c[7] * DAY : null, c[8], c[9]]);
  }

  // ---- testimonials (videos and written)
  const V = [
    ['v1', 'Lena Fischer', 'Skylight install', '1:48', 'They turned up when they said they would, cleaned up after themselves, and the roof has been perfect since.', 'pending', 0, '#0A2E66', [], 5, 0, 0.1],
    ['v2', 'Priya Nair', 'Full re-roof', '2:03', 'Honestly the easiest builder I have ever dealt with. Fixed price, no surprises.', 'published', 1243, '#1F4A5C', ['Google', 'Website', 'Facebook'], 5, 0, 30],
    ['v3', 'James Carter', 'Gutter replacement', '1:32', 'Quick, tidy and fair. I told my whole street about them.', 'approved', 312, '#5C2A3B', ['Website'], 5, 0, 9],
    ['v4', 'Aisha Rahman', 'Flat roof repair', '1:55', 'Three other firms never called back. These guys fixed the leak in a day.', 'published', 874, '#2A5C3F', ['Instagram', 'YouTube'], 5, 0, 20],
    ['v5', 'Hannah Cole', 'Boiler service', '', 'Booked online, engineer arrived early and explained everything. Would recommend to anyone.', 'published', 96, '#3F3A2A', ['Google'], 5, 1, 14],
    ['v6', 'Omar Haddad', 'Kitchen fitting', '0:58', 'Finished a day early and left it spotless.', 'approved', 41, '#2A3F5C', [], 4, 0, 6],
  ];
  for (const v of V) {
    const extra = v[0] === 'v3' ? {
      verified: 0,
      signals: ['Recorded in the browser during this session.', 'Submitted 165s after the session opened.', '5s recording inside a 165s session.', '1779KB received.', 'Permission was given in this session.', '2 takes before the one submitted.'],
      notes: ['Recorded from the same network as 1 other testimonial for this business within 30 days.'],
      summary: 'Theme: speed and tidiness. Tone: warm and positive. Mentions: the gutters, the crew.',
    } : { verified: 1, signals: [], notes: [], summary: '' };
    db.run('INSERT INTO videos (id, business_id, customer_name, job, duration, quote, transcript, status, views, hue, platforms, rating, written, consent, template, capture_verified, capture_signals, capture_notes, ai_summary, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [v[0], 'b0', v[1], v[2], v[3], v[4], v[4], v[5], v[6], v[7], JSON.stringify(v[8]), v[9], v[10], JSON.stringify(['Website', 'Social media', 'Marketing']), 'Friendly', extra.verified, JSON.stringify(extra.signals), JSON.stringify(extra.notes), extra.summary, now - v[11] * DAY]);
  }

  // ---- leads, each with the message that started the conversation
  const L = [
    ['l1', 'Rebecca Shaw', 'Roof inspection', 'Hi, I saw your video reviews. Can someone look at a leak above our bay window this week?', 'Directory', 'new', '+44 7700 800211', 12 / 1440],
    ['l2', 'Imran Qureshi', 'Gutter replacement', 'Looking for a quote for a 3-bed semi. Photos available.', 'Review page', 'new', '+44 7700 800422', 2 / 24],
    ['l3', 'Claire Dubois', 'Chimney repair', 'Recommended by a neighbour. Free on Thursday morning.', 'Website embed', 'contacted', '+44 7700 800633', 1.2],
    ['l4', 'Pete Warren', 'Skylight install', 'Thanks, we went with another firm.', 'Directory', 'lost', '+44 7700 800844', 3],
    ['l5', 'Nadia Aziz', 'Full re-roof', 'Accepted your quote.', 'Review page', 'won', '+44 7700 801055', 8],
  ];
  for (const l of L) {
    db.run('INSERT INTO leads (id, business_id, name, service, message, source, status, phone, created_at) VALUES (?,?,?,?,?,?,?,?,?)', [l[0], 'b0', l[1], l[2], l[3], l[4], l[5], l[6], now - l[7] * DAY]);
    db.run('INSERT INTO lead_messages (id, lead_id, sender, kind, text, created_at) VALUES (?,?,?,?,?,?)', [`m_${l[0]}_0`, l[0], 'customer', 'text', l[3], now - l[7] * DAY]);
  }

  // ---- notifications
  const N = [
    ['n0', 'lead', 'Rebecca Shaw sent a request', 'Roof inspection · 12 min ago', 'l1', 0, 12 / 60],
    ['n1', 'video', 'Lena Fischer recorded a video', 'Ready for your approval · 2h ago', 'v1', 0, 2],
    ['n2', 'suggestion', '2 customers suggested', 'Approve before invitations go out · 5h ago', null, 0, 5],
    ['n3', 'views', "Priya Nair's video hit 1,000 views", 'On Google and your website · 1d ago', 'v2', 1, 24],
    ['n4', 'invite', 'Invitation sent to Tom Hendricks', 'Reminder goes out in 3 days · 2d ago', null, 1, 48],
  ];
  for (const n of N) db.run('INSERT INTO notifications (id, business_id, kind, title, subtitle, ref_id, is_read, created_at) VALUES (?,?,?,?,?,?,?,?)', [n[0], 'b0', n[1], n[2], n[3], n[4], n[5], now - n[6] * HOUR]);

  // ---- connected accounts and publishing
  for (const [p, label] of [['google', 'Hartley Roofing · Manchester'], ['fb', 'Hartley Roofing Ltd'], ['ig', '@hartleyroofing'], ['yt', 'Hartley Roofing']]) {
    db.run('INSERT INTO connected_accounts (business_id, platform_id, label, connected_at) VALUES (?,?,?,?)', ['b0', p, label, now - 20 * DAY]);
  }
  const P = [
    ['p1', 'Priya Nair - quote card', 'Instagram', 'Today, 17:30', 'scheduled', 0], ['p2', 'Aisha Rahman - video clip', 'YouTube', 'Tomorrow, 10:00', 'scheduled', 0],
    ['p3', 'Lena Fischer - story', 'Facebook', 'Fri, 09:00', 'scheduled', 0], ['p4', 'James Carter - quote card', 'Google', '2 days ago', 'published', 14],
    ['p5', 'Priya Nair - video', 'Facebook', '4 days ago', 'published', 52], ['p6', 'Omar Haddad - carousel', 'Instagram', '5 days ago', 'failed', 0],
  ];
  P.forEach((p, i) => db.run('INSERT INTO pub_posts (id, business_id, title, platform, when_text, status, reactions, pos) VALUES (?,?,?,?,?,?,?,?)', [p[0], 'b0', p[1], p[2], p[3], p[4], p[5], i]));

  // ---- billing
  db.run("INSERT INTO billing (business_id, plan_id, status, trial_start, trial_length, billing_email, card_label, stopped, ends_on, posts_used, rewards_used) VALUES ('b0','pro','trial',?,15,'demo@viewrec.com','',0,'',9,2)", [now - 3 * DAY]);
  const money = [['Activation · Visa ending 0002', '$1', 'November 19, 2026', 'paid', 8], ['Activation · Visa ending 1111', '$1', 'November 19, 2026', 'paid', 8.01], ['Activation', '$1', 'November 19, 2026', 'pending', 8.02], ['Activation · Visa ending 1111', '$1', 'November 12, 2026', 'paid', 15]];
  money.forEach((m, i) => db.run('INSERT INTO payments (id, business_id, title, amount, date_text, status, created_at) VALUES (?,?,?,?,?,?,?)', [`pay${i}`, 'b0', m[0], m[1], m[2], m[3], now - m[4] * DAY]));

  // ---- website views for the Insights page: eight weeks, by where they were watched
  const places = ['Google', 'Google', 'Facebook', 'Website', 'Instagram'];
  for (let d = 0; d < 56; d++) {
    const at = now - d * DAY - 2 * HOUR;
    const n = 8 + ((d * 13) % 17) + (d < 14 ? 10 : 0) + Math.floor((56 - d) / 4);
    for (let i = 0; i < n; i++) {
      db.run("INSERT INTO events (business_id, kind, viewer_id, source, at) VALUES ('b0','tview',?,?,?)", [`t_${d}_${i}`, places[(i + d) % 5], at]);
      if (i % 4 !== 3) db.run("INSERT INTO events (business_id, kind, viewer_id, at) VALUES ('b0','tplay',?,?)", [`tp_${d}_${i}`, at]);
    }
    for (let i = 0; i < Math.floor(n / 5); i++) db.run("INSERT INTO events (business_id, kind, viewer_id, at) VALUES ('b0','tlink',?,?)", [`tl_${d}_${i}`, at]);
  }
  void crypto;
}

module.exports = { seedBusiness };
