(function () {
  var pref = 'light';
  try {
    var stored = localStorage.getItem('worldmonitor-theme');
    if (stored === 'dark' || stored === 'light' || stored === 'auto') {
      pref = stored;
    }
  } catch (e) {}
  var effective = pref;
  if (pref === 'auto') {
    effective = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themePref = pref;
})();
