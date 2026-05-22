# Golf Draft Board

Next.js + Socket.IO draft board for Admin, Draft Display, and Captains.

## Local Development

1. Install dependencies:

```bash
npm install
```

2. Create env file:

```bash
cp .env.example .env.local
```

3. Set at least:
- `ADMIN_PASSWORD`
- `ADMIN_SESSION_SECRET`

4. Run:

```bash
npm run dev
```

The app runs on `http://localhost:3002`.

## Production Readiness Notes

- WebSockets are required (`socket.io`).
- SQLite is file-based and must be on persistent storage.
- Player photo uploads are written to disk and must be on persistent storage.

Env vars:

- `ADMIN_PASSWORD` required
- `ADMIN_SESSION_SECRET` required
- `DATA_DIR` optional, defaults to `./data`
- `DB_PATH` optional, overrides exact sqlite file path
- `PUBLIC_UPLOADS_DIR` optional, defaults to `./public/uploads`

## Deploy (Recommended: Railway or Render)

This app is best on a long-running Node host (not serverless functions).

### 1. Push to GitHub

```bash
git add .
git commit -m "Prepare production deployment"
git push origin main
```

### 2. Create service from GitHub repo

- Build command: `npm run build`
- Start command: `npm run start`

`npm run start` uses the platform `PORT` automatically.

### 3. Add persistent storage

Mount persistent disks/volumes for:

- `/app/data` (SQLite DB)
- `/app/public/uploads` (uploaded player photos)

Then set env:

- `DATA_DIR=/app/data`
- `PUBLIC_UPLOADS_DIR=/app/public/uploads`

### 4. Set environment variables

- `ADMIN_PASSWORD=<your-password>`
- `ADMIN_SESSION_SECRET=<long-random-secret>`
- `NODE_ENV=production` (usually set automatically)

### 5. Add custom domain

- Buy domain from registrar (Cloudflare, Namecheap, etc.).
- Add custom domain in hosting provider.
- Create DNS records exactly as provider instructs (typically `CNAME` and a verification `TXT`).
- Wait for SSL to provision.

## Optional: Draft Suspense Audio

If you want suspense music:

- Place file at `public/audio/pick-is-in.mp3`
- Because of browser autoplay rules, the draft page requires user interaction (the Enter Draft gate) before audio can play.
