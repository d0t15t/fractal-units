# Fractal Units logo

The mark is a **patch tree**: one output port branching into two cables, and each
of those into two more. It's a fractal built from the app's own parts, its cables
and port dots, and it reads as one signal splitting into many.

| File | Use |
|---|---|
| `public/logo.svg` | the full mark (three levels): start screen, large uses |
| `public/favicon.svg` | the small mark (two levels): favicon, toolbar, anything under ~48 px |
| `public/favicon-32.png` | PNG fallback favicon |
| `public/apple-touch-icon.png` | 180 px home-screen icon, on the dark background |
| `public/og.png` | 1200 × 630 link preview (Open Graph, social cards) |
| `docs/logo/banner.svg` | README header: mark, name and tagline |
| `docs/logo/app-icon.png` | 1024 px Mac app icon: the full mark on a rounded dark tile |
| `src-tauri/icons/` | the Mac app's icon sizes, made from `app-icon.png` (see below) |

All of them come from [`make_logo.py`](make_logo.py); change the mark there and
rerun it rather than editing the files:

```bash
python3 docs/logo/make_logo.py
```

After changing the app icon, also regenerate the app's icon sizes:

```bash
npx tauri icon docs/logo/app-icon.png -o src-tauri/icons
```

(then delete the `android/`, `ios/`, `Square*`, `StoreLogo` and `64x64` files it
adds, which the Mac app doesn't use).

The script renders the PNGs with headless Chrome (set `CHROME` to its path if it isn't in
the default macOS location), in a throwaway profile.

## Rules

- **Below ~48 px, use the small mark.** The full tree's eight end dots blur together.
- **Colours** are the module categories, outermost last: cables and the root port
  in process gold `#c8a26b`, then source green `#7fa37a`, modulation purple
  `#b48ad6` and utility blue `#8494b5`. Port rings are filled with the background
  `#15130f`.
- The mark is drawn for dark backgrounds. On light ones it still works (the port
  rings stay dark), but the dark background is its home.
- **The name** is set in [Space Grotesk](https://github.com/floriankarsten/space-grotesk)
  SemiBold (600), in process gold. The font is in `src/assets/fonts/` with its
  licence (SIL Open Font License 1.1), and embedded in the banner and the link
  preview so they don't depend on installed fonts.
- Tagline: *a modular instrument for building sounds*.
