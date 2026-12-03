# Génère les déclinaisons du logo Gyna (SVG). Couleurs de l'app : encre, ivoire, lavande, citron vert, orange.
INK, IVORY, LAV, LIME, ORANGE = "#14121F", "#F4F1EA", "#B9A7F5", "#C6F26B", "#FF6A3D"
# Sur fond clair, le citron vert manque de contraste : un vert plus soutenu, de la même famille.
LIME_DARK = "#86C232"

def mark(line, center, hole, colors=True, filled=False, lime=None):
    """Le connecteur. Le nœud central est un anneau (vraiment ajouré, donc propre sur fond transparent) ;
    les branches s'arrêtent à son bord pour ne pas se voir dans le trou."""
    import math
    a, b, c = (lime or LIME, LAV, ORANGE) if colors else (line, line, line)
    lines = ""
    for (x, y) in [(300, 120), (130, 190), (150, 400)]:
        dx, dy = x - 300, y - 300
        n = math.hypot(dx, dy)
        ex, ey = 300 + 50 * dx / n, 300 + 50 * dy / n
        lines += f'<line x1="{x}" y1="{y}" x2="{ex:.1f}" y2="{ey:.1f}"/>'
    centre = f'<circle cx="300" cy="300" r="56" fill="{center}"/>' if filled else f'<circle cx="300" cy="300" r="39" fill="none" stroke="{center}" stroke-width="34"/>'
    return f'''<g transform="translate(31 -4)">
  <g stroke="{line}" stroke-width="30" stroke-linecap="round">{lines}</g>
  <circle cx="300" cy="120" r="34" fill="{a}"/><circle cx="130" cy="190" r="34" fill="{b}"/><circle cx="150" cy="400" r="34" fill="{c}"/>
  {centre}
</g>'''

def icon(bg, line, center, hole, colors=True, filled=False, rx=112, lime=None):
    back = f'<rect width="512" height="512" rx="{rx}" fill="{bg}"/>' if bg else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">{back}{mark(line, center, hole, colors, filled, lime)}</svg>'

def logo(bg, line, center, hole, text, dot, colors=True, lime=None):
    back = f'<rect width="1040" height="400" rx="72" fill="{bg}"/>' if bg else ""
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1040 400">{back}
<g transform="translate(40 40) scale(0.625)">{mark(line, center, hole, colors, lime=lime)}</g>
<text x="318" y="262" font-family="Plus Jakarta Sans, Inter, Helvetica, Arial, sans-serif" font-weight="800" font-size="210" letter-spacing="-8" fill="{text}">gyna</text>
<circle cx="816" cy="248" r="22" fill="{dot}"/></svg>'''

files = {
  "gyna-logo-sombre.svg": logo(INK, IVORY, IVORY, INK, IVORY, LIME),
  "gyna-logo-clair.svg": logo(IVORY, INK, INK, IVORY, INK, LIME_DARK, lime=LIME_DARK),
  "gyna-logo-transparent-sombre.svg": logo(None, IVORY, IVORY, "#00000000", IVORY, LIME),
  "gyna-logo-transparent-clair.svg": logo(None, INK, INK, "#00000000", INK, LIME_DARK, lime=LIME_DARK),
  "gyna-logo-mono-blanc.svg": logo(None, "#FFFFFF", "#FFFFFF", "#00000000", "#FFFFFF", "#FFFFFF", colors=False),
  "gyna-logo-mono-noir.svg": logo(None, INK, INK, "#00000000", INK, INK, colors=False),
  "gyna-icone-sombre.svg": icon(INK, IVORY, IVORY, INK),
  "gyna-icone-clair.svg": icon(IVORY, INK, INK, IVORY, lime=LIME_DARK),
  "gyna-icone-mono-noir.svg": icon(None, INK, INK, "#00000000", colors=False),
  "gyna-icone-mono-blanc.svg": icon(None, "#FFFFFF", "#FFFFFF", "#00000000", colors=False),
  "gyna-favicon.svg": icon(INK, IVORY, IVORY, INK, filled=True, rx=120),
}
for name, svg in files.items():
    open(name, "w", encoding="utf-8").write(svg)
print(len(files))
