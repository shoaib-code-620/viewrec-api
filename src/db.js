'use strict';
// SQLite through node-sqlite3-wasm (a plain file on disk, no native build needed).
// The tables below are the ones the mobile-only features add next to the website's own database
// (see section 5 of MOBILE_API.md). When the real backend takes over, these become migrations.
const { Database } = require('node-sqlite3-wasm');
const crypto = require('crypto');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 1, avatar_url TEXT,
  rating REAL NOT NULL DEFAULT 0, testimonials INTEGER NOT NULL DEFAULT 0,
  owner TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '', has_logo INTEGER NOT NULL DEFAULT 0, embeds INTEGER NOT NULL DEFAULT 0, avg_watch INTEGER NOT NULL DEFAULT 72
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'account', password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), refresh_hash TEXT UNIQUE NOT NULL,
  client TEXT NOT NULL DEFAULT 'mobile', platform TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS devices (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), platform TEXT, app_version TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), kind TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '', reviewer TEXT NOT NULL DEFAULT '', rating INTEGER NOT NULL DEFAULT 0,
  duration TEXT NOT NULL DEFAULT '', hue TEXT NOT NULL DEFAULT '#3E94F5', media_url TEXT, thumb_url TEXT,
  is_video INTEGER NOT NULL DEFAULT 0, edits TEXT, status TEXT NOT NULL DEFAULT 'ready',
  views INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_by_business ON posts(business_id, created_at);
CREATE TABLE IF NOT EXISTS likes (post_id TEXT NOT NULL, business_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (post_id, business_id));
CREATE TABLE IF NOT EXISTS saves (post_id TEXT NOT NULL, business_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (post_id, business_id));
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id), business_id TEXT NOT NULL REFERENCES businesses(id),
  author TEXT NOT NULL, text TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_by_post ON comments(post_id, created_at);
CREATE TABLE IF NOT EXISTS follows (follower_id TEXT NOT NULL, followee_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (follower_id, followee_id));
CREATE TABLE IF NOT EXISTS blocks (blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (blocker_id, blocked_id));
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL,
  reason TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stories (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), text TEXT NOT NULL DEFAULT '',
  hue TEXT NOT NULL DEFAULT '#5B3FE0', media_url TEXT, is_video INTEGER NOT NULL DEFAULT 0, edits TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_seen (business_id TEXT NOT NULL, viewer_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (business_id, viewer_id));
CREATE TABLE IF NOT EXISTS highlights (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, title TEXT NOT NULL, hue TEXT NOT NULL DEFAULT '#3E94F5', pos INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS highlight_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, highlight_id TEXT NOT NULL REFERENCES highlights(id),
  text TEXT NOT NULL DEFAULT '', hue TEXT NOT NULL DEFAULT '#3E94F5', media_url TEXT, is_video INTEGER NOT NULL DEFAULT 0, pos INTEGER NOT NULL DEFAULT 0
);
-- One row for each time something was seen or tapped. The Media insights page is counted from these.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, post_id TEXT, kind TEXT NOT NULL,
  viewer_id TEXT, follower INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_business ON events(business_id, at);
-- The business dashboard.
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), name TEXT NOT NULL, job TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'approved',
  created_at INTEGER NOT NULL, sent_at INTEGER, nudges INTEGER NOT NULL DEFAULT 0, token TEXT UNIQUE NOT NULL
);
CREATE INDEX IF NOT EXISTS customers_by_business ON customers(business_id, created_at);
-- A testimonial: a video, a voice recording or a written review, sent from the customer's invitation link.
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), customer_id TEXT, customer_name TEXT NOT NULL, job TEXT NOT NULL DEFAULT '',
  duration TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL DEFAULT '', transcript TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
  views INTEGER NOT NULL DEFAULT 0, hue TEXT NOT NULL DEFAULT '#3b2a6b', platforms TEXT NOT NULL DEFAULT '[]', rating INTEGER NOT NULL DEFAULT 5,
  written INTEGER NOT NULL DEFAULT 0, consent TEXT NOT NULL DEFAULT '[]', template TEXT NOT NULL DEFAULT 'Friendly', capture_verified INTEGER NOT NULL DEFAULT 1,
  capture_signals TEXT NOT NULL DEFAULT '[]', capture_notes TEXT NOT NULL DEFAULT '[]', ai_summary TEXT NOT NULL DEFAULT '',
  media_url TEXT, avatar TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS videos_by_business ON videos(business_id, created_at);
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), name TEXT NOT NULL, service TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new', phone TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lead_messages (
  id TEXT PRIMARY KEY, lead_id TEXT NOT NULL REFERENCES leads(id), sender TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text', text TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '', url TEXT, size INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'sent',
  edited INTEGER NOT NULL DEFAULT 0, my_reaction TEXT, their_reaction TEXT, created_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS lead_messages_by_lead ON lead_messages(lead_id, created_at);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), kind TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT NOT NULL DEFAULT '',
  ref_id TEXT, is_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS connected_accounts (business_id TEXT NOT NULL, platform_id TEXT NOT NULL, label TEXT NOT NULL, connected_at INTEGER NOT NULL, PRIMARY KEY (business_id, platform_id));
