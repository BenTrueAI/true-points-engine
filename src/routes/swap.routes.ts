import { Router, Request, Response } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { SwapIntegrationService } from '../services';
import { createAuthMiddleware, adminOnly } from '../middleware';
import { apiResponse, apiError } from '../utils';

// ============================================================
// Validation schemas
// ============================================================

const QuoteSchema = z.object({
  inputMint: z.string().min(1),
  outputMint: z.string().min(1),
  amount: z.string().min(1),
  slippageBps: z.number().int().min(1).max(5000).optional(),
});

const SwapConfirmedSchema = z.object({
  txHash: z.string().min(1),
  inputMint: z.string().min(1),
  outputMint: z.string().min(1),
  inputAmount: z.string().min(1),
  outputAmount: z.string().min(1),
  inputDecimals: z.number().int().min(0).max(18),
  outputDecimals: z.number().int().min(0).max(18),
  dex: z.enum(['jupiter', 'raydium']),
  isAiRecommended: z.boolean(),
  executedAt: z.string().datetime().optional(),
});

// ============================================================
// Router
// ============================================================

export function createSwapRouter(pool: Pool): Router {
  const router = Router();
  const swapService = new SwapIntegrationService(pool);
  const auth = createAuthMiddleware(pool);

  /**
   * POST /quote/jupiter
   * Get a Jupiter V6 quote.
   */
  router.post('/quote/jupiter', auth, async (req: Request, res: Response) => {
    try {
      const body = QuoteSchema.parse(req.body);
      const quote = await swapService.getJupiterQuote({
        ...body,
        slippageBps: body.slippageBps ?? 50,
      });
      res.json(apiResponse(quote));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Jupiter quote error:', err);
        res.status(502).json(apiError(err.message, 'JUPITER_ERROR'));
      }
    }
  });

  /**
   * POST /quote/raydium
   * Get a Raydium quote.
   */
  router.post('/quote/raydium', auth, async (req: Request, res: Response) => {
    try {
      const body = QuoteSchema.parse(req.body);
      const quote = await swapService.getRaydiumQuote({
        inputMint: body.inputMint,
        outputMint: body.outputMint,
        amount: body.amount,
        slippage: (body.slippageBps ?? 50) / 100,
        txVersion: 'V0',
      });
      res.json(apiResponse(quote));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Raydium quote error:', err);
        res.status(502).json(apiError(err.message, 'RAYDIUM_ERROR'));
      }
    }
  });

  /**
   * POST /quote/best
   * Compare Jupiter vs Raydium and return the best output.
   */
  router.post('/quote/best', auth, async (req: Request, res: Response) => {
    try {
      const body = QuoteSchema.parse(req.body);
      const best = await swapService.getBestQuote(body);
      res.json(apiResponse(best));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Best quote error:', err);
        res.status(502).json(apiError(err.message, 'QUOTE_ERROR'));
      }
    }
  });

  /**
   * POST /price
   * Get USD price of a Solana token.
   */
  router.post('/price', auth, async (req: Request, res: Response) => {
    try {
      const { mint } = z.object({ mint: z.string().min(1) }).parse(req.body);
      const price = await swapService.getTokenPriceUsd(mint);
      res.json(apiResponse({ mint, priceUsd: price }));
    } catch (err: any) {
      console.error('Price error:', err);
      res.status(502).json(apiError(err.message, 'PRICE_ERROR'));
    }
  });

  /**
   * POST /confirmed
   * Called after a swap tx confirms on-chain.
   * Records the swap and awards points.
   */
  router.post('/confirmed', auth, async (req: Request, res: Response) => {
    try {
      const body = SwapConfirmedSchema.parse(req.body);
      const result = await swapService.onSwapConfirmed({
        userId: req.pointsUser!.id,
        ...body,
        executedAt: body.executedAt ? new Date(body.executedAt) : new Date(),
      });
      res.json(apiResponse(result));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Swap confirmed error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  /**
   * POST /internal/confirmed
   * Internal endpoint for your backend swap service.
   * Uses admin key auth instead of user JWT.
   */
  router.post('/internal/confirmed', adminOnly, async (req: Request, res: Response) => {
    try {
      const body = SwapConfirmedSchema.extend({
        userId: z.string().uuid(),
      }).parse(req.body);
      const result = await swapService.onSwapConfirmed({
        ...body,
        executedAt: body.executedAt ? new Date(body.executedAt) : new Date(),
      });
      res.json(apiResponse(result));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Internal swap confirmed error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  return router;
}
