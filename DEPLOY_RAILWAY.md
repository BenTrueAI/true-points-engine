# Deploying TruePoints Engine on Railway

Step-by-step guide to get the points engine running on Railway in under 10 minutes.

---

## What You'll Get

- Live API at `https://truepoints-production-XXXX.up.railway.app`
- Managed PostgreSQL with automatic backups
- Auto-deploy on git push
- Logs, metrics, and health monitoring built in
- Starts at ~$5/mo (usage-based)

---

## Step 1 — Create a Railway Account

1. Go to [railway.com](https://railway.com) and sign up (GitHub login is fastest)
2. You get $5 free trial credit — enough to run this for weeks

---

## Step 2 — Create a New Project

**Option A: Deploy from GitHub (recommended)**

1. Push the `truepoints` folder to a GitHub repo:
   ```bash
   cd truepoints
   git init
   git add .
   git commit -m "TruePoints Engine v1.0"
   git remote add origin https://github.com/trueai/truepoints-engine.git
   git push -u origin main
   ```
2. In Railway dashboard → **New Project** → **Deploy from GitHub repo**
3. Select your repo → Railway detects the Dockerfile automatically

**Option B: Deploy without GitHub (CLI)**

1. Install Railway CLI:
   ```bash
   npm install -g @railway/cli
   ```
2. Login and init:
   ```bash
   railway login
   cd truepoints
   railway init
   ```
3. Deploy:
   ```bash
   railway up
   ```

---

## Step 3 — Add PostgreSQL

1. In your Railway project dashboard, click **+ New** → **Database** → **PostgreSQL**
2. Railway automatically creates a `DATABASE_URL` variable and links it to your service
3. That's it — no manual connection string needed

**Verify the link:**
- Click on your service (the Node app)
- Go to **Variables** tab
- You should see `DATABASE_URL` already populated with something like:
  ```
  postgresql://postgres:xxxx@roundhouse.proxy.rlwy.net:12345/railway
  ```

---

## Step 4 — Set Environment Variables

In your Railway service → **Variables** tab, add these:

| Variable | Value | Required |
|----------|-------|----------|
| `PORT` | `3001` | Yes |
| `NODE_ENV` | `production` | Yes |
| `DYNAMIC_ENVIRONMENT_ID` | Your ID from [app.dynamic.xyz/dashboard](https://app.dynamic.xyz/dashboard/developer) | Yes |
| `AUTH_JWT_SECRET` | Any strong random string (32+ chars) | Yes |
| `ADMIN_API_KEY` | Any strong random string for admin endpoints | Yes |
| `APP_BASE_URL` | `https://app.true.trading` | Yes |
| `CORS_ORIGINS` | `https://app.true.trading,http://localhost:3000` | Yes |
| `PAYOUT_CRON` | `0 0 * * 1` | No (default: Monday 00:00 UTC) |
| `SWAP_TIERED_ENABLED` | `false` | No (default: flat model) |
| `JUPITER_API_URL` | `https://quote-api.jup.ag/v6` | No (has default) |
| `JUPITER_PRICE_URL` | `https://price.jup.ag/v6` | No (has default) |
| `RAYDIUM_API_URL` | `https://transaction-v1.raydium.io` | No (has default) |

**Quick way:** Click **RAW Editor** in the Variables tab and paste:

```env
PORT=3001
NODE_ENV=production
DYNAMIC_ENVIRONMENT_ID=your-env-id-here
AUTH_JWT_SECRET=generate-a-random-string-here
ADMIN_API_KEY=generate-another-random-string
APP_BASE_URL=https://app.true.trading
CORS_ORIGINS=https://app.true.trading,http://localhost:3000
PAYOUT_CRON=0 0 * * 1
SWAP_TIERED_ENABLED=false
```

> **Note:** `DATABASE_URL` is already set automatically by the PostgreSQL plugin. Don't override it.

---

## Step 5 — Deploy

If you used GitHub, Railway deploys automatically when you push. If using CLI:

```bash
railway up
```

Watch the build logs in Railway dashboard. You should see:

```
✓ Building Docker image...
✓ Running migrations...
✓ Server started on port 3001
✓ Cron jobs scheduled
```

---

## Step 6 — Verify It's Running

Railway gives you a public URL. Find it in **Settings** → **Networking** → **Generate Domain**.

Test the health endpoint:

```bash
curl https://your-app.up.railway.app/health
```

Expected response:
```json
{ "status": "ok", "uptime": 42, "timestamp": "2026-02-08T15:00:00Z" }
```

Test the full API:

```bash
# Seed test data (run once)
railway run node dist/scripts/seed.js

# Check leaderboard (no auth needed for quick test)
curl https://your-app.up.railway.app/api/points/leaderboard
```

---

## Step 7 — Connect Your Frontend

In your TrueAI frontend, set the API base URL:

```typescript
// .env or config
NEXT_PUBLIC_POINTS_API=https://your-app.up.railway.app

// In your code
const POINTS_API = process.env.NEXT_PUBLIC_POINTS_API;

// Example: auto check-in on login
const { authToken } = useDynamicContext();

await fetch(`${POINTS_API}/api/points/checkin`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${authToken}` },
});

