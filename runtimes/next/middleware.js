/**
 * Next.js middleware runs on the Edge runtime: the crypto and webhook checks run here too.
 * GET /mw answers with the report; every other path passes through.
 */
import { NextResponse } from 'next/server';
import { runOfflineScenario } from './shared/scenario.mjs';

export const config = { matcher: ['/mw'] };

export async function middleware() {
  const report = await runOfflineScenario();
  return NextResponse.json(report, { status: report.ok ? 200 : 500 });
}
