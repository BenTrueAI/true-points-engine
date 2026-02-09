-- ============================================================
-- TRUE POINTS PROGRAM — Database Schema (PostgreSQL)
-- ============================================================

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================
-- 1. USERS (extends your existing auth — this is points-specific)
-- ============================================================
CREATE TABLE point_users (
    id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- Link to your Dynamic XYZ wallet
    wallet_address    VARCHAR(66) NOT NULL UNIQUE,
    -- Link to your internal auth user ID
    auth_user_id      VARCHAR(255) UNIQUE,
    
    -- Referral
    referral_code     VARCHAR(20) NOT NULL UNIQUE,
    referred_by       UUID REFERENCES point_users(id),
    referred_at       TIMESTAMPTZ,
    
    -- Aggregated balances (updated at weekly payout)
    total_points      BIGINT NOT NULL DEFAULT 0,
    activity_points   BIGINT NOT NULL DEFAULT 0,
    referral_points   BIGINT NOT NULL DEFAULT 0,
    
    -- Streak
    current_streak    INT NOT NULL DEFAULT 0,
    last_checkin_date DATE,                          -- calendar date (user's TZ)
    user_timezone     VARCHAR(50) DEFAULT 'UTC',     -- locked on first check-in
    
    -- Subscription tier
    tier              VARCHAR(10) NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'paid')),
    
    -- Anti-abuse
    wallet_created_at TIMESTAMPTZ,                   -- from on-chain data
    
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for leaderboard queries
CREATE INDEX idx_point_users_total_points ON point_users(total_points DESC);
CREATE INDEX idx_point_users_referral_code ON point_users(referral_code);
CREATE INDEX idx_point_users_referred_by ON point_users(referred_by);

-- ============================================================
-- 2. POINT EVENTS (immutable event log)
-- ============================================================
CREATE TYPE point_event_type AS ENUM (
    'daily_checkin',
    'swap_reward',
    'referral_bonus',           -- 20 pts for being referred
    'referral_earning',         -- 10% kickback for referrer
    'one_time_achievement',
    'social_share',
    'social_content',
    'manual_adjustment'
);