CREATE TABLE IF NOT EXISTS pub_posts (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, title TEXT NOT NULL, platform TEXT NOT NULL, when_text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'scheduled',
  reactions INTEGER NOT NULL DEFAULT 0, pos INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS automation_settings (business_id TEXT PRIMARY KEY, settings TEXT NOT NULL);
-- What each automation did, shown to the business as its activity log. ref is the customer, lead or video it was about.
CREATE TABLE IF NOT EXISTS automation_log (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, ref TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS automation_log_by_business ON automation_log(business_id, created_at);
CREATE TABLE IF NOT EXISTS billing (
  business_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL DEFAULT 'pro', status TEXT NOT NULL DEFAULT 'trial', trial_start INTEGER NOT NULL, trial_length INTEGER NOT NULL DEFAULT 15,
  billing_email TEXT NOT NULL DEFAULT '', card_label TEXT NOT NULL DEFAULT '', stopped INTEGER NOT NULL DEFAULT 0, ends_on TEXT NOT NULL DEFAULT '',
  posts_used INTEGER NOT NULL DEFAULT 0, rewards_used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, title TEXT NOT NULL, amount TEXT NOT NULL, date_text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'paid', created_at INTEGER NOT NULL
);
-- The website tools.
CREATE TABLE IF NOT EXISTS gallery_folders (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gallery_items (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0,
  folder_id TEXT, url TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bundles (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, last_sent INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bundle_members (bundle_id TEXT NOT NULL, customer_id TEXT NOT NULL, PRIMARY KEY (bundle_id, customer_id));
CREATE TABLE IF NOT EXISTS bundle_sends (id TEXT PRIMARY KEY, bundle_id TEXT NOT NULL, business_id TEXT NOT NULL, subject TEXT NOT NULL, sent INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, questions TEXT NOT NULL DEFAULT '[]', is_default INTEGER NOT NULL DEFAULT 0, pos INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS verification (business_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'none');
CREATE TABLE IF NOT EXISTS verification_docs (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS review_requests (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL);
-- A personal review link the business sent to a customer. opened_at is set when the customer opens it, reviewed_at when they leave a review.
CREATE TABLE IF NOT EXISTS review_links (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL, token TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, opened_at INTEGER, reviewed_at INTEGER);
CREATE TABLE IF NOT EXISTS referred (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, credit_cents INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS video_settings (business_id TEXT PRIMARY KEY, subtitles INTEGER NOT NULL DEFAULT 0, watermark INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS embeds (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL, layout TEXT NOT NULL, count INTEGER NOT NULL, created_at INTEGER NOT NULL);
-- Website access the business sent so our team can set an embed up. The login is stored encrypted and is never sent back to any app.
CREATE TABLE IF NOT EXISTS embed_access (id TEXT PRIMARY KEY, embed_id TEXT NOT NULL, business_id TEXT NOT NULL, host TEXT NOT NULL, site TEXT NOT NULL, login_enc TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'received', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS support_messages (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, sender TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text', text TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '', url TEXT, size INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sent', edited INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS two_factor (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS workspace_members (user_id TEXT NOT NULL, business_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'Member', PRIMARY KEY (user_id, business_id));
CREATE TABLE IF NOT EXISTS marketing_sends (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, subject TEXT NOT NULL, audience TEXT NOT NULL, sent INTEGER NOT NULL, at INTEGER NOT NULL);
`;

const uid = (p) => `${p}_${crypto.randomBytes(5).toString('hex')}`;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const h = crypto.scryptSync(String(pw), salt, 32);
  const b = Buffer.from(hash, 'hex');
  return b.length === h.length && crypto.timingSafeEqual(h, b);
}

const HOUR = 3600 * 1000, DAY = 24 * HOUR;

function seed(db) {
  const now = Date.now();
  const B = [
    ['b0', '@hartleyroofing', 'Hartley Roofing', 'Home & Trades', 'Family roofers. Fixed prices, tidy crews and a guarantee on every roof.', 4.9, 14],
    ['b1', '@brightsidedental', 'Brightside Dental', 'Health & Medical', 'Friendly family dentists.', 4.9, 22],
    ['b2', '@northgateautos', 'Northgate Autos', 'Automotive', 'An honest garage. Quote first, no surprises.', 4.8, 9],
    ['b3', '@greenleafgardens', 'Green Leaf Landscaping', 'Home & Trades', 'Gardens that look like a magazine.', 4.9, 17],
    ['b4', '@willowandco', 'Willow & Co Interiors', 'Property & Real Estate', 'Interiors and lettings.', 4.6, 6],
    ['b5', '@summitfitness', 'Summit Fitness', 'Beauty & Wellness', 'Coaching that cares about your progress.', 4.9, 31],
    ['b6', '@harbourplumbing', 'Harbour Plumbing', 'Home & Trades', '24/7 emergency plumbers.', 4.8, 12],
    ['b7', '@emberkitchen', 'Ember Kitchen', 'Food & Restaurants', 'Slow-cooked food over open fire.', 4.9, 40],
    ['b8', '@atlasmovers', 'Atlas Movers', 'Logistics & Transport', 'Careful house moves, zero breakages.', 4.7, 8],
    ['b9', '@clearviewwindows', 'Clearview Windows', 'Construction', 'Double glazing, fitted in an afternoon.', 4.6, 7],
  ];
  for (const b of B) db.run('INSERT INTO businesses (id, handle, name, category, about, rating, testimonials) VALUES (?,?,?,?,?,?,?)', b);
  db.run('INSERT INTO users (id, business_id, email, name, role, password_hash) VALUES (?,?,?,?,?,?)', ['u1', 'b0', 'demo@viewrec.com', 'Hartley Roofing', 'account', hashPassword('password')]);
  db.run('INSERT INTO users (id, business_id, email, name, role, password_hash) VALUES (?,?,?,?,?,?)', ['u2', 'b1', 'dental@viewrec.com', 'Brightside Dental', 'account', hashPassword('password')]);

  // [id, business, reviewer, caption, duration, rating, views, hue, hours ago]
  const P = [
    ['r1', 'b1', 'Emma Clarke', 'Painless, friendly and they explained every step. My daughter actually asked to go back! #5stars #brightside #health', '0:48', 5, 3200, '#3E94F5', 2],
    ['r2', 'b2', 'Liam Foster', 'Quoted £280, charged £280. Car back a day early. Honest garage at last. #5stars #northgate #automotive', '1:02', 5, 1800, '#FF6B5E', 5],
    ['r3', 'b3', 'Chloe Bennett', 'Our garden looks like a magazine now. Tidy crew, and they took all the rubbish away. #5stars #green #home', '1:15', 5, 5400, '#0F9F78', 9],
    ['r4', 'b0', 'Lena Fischer', 'They turned up when they said they would, cleaned up after themselves, and the roof has been perfect since. #5stars #hartley #home', '1:48', 5, 2100, '#0A2E66', 26],
    ['r5', 'b4', 'Hannah Price', 'They found us the perfect flat in a week and handled every bit of paperwork. #4stars #willow #property', '0:55', 4, 960, '#8CC3FF', 30],
    ['r6', 'b5', 'Jack Turner', 'Lost 9kg in three months. The coaches genuinely care about your progress. #5stars #summit #beauty', '1:10', 5, 4100, '#0847A0', 40],
    ['r7', 'b6', 'Olivia Grant', 'Fixed a leak at 9pm on a Sunday. Absolute lifesaver, and a fair price too. #5stars #harbour #home', '0:41', 5, 2600, '#1F4A5C', 52],
    ['r8', 'b7', 'Noah Hughes', "Best birthday dinner we've ever had. The staff made it feel really special. #5stars #ember #food", '0:52', 5, 7300, '#F2A100', 70],
    ['r9', 'b8', 'Grace Morgan', 'Moved a three-bed house in one day with zero breakages. Brilliant team. #5stars #atlas #logistics', '1:20', 5, 1500, '#3F3A2A', 90],
    ['r10', 'b9', 'Ethan Cole', 'The house is warmer and so much quieter. Fitted in a single afternoon. #4stars #clearview #construction', '0:59', 4, 1100, '#2A5C3F', 120],
  ];
  for (const p of P) {
    db.run('INSERT INTO posts (id, business_id, kind, caption, reviewer, rating, duration, hue, is_video, views, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [p[0], p[1], 'testimonial', p[3], p[2], p[5], p[4], p[7], 1, p[6], now - p[8] * HOUR]);
  }
  // Two more posts from the demo business, so its profile and Insights have more than one post.
  db.run("INSERT INTO posts (id, business_id, kind, caption, rating, duration, hue, is_video, views, created_at) VALUES ('p11','b0','post','Skylight install, finished today. #hartley #home',0,'','#F2A100',0,640,?)", [now - 50 * HOUR]);
  db.run("INSERT INTO posts (id, business_id, kind, caption, rating, duration, hue, is_video, views, created_at) VALUES ('p12','b0','reel','A day on the roof with the crew. #hartley #team',0,'0:34','#1FC9A4',1,980,?)", [now - 75 * HOUR]);
  P.push(['p11', 'b0'], ['p12', 'b0']);
  // Likes come from businesses (here the ten sample ones), so every count on the feed is a real count of rows.
  for (const p of P) {
    for (let i = 0; i < 10; i++) {
      const who = `b${i}`;
      if (who !== p[1] && (i + p[0].length) % 3 !== 0) db.run('INSERT OR IGNORE INTO likes (post_id, business_id, created_at) VALUES (?,?,?)', [p[0], who, now - i * HOUR]);
    }
  }
  const C = [
    ['c1', 'r1', 'b2', 'Sophie Walker', 'This is exactly what I was looking for, thank you for sharing!', 2],
    ['c2', 'r1', 'b3', 'Daniel Rhodes', 'Used them last year too. Totally agree.', 5],
    ['c3', 'r1', 'b5', 'Maya Collins', 'Great to see real customers talking. Following!', 24],
    ['c4', 'r4', 'b1', 'Brightside Dental', 'Lovely to see this, well done team.', 3],
    ['c5', 'r4', 'b3', 'Green Leaf Landscaping', 'Hartley did our shed roof too. Recommended.', 8],
  ];
  for (const c of C) db.run('INSERT INTO comments (id, post_id, business_id, author, text, created_at) VALUES (?,?,?,?,?,?)', [c[0], c[1], c[2], c[3], c[4], now - c[5] * HOUR]);

  // b0 (the demo account) follows b1 and b3; b1 and b3 follow b0 back, and a few others follow b0.
  const F = [['b0', 'b1'], ['b0', 'b3'], ['b1', 'b0'], ['b3', 'b0'], ['b2', 'b0'], ['b5', 'b0'], ['b7', 'b0'], ['b2', 'b1'], ['b5', 'b1'], ['b6', 'b3']];
  for (const f of F) db.run('INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)', [f[0], f[1], now - DAY]);

  const S = [
    ['b1', 'New patients welcome this month', '#3E94F5', 2], ['b1', 'Meet Dr. Hall and the team', '#0F9F78', 5],
    ['b2', 'Free winter check this week', '#FF6B5E', 1],
    ['b3', 'Before and after: Elm Road garden', '#0F9F78', 3], ['b3', 'Spring bookings are open', '#0A2E66', 6], ['b3', 'Our crew at work', '#F2A100', 9],
    ['b7', "Tonight's special: slow-cooked lamb", '#F2A100', 0.5],
    ['b5', '6am class is back', '#0847A0', 8], ['b6', '24/7 emergency line', '#1F4A5C', 11], ['b9', 'New double glazing range', '#2A5C3F', 14],
  ];
  S.forEach((s, i) => db.run('INSERT INTO stories (id, business_id, text, hue, created_at) VALUES (?,?,?,?,?)', [`s${i + 1}`, s[0], s[1], s[2], now - s[3] * HOUR]));
  for (const b of ['b5', 'b6', 'b9']) db.run('INSERT INTO story_seen (business_id, viewer_id, seen_at) VALUES (?,?,?)', [b, 'b0', now]);

  const H = [
    ['h1', 'b0', 'Reviews', '#3E94F5', [['Five stars from Lena Fischer', '#3E94F5'], ['"Perfect roof, tidy crew"', '#0A2E66']]],
    ['h2', 'b0', 'Our team', '#1FC9A4', [['Meet the crew', '#1FC9A4'], ['Morning briefing', '#0F9F78']]],
    ['h3', 'b0', 'Before and after', '#FF6B5E', [['Skylight install, before', '#FF6B5E'], ['Skylight install, after', '#F2A100']]],
  ];
  H.forEach((h, i) => {
    db.run('INSERT INTO highlights (id, business_id, title, hue, pos) VALUES (?,?,?,?,?)', [h[0], h[1], h[2], h[3], i]);
    h[4].forEach((it, k) => db.run('INSERT INTO highlight_items (highlight_id, text, hue, pos) VALUES (?,?,?,?)', [h[0], it[0], it[1], k]));
  });

  // Ninety days of activity for the demo business, so Insights has something to show. Repeatable: a fixed formula, no randomness.
  const sources = ['Reels', 'Explore', 'Profile', 'Feed'];
  for (let d = 0; d < 90; d++) {
    const at = now - d * DAY - 3 * HOUR;
    const reach = 40 + ((d * 37) % 90) + (d < 30 ? 30 : 0);
    for (let i = 0; i < reach; i++) {
      db.run('INSERT INTO events (business_id, post_id, kind, viewer_id, follower, source, at) VALUES (?,?,?,?,?,?,?)',
        ['b0', ['r4', 'p11', 'p12'][(i + d) % 3], 'view', `v_${d}_${i}`, i % 100 < 38 ? 1 : 0, sources[(i + d) % 4], at]);
    }
    for (let i = 0; i < Math.floor(reach / 8); i++) db.run('INSERT INTO events (business_id, kind, viewer_id, at) VALUES (?,?,?,?)', ['b0', 'profile_visit', `p_${d}_${i}`, at]);
    for (let i = 0; i < Math.floor(reach / 30); i++) db.run('INSERT INTO events (business_id, kind, viewer_id, at) VALUES (?,?,?,?)', ['b0', 'link_tap', `l_${d}_${i}`, at]);
    for (let i = 0; i < Math.floor(reach / 20); i++) db.run('INSERT INTO events (business_id, post_id, kind, viewer_id, at) VALUES (?,?,?,?,?)', ['b0', 'r4', 'share', `s_${d}_${i}`, at]);
    if (d % 3 === 0) db.run('INSERT INTO events (business_id, kind, viewer_id, at) VALUES (?,?,?,?)', ['b0', 'unfollow', `u_${d}`, at]);
  }

  require('./seed_business').seedBusiness(db, now);
}

function seedToolsOnce(db) {
  if (db.get('SELECT 1 x FROM templates LIMIT 1')) return;
  db.exec('BEGIN');
  try { require('./seed_tools').seedTools(db, Date.now()); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function openDb(file = ':memory:') {
  const db = new Database(file);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  if (!db.get('SELECT 1 x FROM businesses LIMIT 1')) {
    // One transaction: thousands of sample rows are written at once instead of one disk write for each.
    db.exec('BEGIN');
    try {
      seed(db);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  seedToolsOnce(db);
  require('./seed_testers').seedTestersOnce(db); // ten test accounts, added once
  return db;
}

module.exports = { openDb, uid, hashPassword, checkPassword, HOUR, DAY };
