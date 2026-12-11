<p align="center"><img src="assets/logo.svg" width="96" height="96" alt="Pixel Lab logo"></p>

<h1 align="center">Pixel Lab</h1>

<p align="center">An offline Figma plugin for ASCII art, Bayer dithering and halftone effects.<br>Edit the selected image in place or add the result as a new layer.</p>

<p align="center"><img src="examples/ui-dark.png" width="640" alt="Pixel Lab running in Figma with a selected image"></p>

## Features

- **Three effects:** ASCII, ordered Bayer dithering (2×2, 4×4, 8×8) and rotatable halftone.
- **Edit in place:** apply the effect directly to the selected image layer. Position, size, constraints, strokes and effects are kept, and a single ⌘Z undoes it.
- **New layer:** or add the result next to the source as an independent image layer.
- **Live preview** with an original/effect comparison.
- **Tone controls:** contrast, brightness, gamma, ink density and invert.
- **Color:** custom ink and paper colors, ink sampled from the image, transparent paper.
- **Dissolve masks:** seeded noise, wipe from left and radial wipe, with feathering.
- **Six presets** and PNG export up to 2048 px.
- **Native look:** follows Figma's light and dark themes.
- **Private by design:** no network access, no dependencies at runtime. Images never leave your device.

![Presets](examples/effects-overview.png)

## Install

Pixel Lab runs as a local development plugin in the Figma desktop app. No build step is needed: `manifest.json`, `code.js` and `ui.html` are committed ready to use.

1. Clone or download this repository and keep the folder in a permanent location.
2. Open a **Design** file in the Figma desktop app.
3. Go to **Plugins → Development → Import plugin from manifest…** and choose `manifest.json` from this folder.
4. Run it from **Plugins → Development → Pixel Lab**.

> Figma always runs the folder you imported. If you have older copies of the plugin, remove them under **Plugins → Development → Manage plugins in development** and import this one again.

## Usage

1. **Select an image** (or any single layer or frame) in Figma and open Pixel Lab. The selection is imported automatically. To switch to another layer later, select it and click **Use selection**.
   You can also **Upload** a PNG, JPEG or WebP file, or use the **Demo** image.
2. Pick a preset or an effect, then adjust the settings. The preview updates as you go.
3. Apply the result:
   - **Update image** replaces the selected layer's image fill with the result. The effect is always computed from the originally imported image, so you can tweak and apply again without stacking effects.
   - **New layer** / **Create layer** adds the result as a new image layer to the right of the source. Uploaded and demo images are placed at the center of the viewport.
   - **Download PNG** saves the result to disk.

### When is in-place editing available?

**Update image** appears only for layers whose visible content comes from their own fills, such as rectangles or ellipses with an image fill, or empty frames. Layers with children, rotated layers, text and lines can't be edited in place. For these, Pixel Lab creates a new layer instead.

Strokes and layer effects stay on the layer. Because the exported image already includes them, inside or center strokes may appear twice.

## Settings

| Control | What it does |
| --- | --- |
| Cell size | Size of the character / dot / pixel grid in output pixels. Larger cells give a coarser pattern. |
| Characters | ASCII ramp from dark to light (2–40 printable characters). A trailing space renders the lightest tones. |
| Bayer matrix | 2×2, 4×4 or 8×8 threshold matrix. Larger matrices produce more intermediate tones. |
| Grid angle | Rotates the halftone grid from 0° to 90°. |
| Contrast / Brightness / Gamma | Adjust tones before the effect is applied. |
| Ink density | Higher values produce more ink, dots or dense characters. |
| Invert tones | Swaps the roles of dark and light tones. |
| Ink / Paper | Foreground and background colors. |
| Sample ink color from image | Uses each cell's average source color. |
| Transparent paper | Removes the background and keeps only the ink. |
| Dissolve | Noise, left wipe or radial wipe, with amount, feather, dust cell size, seed and reverse. |
| Longest edge | Output limit: 800, 1200, 1600 or 2048 px. Small sources are never upscaled. |

The source's alpha channel is always preserved. The checkerboard only shows transparency in the preview and is never part of the output.

## Limits

- Input: PNG, JPEG or WebP, up to 20 MB and 32 megapixels. Animated files are processed as a single frame.
- Output: PNG in sRGB, up to 2048 px on the longest edge. The live preview is capped at 820 px, so small ASCII details can differ slightly from the final output.
- Results are raster image fills. ASCII is not editable text and halftone dots are not vectors.
- Settings are not saved between sessions.

## Development

The plugin is plain JavaScript with no runtime dependencies. Edit files in `src/`, then rebuild: `code.js` and `ui.html` are generated.

```text
manifest.json          Figma plugin manifest
code.js                Generated Figma sandbox code (from src/code.js)
ui.html                Generated self-contained UI; also opens as a browser demo
src/code.js            Figma API: selection, export, in-place edit and new layers
src/engine.js          ASCII / Bayer / halftone, tone and alpha mask engine
src/ui.js              UI controller: sources, preview, export and messaging
src/ui.template.html   UI markup and styles
scripts/               Dependency-free build and validation
tests/                 Engine tests, a mocked Figma API and real browser tests
assets/                Logo (SVG, 128 px PNG) and standalone mark
examples/              Preset renders and UI screenshots
```

Requires Node.js 18+:

```sh
npm run build      # generate code.js and ui.html
npm run validate   # manifest, build parity, syntax and UI checks
npm test           # engine and Figma controller tests
```

After rebuilding, close and reopen the plugin in Figma.

Browser tests render the real UI with Canvas in Chromium:

```sh
npm install
npx playwright install chromium
npm run test:browser
```

Use `CHROME_PATH` to point to an existing Chromium binary, or `PLAYWRIGHT_MODULE` for a Playwright install elsewhere. Output goes to `test-results/`.

You can also open `ui.html` directly in a browser to try every effect and PNG export without Figma.

## Publishing

`pixel-lab-local` in `manifest.json` is a local development ID. To publish, use **Plugins → Development → Pixel Lab → Publish**, replace the `id` with the one Figma issues, and upload `assets/logo-128.png` as the icon and `assets/cover-1920x1080.png` as the cover image. Development plugins always show Figma's generic placeholder icon.

## License

[MIT](LICENSE). The demo image is drawn with Canvas at runtime; no external images or fonts are used.