CREATE TABLE point_events (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES point_users(id),
    event_type      point_event_type NOT NULL,
    
    -- Points (pending until weekly payout)
    points          INT NOT NULL,
    
    -- Context (JSON for flexibility)
    metadata        JSONB NOT NULL DEFAULT '{}',
    -- e.g. for checkin: { "streak_day": 20, "multiplier": 20 }
    -- e.g. for swap:   { "notional_usd": 250, "tx_hash": "0x...", "is_cross_chain": false }
    -- e.g. for referral_earning: { "referred_user_id": "uuid", "source_points": 100 }
    
    -- Payout tracking
    payout_id       UUID,  -- NULL = pending, set when included in a payout
    payout_week     DATE,  -- the Monday of the payout week
    
    -- Timestamps
    event_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_point_events_user_id ON point_events(user_id);
CREATE INDEX idx_point_events_payout ON point_events(payout_id);
CREATE INDEX idx_point_events_user_week ON point_events(user_id, payout_week);
CREATE INDEX idx_point_events_type ON point_events(event_type);
CREATE INDEX idx_point_events_pending ON point_events(user_id) WHERE payout_id IS NULL;

-- ============================================================
-- 3. STREAKS (detailed tracking)
-- ============================================================
CREATE TABLE user_streaks (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES point_users(id),
    checkin_date    DATE NOT NULL,
    streak_day      INT NOT NULL,       -- which day of the streak (1, 2, 3...)
    multiplier      INT NOT NULL,       -- min(streak_day, 30)
    points_earned   INT NOT NULL,       -- 1 * multiplier
    
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    
    UNIQUE(user_id, checkin_date)
);

CREATE INDEX idx_user_streaks_user ON user_streaks(user_id, checkin_date DESC);

-- ============================================================
-- 4. SWAP TRACKING (for weekly cap enforcement)
-- ============================================================
CREATE TABLE swap_events (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL REFERENCES point_users(id),
    
    -- Swap details
    tx_hash             VARCHAR(130) NOT NULL UNIQUE,
    from_token          VARCHAR(66) NOT NULL,
    to_token            VARCHAR(66) NOT NULL,
    notional_usd        DECIMAL(18,2) NOT NULL,
    is_cross_chain      BOOLEAN NOT NULL DEFAULT FALSE,
    is_ai_recommended   BOOLEAN NOT NULL DEFAULT FALSE,
    
    -- Points calculated
    points_awarded      INT NOT NULL DEFAULT 0,
    
    -- Anti-abuse
    swap_route_hash     VARCHAR(130),  -- hash of (from_token, to_token) for A→B→A detection
    
    -- Status
    status              VARCHAR(20) NOT NULL DEFAULT 'executed' 
                        CHECK (status IN ('executed', 'failed', 'reversed')),
    
    executed_at         TIMESTAMPTZ NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_swap_events_user ON swap_events(user_id, executed_at DESC);
CREATE INDEX idx_swap_events_user_week ON swap_events(user_id, executed_at);

-- ============================================================
-- 5. REFERRALS (relationship tracking)
-- ============================================================
CREATE TABLE referrals (
    id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    referrer_id             UUID NOT NULL REFERENCES point_users(id),
    referred_id             UUID NOT NULL REFERENCES point_users(id) UNIQUE,
    
    -- Activation (referral earnings only start after 500 lifetime pts)
    is_activated            BOOLEAN NOT NULL DEFAULT FALSE,
    activated_at            TIMESTAMPTZ,
    
    -- Aggregated
    total_referral_points   BIGINT NOT NULL DEFAULT 0,
    
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_referrals_referrer ON referrals(referrer_id);
CREATE INDEX idx_referrals_referred ON referrals(referred_id);

-- ============================================================
-- 6. WEEKLY PAYOUTS
-- ============================================================
CREATE TABLE weekly_payouts (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL REFERENCES point_users(id),
    payout_week         DATE NOT NULL,               -- Monday of the week
    
    -- Breakdown
    checkin_points      INT NOT NULL DEFAULT 0,
    swap_points         INT NOT NULL DEFAULT 0,
    referral_earned     INT NOT NULL DEFAULT 0,      -- 10% kickback earned
    referral_bonus      INT NOT NULL DEFAULT 0,      -- 20pt signup bonus
    achievement_points  INT NOT NULL DEFAULT 0,
    social_points       INT NOT NULL DEFAULT 0,
    
    total_points        INT NOT NULL DEFAULT 0,      -- sum of all above
    
    -- Running totals after this payout
    lifetime_total      BIGINT NOT NULL DEFAULT 0,
    
    settled_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    
    UNIQUE(user_id, payout_week)
);

CREATE INDEX idx_weekly_payouts_user ON weekly_payouts(user_id, payout_week DESC);
CREATE INDEX idx_weekly_payouts_week ON weekly_payouts(payout_week);

-- ============================================================
-- 7. ONE-TIME ACHIEVEMENTS (track which ones are claimed)
-- ============================================================
CREATE TYPE achievement_key AS ENUM (
    'wallet_connect',
    'swap_after_ai_rec',
    'prompt_shortcut',
    'trade_idea_received',
    'risk_reward_requested',
    'first_social_post',
    'viral_post_10k',
    'automated_investment',
    'product_feedback',
    'bug_report',
    'strategy_shared',
    'live_session_attended',
    'discord_joined'
);

CREATE TABLE user_achievements (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES point_users(id),
    achievement     achievement_key NOT NULL,
    points_awarded  INT NOT NULL,
    metadata        JSONB DEFAULT '{}',
    
    claimed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    
    UNIQUE(user_id, achievement)
);

CREATE INDEX idx_user_achievements_user ON user_achievements(user_id);

-- ============================================================
-- 8. ANTI-ABUSE: Rate limiting & flagging
-- ============================================================
CREATE TABLE abuse_flags (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES point_users(id),
    flag_type       VARCHAR(50) NOT NULL,
    -- e.g. 'top_1_percent', 'abnormal_swap_velocity', 'viral_spike', 'self_referral'
    severity        VARCHAR(10) NOT NULL DEFAULT 'low' CHECK (severity IN ('low', 'medium', 'high')),
    details         JSONB DEFAULT '{}',
    resolved        BOOLEAN NOT NULL DEFAULT FALSE,
    resolved_by     VARCHAR(255),
    resolved_at     TIMESTAMPTZ,
    
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_abuse_flags_user ON abuse_flags(user_id);
CREATE INDEX idx_abuse_flags_unresolved ON abuse_flags(resolved) WHERE resolved = FALSE;

-- ============================================================
-- VIEWS for common queries
-- ============================================================

-- Leaderboard view
CREATE OR REPLACE VIEW leaderboard AS
SELECT 
    pu.id,
    pu.wallet_address,
    pu.total_points,
    COALESCE(wp.total_points, 0) AS last_week_points,
    ROW_NUMBER() OVER (ORDER BY pu.total_points DESC) AS rank
FROM point_users pu
LEFT JOIN weekly_payouts wp ON wp.user_id = pu.id 
    AND wp.payout_week = (
        SELECT MAX(payout_week) FROM weekly_payouts
    )
ORDER BY pu.total_points DESC;

-- User weekly swap summary (for cap enforcement)
CREATE OR REPLACE VIEW user_weekly_swap_summary AS
SELECT 
    user_id,
    DATE_TRUNC('week', executed_at)::DATE AS week_start,
    COUNT(*) AS swap_count,
    SUM(notional_usd) AS total_notional,
    SUM(points_awarded) AS total_swap_points
FROM swap_events
WHERE status = 'executed'
GROUP BY user_id, DATE_TRUNC('week', executed_at)::DATE;
