'use strict';
const path = require('path');
const { createApp } = require('./src/app');
const fs = require('fs');
const PORT = process.env.PORT || 4000;
const dbFile = process.env.DB_FILE || path.join(__dirname, 'viewrec.db');
// The database library keeps a lock folder next to the file. If the server was killed instead of stopped, it stays behind.
try { fs.rmSync(`${dbFile}.lock`, { recursive: true, force: true }); } catch { /* nothing to clear */ }
if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  console.error('Set JWT_SECRET to a long random value (32+ characters) before running in production.');
  process.exit(1);
}
const app = createApp({ dbFile });
app.listen(PORT, () => console.log(`ViewRec mobile API on :${PORT}`));
// The automations (follow-ups, delayed invitations, lead replies, weekly summary) are checked once a minute.
setInterval(() => { try { app.runAutomations(); } catch (e) { console.error('automations:', e.message); } }, 60 * 1000).unref();
