"""Generates every Fractal Units logo file from one definition of the mark.

Run from the repo root:  python3 docs/logo/make_logo.py
PNGs are rendered with headless Chrome (set CHROME to its path if it isn't the macOS default).

Writes:
  public/logo.svg            the full mark (three levels of branching)
  public/favicon.svg         the small mark (two levels), for favicons and the toolbar
  public/favicon-32.png      PNG fallback favicon
  public/apple-touch-icon.png  180 px home-screen icon, small mark on the dark background
  public/og.png              1200 × 630 link preview image
  docs/logo/app-icon.png    1024 px Mac app icon (the full mark on a rounded square);
                            `npx tauri icon docs/logo/app-icon.png -o src-tauri/icons` makes the app's icon set
  docs/logo/banner.svg       README header: mark, name and tagline
"""

import base64
import os
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
PUBLIC = ROOT / "public"
DOCS = ROOT / "docs/logo"
FONT = ROOT / "src/assets/fonts/SpaceGrotesk.woff2"  # SIL Open Font License, see OFL.txt next to it
CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")

BG = "#15130f"
PANEL = "#1f1c17"
LINE = "#3a342a"
MUTED = "#9a9081"
GOLD = "#c8a26b"  # process modules
GREEN = "#7fa37a"  # sources
PURPLE = "#b48ad6"  # modulation
BLUE = "#8494b5"  # utilities

TAGLINE = "a modular instrument for building sounds"


def f(x: float) -> str:
    return f"{x:.2f}".rstrip("0").rstrip(".")


def tree(xs, spread, widths, radii, colours) -> str:
    """The mark: one output port branching into two cables per level, ending in filled dots.
    `xs`, `spread`, `radii` and `colours` have one entry per level of ports; `widths` one per level of cables.
    Drawn in a 100 × 100 box."""
    cables, dots = [], []
    levels = len(xs) - 1
    nodes = [(xs[0], 50.0)]
    for lv in range(levels):
        nxt = []
        for x0, y0 in nodes:
            for s in (-1, 1):
                x1, y1 = xs[lv + 1], y0 + s * spread[lv + 1]
                dx = (x1 - x0) * 0.55
                cables.append(
                    f'<path d="M{f(x0)},{f(y0)} C{f(x0 + dx)},{f(y0)} {f(x1 - dx)},{f(y1)} {f(x1)},{f(y1)}" '
                    f'fill="none" stroke="{GOLD}" stroke-width="{f(widths[lv])}" stroke-linecap="round"/>'
                )
                nxt.append((x1, y1))
        for x0, y0 in nodes:
            r = radii[lv]
            dots.append(f'<circle cx="{f(x0)}" cy="{f(y0)}" r="{f(r)}" fill="{BG}" stroke="{colours[lv]}" stroke-width="{f(r * 0.5)}"/>')
        nodes = nxt
    for x0, y0 in nodes:
        dots.append(f'<circle cx="{f(x0)}" cy="{f(y0)}" r="{f(radii[levels])}" fill="{colours[levels]}"/>')
    return "".join(cables + dots)


FULL = tree(xs=(12, 44, 70, 88), spread=(0, 22, 11, 5.5), widths=(6.0, 4.4, 3.2), radii=(8.5, 6.4, 4.8, 3.6), colours=(GOLD, GREEN, PURPLE, BLUE))
SMALL = tree(xs=(18, 54, 84), spread=(0, 24, 12), widths=(8.5, 6.0), radii=(12.0, 9.0, 6.8), colours=(GOLD, GREEN, PURPLE))


def svg(body: str, w: int = 100, h: int = 100, extra: str = "") -> str:
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}"{extra}>{body}</svg>\n'


def font_face() -> str:
    data = base64.b64encode(FONT.read_bytes()).decode()
    return f"@font-face {{ font-family: 'Space Grotesk'; src: url(data:font/woff2;base64,{data}) format('woff2'); font-weight: 300 700; }}"


def place(mark: str, x: float, y: float, size: float) -> str:
    return f'<g transform="translate({f(x)},{f(y)}) scale({f(size / 100)})">{mark}</g>'


