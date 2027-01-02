// Soil engine. One address or one point in, the USDA soil record for that spot out. It names no company, so any app can use it.
//   POST /  {"address":"123 Oak St, Katy, TX 77494"}   or   {"lat":29.78,"lon":-95.82}
// USDA numbers are passed on as they are. When there is none for a spot, the answer says so. Nothing is filled in.
// Only soil records are kept, by map unit. Addresses are never stored.
const USDA = 'https://sdmdataaccess.sc.egov.usda.gov/tabular/post.rest';
const TEXAS = 'https://feature.geographic.texas.gov/arcgis/rest/services/Address_Points/stratmap_address_points_48_most_recent/MapServer/0/query';
const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const SITES = ['https://rpoint.app', 'https://rpoint.neil-182.workers.dev', 'https://soil.pier-less.com'];
const KEEP = 60 * 86400, VERSION = 'v1:';

// USDA shrink and swell classes, by linear extensibility percent.
export const rate = (lep) => lep === null ? null : lep < 3 ? 'Low' : lep < 6 ? 'Moderate' : lep < 9 ? 'High' : 'Very High';

class Stop extends Error { constructor(status, code) { super(code); this.status = status; } }
const num = (x) => x === null || x === undefined || x === '' || !isFinite(x) ? null : +x;
const inches = (cm) => Math.round(cm / 2.54);
const one = (x) => Math.round(x * 10) / 10;
const get = (url, init = {}, ms = 12000) => fetch(url, { ...init, signal: AbortSignal.timeout(ms) });

async function usda(query) {
  let r;
  try {
    r = await get(USDA, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, format: 'JSON+COLUMNNAME' }) });
    if (!r.ok) throw 0;
    const t = (await r.json()).Table;
    if (!t) return [];
    return t.slice(1).map((row) => Object.fromEntries(t[0].map((k, i) => [k, row[i]])));
  } catch { throw new Stop(503, 'usda_down'); }   // USDA is offline for updates most nights, about 1 to 3 AM Central
}

