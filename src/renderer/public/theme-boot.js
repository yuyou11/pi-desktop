// Paint the splash in the window's theme before the stylesheet bundle arrives.
// Runs synchronously from <head>; the preload has already exposed window.piDesktop.boot.
// `applyTheme` removes these two inline variables once the real stylesheet is in effect, so a
// palette switch later still follows the `data-palette` rules.
(() => {
  const theme = window.piDesktop?.boot?.theme;
  if (!theme) return;
  const root = document.documentElement;
  root.classList.toggle('dark', !!theme.dark);
  if (theme.palette) root.dataset.palette = theme.palette;
  if (theme.background) root.style.setProperty('--background', theme.background);
  if (theme.primary) root.style.setProperty('--primary', theme.primary);
})();
