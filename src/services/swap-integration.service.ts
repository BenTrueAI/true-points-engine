import { Pool } from 'pg';
import { SwapRewardService, RecordSwapParams } from './swap.service';

// ============================================================
// Jupiter V6 Swap API Types
// https://station.jup.ag/docs/apis/swap-api
// ============================================================

export interface JupiterQuoteRequest {
  inputMint: string;
  outputMint: string;
  amount: string;               // in smallest unit (lamports)
  slippageBps?: number;         // default 50 = 0.5%
  swapMode?: 'ExactIn' | 'ExactOut';
  onlyDirectRoutes?: boolean;
  asLegacyTransaction?: boolean;
  platformFeeBps?: number;      // TrueAI platform fee (optional)
  maxAccounts?: number;
}

export interface JupiterQuoteResponse {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  platformFee: { amount: string; feeBps: number } | null;
  priceImpactPct: string;
  routePlan: Array<{
    swapInfo: {
      ammKey: string;
      label: string;
      inputMint: string;
      outputMint: string;
      inAmount: string;
      outAmount: string;
      feeAmount: string;
      feeMint: string;
    };
    percent: number;
  }>;
  contextSlot: number;
  timeTaken: number;
}

export interface JupiterSwapRequest {
  userPublicKey: string;
  quoteResponse: JupiterQuoteResponse;
  wrapAndUnwrapSol?: boolean;
  useSharedAccounts?: boolean;
  feeAccount?: string;          // TrueAI fee account (ATA for fee token)
  computeUnitPriceMicroLamports?: number;
  asLegacyTransaction?: boolean;
  useTokenLedger?: boolean;
  destinationTokenAccount?: string;
  dynamicComputeUnitLimit?: boolean;
  skipUserAccountsRpcCalls?: boolean;
}

export interface JupiterSwapResponse {
  swapTransaction: string;      // base64-encoded serialized transaction
  lastValidBlockHeight: number;
  prioritizationFeeLamports: number;
}

// ============================================================
// Raydium Swap Types
// https://docs.raydium.io/raydium/protocol/developers
// ============================================================

export interface RaydiumSwapQuoteRequest {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippage: number;              // percentage, e.g. 0.5
  txVersion: 'V0' | 'LEGACY';
}

export interface RaydiumSwapQuoteResponse {
  id: string;
  success: boolean;
  data: {
    swapType: 'BaseIn' | 'BaseOut';
    inputMint: string;
    inputAmount: string;
    outputMint: string;
    outputAmount: string;
    otherAmountThreshold: string;
    slippage: number;
    priceImpact: number;
    routePlan: Array<{
      poolId: string;
      inputMint: string;
      outputMint: string;
      feeMint: string;
      feeRate: number;
      feeAmount: string;
    }>;
  };
}

export interface RaydiumSwapTxRequest {
  swapResponse: RaydiumSwapQuoteResponse;
  txVersion: 'V0' | 'LEGACY';
  wallet: string;
  wrapSol?: boolean;
  unwrapSol?: boolean;
  computeUnitPriceMicroLamports?: string;
}

