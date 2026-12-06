#!/usr/bin/env node
/**
 * Reads a scenario report (JSON) on stdin and fails unless every check passed and it ran on the
 * expected runtime: `node check-report.mjs <label> <runtime prefix>`.
 */
const [label, runtimePrefix] = process.argv.slice(2);
let input = '';
for await (const chunk of process.stdin) input += chunk;

let report;
try {
  report = JSON.parse(input.trim().split('\n').pop());
} catch {
  console.error(`✗ ${label}: not a report:\n${input.slice(0, 2000)}`);
  process.exit(1);
}

for (const c of report.checks) {
  console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? (c.detail ? ` (${typeof c.detail === 'string' ? c.detail : JSON.stringify(c.detail)})` : '') : `: ${c.error}`}`);
}
const onRuntime = typeof report.runtime === 'string' && report.runtime.startsWith(runtimePrefix);
if (!report.ok || !onRuntime) {
  console.error(`✗ ${label}: ${report.ok ? `ran on "${report.runtime}", expected ${runtimePrefix}` : 'a check failed'}`);
  process.exit(1);
}
console.log(`✓ ${label}: @proofage/node ${report.sdk} on ${report.runtime}, ${report.checks.length} checks (${report.mode})`);
