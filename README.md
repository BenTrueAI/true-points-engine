# TRUE Points Engine

Production-ready points & rewards backend for TrueAI. Incentivizes AI agent usage and trading activity with daily streaks, swap rewards, referrals, achievements, and weekly batch payouts.

**Auth:** Dynamic XYZ (JWKS-verified JWTs)  
**Swaps:** Jupiter V6 + Raydium (Solana) with best-route comparison  
**Database:** PostgreSQL  
**Runtime:** Node.js + TypeScript + Express

---

## Quick Start

```bash
# Clone and install
cd truepoints
npm install

# Configure
cp .env.example .env
# Edit .env — you need at minimum:
#   DATABASE_URL, DYNAMIC_ENVIRONMENT_ID, AUTH_JWT_SECRET, ADMIN_API_KEY

# Database
npm run migrate       # creates all tables
npm run seed          # optional: test data (20 users, swaps, streaks)

# Run
npm run dev           # development with hot reload (port 3001)
npm run build && npm start  # production
```

### Docker

```bash
docker-compose up -d
# Runs PostgreSQL + Points Engine
# Then: docker-compose exec points-engine node dist/scripts/migrate.js
```

---

## Architecture

```
src/
├── config/
│   ├── index.ts              Env validation (Zod)
│   ├── database.ts           PG connection pool
│   └── constants.ts          Points config, tiers, achievement definitions
├── types/
│   └── index.ts              TypeScript interfaces
├── utils/
│   └── index.ts              Referral codes, date math, API helpers
├── middleware/
│   ├── auth.middleware.ts     Dynamic XYZ JWT → JWKS verification
│   └── rate-limit.middleware.ts   Per-user, per-endpoint limits
├── services/
│   ├── checkin.service.ts     Daily check-in + streak multiplier
│   ├── swap.service.ts        Swap point calculation + caps
│   ├── swap-integration.service.ts  Jupiter V6 + Raydium quote/swap/price
│   ├── referral.service.ts    Registration, referral codes, attribution
│   ├── achievement.service.ts One-time secret achievements
│   ├── payout.service.ts      Weekly batch settlement + abuse checks
│   └── dashboard.service.ts   Aggregated dashboard data
├── routes/
│   ├── points.routes.ts       Points API endpoints
│   └── swap.routes.ts         Swap quote/confirm endpoints
├── jobs/
│   └── cron.ts                Weekly payout, streak warning, abuse scan
├── scripts/
│   ├── migrate.ts             Run DB migrations
│   ├── migrate-down.ts        Rollback last migration
│   ├── run-payout.ts          Manual payout trigger
│   └── seed.ts                Dev seed data
└── index.ts                   Express server entry point
```

---

## Authentication — Dynamic XYZ

### How It Works

1. Your frontend uses the Dynamic SDK (`@dynamic-labs/sdk-react-core`) for login
2. On successful auth, Dynamic issues a signed JWT
3. Frontend sends `Authorization: Bearer <jwt>` to points API
4. Backend verifies the JWT signature via Dynamic's JWKS endpoint
5. Extracts user ID (`sub`), wallet address (from `verified_credentials`), and email
6. Auto-creates a `point_users` record on first API call

### JWT Payload (from Dynamic)

```json
{
  "sub": "d261ee91-8ea0-4949-b8bb-b6ab4f712a49",
  "iss": "app.dynamic.xyz/<your_environment_id>",
  "environment_id": "<your_environment_id>",
  "email": "user@example.com",
  "verified_credentials": [
    {
      "address": "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      "chain": "solana",
      "wallet_name": "phantom"
    }
  ],
  "exp": 1660684797
}
```

### Config

```env
DYNAMIC_ENVIRONMENT_ID=fb6dd9d1-09f5-43c3-8a8c-eab6e44c37f9
AUTH_JWT_SECRET=fallback-for-dev   # only used in development mode
```

The middleware automatically:
- Fetches and caches Dynamic's public keys from their JWKS endpoint
- Verifies RS256 signature, issuer, and expiry
- Prefers Solana wallets (for Jupiter/Raydium) over EVM wallets
- Falls back to local JWT verification in `NODE_ENV=development`

### Frontend Integration

```tsx
import { DynamicContextProvider, DynamicWidget } from "@dynamic-labs/sdk-react-core";
import { SolanaWalletConnectors } from "@dynamic-labs/solana";

function App() {
  return (
    <DynamicContextProvider settings={{
      environmentId: "YOUR_ENVIRONMENT_ID",
      walletConnectors: [SolanaWalletConnectors],
    }}>
      <DynamicWidget />
      {/* Your app */}
    </DynamicContextProvider>
  );
}

// After auth, get the JWT:
import { useDynamicContext } from "@dynamic-labs/sdk-react-core";

function PointsDashboard() {
  const { authToken } = useDynamicContext();

  useEffect(() => {
    // Auto check-in on login
    fetch('/api/points/checkin', {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
  }, [authToken]);

  // Load dashboard
  const loadDashboard = async () => {
    const res = await fetch('/api/points/dashboard', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    return res.json();
  };
}
```

