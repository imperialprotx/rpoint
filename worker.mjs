// Cloudflare entry point. Serves the same job functions Netlify runs, so both hosts share one copy of the code.
// Secrets (RPOINT_TOKEN, RPOINT_TEAM_CODE, IMPERIAL_CALENDAR_ICS, ANTHROPIC_API_KEY, DRAWING_MODEL) are Worker secrets and are never written in a file.
import pierless, { config as p } from './netlify/functions/pierless.mjs';
import imperial, { config as i } from './netlify/functions/imperial.mjs';
import drawing, { config as d } from './netlify/functions/drawing.mjs';
import soil from './soil/engine.mjs';

const ROUTES = Object.fromEntries([[pierless, p], [imperial, i], [drawing, d]].flatMap(([run, c]) => c.path.map((path) => [path, run])));
// Free public soil data, so it asks for no team code. SOIL keeps USDA records by map unit, never addresses.
ROUTES['/api/soil'] = (req, env) => soil.fetch(req, { SOIL: env.SOIL });
const json = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default {
  async fetch(req, env) {
    const run = ROUTES[new URL(req.url).pathname];
    if (!run) return json(404, 'not_found');
    const { success } = await env.LIMIT.limit({ key: req.headers.get('cf-connecting-ip') || 'unknown' });
    return success ? run(req, env) : json(429, 'slow_down');
  },
};
