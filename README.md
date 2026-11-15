# Growmusicians Studio

A private SoundCloud repost planner. The scheduler imports tracks, selects accounts, applies spacing or a template and previews each action. Use the calendar for month and week views. Use the action log for printable proof and CSV export.

## Run locally

1. Install Node.js 24 and run `npm ci`.
2. Run `npm run dev` and open [localhost:3000](http://localhost:3000).
3. Choose **Use sample track** to try the four-step workflow. Preview plans and templates are saved in the current browser. Preview makes no SoundCloud requests.
4. Run `npm run check` and `npm run build` to validate changes.

## Configure the live app

1. Create a GitHub OAuth app for dashboard sign-in. Use `https://app.grooveentertainments.com/api/auth/callback/github` as its callback. Set `OWNER_GITHUB_ID` to your numeric GitHub account ID.
2. In SoundCloud, register `https://app.grooveentertainments.com/auth/soundcloud/callback`. The connected account may differ from the GitHub dashboard account. Connect each SoundCloud account separately.
3. Set `APP_MODE=live` and provision PostgreSQL. Apply migrations using `npm run db:deploy` in an environment with access to your database. For a local database and Redis, run `docker compose up -d`, use `postgresql://growmusicians:growmusicians-local@localhost:5432/growmusicians` and `redis://localhost:6379`, and register matching local callback URLs if testing locally.
4. Enter the values from [.env.example](.env.example) in the appropriate server environment. Generate independent values for `AUTH_SECRET` and `TOKEN_ENCRYPTION_KEY` with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Keep a secure backup of the encryption key to retain access to stored tokens.
5. Import the repository into a dedicated Vercel project and attach `app.grooveentertainments.com`. Apply the DNS record shown in **Settings → Domains** at the domain's DNS provider. Keep the current main domain configuration in place.
6. Run `npm run worker` on an always-on Node.js host with access to the same PostgreSQL database and a persistent Redis instance. Set `SOUNDCLOUD_WRITES=enabled` **on the worker** after confirming your intended workflow and testing the connected account. Use different databases and queue names for separate environments. The worker needs `DATABASE_URL`, `REDIS_URL`, `TOKEN_ENCRYPTION_KEY`, `SOUNDCLOUD_CLIENT_ID` and `SOUNDCLOUD_CLIENT_SECRET`.

## Architecture

```text
Browser → Vercel / Next.js → Auth.js / GitHub
           |           └──→ SoundCloud OAuth, account reads and track resolution
           ↓
      PostgreSQL ←── status and outcomes ─── Node.js worker → SoundCloud writes
           └── due actions ─→ dispatcher ─→ Redis / BullMQ ──┘
```

PostgreSQL stores canonical schedule rows and encrypted SoundCloud tokens. The worker scans due rows into BullMQ with stable job IDs. An associated unrepost becomes eligible only after the worker receives a successful create response for the original repost. Its timer starts from the recorded completion time. The worker observes local action caps and pauses on SoundCloud rate-limit responses. Failed actions appear in the action log and permanent queue failures are sent to a failed-job queue. If a write times out and its outcome is uncertain, check SoundCloud before scheduling the action again.

Live OAuth and writes need testing with an authorized SoundCloud account. SoundCloud's OpenAPI specification currently marks the track unrepost endpoint deprecated. Verify it with your registered app before relying on auto-unrepost. Like, follow, comment, download gates and credit exchange are outside this repost-first release.
