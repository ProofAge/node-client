import { webhookRoute } from '../../../../lib.mjs';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';
export const POST = webhookRoute('vercel-edge');
