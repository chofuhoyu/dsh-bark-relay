# Vendored markdown dependencies

- `marked.esm.js` — marked 18.4.2 (MIT), from `lib/marked.esm.js`; its source map comment was removed. <https://github.com/markedjs/marked>
- `marked-cjk-friendly.esm.js` — marked-cjk-friendly 0.1.4 (MIT), from `dist/index.js`. <https://github.com/tats-u/markdown-cjk-friendly>

Their license texts are kept next to the files. `public/relay/assets/markdown.js`
imports both and owns all HTML rendering, sanitization, and page-specific markup.

# Vendored React runtime

- `react.production.min.js` — React 18.3.1 (MIT), the UMD production build.
- `react-dom.production.min.js` — ReactDOM 18.3.1 (MIT), the UMD production build.

They are the host runtime for the `dsh-auto-review-feedback` browser bundle that
a paired DSH instance uploads to the relay. License texts are next to the files.
