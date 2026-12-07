# Paris Night

A colour ASCII-art night scene of Paris: the Eiffel Tower lights up through light fog, street lamps glow, small figures walk by the pool, flowers sway in the wind, and a girl in a beret and trench coat watches the tower while her hair blows.

![Paris Night](preview.png)

It is a static page: `index.html` and two images in `assets/`, about 430 KB in total. There is no build step and nothing to install.

## Run locally

The page must be served over http(s); opening `index.html` from `file://` does not work, because the page reads image pixels and browsers block that for local files. Locally:

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

## How it works

1. Each frame is drawn into a small Canvas2D buffer where one pixel is one character cell (about 240x360 on desktop and 120x180 on mobile, 2:3, black surround).
2. The light sources (tower, lamps, windows, pool reflection) are also drawn into a half-size buffer and blurred by repeated downscaling to make the bloom.
3. One WebGL pass draws the characters. Each cell picks a glyph from an atlas sorted by measured ink coverage, the glyph is tinted with the cell colour in linear light, and the bloom and a drifting low fog are blended smoothly over the glyphs.
4. Without WebGL the page falls back to drawing the characters with Canvas2D `fillText`.

The flowers are drawn in code, on spring-driven stems pushed by gusts that travel across the beds. The girl is keyed from `assets/girl.webp`: her hair moves row by row, the tips most, and the beret and coat stay still.

## URL and hooks

- `?t=<seconds>` shows one fixed frame at that time, for example `?t=0` (dark), `?t=3` (lamps on, tower dark) or `?t=8` (fully lit). Values are clamped to 0-600; anything that is not a number is ignored.
- With `prefers-reduced-motion`, the page shows a single fully lit still. Changing the setting while the page is open takes effect at once.
- `window.paris` holds `{ ready, time, renderer, grid, frameTimes }`. `paris.skip(seconds)` moves the live clock ahead; the self-check uses it.

## Self-check

`tools/check.mjs` is not part of the site. It uses Playwright (from `npm i -g playwright`, or an existing `npx playwright` cache):

```sh
node tools/check.mjs            # add --preview to also rewrite preview.png
```

It saves screenshots to `tools/shots/` and checks that:

- the intro starts dark, the lamps come on before the tower, and the tower ends bright;
- `?t` frames are deterministic, also for very long or invalid seeks;
- a forced WebGL context loss pauses the page and restores it without restarting the intro;
- the p95 frame interval stays under 20 ms on a desktop and a phone-sized viewport.

`tools/make-assets.mjs` rebuilds `assets/` from the original images in `ref/`, which is not part of the repository.

## Credits & licence

- Code (`index.html`, `tools/`): MIT licence, see [LICENSE](LICENSE).
- Images (`assets/base-night.webp`, `assets/girl.webp`, `preview.png`): AI-generated with OpenAI gpt-image. The composition is original, inspired by the classic view of the Eiffel Tower from the Trocadéro. They are free to view but not for resale.
