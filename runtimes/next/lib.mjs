/**
 * The same handlers for the Node and Edge route files; only `runtime` differs between them.
 *
 * GET  /api/{node,edge}?base=<url>   the scenario against the CI stand-in
 * GET  /api/{node,edge}?offline=1    crypto and webhook checks only (no network)
 * GET  /api/{node,edge}?live=1[&finish=1]
 *                                    the scenario against the real API (env PROOFAGE_API_KEY and
 *                                    PROOFAGE_SECRET_KEY of a TEST workspace)
 * POST /api/webhook/{node,edge}      a ProofAge delivery, checked with webhookHandler
 */
import { webhookHandler } from '@proofage/node';
import { runLiveScenario, runOfflineScenario, runStandInScenario } from './shared/scenario.mjs';

export function scenarioRoute(target) {
  return async function GET(request) {
    const url = new URL(request.url);
    const report = url.searchParams.has('offline')
      ? await runOfflineScenario()
      : url.searchParams.has('live')
      ? await runLiveScenario({
          apiKey: process.env.PROOFAGE_API_KEY,
          secretKey: process.env.PROOFAGE_SECRET_KEY,
          baseUrl: process.env.PROOFAGE_BASE_URL,
          target,
          finish: url.searchParams.get('finish') === '1',
        })
      : await runStandInScenario({ baseUrl: url.searchParams.get('base'), apiKey: 'pk_test_runtime_smoke', secretKey: 'sk_test_runtime_smoke' });
    return Response.json(report, { status: report.ok ? 200 : 500 });
  };
}

export function webhookRoute(target) {
  return async function POST(request) {
    const handle = webhookHandler(
      (payload) => {
        console.log(JSON.stringify({ target, webhook: 'accepted', event: payload.event, status: payload.data?.status ?? payload.status }));
      },
      { apiKey: process.env.PROOFAGE_API_KEY, secretKey: process.env.PROOFAGE_SECRET_KEY },
    );
    const response = await handle(request);
    console.log(JSON.stringify({ target, webhook: 'answered', status: response.status }));
    return response;
  };
}
