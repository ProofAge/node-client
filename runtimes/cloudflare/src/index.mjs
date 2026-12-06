/**
 * GET  /stand-in?base=<url>   the scenario against the CI stand-in
 * GET  /live[?finish=1]       the scenario against the real API (secrets PROOFAGE_API_KEY and
 *                             PROOFAGE_SECRET_KEY of a TEST workspace; PROOFAGE_BASE_URL optional)
 * POST /webhook               a ProofAge delivery, checked with webhookHandler
 */
import { webhookHandler } from '@proofage/node';
import { runLiveScenario, runOfflineScenario, runStandInScenario } from '../shared/scenario.mjs';

const reply = (report) => Response.json(report, { status: report.ok ? 200 : 500 });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/stand-in') {
      return reply(await runStandInScenario({ baseUrl: url.searchParams.get('base'), apiKey: 'pk_test_runtime_smoke', secretKey: 'sk_test_runtime_smoke' }));
    }
    if (url.pathname === '/offline') {
      return reply(await runOfflineScenario());
    }
    if (url.pathname === '/live') {
      return reply(
        await runLiveScenario({
          apiKey: env.PROOFAGE_API_KEY,
          secretKey: env.PROOFAGE_SECRET_KEY,
          baseUrl: env.PROOFAGE_BASE_URL,
          target: 'cloudflare',
          finish: url.searchParams.get('finish') === '1',
        }),
      );
    }
    if (url.pathname === '/webhook' && request.method === 'POST') {
      const handle = webhookHandler(
        (payload) => {
          console.log(JSON.stringify({ webhook: 'accepted', event: payload.event, id: payload.data?.id ?? payload.id, status: payload.data?.status ?? payload.status }));
        },
        { apiKey: env.PROOFAGE_API_KEY, secretKey: env.PROOFAGE_SECRET_KEY },
      );
      const response = await handle(request);
      console.log(JSON.stringify({ webhook: 'answered', status: response.status }));
      return response;
    }
    return new Response('Not found', { status: 404 });
  },
};
