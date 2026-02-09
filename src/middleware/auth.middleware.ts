import { Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';
import { config } from '../config';
import { PointUser } from '../types';

// ============================================================
// Dynamic XYZ JWT Payload
// https://docs.dynamic.xyz/react-sdk/objects/user-payload
// ============================================================
interface DynamicJwtPayload {
  sub: string;                   // Dynamic user ID
  iss: string;                   // "app.dynamic.xyz/<env_id>"
  aud: string;
  iat: number;
  exp: number;
  environment_id: string;
  email?: string;
  given_name?: string;
  family_name?: string;
  alias?: string;
  verified_credentials: Array<{
    address: string;
    chain: string;               // "eip155" | "solana"
    id: string;
    wallet_name: string;
    format?: string;
    public_identifier?: string;
  }>;
  verified_account?: {
    address: string;
    chain: string;
    id: string;
    wallet_name: string;
  };
  lists?: string[];
  scope?: string;
}

interface AuthenticatedUser {
  dynamicUserId: string;
  walletAddress: string;
  chain: string;
  email?: string;
  allWallets: Array<{ address: string; chain: string; wallet_name: string }>;
}

// ============================================================
// JWKS Client — caches Dynamic's public signing keys
// ============================================================
const dynamicJwks = jwksClient({
  jwksUri: `https://app.dynamic.xyz/api/v0/sdk/${config.auth.dynamicEnvId}/.well-known/jwks`,
  cache: true,
  cacheMaxAge: 600_000,
  rateLimit: true,
  jwksRequestsPerMinute: 10,
});

function getSigningKey(header: jwt.JwtHeader): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!header.kid) return reject(new Error('JWT missing kid header'));
    dynamicJwks.getSigningKey(header.kid, (err, key) => {
      if (err) return reject(err);
      const signingKey = key?.getPublicKey();
      if (!signingKey) return reject(new Error('No signing key found'));
      resolve(signingKey);
    });
  });
}

async function verifyDynamicJwt(token: string): Promise<AuthenticatedUser | null> {
  try {
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded === 'string') return null;

    const publicKey = await getSigningKey(decoded.header);

    const payload = jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: `app.dynamic.xyz/${config.auth.dynamicEnvId}`,
    }) as DynamicJwtPayload;

    if (payload.environment_id !== config.auth.dynamicEnvId) return null;

    // Extract wallets — prefer Solana for Jupiter/Raydium, fallback EVM
    const wallets = payload.verified_credentials.filter(
      (vc) => vc.address && (vc.chain === 'solana' || vc.chain === 'eip155')
    );
    if (wallets.length === 0) return null;

    const solWallet = wallets.find((w) => w.chain === 'solana');
    const primary = solWallet || wallets[0];

    return {
      dynamicUserId: payload.sub,
      walletAddress: primary.address,
      chain: primary.chain,
      email: payload.email,
      allWallets: wallets.map((w) => ({ address: w.address, chain: w.chain, wallet_name: w.wallet_name })),
    };
  } catch (err: any) {
    if (!config.isProduction) return _devFallback(token);
    console.error('Dynamic JWT verification failed:', err.message);
    return null;
  }
}

function _devFallback(token: string): AuthenticatedUser | null {
  try {
    const payload = jwt.verify(token, config.auth.jwtSecret) as any;
    return {
      dynamicUserId: payload.sub || payload.userId || 'dev-user',
      walletAddress: payload.walletAddress || payload.wallet || '0xDEV',
      chain: payload.chain || 'solana',
      email: payload.email,
      allWallets: [{ address: payload.walletAddress || '0xDEV', chain: 'solana', wallet_name: 'dev' }],
    };
  } catch {
    try {
      const parts = token.split('.');
      const payload = JSON.parse(Buffer.from(parts[1] || parts[0], 'base64').toString());
      return {
        dynamicUserId: payload.sub || 'dev-user',
        walletAddress: payload.walletAddress || payload.wallet || '0xDEV',
        chain: payload.chain || 'solana',
        email: payload.email,
        allWallets: [{ address: payload.walletAddress || '0xDEV', chain: 'solana', wallet_name: 'dev' }],
      };
    } catch { return null; }
  }
}

// ============================================================
// EXPRESS MIDDLEWARE
// ============================================================

export function createAuthMiddleware(pool: Pool) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ success: false, error: { message: 'Missing Bearer token', code: 'AUTH_REQUIRED' } });
        return;
      }

      const authUser = await verifyDynamicJwt(authHeader.slice(7));
      if (!authUser) {
        res.status(401).json({ success: false, error: { message: 'Invalid or expired token', code: 'AUTH_INVALID' } });
        return;
      }

      let pointsUser = await _findPointsUser(pool, authUser);
      if (!pointsUser) pointsUser = await _autoRegister(pool, authUser);

      req.pointsUser = pointsUser;
      next();
    } catch (err) {
      console.error('Auth middleware error:', err);
      res.status(500).json({ success: false, error: { message: 'Authentication error', code: 'AUTH_ERROR' } });
    }
  };
}

export function adminOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_API_KEY) {
    res.status(403).json({ success: false, error: { message: 'Forbidden', code: 'ADMIN_REQUIRED' } });
    return;
  }
  next();
}

async function _findPointsUser(pool: Pool, auth: AuthenticatedUser): Promise<PointUser | null> {
  const { rows } = await pool.query(
    `SELECT * FROM point_users WHERE auth_user_id = $1 OR wallet_address = $2 LIMIT 1`,
    [auth.dynamicUserId, auth.walletAddress]
  );
  return rows[0] || null;
}

async function _autoRegister(pool: Pool, auth: AuthenticatedUser): Promise<PointUser> {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let code = '';
  for (let i = 0; i < 8; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));

  const { rows } = await pool.query(
    `INSERT INTO point_users (wallet_address, auth_user_id, referral_code)
     VALUES ($1, $2, $3)
     ON CONFLICT (wallet_address) DO UPDATE SET auth_user_id = EXCLUDED.auth_user_id, updated_at = NOW()
     RETURNING *`,
    [auth.walletAddress, auth.dynamicUserId, code]
  );
  return rows[0];
}
