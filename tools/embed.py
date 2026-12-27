"""Copies tools/drawing.html into index.html, so R Point stays one page. Run it after changing the drawing tool."""
import pathlib, re
root = pathlib.Path(__file__).parent.parent
page = root / 'index.html'
tool = (root / 'tools/drawing.html').read_text().replace('</script', '<\\/script')
html, n = re.subn(r'(<script type="text/plain" id="drawtool">).*?(</script>)', lambda m: m[1] + tool + m[2], page.read_text(), flags=re.S)
assert n == 1 and '<!--' not in tool
page.write_text(html)
