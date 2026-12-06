/**
 * `node main.mjs <stand-in base URL>` (also `deno run …` and `bun …`): runs the scenario against
 * the stand-in and prints the report as JSON. With `live` instead of a URL it runs against the
 * real API with PROOFAGE_API_KEY / PROOFAGE_SECRET_KEY of a test workspace.
 */
import { runLiveScenario, runStandInScenario } from './shared/scenario.mjs';

const env = (name) => globalThis.Deno?.env.get(name) ?? globalThis.process?.env[name];
const argument = (globalThis.Deno?.args ?? globalThis.process.argv.slice(2))[0];

const report =
  argument === 'live'
    ? await runLiveScenario({
        apiKey: env('PROOFAGE_API_KEY'),
        secretKey: env('PROOFAGE_SECRET_KEY'),
        baseUrl: env('PROOFAGE_BASE_URL'),
        target: env('RUNTIME_SMOKE_TARGET') ?? 'cli',
        finish: env('RUNTIME_SMOKE_FINISH') === '1',
      })
    : await runStandInScenario({ baseUrl: argument, apiKey: 'pk_test_runtime_smoke', secretKey: 'sk_test_runtime_smoke' });

console.log(JSON.stringify(report));