// Load dashboard
const res = await fetch(`${POINTS_API}/api/points/dashboard`, {
  headers: { Authorization: `Bearer ${authToken}` },
});
const { data } = await res.json();
```

---

## Day-to-Day Operations

### View Logs

Railway dashboard → click your service → **Logs** tab. Or via CLI:

```bash
railway logs
```

### Run Manual Payout

```bash
# Via CLI
railway run node dist/scripts/run-payout.js

# Via API
curl -X POST https://your-app.up.railway.app/api/points/admin/payout \
  -H "X-Admin-Key: your-admin-key"
```

### Check Database

```bash
# Open a psql shell to your Railway Postgres
railway connect postgres

# Or use the connection string from Variables tab in any GUI (TablePlus, pgAdmin)
```

### Run Migrations After Code Updates

The `railway.json` start command runs migrations automatically on every deploy:
```
node dist/scripts/migrate.js && node dist/index.js
```

So just push code → Railway rebuilds → migrations run → server starts.

### Scale Up

Railway auto-scales by default. If you need more:
- **Service** → **Settings** → adjust memory/CPU limits
- PostgreSQL → upgrade plan for more connections/storage

---

## Cost Estimate

| Component | Estimated Cost |
|-----------|---------------|
| API service (low traffic) | $2–5/mo |
| API service (moderate, ~10k req/day) | $5–15/mo |
| PostgreSQL (1 GB) | $5/mo |
| PostgreSQL (5 GB) | $10/mo |
| **Total (starting)** | **~$7–10/mo** |

Railway charges per usage (CPU seconds + memory GB-hours + storage). You only pay for what you use.

---

## Troubleshooting

**Build fails:**
- Check that `package.json` and `Dockerfile` are in the repo root
- Railway needs the `railway.json` file to know it's a Dockerfile build

**Database connection refused:**
- Make sure PostgreSQL plugin is attached (Variables tab should show `DATABASE_URL`)
- Railway's internal networking uses `*.proxy.rlwy.net` — don't hardcode localhost

**Auth fails (401):**
- Verify `DYNAMIC_ENVIRONMENT_ID` matches your Dynamic dashboard exactly
- In dev/testing, you can temporarily set `NODE_ENV=development` to use the JWT fallback

**CORS errors:**
- Add your frontend domain to `CORS_ORIGINS` variable (comma-separated, no spaces)

**Cron jobs not running:**
- Crons only run while the service is active. Railway keeps the service alive as long as there's a health check configured (we have `/health` in `railway.json`)

---

## When You're Ready for Production

1. **Custom domain:** Settings → Networking → Custom Domain → add `api.true.trading`
2. **SSL:** Automatic on Railway (Let's Encrypt)
3. **Monitoring:** Railway has built-in metrics, or add a `/health` ping from UptimeRobot
4. **Backups:** Railway PostgreSQL has automatic daily backups on paid plans
5. **Secrets rotation:** Update `ADMIN_API_KEY` periodically via Variables tab
