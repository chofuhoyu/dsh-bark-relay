# Vendored markdown dependencies

- `marked.esm.js` — marked 18.4.2 (MIT), from `lib/marked.esm.js`; its source map comment was removed. <https://github.com/markedjs/marked>
- `marked-cjk-friendly.esm.js` — marked-cjk-friendly 0.1.4 (MIT), from `dist/index.js`. <https://github.com/tats-u/markdown-cjk-friendly>

Their license texts are kept next to the files. `public/relay/assets/markdown.js`
imports both and owns all HTML rendering, sanitization, and page-specific markup.