// ============================================================
// Common token list (Solana)
// ============================================================
export const SOL_TOKENS: Record<string, { mint: string; decimals: number; symbol: string }> = {
  SOL:  { mint: 'So11111111111111111111111111111111111111112', decimals: 9, symbol: 'SOL' },
  USDC: { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, symbol: 'USDC' },
  USDT: { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6, symbol: 'USDT' },
  BONK: { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' },
  JUP:  { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',  decimals: 6, symbol: 'JUP' },
  RAY:  { mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', decimals: 6, symbol: 'RAY' },
  WIF:  { mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', decimals: 6, symbol: 'WIF' },
  PYTH: { mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3', decimals: 6, symbol: 'PYTH' },
};

// ============================================================
// API base URLs
// ============================================================
const JUPITER_API     = process.env.JUPITER_API_URL || 'https://quote-api.jup.ag/v6';
const JUPITER_PRICE   = process.env.JUPITER_PRICE_URL || 'https://price.jup.ag/v6';
const RAYDIUM_API     = process.env.RAYDIUM_API_URL || 'https://transaction-v1.raydium.io';

// ============================================================
// Swap Integration Service
//
// This service sits between TrueAI's chat-triggered swap flow
// and the points engine. It:
//   1. Provides helpers to get quotes from Jupiter / Raydium
//   2. After a swap tx confirms on-chain, records it for points
//   3. Fetches USD price from Jupiter for notional calculation
// ============================================================

export class SwapIntegrationService {
  private swapReward: SwapRewardService;

  constructor(private pool: Pool) {
    this.swapReward = new SwapRewardService(pool);
  }

  // ----------------------------------------------------------
  // JUPITER: Get quote
  // ----------------------------------------------------------
  async getJupiterQuote(params: JupiterQuoteRequest): Promise<JupiterQuoteResponse> {
    const qs = new URLSearchParams({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount,
      slippageBps: String(params.slippageBps ?? 50),
      swapMode: params.swapMode || 'ExactIn',
    });

    if (params.onlyDirectRoutes) qs.set('onlyDirectRoutes', 'true');
    if (params.platformFeeBps) qs.set('platformFeeBps', String(params.platformFeeBps));

    const res = await fetch(`${JUPITER_API}/quote?${qs}`);
    if (!res.ok) throw new Error(`Jupiter quote failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as JupiterQuoteResponse;
  }

  // ----------------------------------------------------------
  // JUPITER: Build swap transaction
  // ----------------------------------------------------------
  async getJupiterSwapTx(params: JupiterSwapRequest): Promise<JupiterSwapResponse> {
    const res = await fetch(`${JUPITER_API}/swap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userPublicKey: params.userPublicKey,
        quoteResponse: params.quoteResponse,
        wrapAndUnwrapSol: params.wrapAndUnwrapSol ?? true,
        useSharedAccounts: params.useSharedAccounts ?? true,
        feeAccount: params.feeAccount,
        dynamicComputeUnitLimit: params.dynamicComputeUnitLimit ?? true,
        computeUnitPriceMicroLamports: params.computeUnitPriceMicroLamports,
      }),
    });
    if (!res.ok) throw new Error(`Jupiter swap tx failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as JupiterSwapResponse;
  }

  // ----------------------------------------------------------
  // RAYDIUM: Get swap quote
  // ----------------------------------------------------------
  async getRaydiumQuote(params: RaydiumSwapQuoteRequest): Promise<RaydiumSwapQuoteResponse> {
    const qs = new URLSearchParams({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount,
      slippage: String(params.slippage),
      txVersion: params.txVersion,
    });

    const res = await fetch(`${RAYDIUM_API}/compute/swap-base-in?${qs}`);
    if (!res.ok) throw new Error(`Raydium quote failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as RaydiumSwapQuoteResponse;
  }

  // ----------------------------------------------------------
  // RAYDIUM: Build swap transaction
  // ----------------------------------------------------------
  async getRaydiumSwapTx(params: RaydiumSwapTxRequest): Promise<{ data: { transaction: string } }> {
    const res = await fetch(`${RAYDIUM_API}/transaction/swap-base-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        computeUnitPriceMicroLamports: params.computeUnitPriceMicroLamports || '400000',
        swapResponse: params.swapResponse,
        txVersion: params.txVersion,
        wallet: params.wallet,
        wrapSol: params.wrapSol ?? true,
        unwrapSol: params.unwrapSol ?? true,
      }),
    });
    if (!res.ok) throw new Error(`Raydium swap tx failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as { data: { transaction: string } };
  }

  // ----------------------------------------------------------
  // PRICE: Get USD price of a token (Jupiter Price API)
  // ----------------------------------------------------------
  async getTokenPriceUsd(mint: string): Promise<number> {
    const res = await fetch(`${JUPITER_PRICE}/price?ids=${mint}`);
    if (!res.ok) throw new Error(`Jupiter price failed: ${res.status}`);
    const data = await res.json() as { data: Record<string, { price: number }> };
    return data.data[mint]?.price || 0;
  }

  // ----------------------------------------------------------
  // AFTER SWAP CONFIRMS: Calculate USD notional and record for points
  //
  // This is the bridge between your swap execution and the
  // points engine. Call this after a tx confirms on-chain.
  // ----------------------------------------------------------
  async onSwapConfirmed(params: {
    userId: string;
    txHash: string;
    inputMint: string;
    outputMint: string;
    inputAmount: string;           // raw amount in smallest unit
    outputAmount: string;          // raw amount in smallest unit
    inputDecimals: number;
    outputDecimals: number;
    dex: 'jupiter' | 'raydium';
    isAiRecommended: boolean;
    executedAt?: Date;
  }) {
    // Calculate USD notional from input side
    const inputPrice = await this.getTokenPriceUsd(params.inputMint);
    const inputHuman = parseInt(params.inputAmount) / Math.pow(10, params.inputDecimals);
    const notionalUsd = inputHuman * inputPrice;

    // Detect cross-chain (in Solana-only context, always false)
    // If you add EVM swaps later, check source chain vs dest chain
    const isCrossChain = false;

    // Determine token symbols for display/tracking
    const fromToken = Object.values(SOL_TOKENS).find((t) => t.mint === params.inputMint)?.symbol || params.inputMint;
    const toToken = Object.values(SOL_TOKENS).find((t) => t.mint === params.outputMint)?.symbol || params.outputMint;

    // Record in points engine
    const result = await this.swapReward.recordSwap({
      userId: params.userId,
      txHash: params.txHash,
      fromToken,
      toToken,
      notionalUsd,
      isCrossChain,
      isAiRecommended: params.isAiRecommended,
      executedAt: params.executedAt || new Date(),
    });

    return {
      ...result,
      notionalUsd,
      fromToken,
      toToken,
      dex: params.dex,
    };
  }

  // ----------------------------------------------------------
  // BEST QUOTE: Compare Jupiter vs Raydium and return the best
  //
  // This is what TrueAI's chat engine can call to find the
  // optimal route before executing a swap.
  // ----------------------------------------------------------
  async getBestQuote(params: {
    inputMint: string;
    outputMint: string;
    amount: string;
    slippageBps?: number;
  }): Promise<{
    dex: 'jupiter' | 'raydium';
    outputAmount: string;
    priceImpact: number;
    quote: JupiterQuoteResponse | RaydiumSwapQuoteResponse;
  }> {
    const results: Array<{
      dex: 'jupiter' | 'raydium';
      outputAmount: string;
      priceImpact: number;
      quote: any;
    }> = [];

    // Try Jupiter
    try {
      const jup = await this.getJupiterQuote({
        inputMint: params.inputMint,
        outputMint: params.outputMint,
        amount: params.amount,
        slippageBps: params.slippageBps ?? 50,
      });
      results.push({
        dex: 'jupiter',
        outputAmount: jup.outAmount,
        priceImpact: parseFloat(jup.priceImpactPct),
        quote: jup,
      });
    } catch (err) {
      console.warn('Jupiter quote failed:', err);
    }

    // Try Raydium
    try {
      const ray = await this.getRaydiumQuote({
        inputMint: params.inputMint,
        outputMint: params.outputMint,
        amount: params.amount,
        slippage: (params.slippageBps ?? 50) / 100,
        txVersion: 'V0',
      });
      if (ray.success) {
        results.push({
          dex: 'raydium',
          outputAmount: ray.data.outputAmount,
          priceImpact: ray.data.priceImpact,
          quote: ray,
        });
      }
    } catch (err) {
      console.warn('Raydium quote failed:', err);
    }

    if (results.length === 0) throw new Error('No quotes available from Jupiter or Raydium');

    // Return the one with the best output
    results.sort((a, b) => BigInt(b.outputAmount) > BigInt(a.outputAmount) ? 1 : -1);
    return results[0];
  }
}