---

## Swap Integration — Jupiter + Raydium

The swap integration service connects TrueAI's chat-triggered swap flow with the points engine. It supports both Jupiter V6 and Raydium on Solana.

### Flow

```
User asks TrueAI AI to swap →
  1. POST /api/swap/quote/best (compare Jupiter vs Raydium) →
  2. Build + sign tx (user's wallet via Dynamic embedded wallet) →
  3. Submit tx to Solana RPC →
  4. On confirmation: POST /api/swap/confirmed →
  5. Points engine calculates USD notional, awards points
```

### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/swap/quote/jupiter` | Get Jupiter V6 quote |
| `POST` | `/api/swap/quote/raydium` | Get Raydium quote |
| `POST` | `/api/swap/quote/best` | Compare both, return best output |
| `POST` | `/api/swap/price` | Get token USD price (Jupiter Price API) |
| `POST` | `/api/swap/confirmed` | Record confirmed swap → award points |
| `POST` | `/api/swap/internal/confirmed` | Internal hook (admin key) |

### Usage Examples

#### Get Best Quote (Jupiter vs Raydium)

```bash
curl -X POST http://localhost:3001/api/swap/quote/best \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "inputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "outputMint": "So11111111111111111111111111111111111111112",
    "amount": "1000000",
    "slippageBps": 50
  }'
```

Response:
```json
{
  "success": true,
  "data": {
    "dex": "jupiter",
    "outputAmount": "6543210",
    "priceImpact": 0.02,
    "quote": { ... }
  }
}
```

#### Record Confirmed Swap (awards points)

```bash
curl -X POST http://localhost:3001/api/swap/confirmed \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "txHash": "5KtP...signature",
    "inputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "outputMint": "So11111111111111111111111111111111111111112",
    "inputAmount": "1000000",
    "outputAmount": "6543210",
    "inputDecimals": 6,
    "outputDecimals": 9,
    "dex": "jupiter",
    "isAiRecommended": true
  }'
```

Response:
```json
{
  "success": true,
  "data": {
    "points": 50,
    "weekly_total": 150,
    "cap_reached": false,
    "notionalUsd": 100.00,
    "fromToken": "USDC",
    "toToken": "SOL",
    "dex": "jupiter"
  }
}
```

### How TrueAI's Chat Swap Hooks In

In your existing swap execution code, add the points hook after tx confirmation:

```typescript
// In your chat-triggered swap handler:
import { SwapIntegrationService } from '@trueai/points-engine';

async function executeSwapFromChat(userJwt: string, swapParams: any) {
  const swapService = new SwapIntegrationService(pool);

  // 1. Get best quote
  const best = await swapService.getBestQuote({
    inputMint: swapParams.inputMint,
    outputMint: swapParams.outputMint,
    amount: swapParams.amount,
  });

  // 2. Build transaction (Jupiter or Raydium based on winner)
  let swapTx: string;
  if (best.dex === 'jupiter') {
    const { swapTransaction } = await swapService.getJupiterSwapTx({
      userPublicKey: userWallet,
      quoteResponse: best.quote,
    });
    swapTx = swapTransaction;
  } else {
    const { data } = await swapService.getRaydiumSwapTx({
      swapResponse: best.quote,
      txVersion: 'V0',
      wallet: userWallet,
    });
    swapTx = data.transaction;
  }

  // 3. Sign + submit via Dynamic embedded wallet
  const signature = await dynamicWallet.signAndSendTransaction(swapTx);

  // 4. After confirmation — record for points
  const pointsResult = await swapService.onSwapConfirmed({
    userId: pointsUserId,
    txHash: signature,
    inputMint: swapParams.inputMint,
    outputMint: swapParams.outputMint,
    inputAmount: swapParams.amount,
    outputAmount: best.outputAmount,
    inputDecimals: swapParams.inputDecimals,
    outputDecimals: swapParams.outputDecimals,
    dex: best.dex,
    isAiRecommended: true,
  });

  return { signature, points: pointsResult };
}
```

### Supported Tokens (Built-in)

SOL, USDC, USDT, BONK, JUP, RAY, WIF, PYTH — any SPL token works via mint address.

---

## Points Logic

| Action | Points | Cap |
|--------|--------|-----|
| Daily check-in | 1 × streak (max ×30) | 30 pts/day |
| Swap (flat model) | $2 notional = 1 pt | 600 pts/week |
| Referral signup bonus | 20 pts (one-time) | — |
| Referral kickback | 10% of referred user's activity | Activates at 500 lifetime pts |
| Achievements | 10–500 pts each | One-time |

### Swap Model Toggle

Set `SWAP_TIERED_ENABLED=true` for bracket-based rewards:

| Notional USD | Points | Cross-chain |
|-------------|--------|-------------|
| $10–99 | 15 | 25 |
| $100–499 | 30 | 60 |
| $500–1,999 | 80 | 100 |
| $2,000+ | 150 | 200 |

