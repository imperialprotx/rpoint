"""Builds the address lookup files in addr/ from the public Texas address points (Texas Geographic Information Office, from 9-1-1 records).
Run it about once a year:  python3 tools/addresses.py FOLDER   (FOLDER keeps the downloaded pages, so a stopped run can go on)."""
import collections, concurrent.futures, json, pathlib, re, sys, time, urllib.parse, urllib.request

LAYER = 'https://feature.geographic.texas.gov/arcgis/rest/services/Address_Points/stratmap_address_points_48_most_recent/MapServer/0/query'
COUNTIES = ['Fort Bend', 'Harris', 'Montgomery', 'Brazoria', 'Galveston', 'Waller', 'Liberty', 'Chambers', 'Wharton', 'Austin', 'Grimes', 'San Jacinto', 'Walker', 'Washington', 'Colorado', 'Matagorda']
DIRS = {'N', 'S', 'E', 'W', 'NORTH', 'SOUTH', 'EAST', 'WEST'}
ROAD = set('ST DR LN CT RD CIR BLVD AVE PL TRL WAY PKWY TER CV HWY FWY LOOP SQ PT XING BND RUN PATH PASS ALY MT FM CR FT'.split())  # same names as ROAD in index.html


def ask(**p):
    for wait in (2, 4, 8, 16, 0):
        try:
            d = json.load(urllib.request.urlopen(LAYER, urllib.parse.urlencode({**p, 'f': 'json'}).encode(), timeout=60))
            if 'features' in d: return [list(x['attributes'].values()) for x in d['features']]
        except OSError: pass
        time.sleep(wait)
    raise SystemExit(f'No answer for {p}')


def download(folder):
    stats = json.dumps([{'statisticType': s, 'onStatisticField': 'objectid', 'outStatisticFieldName': s} for s in ('min', 'max')])
    pages = [(c, a) for c in COUNTIES for lo, hi in ask(where=f"county='{c}'", outStatistics=stats) for a in range(lo, hi + 1, 2000)]
    def page(job):
        c, a = job; f = folder / f'{a}.json'
        if not f.exists():
            rows = ask(where=f"county='{c}' AND objectid>={a} AND objectid<{a + 2000}", outFields='add_number,addnum_suf,full_addr,post_comm,post_code', returnGeometry='false')
            f.write_text(json.dumps(rows))
    with concurrent.futures.ThreadPoolExecutor(4) as pool: list(pool.map(page, pages))


def words(t): return re.sub(r'[^A-Z0-9]+', ' ', re.sub(r"['.]", '', t.upper())).split()
def key(street):
    w = words(street)
    if len(w) > 1 and w[0] in DIRS and not (len(w) == 2 and w[1] in ROAD): w = w[1:]
    return (w[0] + '_')[:2] if w else None
def base36(n):
    s = ''
    while True:
        n, d = divmod(n, 36); s = '0123456789abcdefghijklmnopqrstuvwxyz'[d] + s
        if not n: return s


def build(folder, out):
    streets, skipped = collections.defaultdict(set), 0
    for f in folder.glob('*.json'):
        for number, _, full, city, code in json.loads(f.read_text()):
            m = re.match(r'(\d{1,6})[A-Z]?(?:[ -]1/2)?\s+(.*\S)', (full or '').upper()); code = (code or '')[:5]
            if not m or not int(m[1]) or not re.fullmatch(r'7\d{4}', code) or not key(m[2]): skipped += 1; continue
            streets[re.sub(r'\s+', ' ', m[2]), (city or '').strip().upper(), code].add(int(m[1]))
    files = collections.defaultdict(lambda: {'c': [], 's': []})
    for (street, city, code), numbers in sorted(streets.items()):
        d = files[key(street)]
        if city not in d['c']: d['c'].append(city)
        n = sorted(numbers)
        d['s'].append([street, d['c'].index(city), code, ' '.join(base36(b - a) for a, b in zip([0] + n, n))])
    out.mkdir(exist_ok=True)
    for f in out.glob('*.json'): f.unlink()
    for k, d in files.items(): (out / f'{k}.json').write_text(json.dumps(d, separators=(',', ':')))
    print(len(files), 'files,', len(streets), 'streets,', sum(map(len, streets.values())), 'addresses, left out', skipped)


if __name__ == '__main__':
    pages = pathlib.Path(sys.argv[1]); pages.mkdir(exist_ok=True)
    if '--build-only' not in sys.argv: download(pages)
    build(pages, pathlib.Path(__file__).parent.parent / 'addr')
