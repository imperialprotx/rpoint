"""Prepares TREC's official fillable form for R Point. Usage: python3 tools/trec.py <REI 7-6_fillable.pdf from www.trec.texas.gov>
Every word stays TREC's own. The only changes are ones 22 TAC 535.223 allows: Foundations gets a page of its own for comments,
and the printed page numbers come out so the pages can be renumbered. Writes trec/rei-7-6.pdf and trec/rei-7-6.json."""
import collections, json, pathlib, sys
import pymupdf as mu
out = pathlib.Path(__file__).parent.parent / 'trec'
src = mu.open(sys.argv[1]); assert len(src) == 6 and 'REI 7-6 (8/9/21)' in src[0].get_text()
words = lambda pages: collections.Counter(w[4] for p in pages for w in p.get_text('words'))
official = words(src)
rows, head = {}, {}
for n, p in enumerate(src):
    ws = [(w.field_name, w.field_type_string, w.rect) for w in p.widgets()]
    if n == 0: head = {k: [round(r.x0 + 2, 1), round(792 - r.y1 + 3, 1), round(r.width - 4, 1)] for k, _, r in ws}
    if n == 1: box = next(r for k, t, r in ws if k == 'Text1')
    boxes = collections.defaultdict(list)
    for k, t, r in ws:
        if t == 'CheckBox': boxes[round(r.y0 / 4)].append(r)
    marks = sorted(([sorted(b, key=lambda r: r.x0) for b in boxes.values()]), key=lambda b: b[0].y0)
    notes = sorted([(s['origin'][1], s['bbox'][2]) for b in p.get_text('dict')['blocks'] for l in b.get('lines', []) for s in l['spans'] if s['text'].strip().startswith('Comments')])
    assert n < 2 or len(marks) == len(notes) and all(len(b) == 4 for b in marks), (n, len(marks), len(notes))
    rows[n] = [[[round((r.x0 + r.x1) / 2, 1) for r in b], round((b[0].y0 + b[0].y1) / 2, 1), round(c[0], 1), max(round(c[1] + 3, 1), 174.5)] for b, c in zip(marks, notes)]
    for w in list(p.widgets()): p.delete_widget(w)

def cut(n, *areas):
    d = mu.open(); d.insert_pdf(src, from_page=n, to_page=n); p = d[0]
    for a in areas: p.add_redact_annot(mu.Rect(a), fill=False)
    if areas: p.apply_redactions(images=0, graphics=1)
    return d
def number(n):
    r = src[n].search_for('Page %d of' % (n + 1))[0]; return (r.x0 - 4, r.y0 - 2, r.x1 + 30, r.y1 + 5)
TOP, END, UP = 181, 745, 72     # Foundations ends at TOP; the rest of the page moves up by UP
d = mu.open(); d.insert_pdf(cut(0)); d.insert_pdf(cut(1, number(1)))
d.insert_pdf(cut(2, (0, TOP, 612, 768)))
frame = cut(2, (0, 92, 612, 768)); d.insert_pdf(frame)
rest = cut(2, (0, 0, 612, TOP), number(2), (0, 766, 612, 792))
d[3].show_pdf_page(mu.Rect(0, TOP - UP, 612, END - UP), rest, 0, clip=mu.Rect(0, TOP, 612, END))
for n in (3, 4, 5): d.insert_pdf(cut(n, number(n)))
d.insert_pdf(frame)
# Nothing of TREC's may be lost or changed.
new = words(list(d)[:7]); new.subtract(words(frame))
for n in range(1, 6): new.update(('Page', str(n + 1), 'of'))
diff = {k: v for k, v in (collections.Counter(new) + collections.Counter()).items()}
assert +official == diff, {k: (official[k], diff.get(k, 0)) for k in set(official) | set(diff) if official[k] != diff.get(k, 0)}
found, others = rows[2][0], [[b, y - UP, c - UP, x] for b, y, c, x in rows[2][1:]]
r1 = lambda v: [r1(x) for x in v] if isinstance(v, list) else round(792 - v, 1)
fix = lambda L: [[b, round(792 - y, 1), round(792 - c, 1), x] for b, y, c, x in L]
kind = next(s for b in src[2].get_text('dict')['blocks'] for l in b.get('lines', []) for s in l['spans'] if s['text'].startswith('Type of Foundation'))
info = {'form': 'REI 7-6 (8/9/21)', 'head': head, 'extra': [round(box.x0 + 4, 1), round(792 - box.y0 - 11, 1), round(box.width - 8, 1)],
        'number': [None] + [round(792 - src[n].search_for('Page %d of' % (n + 1))[0].y1 + 3, 1) for n in (1, 2, 2, 3, 4, 5, 2)],
        'type': [round(kind['bbox'][2] + 3, 1), round(792 - kind['origin'][1], 1)], 'found': fix([found])[0], 'rows': [None, None, None, fix(others)] + [fix(rows[n]) for n in (3, 4, 5)]}
d.set_metadata({'title': 'Property Inspection Report Form'}); d.save(out / 'rei-7-6.pdf', garbage=4, deflate=True)
(out / 'rei-7-6.json').write_text(json.dumps(info)); print(len(d), 'pages', sum(len(r or []) for r in info['rows']) + 1, 'items'); print(json.dumps(info)[:900])
