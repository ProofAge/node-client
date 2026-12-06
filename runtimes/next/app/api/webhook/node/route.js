import { webhookRoute } from '../../../../lib.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = webhookRoute('vercel-node');
