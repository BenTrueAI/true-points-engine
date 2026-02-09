// ============================================================
// TRUE POINTS — Type Definitions
// ============================================================

export interface PointUser {
  id: string;
  wallet_address: string;
  auth_user_id: string;
  referral_code: string;
  referred_by: string | null;
  referred_at: string | null;
  total_points: number;
  activity_points: number;
  referral_points: number;
  current_streak: number;
  last_checkin_date: string | null;
  user_timezone: string;
  tier: 'free' | 'paid';
  wallet_created_at: string | null;
  created_at: string;
  updated_at: string;
}

export type PointEventType =
  | 'daily_checkin'
  | 'swap_reward'
  | 'referral_bonus'
  | 'referral_earning'
  | 'one_time_achievement'
  | 'social_share'
  | 'social_content'
  | 'manual_adjustment';

export interface PointEvent {
  id: string;
  user_id: string;
  event_type: PointEventType;
  points: number;
  metadata: Record<string, any>;
  payout_id: string | null;
  payout_week: string | null;
  event_at: string;
  created_at: string;
}

export interface SwapEvent {
  id: string;
  user_id: string;
  tx_hash: string;
  from_token: string;
  to_token: string;
  notional_usd: number;
  is_cross_chain: boolean;
  is_ai_recommended: boolean;
  points_awarded: number;
  swap_route_hash: string | null;
  status: 'executed' | 'failed' | 'reversed';
  executed_at: string;
  created_at: string;
}

export interface Referral {
  id: string;
  referrer_id: string;
  referred_id: string;
  is_activated: boolean;
  activated_at: string | null;
  total_referral_points: number;
  created_at: string;
}

export interface WeeklyPayout {
  id: string;
  user_id: string;
  payout_week: string;
  checkin_points: number;
  swap_points: number;
  referral_earned: number;
  referral_bonus: number;
  achievement_points: number;
  social_points: number;
  total_points: number;
  lifetime_total: number;
  settled_at: string;
}

export interface LeaderboardEntry {
  rank: number;
  user_id: string;
  wallet_address: string;
  total_points: number;
  last_week_points: number;
}

export interface DashboardData {
  total_points: number;
  activity_points: number;
  referral_points: number;
  last_week_earned: number;
  rank: number;
  streak: {
    current: number;
    multiplier: number;
    checkin_available: boolean;
    next_checkin_at: string | null;
    weekly_calendar: Array<{ date: string; checked_in: boolean }>;
    top_percent: number;
  };
  swap_progress: {
    weekly_notional_usd: number;
    weekly_cap_usd: number;
    weekly_points: number;
    weekly_cap_points: number;
    time_left_seconds: number;
  };
  referrals: {
    total_referred: number;
    new_last_week: number;
    earned_points: number;
    earned_last_week: number;
    referral_code: string;
    referral_link: string;
    referred_by: string | null;
    top_referrals: Array<{
      wallet_address: string;
      total_points: number;
      status: 'pending' | 'active';
      joined_at: string;
    }>;
  };
  points_history: Array<{
    date: string;
    type: string;
    amount: number;
  }>;
}

export interface LeaderboardResponse {
  entries: LeaderboardEntry[];
  user_entry: LeaderboardEntry;
  total_users: number;
  page: number;
  total_pages: number;
}

// Express augmentation
declare global {
  namespace Express {
    interface Request {
      pointsUser?: PointUser;
    }
  }
}
