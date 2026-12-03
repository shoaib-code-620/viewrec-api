# ViewRec mobile API (v2)

The backend the mobile app can run on **now**, before the website has an API. It has two parts:

1. **The mobile-only features:** sign-in, the Media tab, Media insights, device tokens and the customer's avatar choice.
2. **The business dashboard:** everything the app's business screens read and write. It is a stand-in for the website backend, with its own database.

| Area | Endpoints (all under `/api/v1`) |
| --- | --- |
| Sign in | `POST /auth/login`, `/auth/refresh` (the refresh token changes every time), `/auth/logout`, `GET /meta` |
| Home | `GET /overview` (numbers counted from real rows, plus the Get started checklist fields) |
| Customers | `GET`, `POST /customers`; `PATCH`, `DELETE /customers/:id`; `POST /customers/:id/remind` |
| Testimonials | `GET /videos`; `PATCH /videos/:id` (status, places, transcript) |
| Leads | `GET /leads`; `PATCH /leads/:id`; messages: `GET`, `POST /leads/:id/messages`, `PATCH`, `DELETE /leads/:id/messages/:mid`, `PUT`, `DELETE .../reaction`, `POST /leads/:id/messages/attachment`, `POST /leads/:id/calls` |
| Notifications | `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all` |
| Insights | `GET /insights` (eight weeks of views), `GET /insights/media?days=7|30|90` |
| Publishing and accounts | `GET /posts`; `GET /accounts`, `PUT`, `DELETE /accounts/:platform` |
| Settings | `GET`, `PUT /automations`; `GET`, `PUT /profile` |
| Billing | `GET /billing`; `PUT /billing/plan`; `POST /billing/stop`, `/billing/resume`; `POST`, `DELETE /billing/card` (only the brand and last four digits are kept) |
| Media tab | `GET /feed`, `GET /stories`, `POST /posts`, likes, saves, comments, follows, profiles, reports, blocks |
| Push | `POST /devices`, `DELETE /devices/:token` |
| Customer side | `GET /public/invites/:token`; `POST /public/invites/:token/video` (keeps the chosen avatar); `POST /public/invites/:token/written` |

The request and response shapes are the ones in `viewrec_flutter/MOBILE_API.md` and the app's own models.

## Run it

```
npm install
npm start            # http://localhost:4000, data in viewrec.db
npm test             # 29 tests, uses a throwaway in-memory database
```

Environment variables: `PORT`, `DB_FILE` (default `viewrec.db`), `JWT_SECRET` (set a long random value in production),
`PUBLIC_URL` (the address phones use to reach uploaded files, for example `https://api.example.com`), `ACCESS_TTL` (seconds an access token lives, default 900).

## Use it from the app

Build the app with the server's address. The phone and the computer must be on the same network, and Windows may ask to allow Node through the firewall (allow it on private networks).

```
flutter build apk --release --dart-define=API_URL=http://<your-computer-address>:4000
```

- `API_URL` points every business screen at this server. The website tools (gallery, contact bundles, calendar, templates, verification, review requests, referrals, video settings, embeds, support chat, security, workspaces and marketing email) are in `src/tools.js` and work against this server too. Nothing is sent: emails and messages are only counted and recorded.
- `MOBILE_API_URL` (instead of `API_URL`) points only sign-in, Media and Media insights here and keeps everything else as sample data.
- `WEBSITE_URL` sends the customer's recording to the website's own endpoints.

Sample logins (sample data is added the first time the database is created):
`demo@viewrec.com` / `password` (Hartley Roofing, with customers, testimonials, leads and more) and `dental@viewrec.com` / `password` (Brightside Dental, empty).
The sample invitation links are `tok_sarah`, `tok_daniel`, `tok_priya`, `tok_tom` and `tok_lena` (`tok_marcus` is skipped).

Ten test accounts for internal testing (added once, when the server starts): `test01@viewrec.com` to `test10@viewrec.com`, all with the password `password`.
Each has its own business name (Oakridge Plumbing & Heating, Bright Smile Orthodontics, Redwood Roofing Co, Lumen Electrical Services, Maple Lane Bakery,
Peak Performance Physio, Silverline Cleaning, Harbour View Estate Agents, Urban Cuts Barbers, Northern Lights Photography), four customers, three testimonials,
two requests, a review request and two notifications. Verification differs: test01, 02, 06 and 08 are verified, 03, 07 and 10 are waiting, and the rest have not started.


## What it does for safety

- A signed-in user is needed for everything except the customer's invitation. Passwords are stored with scrypt. After 5 wrong tries in a minute the login answers 429.
- Every business query is limited to the signed-in business. Another business gets 404 for an id that is not its own.
- Uploaded files are checked by what they are (photo or video), not by their name.
- A card is checked, then only its brand and last four digits are kept. The number and the security code are never stored or sent back.
- Errors come back as `{ "error": "...", "code": "..." }`, the shape the app already shows.

## What it does NOT do (it is a stand-in)

- **Nothing leaves the server:** texts, emails and WhatsApp are recorded, not sent. Reminders only count up.
- **No real payments:** plan changes and the card are recorded. There is no hosted payment page yet.
- **No AI:** no scripts, no captions from voice.
- **No social posting:** nothing is published to Facebook, Instagram and the others.
- **No video processing:** videos are stored as sent (no poster picture, no conversion, no length check).
- **Its own database:** it does not show the website's real customers. SQLite in one file through `node-sqlite3-wasm`.
- Push messages are not sent, and there is no staff screen for reports.
- One server, one process. If it is stopped by killing it, a leftover `viewrec.db.lock` folder is removed on the next start.

`legacy-server.js` is the very first prototype. It is kept for reference: `npm run legacy`.


## Deploy on Render (companion server for the live app)

This server runs next to the website, not instead of it. The app keeps using `https://viewrec.com` for everything the website has, and uses this server only for the
mobile-only features (Media tab, review templates, verification, review links and requests, referrals, video settings, embeds).

How the sign-in works: the person signs in on the website as usual. The app sends that same token to this server too. This server asks the website
(`GET /api/v1/me`, with that token) who it belongs to, remembers the answer for a minute, and creates a matching empty account here the first time. No password is
ever stored here, and a token the website refuses is refused here. Turned on by `UPSTREAM_API`.

1. Put `viewrec-api` in its own GitHub repository (not the iOS one).
2. On render.com: New > Blueprint > pick that repository. `render.yaml` creates the service, a 2 GB disk at `/data`, and the secrets (`JWT_SECRET`, `EMBED_ACCESS_KEY`).
   The plan must be paid (Starter): the free plan sleeps and has no disk, so the database and uploads would be lost.
3. After the first deploy, set `PUBLIC_URL` to the address Render shows (for example `https://viewrec-mobile-api.onrender.com`) so uploaded files get correct links.
4. Check `https://<address>/api/health` answers `{"ok":true}`.
5. Build the app with both addresses:

```
flutter build apk --release --split-per-abi --target-platform android-arm64 --dart-define=API_URL=https://viewrec.com --dart-define=COMPANION_URL=https://<address> --dart-define=DUMMY_LOGIN=false
```

To go back to the website only (once its team has built these endpoints), leave `COMPANION_URL` out. Nothing else changes.

Back up `/data/viewrec.db` regularly (Render disk snapshots, or copy the file). Customers' hosting passwords for embeds are encrypted with `EMBED_ACCESS_KEY`: keep that value safe, because losing it makes the stored logins unreadable.
