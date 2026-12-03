const express = require('express');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 4000;
const DATA = path.join(__dirname, 'data.json');
const UPLOADS = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

const seed = {
  business: { name: 'Hartley Roofing' },
  script: [
    'They turned up when they said they would,',
    'cleaned up after themselves,',
    'and the roof has been perfect since.',
  ],
  customers: [
    { id: '1', name: 'Sarah Mitchell', job: 'Roof replacement', date: '12 days ago', reason: 'Recent job, replied to your last email', status: 'suggested', token: 'tok_sarah' },
    { id: '2', name: 'Daniel Okafor', job: 'Gutter repair', date: '3 weeks ago', reason: 'Left a 5-star Google review', status: 'suggested', token: 'tok_daniel' },
    { id: '3', name: 'Priya Nair', job: 'Full re-roof', date: '1 month ago', reason: 'Repeat customer', status: 'approved', token: 'tok_priya' },
    { id: '4', name: 'Tom Hendricks', job: 'Chimney flashing', date: '5 weeks ago', reason: 'Recent job', status: 'invited', token: 'tok_tom' },
    { id: '5', name: 'Lena Fischer', job: 'Skylight install', date: '6 weeks ago', reason: 'Referred two neighbours', status: 'recorded', token: 'tok_lena' },
    { id: '6', name: 'Marcus Webb', job: 'Storm damage repair', date: '2 months ago', reason: 'Job went badly - dispute open', status: 'skipped', token: 'tok_marcus' },
  ],
  videos: [],
};
const load = () => (fs.existsSync(DATA) ? JSON.parse(fs.readFileSync(DATA, 'utf8')) : seed);
const save = (d) => fs.writeFileSync(DATA, JSON.stringify(d, null, 2));
if (!fs.existsSync(DATA)) save(seed);

const app = express();
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(UPLOADS));

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS,
    filename: (_r, f, cb) => cb(null, crypto.randomUUID() + (path.extname(f.originalname) || '.mp4')),
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (_r, f, cb) => cb(null, /^video\//.test(f.mimetype)),
});

app.get('/api/health', (_q, r) => r.json({ ok: true }));

/* ---- business side ---- */
app.get('/api/customers', (_q, r) => r.json(load().customers));
app.patch('/api/customers/:id', (q, r) => {
  const d = load();
  const c = d.customers.find((x) => x.id === q.params.id);
  if (!c) return r.status(404).json({ error: 'Not found' });
  const allowed = ['suggested', 'approved', 'invited', 'recorded', 'skipped'];
  if (!allowed.includes(q.body.status)) return r.status(400).json({ error: 'Bad status' });
  c.status = q.body.status;
  save(d);
  r.json(c);
});
app.get('/api/videos', (q, r) => r.json(load().videos));
app.patch('/api/videos/:id', (q, r) => {
  const d = load();
  const v = d.videos.find((x) => x.id === q.params.id);
  if (!v) return r.status(404).json({ error: 'Not found' });
  if (['pending', 'approved', 'published'].includes(q.body.status)) v.status = q.body.status;
  if (Array.isArray(q.body.platforms)) v.platforms = q.body.platforms.map(String);
  save(d);
  r.json(v);
});

/* ---- customer side (opened from the invitation link) ---- */
app.get('/api/invites/:token', (q, r) => {
  const d = load();
  const c = d.customers.find((x) => x.token === q.params.token);
  if (!c || c.status === 'skipped') return r.status(404).json({ error: 'Invalid or expired link' });
  r.json({ business: d.business.name, customer: c.name, script: d.script });
});

app.post('/api/invites/:token/video', upload.single('video'), (q, r) => {
  const d = load();
  const c = d.customers.find((x) => x.token === q.params.token);
  if (!c || c.status === 'skipped') return r.status(404).json({ error: 'Invalid or expired link' });
  if (!q.file) return r.status(400).json({ error: 'A video file is required' });
  let consent;
  try { consent = JSON.parse(q.body.consent || '{}'); } catch { consent = {}; }
  if (!consent.agreed) { fs.unlink(q.file.path, () => {}); return r.status(400).json({ error: 'Consent is required' }); }
  const video = {
    id: 'v_' + crypto.randomUUID().slice(0, 8),
    name: c.name, job: c.job, quote: '', status: 'pending', views: 0, platforms: [],
    duration: q.body.duration || '', hue: '#3b2a6b',
    url: `/uploads/${q.file.filename}`,
    verification: { // how the video was made - shown as "verified capture"
      recordedAt: consent.agreedAt || new Date().toISOString(),
      capturedInApp: true,
      singleSession: !!consent.singleSession,
      platform: consent.platform || 'unknown',
      ip: q.ip,
    },
  };
  d.videos.unshift(video);
  c.status = 'recorded';
  save(d);
  r.status(201).json({ id: video.id });
});

app.use((e, _q, r, _n) => r.status(500).json({ error: e.message || 'Server error' }));
app.listen(PORT, () => console.log(`ViewRec API on :${PORT}`));