// ── Address to a point ────────────────────────────────
const SHORT = { STREET: 'ST', DRIVE: 'DR', LANE: 'LN', COURT: 'CT', ROAD: 'RD', CIRCLE: 'CIR', BOULEVARD: 'BLVD', AVENUE: 'AVE', PLACE: 'PL', TRAIL: 'TRL', WY: 'WAY', PARKWAY: 'PKWY', TERRACE: 'TER', COVE: 'CV', HIGHWAY: 'HWY', FREEWAY: 'FWY', LP: 'LOOP', SQUARE: 'SQ', POINT: 'PT', CROSSING: 'XING', BEND: 'BND', ALLEY: 'ALY', NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', MOUNT: 'MT', FORT: 'FT', SAINT: 'ST' };
const words = (t) => t.toUpperCase().replace(/['.]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map((w) => SHORT[w] || w);
const starts = (long, short) => short.length > 0 && short.every((w, i) => long[i] === w);

export async function locate(text) {
  const all = words(text), street = words(text.split(',')[0]), n = (all[0] || '').match(/^(\d{1,6})[A-Z]?$/), zip = (text.match(/\b7\d{4}(?=(-\d{4})?\s*$)/) || [])[0];
  if (!n || street.length < 2) throw new Stop(400, 'address');
  const name = all.slice(1).find((w) => w.length > 2 && !Object.values(SHORT).includes(w));
  let texas = null, answered = false;
  // The Census is asked at the same time, so a slow Texas list does not double the wait. Its answer is only used when Texas has none.
  const census = get(`${CENSUS}?${new URLSearchParams({ address: text, benchmark: 'Public_AR_Current', format: 'json' })}`).then((r) => r.json()).catch(() => null);
  if (zip || name) try {
    const where = `add_number='${n[1]}' AND ` + (zip ? `post_code='${zip}'` : `UPPER(st_name) LIKE '${name}%'`);
    const r = await get(TEXAS, { method: 'POST', body: new URLSearchParams({ where, outFields: 'full_addr,post_comm,post_code', returnGeometry: 'true', outSR: '4326', f: 'json' }) }, 20000);
    const d = await r.json(); answered = Array.isArray(d.features);
    const list = (d.features || []).map((f) => ({ w: words(f.attributes.full_addr || ''), f }));
    let hit = list.filter((x) => starts(all, x.w)).sort((a, b) => b.w.length - a.w.length);
    if (!hit.length && text.includes(',')) { const near = list.filter((x) => starts(x.w, street)); if (new Set(near.map((x) => x.w.join(' '))).size === 1) hit = near; }
    // Without a zip code the same street can be in several towns. Then the town must be in what was typed.
    if (!zip && new Set(hit.map((x) => x.f.attributes.post_code)).size > 1) hit = hit.filter((x) => x.f.attributes.post_comm && all.join(' ').includes(words(x.f.attributes.post_comm).join(' ')));
    if (new Set(hit.map((x) => x.f.attributes.post_code)).size > 1) throw new Stop(400, 'need_zip');
    texas = hit[0]?.f;
  } catch (e) { if (e instanceof Stop) throw e; }
  if (texas) { const a = texas.attributes; return { lat: texas.geometry.y, lon: texas.geometry.x, matched: [a.full_addr, a.post_comm, 'TX ' + a.post_code].filter(Boolean).join(', '), placed: 'address' }; }
  try {
    const d = await census;
    // The Census returns its closest guess, which can be another street, so the street has to be the one that was typed.
    const m = (d.result?.addressMatches || []).find((x) => starts(all, words(x.matchedAddress.split(',')[0])) && (!zip || x.addressComponents.zip === zip));
    if (m) return { lat: m.coordinates.y, lon: m.coordinates.x, matched: m.matchedAddress, placed: 'street' };
  } catch {}
  // Only the Texas list can say that an address does not exist.
  throw answered ? new Stop(404, 'address_not_found') : new Stop(503, 'lookup_down');
}

// ── Point to soil ─────────────────────────────────────
const units = async (wkt) => (await usda(`SELECT DISTINCT mukey FROM SDA_Get_Mukey_from_intersection_with_WktWgs84('${wkt}')`)).map((x) => String(x.mukey)).filter((k) => /^\d+$/.test(k));

// ── Approximate PVR, by TxDOT's published method Tex-124-E ─
// The same steps as TxDOT's own worksheet (tx124.xlsm, June 2024), and it has to keep giving the worksheet's answer.
// Rise in inches by load in psi (rows, 0 to 15) and free swell in percent (columns, 0 to 35 by fives).
const RISE = [
  [0,0,0,0,0,0,0,0],
  [0,0.1546,0.4265,0.5923,0.782,0.9329,1.1222,1.2767],
  [0,0.2594,0.7734,1.1103,1.4993,1.8047,2.1827,2.4954],
  [0,0.326,1.0525,1.5617,2.1562,2.6188,3.1845,3.6583],
  [0,0.3647,1.2747,1.9539,2.7571,3.3783,4.1302,4.7675],
  [0,0.3845,1.45,2.2936,3.3059,4.0861,5.0224,5.825],
  [0,0.3925,1.5872,2.587,3.8065,4.7452,5.8637,6.8329],
  [0,0.3947,1.6943,2.8402,4.2628,5.3584,6.6567,7.7931],
  [0,0.3952,1.7783,3.0585,4.6782,5.9286,7.4038,8.7076],
  [0,0.4,1.8452,3.2468,5.0562,6.4583,8.1074,9.5783],
  [0,0.4,1.9,3.4096,5.4,6.95,8.7696,10.4069],
  [0,0.4,1.9467,3.5511,5.7127,7.4063,9.3929,11.1954],
  [0,0.4,1.9885,3.6748,5.9972,7.8295,9.9793,11.9453],
  [0,0.4,2.0274,3.7839,6.2561,8.2218,10.531,12.6586],
  [0,0.4,2.0645,3.8809,6.4922,8.5855,11.0498,13.3367],
  [0,0.4,2.1,3.9682,6.7077,8.9225,11.5379,13.9813],
];
const curve = (load, swell) => { const row = RISE[Math.min(15, Math.floor(load))], s = Math.min(35, Math.max(0, swell)), i = Math.min(6, Math.floor(s / 5)); return row[i] + (row[i + 1] - row[i]) * (s / 5 - i); };
// parts: [{ bottom (ft), pi, fines (percent passing No. 40) }], from the surface down. moisture: 'dry' | 'average' | 'wet'.
export function rise(parts, moisture) {
  let total = 0, top = 0, above = 0, was = 0;
  parts.forEach((p, i) => {
    const swell = p.pi > 60 ? 0.429 * p.pi - 11 : moisture === 'dry' ? 0.325 * p.pi - 1.75 : moisture === 'wet' ? 0.217 * p.pi - 2.9 : 0.294 * p.pi - 2.9;
    const free = Math.round(swell * 1.07 + 2.6), load = (top + p.bottom) / 2;
    const from = i ? (free > 0 && curve(above, free)) || was : 0, to = (free > 0 && curve(load, free)) || from;
    total += (to - from) * p.fines / 100; was = to; above = load; top = p.bottom;
  });
  return total;
}
// USDA records stop near 6.7 feet and the method wants 15. So two depths are worked out: as recorded, and with the deepest recorded soil carried down to 15 feet.
// Where USDA records rock, nothing is carried below it. Inspectors see both, and never one number as if it were measured.
export function pvr(layers, rock) {
  const known = layers.filter((h) => h.clay !== null || h.lep !== null);
  if (!known.length || known.some((h) => h.pi === null || h.fines === null)) return null;
  const end = known.at(-1).bottom / 30.48;
  const split = (deep) => {
    const out = [];
    for (let t = 0; t < deep - 0.05; t += 2) {
      const b = Math.min(t + 2, deep); let w = 0, pi = 0, fines = 0;
      known.forEach((h, i) => { const lo = Math.max(t, h.top / 30.48), hi = Math.min(b, i === known.length - 1 ? Math.max(deep, end) : h.bottom / 30.48), d = Math.max(0, hi - lo); w += d; pi += d * h.pi; fines += d * h.fines; });
      if (w) out.push({ bottom: b, pi: pi / w, fines: fines / w });
    }
    return out;
  };
  const both = (deep) => { const p = split(deep); return { depthFeet: one(deep), average: one(rise(p, 'average')), dry: one(rise(p, 'dry')) }; };
  return { method: 'TxDOT Tex-124-E', recorded: both(Math.min(15, end)), carried: rock || end >= 15 ? null : both(15) };
}

// One soil: its layers, the average for the top 5 feet by thickness, and the strongest layer at least 6 inches thick that starts inside them.
export function soil(rows) {
  const c = rows[0], DEEP = 152;
  const layers = rows.filter((h) => num(h.hzdept_r) !== null && num(h.hzdepb_r) !== null).map((h) => ({ top: num(h.hzdept_r), bottom: num(h.hzdepb_r), lep: num(h.lep_r), clay: num(h.claytotal_r), ll: num(h.ll_r), pi: num(h.pi_r), fines: num(h.sieveno40_r) }));
  const upper = layers.filter((h) => h.top < DEEP && h.lep !== null), thick = (h) => Math.min(h.bottom, DEEP) - h.top;
  const total = upper.reduce((s, h) => s + thick(h), 0), ground = layers.filter((h) => h.clay !== null || h.lep !== null), deep = Math.min(DEEP, Math.max(0, ...ground.map((h) => h.bottom)));   // rock has neither number
  const average = total && total >= deep * 0.75 ? one(upper.reduce((s, h) => s + h.lep * thick(h), 0) / total) : null;   // no average when much of the depth has no number
  const strongest = upper.filter((h) => thick(h) >= 15).sort((a, b) => b.lep - a.lep)[0] || null;
  // Plastic clay cannot have almost no shrink and swell. USDA's records for Bernard clay loam say 0.2 where the same soil elsewhere says 7. Such a soil gets no rating.
  const doubt = layers.some((h) => h.lep !== null && h.lep < 1 && h.clay >= 35 && h.pi >= 20);
  const clayey = layers.filter((h) => h.clay !== null && h.clay >= 35);   // USDA calls 35 percent and up clayey
  const rock = ground.length < layers.length && layers.at(-1) !== ground.at(-1);
  return {
    name: c.compname, percent: num(c.comppct_r), averagedTo: inches(deep), rockAt: rock ? inches(ground.at(-1)?.bottom ?? 0) : null, lepAverage: average, lepStrongest: strongest && strongest.lep,
    strongestAt: strongest && { top: inches(strongest.top), bottom: inches(strongest.bottom) },
    ratingAverage: doubt ? null : rate(average), ratingStrongest: doubt ? null : rate(strongest && strongest.lep), doubt, pvr: pvr(layers, rock),
    clay: clayey.length ? { starts: inches(clayey[0].top), ends: inches(clayey.at(-1).bottom), toEndOfRecord: clayey.at(-1) === ground.at(-1) } : null,
    layers: layers.map((h) => ({ ...h, top: inches(h.top), bottom: inches(h.bottom) })),
  };
}

export async function unit(mukey, env) {
  const kept = await env.SOIL?.get(VERSION + mukey, 'json').catch(() => null);
  if (kept) return kept;
  const [rows, marks] = await Promise.all([
    usda(`SELECT mu.muname,l.areaname,c.cokey,c.compname,c.comppct_r,c.majcompflag,c.compkind,h.hzdept_r,h.hzdepb_r,h.lep_r,h.claytotal_r,h.ll_r,h.pi_r,h.sieveno40_r FROM mapunit mu JOIN legend l ON l.lkey=mu.lkey LEFT JOIN component c ON c.mukey=mu.mukey LEFT JOIN chorizon h ON h.cokey=c.cokey WHERE mu.mukey='${mukey}' ORDER BY c.comppct_r DESC,c.cokey,h.hzdept_r`),
    usda(`SELECT c.cokey,i.mrulename,i.ruledepth,i.interphrc FROM component c JOIN cointerp i ON i.cokey=c.cokey WHERE c.mukey='${mukey}' AND i.ruledepth<2 AND i.mrulename IN ('ENG - Dwellings W/O Basements','ENG - Dwellings With Basements') ORDER BY i.mrulename,i.ruledepth,i.interphr DESC`),
  ]);
  if (!rows.length) return null;
  const parts = Object.values(Object.groupBy(rows.filter((r) => r.cokey), (r) => 'c' + r.cokey)).sort((a, b) => b[0].comppct_r - a[0].comppct_r);
  const main = parts.filter((p) => (p[0].majcompflag || '').trim() === 'Yes');
  const rules = { withoutBasement: 'ENG - Dwellings W/O Basements', withBasement: 'ENG - Dwellings With Basements' };
  const soils = main.filter((p) => p.some((r) => num(r.lep_r) !== null)).map((p) => ({
    ...soil(p),
    nrcs: Object.fromEntries(Object.entries(rules).map(([k, rule]) => {
      const m = marks.filter((x) => x.cokey === p[0].cokey && x.mrulename === rule);
      const top = m.find((x) => +x.ruledepth === 0);
      return [k, top ? { rating: top.interphrc, reasons: [...new Set(m.filter((x) => +x.ruledepth === 1).map((x) => x.interphrc))].filter((x) => x && !/^not limited$/i.test(x)) } : null];
    })),
  }));
  // For a soil in doubt, what USDA records for the same soil in the same survey area, under its own name and never as this spot's number.
  for (const s of soils.filter((x) => x.doubt && /^[A-Za-z ]+$/.test(x.name))) {
    const rest = await usda(`SELECT mu.muname,c.cokey,c.compname,c.comppct_r,h.hzdept_r,h.hzdepb_r,h.lep_r,h.claytotal_r,h.ll_r,h.pi_r,h.sieveno40_r FROM component c JOIN mapunit mu ON mu.mukey=c.mukey JOIN legend l ON l.lkey=mu.lkey JOIN chorizon h ON h.cokey=c.cokey WHERE c.compname='${s.name}' AND c.majcompflag='Yes' AND l.areaname='${rows[0].areaname.replace(/'/g, "''")}' AND mu.mukey<>'${mukey}' ORDER BY c.cokey,h.hzdept_r`);
    s.elsewhere = Object.values(Object.groupBy(rest, (x) => 'c' + x.cokey)).map((p) => ({ mapUnit: p[0].muname, ...soil(p) })).filter((x) => !x.doubt && x.ratingAverage).map(({ mapUnit, lepAverage, ratingAverage }) => ({ mapUnit, lepAverage, ratingAverage }));
  }
  const u = {
    mukey, mapUnit: rows[0].muname, area: rows[0].areaname, soils,
    // Ground USDA mapped without soil numbers, such as Urban land or Water, so the reader knows how much of the unit the numbers cover.
    unrated: main.filter((p) => !p.some((r) => num(r.lep_r) !== null)).map((p) => ({ name: p[0].compname, percent: num(p[0].comppct_r) })),
    source: 'USDA NRCS Soil Survey, Soil Data Access', retrieved: new Date().toISOString().slice(0, 10),
  };
  await env.SOIL?.put(VERSION + mukey, JSON.stringify(u), { expirationTtl: KEEP }).catch(() => {});
  return u;
}

export async function look({ lat, lon }, env = {}) {
  const u = (await Promise.all((await units(`point(${lon} ${lat})`)).slice(0, 1).map((k) => unit(k, env))))[0] || null;
  if (u?.soils.length) return { status: u.soils[0].doubt ? 'check' : 'found', ...u };
  // No numbers here. Soils mapped within about a quarter mile are listed as nearby, and never given as this address.
  const y = 0.0036, x = y / Math.cos(lat * Math.PI / 180), [a, b, c, d] = [lon - x, lon + x, lat - y, lat + y].map((v) => v.toFixed(6));
  const near = (await Promise.all((await units(`polygon((${a} ${c},${b} ${c},${b} ${d},${a} ${d},${a} ${c}))`)).filter((k) => k !== u?.mukey).slice(0, 8).map((k) => unit(k, env)))).filter((n) => n?.soils.length);
  return { status: 'limited', mukey: u?.mukey || null, mapUnit: u?.mapUnit || null, soils: [], unrated: u?.unrated || [], nearby: near, source: 'USDA NRCS Soil Survey, Soil Data Access', retrieved: new Date().toISOString().slice(0, 10) };
}

export default {
  async fetch(req, env) {
    const from = req.headers.get('origin') || '', head = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (SITES.includes(from)) head['Access-Control-Allow-Origin'] = from;
    const say = (status, body) => new Response(JSON.stringify(body), { status, headers: head });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...head, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    if (req.method !== 'POST') return say(405, { error: 'method' });
    if (env.LIMIT && !(await env.LIMIT.limit({ key: req.headers.get('cf-connecting-ip') || 'unknown' })).success) return say(429, { error: 'slow_down' });
    try {
      const text = await req.text(); if (text.length > 500) throw new Stop(413, 'too_large');
      let q; try { q = JSON.parse(text) || {}; } catch { throw new Stop(400, 'json'); }
      let at;
      if (typeof q.address === 'string') at = await locate(q.address.trim());
      else if (Number.isFinite(q.lat) && Number.isFinite(q.lon) && q.lat > 18 && q.lat < 72 && q.lon > -180 && q.lon < -65) at = { lat: q.lat, lon: q.lon, matched: null, placed: 'point' };
      else throw new Stop(400, 'address');
      return say(200, { at, ...await look(at, env) });
    } catch (e) {
      if (e instanceof Stop) return say(e.status, { error: e.message });
      console.error('soil', e?.name || ''); return say(500, { error: 'soil' });
    }
  },
};
