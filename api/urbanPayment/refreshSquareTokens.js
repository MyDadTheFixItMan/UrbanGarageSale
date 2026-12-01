// Daily job (Vercel Cron, see vercel.json). Vercel calls it with "Authorization: Bearer
// <CRON_SECRET>"; anyone else gets 401. It:
//  - renews sellers' Square access tokens not tried for 6 or more days, so they never reach
//    Square's 30-day expiry even if the seller doesn't open Urban Pay;
//  - records card payments the app took but never reported (cardSales.js);
//  - ends access to the Square accounts of deleted accounts (squareRevocations).
import crypto from 'crypto';
import { sendError } from '../_shared/http.js';
import { refreshDueConnections, processRevocations } from '../_shared/squareAccounts.js';
import { reconcileUnrecordedSales } from '../_shared/cardSales.js';

export function isCronRequest(authorization, secret = process.env.CRON_SECRET) {
  if (!secret || typeof authorization !== 'string') return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(authorization);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!isCronRequest(req.headers.authorization)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const result = {
      ...await refreshDueConnections(),
      ...await reconcileUnrecordedSales(),
      ...await processRevocations(),
    };
    if (result.failed > 0 || result.reconcileFailed > 0 || result.revocationsFailed > 0) {
      // Square asks partners to notice failed renewals; this reaches Error Reporting.
      throw new Error(`Urban Pay daily job had failures: ${JSON.stringify(result)}`);
    }
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    return sendError(res, error, 'Square token renewal failed');
  }
}
