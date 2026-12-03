'use strict';
// Sample data for the website tools of the demo business (b0, Hartley Roofing).
const HOUR = 3600 * 1000, DAY = 24 * HOUR;

function seedTools(db, now) {
  // templates
  const T = [
    ['t1', 'Roof job', ['What did we do for you?', 'How was the team on the day?', 'Would you recommend us?'], 1],
    ['t2', 'Quick thanks', ['How was your experience with us?'], 0],
    ['t3', 'Repeat customer', ['What brought you back to us?', 'What would you tell a neighbour?'], 0],
  ];
  T.forEach((t, i) => db.run('INSERT INTO templates (id, business_id, name, questions, is_default, pos) VALUES (?,?,?,?,?,?)', [t[0], 'b0', t[1], JSON.stringify(t[2]), t[3], i]));

  // gallery
  db.run("INSERT INTO gallery_folders (id, business_id, name) VALUES ('f1','b0','Roof jobs'), ('f2','b0','Team photos')");
  db.run("INSERT INTO gallery_items (id, business_id, name, kind, bytes, folder_id, url, created_at) VALUES ('g1','b0','Skylight install.mp4','video',50331648,'f1',NULL,?), ('g2','b0','Crew on site.jpg','image',2411724,'f2',NULL,?), ('g3','b0','Insurance certificate.pdf','document',182272,NULL,NULL,?)",
    [now - 3 * DAY, now - 9 * DAY, now - 40 * DAY]);

  // contact bundles start empty: a bundle needs 10 to 20 customers, and the demo business has six.

  // verification, review requests, referrals, video settings, embeds
  db.run("INSERT INTO verification (business_id, status) VALUES ('b0','verified')");
  db.run("INSERT INTO verification_docs (id, business_id, name, status, created_at) VALUES ('d1','b0','Insurance certificate.pdf','approved',?)", [now - 40 * DAY]);
  db.run("INSERT INTO review_requests (id, business_id, name, email, message, status, created_at) VALUES ('a1','b0','Tom Harding','tom@example.com','I would like to leave a review.','pending',?), ('a2','b0','Ayesha Khan','ayesha@example.com','Your team fixed our roof last week.','pending',?)", [now - 2 * HOUR, now - 20 * HOUR]);
  db.run("INSERT INTO referred (id, business_id, name, status, credit_cents, created_at) VALUES ('rf1','b0','Brightside Dental','paid',4900,?), ('rf2','b0','Northgate Autos','signed up',0,?)", [now - 14 * DAY, now - 3 * DAY]);
  db.run("INSERT INTO video_settings (business_id, subtitles, watermark) VALUES ('b0',1,1)");
  db.run("INSERT INTO embeds (id, business_id, name, layout, count, created_at) VALUES ('e1','b0','Home page wall','wall',6,?)", [now - 10 * DAY]);
  db.run("UPDATE businesses SET embeds = 1 WHERE id = 'b0'");

  // support chat (customer = the ViewRec team)
  db.run("INSERT INTO support_messages (id, business_id, sender, kind, text, status, created_at) VALUES ('sm1','b0','business','text','Hi, how do I add my logo to the invitations?','read',?), ('sm2','b0','customer','text','Hi Jordan. Open Settings, then Branding, and upload your logo there. It shows on invitations on Pro.','read',?)",
    [now - 2 * DAY, now - 2 * DAY + 20 * 60000]);

  // two-step sign-in and workspaces
  db.run("INSERT INTO two_factor (user_id, enabled) VALUES ('u1', 0)");
  db.run("INSERT INTO workspace_members (user_id, business_id, role) VALUES ('u1','b1','Member'), ('u2','b0','Member')");
}

module.exports = { seedTools };