def banner() -> str:
    """README header. The name and tagline are text in Space Grotesk, embedded in the SVG."""
    w, h = 1200, 300
    body = (
        f"<style>{font_face()}</style>"
        f'<rect width="{w}" height="{h}" rx="22" fill="{BG}"/>'
        + place(FULL, 52, 40, 220)
        + f'<text x="316" y="160" fill="{GOLD}" font-family="Space Grotesk, sans-serif" font-weight="600" font-size="104" letter-spacing="1">Fractal Units</text>'
        f'<text x="320" y="218" fill="{MUTED}" font-family="Space Grotesk, sans-serif" font-weight="400" font-size="31">{TAGLINE}</text>'
    )
    return svg(body, w, h)


def og_html() -> str:
    """1200 × 630 link preview, rendered to PNG."""
    return f"""<!doctype html><meta charset="utf-8"><style>{font_face()}
  html, body {{ margin: 0; width: 1200px; height: 630px; background: {BG}; overflow: hidden; }}
  body {{ display: flex; flex-direction: column; align-items: center; justify-content: center; font-family: 'Space Grotesk', sans-serif; }}
  h1 {{ margin: 18px 0 8px; font-size: 104px; font-weight: 600; letter-spacing: 1px; color: {GOLD}; }}
  p {{ margin: 0; font-size: 34px; color: {MUTED}; }}
  .url {{ position: absolute; bottom: 34px; font-size: 24px; color: #6f6759; }}
</style>
{svg(FULL, extra=' style="width:250px;height:250px"')}
<h1>Fractal Units</h1><p>{TAGLINE}</p><div class="url">d0t15t.github.io/fractal-units</div>"""


def icon_html(mark: str, size: int, background: str | None, pad: float) -> str:
    bg = background or "transparent"
    inner = size * (1 - 2 * pad)
    return f"""<!doctype html><style>html, body {{ margin: 0; width: {size}px; height: {size}px; background: {bg}; overflow: hidden; }}
  svg {{ position: absolute; left: {f(size * pad)}px; top: {f(size * pad)}px; width: {f(inner)}px; height: {f(inner)}px; }}</style>
{svg(mark)}"""


def app_icon_html() -> str:
    # Apple's grid: an 824 px rounded square centred in 1024, corner radius 185.
    return f"""<!doctype html><style>html, body {{ margin: 0; width: 1024px; height: 1024px; background: transparent; overflow: hidden; }}
  .tile {{ position: absolute; left: 100px; top: 100px; width: 824px; height: 824px; border-radius: 185px; background: {BG}; }}
  svg {{ position: absolute; left: 212px; top: 212px; width: 600px; height: 600px; }}</style>
<div class="tile"></div>{svg(FULL)}"""


def render(html: str, out: Path, w: int, h: int) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        page = Path(tmp) / "page.html"
        page.write_text(html)
        subprocess.run(
            [
                CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
                f"--user-data-dir={tmp}/profile", "--default-background-color=00000000",
                f"--window-size={w},{h}", f"--screenshot={out}", page.as_uri(),
            ],
            check=True, capture_output=True,
        )


if __name__ == "__main__":
    PUBLIC.mkdir(exist_ok=True)
    (PUBLIC / "logo.svg").write_text(svg(FULL))
    (PUBLIC / "favicon.svg").write_text(svg(SMALL))
    (DOCS / "banner.svg").write_text(banner())
    render(icon_html(SMALL, 32, None, 0.0), PUBLIC / "favicon-32.png", 32, 32)
    render(icon_html(SMALL, 180, BG, 0.14), PUBLIC / "apple-touch-icon.png", 180, 180)
    render(og_html(), PUBLIC / "og.png", 1200, 630)
    render(app_icon_html(), DOCS / "app-icon.png", 1024, 1024)
    for p in ["public/logo.svg", "public/favicon.svg", "public/favicon-32.png", "public/apple-touch-icon.png", "public/og.png", "docs/logo/banner.svg", "docs/logo/app-icon.png"]:
        print(f"{(ROOT / p).stat().st_size:>8}  {p}")
