# Ledger download site

Plain HTML and CSS with no build step. `.github/workflows/pages.yml`
publishes this folder to GitHub Pages whenever a push to `main`
changes something in `site/`.

To preview it locally, open `index.html` in a browser, or run
`npx serve site` from the repo root.

## Adding the demo GIF

The page shows a "Demo video coming soon" placeholder until
`site/demo.gif` exists. To add one:

1. Open Ledger with a sample round: a pre-flowed AC on the flow and a
   speech doc open beside it. Make the window about 1280×720.
2. Record a short clip (10 to 20 seconds) of something people can
   follow: type a few answers on the flow using shorthand (`c1`, `vm`),
   then select them and press `` ` `` to send them into the speech doc.
   - Windows: [ScreenToGif](https://www.screentogif.com/) records a
     window region and saves a GIF directly.
   - Mac: record with ⌘⇧5 (Record Selected Portion), then convert the
     `.mov` with [Gifski](https://gif.ski/).
3. Keep it under about 5 MB so the page stays fast: 1280 px wide,
   10 to 15 fps.
4. Save it as `site/demo.gif` and commit. The placeholder disappears
   by itself, and the GIF shows at 16:9.
