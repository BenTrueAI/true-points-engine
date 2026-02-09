import { config } from '../config';

// ============================================================
// POINTS PROGRAM CONSTANTS
// ============================================================

export const POINTS = {
  // ---- Streak / Check-in ----
  STREAK_MAX_MULTIPLIER: 30,
  DAILY_CHECKIN_BASE: 1,

  // ---- Swaps (flat model: v1 PRD) ----
  SWAP_USD_PER_POINT: 2,
  SWAP_WEEKLY_CAP_POINTS: 600,
  SWAP_WEEKLY_CAP_USD: 2000,

  // ---- Swaps (tiered model: Tab 1) ----
  SWAP_TIERS: [
    { min: 10, max: 99.99, points: 15, cross_chain: 25 },
    { min: 100, max: 499.99, points: 30, cross_chain: 60 },
    { min: 500, max: 1999.99, points: 80, cross_chain: 100 },
    { min: 2000, max: Infinity, points: 150, cross_chain: 200 },
  ] as const,
  SWAP_MAX_PER_DAY: 3,

  // ---- Referrals ----
  REFERRAL_SIGNUP_BONUS: 20,
  REFERRAL_KICKBACK_DIVISOR: 10, // 1 pt per 10 earned = 10%
  REFERRAL_ACTIVATION_THRESHOLD: 500,

  // ---- Tier multipliers ----
  TIER_MULTIPLIERS: {
    free: 1,
    paid: 2,
  } as Record<string, number>,

  // ---- Caps by tier ----
  CAPS: {
    free: { ai: 200, swaps: 600 },
    paid: { ai: 400, swaps: 1200 },
  } as Record<string, { ai: number; swaps: number }>,

  // ---- One-time achievements ----
  ACHIEVEMENTS: {
    wallet_connect: { points: 50, description: 'Connected wallet with $10+ balance' },
    swap_after_ai_rec: { points: 50, description: 'First swap after AI recommendation' },
    prompt_shortcut: { points: 10, description: 'Used prompt shortcuts' },
    trade_idea_received: { points: 20, description: 'Got trade idea with Price/TP/SL' },
    risk_reward_requested: { points: 20, description: 'Requested risk:reward ratio' },
    first_social_post: { points: 77, description: 'Submitted first social post' },
    viral_post_10k: { points: 333, description: 'Post reached 10k+ views' },
    automated_investment: { points: 50, description: 'Used automated investment/staking' },
    product_feedback: { points: 30, description: 'Provided actionable product feedback' },
    bug_report: { points: 20, description: 'Confirmed bug report (20-500)' },
    strategy_shared: { points: 30, description: 'Strategy shared with 20+ reactions' },
    live_session_attended: { points: 50, description: 'Attended Live Trading Session' },
    discord_joined: { points: 100, description: 'Joined Discord and passed protection' },
  } as Record<string, { points: number; description: string }>,

  // ---- Social content tiers ----
  SOCIAL_TIERS: [
    { name: 'bronze', min_views: 1000, max_views: 9999, points: 300 },
    { name: 'silver', min_views: 10000, max_views: 49999, points: 800 },
    { name: 'gold', min_views: 50000, max_views: 199999, points: 2000 },
    { name: 'diamond', min_views: 200000, max_views: Infinity, points: 5000 },
  ] as const,
  SOCIAL_MAX_POSTS_PER_WEEK: 2,
  SOCIAL_TOP_WEEKLY_BONUS: 5000,
  SOCIAL_TOP_WEEKLY_COUNT: 10,

  // ---- Point labels for history display ----
  EVENT_LABELS: {
    daily_checkin: 'Weekly activity points',
    swap_reward: 'Weekly activity points',
    referral_earning: 'Weekly referral points',
    referral_bonus: 'Referral signup bonus',
    one_time_achievement: 'Achievement bonus',
    social_share: 'Social sharing bonus',
    social_content: 'Social content bonus',
    manual_adjustment: 'Manual adjustment',
  } as Record<string, string>,
} as const;

export const APP_BASE_URL = config.app.baseUrl;
export const SWAP_TIERED_ENABLED = config.features.swapTieredEnabled;