### Achievements

| Key | Points | Description |
|-----|--------|-------------|
| `wallet_connect` | 50 | Connected wallet with $10+ balance |
| `swap_after_ai_rec` | 50 | First swap after AI recommendation |
| `prompt_shortcut` | 10 | Used prompt shortcuts |
| `trade_idea_received` | 20 | Got trade idea with Price/TP/SL |
| `risk_reward_requested` | 20 | Requested risk:reward ratio |
| `first_social_post` | 77 | Submitted first social post |
| `viral_post_10k` | 333 | Post reached 10k+ views |
| `automated_investment` | 50 | Used automated investment/staking |
| `product_feedback` | 30 | Provided actionable product feedback |
| `bug_report` | 20–500 | Confirmed bug report |
| `strategy_shared` | 30 | Strategy shared with 20+ reactions |
| `live_session_attended` | 50 | Attended Live Trading Session |
| `discord_joined` | 100 | Joined Discord and passed protection |

---

## API Reference

### Points API (`/api/points`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/register` | None | Register user (called from signup flow) |
| `GET` | `/dashboard` | Bearer | Full dashboard data |
| `POST` | `/checkin` | Bearer | Daily check-in (idempotent) |
| `POST` | `/swap` | Bearer | Record swap for points |
| `GET` | `/leaderboard` | Bearer | Paginated leaderboard |
| `POST` | `/referral-code` | Bearer | Add referral code (before first payout) |
| `POST` | `/achievement` | Bearer | Claim achievement |
| `GET` | `/achievements` | Bearer | List all achievements |
| `GET` | `/referrals` | Bearer | Referral stats |
| `POST` | `/admin/payout` | Admin key | Trigger weekly payout |

### Swap API (`/api/swap`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/quote/jupiter` | Bearer | Jupiter V6 quote |
| `POST` | `/quote/raydium` | Bearer | Raydium quote |
| `POST` | `/quote/best` | Bearer | Best of both DEXs |
| `POST` | `/price` | Bearer | Token USD price |
| `POST` | `/confirmed` | Bearer | Record confirmed swap → points |
| `POST` | `/internal/confirmed` | Admin key | Internal swap hook |

---

## Anti-Abuse

- **A→B→A detection:** Same-day reverse swaps get 0 points
- **Weekly caps:** 600 pts/week from swaps (configurable)
- **Daily swap limit:** Max 3 counted per day (tiered model)
- **Referral activation:** 500 lifetime points before kickback starts
- **Self-referral block:** Checks both user ID and wallet address
- **Top 1% flagging:** Auto-flagged weekly for manual review
- **Swap velocity alerts:** >15 swaps/week triggers abuse flag
- **Rate limiting:** Check-in (1/10s), Swap (5/min), General (20/s burst)

---

## Cron Jobs

| Schedule | Job | Description |
|----------|-----|-------------|
| Monday 00:00 UTC | Weekly Payout | Settles pending events, calculates referral kickbacks |
| Daily 22:00 UTC | Streak Warning | Identifies users about to lose 7+ day streaks |
| Daily 06:00 UTC | Abuse Scan | Flags daily swap spikes |

---

## Environment Variables

```env
# Required
DATABASE_URL=postgresql://postgres:password@localhost:5432/truepoints
DYNAMIC_ENVIRONMENT_ID=your-env-id-from-dynamic-dashboard
AUTH_JWT_SECRET=your-jwt-secret
ADMIN_API_KEY=your-admin-key

# Optional
PORT=3001
NODE_ENV=production
APP_BASE_URL=https://app.true.trading
CORS_ORIGINS=https://app.true.trading
PAYOUT_CRON=0 0 * * 1
SWAP_TIERED_ENABLED=false
JUPITER_API_URL=https://quote-api.jup.ag/v6
JUPITER_PRICE_URL=https://price.jup.ag/v6
RAYDIUM_API_URL=https://transaction-v1.raydium.io
```

---

## Database

8 tables + 2 views. Run `npm run migrate` to create.

**Tables:** `point_users`, `point_events`, `user_streaks`, `swap_events`, `referrals`, `weekly_payouts`, `user_achievements`, `abuse_flags`

**Views:** `leaderboard`, `user_weekly_swap_summary`

Rollback: `npm run migrate:down`

---

## Frontend

The React dashboard component (`TruePointsDashboard.jsx`) is a standalone file ready to drop into your app. It currently uses mock data — replace with API calls:

```typescript
const res = await fetch('/api/points/dashboard', {
  headers: { Authorization: `Bearer ${authToken}` },
});
const { data } = await res.json();
```

---

## Manual Payout

```bash
npm run payout
# or
curl -X POST http://localhost:3001/api/points/admin/payout \
  -H "X-Admin-Key: your-admin-key"
```

---

## Deployment

```bash
# Build
npm run build

# Docker
docker build -t truepoints .
docker run -p 3001:3001 --env-file .env truepoints
```

Health check: `GET /health` returns `{ status: "ok" }`
