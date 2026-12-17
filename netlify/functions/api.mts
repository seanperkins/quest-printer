import type { Config, Context } from '@netlify/functions';
import { createApiHandler, jsonResponse } from '../../server/api-handler';
import { createNeonDatabase } from '../../server/db';

let handle: ReturnType<typeof createApiHandler> | undefined;

export default async function api(req: Request, context: Context): Promise<Response> {
  if (!handle) {
    const connectionString = Netlify.env.get('DATABASE_URL');
    const hostPin = Netlify.env.get('HOST_PIN');
    if (!connectionString || !hostPin) return jsonResponse({ error: 'server_misconfigured' }, 503);
    handle = createApiHandler({ db: createNeonDatabase(connectionString), hostPin });
  }
  return handle(req, context.ip);
}

export const config: Config = {
  path: '/api/*',
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 240 },
};
