// Aplica tema e tamanho de texto salvos antes da renderização (evita piscar).
try {
  var t = localStorage.getItem('metrick.theme');
  var dark = t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var f = localStorage.getItem('metrick.fontScale');
  if (f) document.documentElement.style.fontSize = Math.min(130, Math.max(90, Number(f))) + '%';
  if (localStorage.getItem('metrick.contrast') === 'high') document.documentElement.dataset.contrast = 'high';
} catch (e) {}
