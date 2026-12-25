// Shared by the job functions. R Point has no sign in, so every request must carry the team code.
//   RPOINT_TEAM_CODE   a Netlify environment variable, 12 characters or more. Inspectors type it once on each phone.
import { createHash, timingSafeEqual } from 'node:crypto';

export const env = (k) => (process.env[k] || '').trim();
export const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export const only = (job, keys) => Object.fromEntries(keys.filter((k) => job?.[k] !== undefined).map((k) => [k, job[k]]));
export const LIST = ['id', 'company', 'number', 'name', 'address', 'date', 'time', 'inspector', 'service', 'jobStatus'];
const hash = (s) => createHash('sha256').update(s).digest();

// Returns the refusal to send, or null when the request may go on.
export function refuse(req, ...needed) {
  const code = env('RPOINT_TEAM_CODE');
  if (code.length < 12 || needed.some((k) => !env(k))) return reply(503, { error: 'not_set_up' });
  return timingSafeEqual(hash(req.headers.get('x-team-code') || ''), hash(encodeURIComponent(code))) ? null : reply(401, { error: 'team_code' });
}
