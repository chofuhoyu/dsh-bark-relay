/* Applies the stored color mode before first paint so the page never flashes
   the wrong scheme. The full theme runtime lives in theme.js. */
(function () {
  var mode = 'system';
  var palette = 'evergreen';
  var PALETTES = ['evergreen', 'tide', 'amber', 'dusk', 'graphite'];
  try {
    var stored = window.localStorage.getItem('dsh-relay:color-mode');
    if (stored === 'light' || stored === 'dark' || stored === 'system') mode = stored;
    var storedPalette = window.localStorage.getItem('dsh-relay:theme-palette');
    if (PALETTES.indexOf(storedPalette) !== -1) palette = storedPalette;
  } catch (error) {
    /* Storage can be unavailable in private or embedded contexts; follow the OS. */
  }
  var prefersDark = false;
  try { prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (error) { prefersDark = false; }
  var scheme = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
  var root = document.documentElement;
  root.dataset.colorMode = mode;
  root.dataset.colorScheme = scheme;
  root.dataset.themePalette = palette;
  root.style.colorScheme = scheme;
})();
