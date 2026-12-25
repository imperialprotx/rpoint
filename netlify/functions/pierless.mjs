// R Point's private link to Pier-less jobs. The browser calls this function, and this function calls the pierless-pay worker.
// Netlify environment variables, set in the Netlify dashboard and never written in code:
//   RPOINT_TOKEN       the worker's token
//   RPOINT_TEAM_CODE   a code the inspectors type once on each phone, 12 characters or more
// Without the team code, anyone who found this address could read client names, phones and addresses, so it is always required.
import { createHash, timingSafeEqual } from 'node:crypto';

const WORKER = 'https://pierless-pay.pierlessfoundation.workers.dev/api/rpoint/';
const STATUSES = ['scheduled', 'on_the_way', 'on_site', 'inspection_complete', 'report_sent'];
const LIST = ['id', 'company', 'number', 'name', 'address', 'date', 'time', 'inspector', 'service', 'jobStatus'];
const FULL = [...LIST, 'first', 'email', 'phone', 'serviceType', 'services', 'notes', 'statusLabel', 'inspectionCompletedAt', 'reportSentAt', 'reportId', 'reportUrl'];

const env = (k) => (process.env[k] || '').trim();
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const only = (job, keys) => Object.fromEntries(keys.filter((k) => job?.[k] !== undefined).map((k) => [k, job[k]]));
const hash = (s) => createHash('sha256').update(s).digest();
const goodId = (id) => typeof id === 'string' && /^in_[A-Za-z0-9_]{1,80}$/.test(id);
const goodUrl = (u) => { try { return new URL(u).protocol === 'https:' && u.length <= 450; } catch { return false; } };

export default async (req) => {
  const token = env('RPOINT_TOKEN'), code = env('RPOINT_TEAM_CODE');
  if (!token || code.length < 12) return reply(503, { error: 'not_set_up' });
  if (!timingSafeEqual(hash(req.headers.get('x-team-code') || ''), hash(encodeURIComponent(code)))) return reply(401, { error: 'team_code' });

  const url = new URL(req.url), action = url.pathname.split('/').pop();
  let path, init = {};
  if (req.method === 'GET' && action === 'jobs') path = 'jobs';
  else if (req.method === 'GET' && action === 'job') {
    const id = url.searchParams.get('id');
    if (!goodId(id)) return reply(400, { error: 'bad_id' });
    path = 'job?id=' + encodeURIComponent(id);
  } else if (req.method === 'POST' && action === 'status') {
    const b = await req.json().catch(() => null);
    if (!b || !goodId(b.id) || !STATUSES.includes(b.job_status)) return reply(400, { error: 'bad_status' });
    const out = { id: b.id, job_status: b.job_status };       // nothing else can reach the invoice
    if (b.report_id) out.report_id = String(b.report_id).slice(0, 100);
    if (b.report_url) { if (!goodUrl(b.report_url)) return reply(400, { error: 'bad_url' }); out.report_url = b.report_url; }
    path = 'status';
    init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) };
  } else return reply(404, { error: 'not_found' });

  try {
    const r = await fetch(WORKER + path, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000) });
    if (r.status === 404) return reply(404, { error: 'not_found' });
    if (!r.ok) { console.error('pierless-pay answered', r.status, 'for', action); return reply(502, { error: 'worker' }); }
    const d = await r.json();
    if (action === 'jobs') return reply(200, { jobs: (d.jobs || []).map((j) => only(j, LIST)) });
    const job = only(d.job || d, FULL);
    if (!goodId(job.id)) return reply(502, { error: 'worker' });
    return reply(200, { job });
  } catch (e) {
    console.error('pierless-pay could not be reached:', e.name);
    return reply(502, { error: 'worker' });
  }
};

export const config = { path: ['/api/pierless/jobs', '/api/pierless/job', '/api/pierless/status'], rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
