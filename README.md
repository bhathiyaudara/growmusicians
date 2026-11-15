# Growmusicians Studio

A private SoundCloud scheduler for reposts, auto-unreposts, likes, comments, and follows. The Media step looks up public track links and searches SoundCloud as you type. The scheduler lets you select accounts, set spacing, and preview each action. Choose a time zone in Settings, Calendar, or Action Log. The browser remembers your choice, and scheduled actions are stored in UTC. Use the calendar for month and week views. Use the action log for printable proof and CSV export. In production, saving a schedule starts a Vercel Workflow for each selected account with planned actions. It waits for the due times and runs those actions automatically.

## Run locally

1. Install Node.js 24 and run `npm ci`.
2. Run `npm run dev` and open [localhost:3000](http://localhost:3000).
3. Choose **Use sample track** to try the four-step workflow. Preview plans are saved in the current browser. Preview makes no SoundCloud requests.
4. Run `npm run check` and `npm run build` to validate changes.

## Configure the live app

1. In SoundCloud, register `https://app.grooveentertainments.com/auth/soundcloud/callback`. This callback handles both dashboard sign-in and additional connections.
2. Sign in with **Continue with SoundCloud**. The first authorization creates your workspace and connects that account. Use **Accounts → Connect SoundCloud** to add another account after signing in.
3. Set `APP_MODE=live` and provision PostgreSQL. Apply migrations using `npm run db:deploy` in an environment with access to your database. For a local database and Redis, run `docker compose up -d`, use `postgresql://growmusicians:growmusicians-local@localhost:5432/growmusicians` and `redis://localhost:6379`, and register matching local callback URLs if testing locally.
4. Enter the values from [.env.example](.env.example) in the appropriate server environment. Generate independent values for `AUTH_SECRET` and `TOKEN_ENCRYPTION_KEY` with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Keep a secure backup of the encryption key to retain access to stored tokens.
5. Import the repository into a dedicated Vercel project and attach `app.grooveentertainments.com`. Apply the DNS record shown in **Settings → Domains** at the domain's DNS provider. Keep the current main domain configuration in place.
6. For a self-hosted deployment, run `npm run worker` on an always-on Node.js host with access to the same PostgreSQL database and persistent Redis. Use one execution backend for each database. Set `SOUNDCLOUD_WRITES=enabled` **on the worker** after confirming your intended workflow and testing the connected account. Use different databases and queue names for separate environments. The worker needs `DATABASE_URL`, `REDIS_URL`, `TOKEN_ENCRYPTION_KEY`, `SOUNDCLOUD_CLIENT_ID` and `SOUNDCLOUD_CLIENT_SECRET`.

## Architecture

```text
Browser → Vercel / Next.js → Auth.js session
           |           └──→ SoundCloud OAuth, account reads and track resolution
           ↓                                 ↓
      PostgreSQL ←── status and outcomes ─── Vercel Workflow → SoundCloud writes
```

PostgreSQL stores canonical schedule rows and encrypted SoundCloud tokens. Production Vercel Workflows wait until the due time and call the shared action executor. On self-hosted installations, the worker scans due rows into BullMQ with stable job IDs. An associated unrepost becomes eligible only after the worker receives a successful create response for the original repost. Its timer starts from the recorded completion time. The worker observes local action caps and pauses on SoundCloud rate-limit responses. Failed actions appear in the action log and permanent queue failures are sent to a failed-job queue. If a write times out and its outcome is uncertain, check SoundCloud before scheduling the action again.

Live OAuth and writes need testing with an authorized SoundCloud account. SoundCloud's OpenAPI specification currently marks the track unrepost endpoint deprecated. Verify it with your registered app before relying on auto-unrepost. Settings lets you choose actions and review exact comment text before saving. Follows target track uploaders. Remove duplicates checks completed repost history for the same account and track. Download gates and credit exchange are outside the scheduler.
