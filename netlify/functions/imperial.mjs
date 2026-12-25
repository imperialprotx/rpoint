// Imperial Pro jobs. ISN writes each inspection to Google Calendar, and this function reads them from there. It never writes.
//   IMPERIAL_CALENDAR_ICS   a Netlify environment variable: the calendar's "Secret address in iCal format".
// That address opens the whole calendar, so it stays on the server, and only inspections are passed on.
import { createHash } from 'node:crypto';
import { env, reply, only, refuse, LIST } from '../lib/guard.mjs';

const DAY = 864e5, PAST = 90 * DAY, AHEAD = 120 * DAY, ZONE = 'America/Chicago';
const FULL = [...LIST, 'ids', 'first', 'email', 'phone', 'serviceType', 'services', 'notes'];
const PHONE = /\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}/, EMAIL = /[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}/i;
const local = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true });

function parts(ms) {
  const p = Object.fromEntries(local.formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.month}/${p.day}/${p.year}`, time: `${p.hour}:${p.minute}${p.dayPeriod}` };
}
// "20261221T210000Z" is exact. A time without Z is already local, so find the instant that reads that way in Texas.
function instant(v) {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?)$/.exec(v || '');
  if (!m) return null;
  const utc = Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5]);
  if (m[7]) return utc;
  const shown = (h) => { const p = parts(utc + h * 36e5); return p.date === `${m[2]}/${m[3]}/${m[1]}` && p.time === `${+m[4] % 12 || 12}:${m[5]}${+m[4] < 12 ? 'AM' : 'PM'}`; };
  return utc + (shown(6) ? 6 : 5) * 36e5;
}
const text = (v = '') => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

function events(ics) {
  return ics.replace(/\r?\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1).map((b) => {
    const e = {};
    for (const line of b.split('END:VEVENT')[0].split('BEGIN:VALARM')[0].split(/\r?\n/)) {
      const m = /^([A-Z-]+)(?:;[^:]*)?:(.*)$/.exec(line);
      if (m && !(m[1] in e)) e[m[1]] = m[2];
    }
    return e;
  });
}

// ISN's layout: title "3:00PM - 2501 Example Dr", then lines for date and time, address, service with price, and client.
function toJob(e) {
  const title = text(e.SUMMARY), lines = text(e.DESCRIPTION).split('\n').map((x) => x.trim()).filter(Boolean), at = instant(e.DTSTART);
  if (at === null || !e.UID || e.STATUS === 'CANCELLED' || e.RRULE) return null;
  if (!/^\d{1,2}:\d{2}\s?[AP]M - ./i.test(title) || !/^\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}\s?[AP]M$/i.test(lines[0] || '')) return null;
  if (/pier-?less/i.test(title + ' ' + (lines[2] || ''))) return null;                  // those jobs come from Stripe
  const service = (lines[2] || '').replace(/\s*\$[\d,].*$/, ''), rest = lines.slice(3), own = rest.filter((x) => !/\b(agent|realtor)\b/i.test(x));
  const named = (own[0] || '').replace(EMAIL, '').replace(PHONE, '').replace(/[·|\s]+$/, '').trim();
  const name = /[:#]|pending|\bSF\b/i.test(named) ? '' : named;
  const find = (re) => own.map((x) => re.exec(x)?.[0]).find(Boolean) || '';
  return {
    at, isn: /^[0-9a-f]{40}@/.test(e.UID), id: 'cal_' + createHash('sha256').update(e.UID).digest('hex').slice(0, 24), company: 'imperialpro',
    number: /ISN Order #\s*(\d+)/i.exec(rest.join('\n'))?.[1] || '', name, first: name.split(/\s+/)[0] || '', email: find(EMAIL), phone: find(PHONE),
    address: lines[1] || text(e.LOCATION), ...parts(at), inspector: '', service, services: [service].filter(Boolean),
    serviceType: /foundation|level b\b|elevation/i.test(service) ? 'levelb' : /commercial/i.test(service) ? 'commercial' : /sewer/i.test(service) ? 'sewer' : 'other',
    notes: rest.filter((x) => x !== own[0] || !name).join('\n'), jobStatus: '',
  };
}

// The same visit is sometimes entered by hand as well as by ISN. ISN's entry leads, and the other fills in what it lacks.
export function readJobs(ics, now = Date.now()) {
  const visits = new Map();
  for (const j of events(ics).map(toJob)) {
    if (!j || j.at < now - PAST || j.at > now + AHEAD) continue;
    const key = j.at + '|' + j.address.split(',')[0].toLowerCase().replace(/[^a-z0-9]/g, '') + '|' + (j.address.match(/\b7\d{4}\b/)?.[0] || '');
    visits.set(key, [...(visits.get(key) || []), j]);
  }
  const jobs = [...visits.values()].flatMap((v) => {
    const isn = v.filter((j) => j.isn), hand = v.filter((j) => !j.isn);
    if (isn.length !== 1 || !hand.length) return v.map((j) => ({ ...j, ids: [j.id] }));   // two ISN orders at one time are two jobs
    const [lead, ...more] = [...isn, ...hand], out = { ...lead, ids: [lead, ...more].map((j) => j.id) };
    for (const m of more) for (const k of Object.keys(m)) if (out[k] === '') out[k] = m[k];
    return [out];
  });
  const rank = (j) => (j.serviceType === 'levelb' ? 0 : 1);
  return jobs.sort((a, b) => rank(a) - rank(b) || Math.abs(a.at - now) - Math.abs(b.at - now));   // foundation jobs first, nearest to today first
}

let cache = { at: 0, ics: '' };
async function calendar() {
  if (Date.now() - cache.at < 60e3) return cache.ics;
  const url = new URL(env('IMPERIAL_CALENDAR_ICS'));
  if (url.origin !== 'https://calendar.google.com' || !url.pathname.endsWith('.ics')) throw new Error('address');
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const ics = r.ok ? await r.text() : '';
  if (!ics.startsWith('BEGIN:VCALENDAR')) throw new Error('status ' + r.status);
  cache = { at: Date.now(), ics };
  return ics;
}

export default async (req) => {
  const no = refuse(req, 'IMPERIAL_CALENDAR_ICS');
  if (no) return no;
  const url = new URL(req.url), action = url.pathname.split('/').pop();
  if (req.method !== 'GET' || !['jobs', 'job'].includes(action)) return reply(404, { error: 'not_found' });
  let jobs;
  try { jobs = readJobs(await calendar()); }
  catch (e) { console.error('The Imperial Pro calendar could not be read:', e.name, /^(address|status \d+)$/.test(e.message) ? e.message : ''); return reply(502, { error: 'worker' }); }
  if (action === 'jobs') return reply(200, { jobs: jobs.map((j) => only(j, LIST)) });
  const job = jobs.find((j) => j.ids.includes(url.searchParams.get('id')));
  return job ? reply(200, { job: only(job, FULL) }) : reply(404, { error: 'not_found' });
};

export const config = { path: ['/api/imperialpro/jobs', '/api/imperialpro/job'], rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
