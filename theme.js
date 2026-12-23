/* تبديل الوضع النهاري/الليلي — يُحفظ في localStorage */
(function () {
  var root = document.documentElement;
  var KEY = 'helm-theme';
  var btns = document.querySelectorAll('[data-theme-toggle]');

  function apply(t) {
    root.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#07080b' : '#f2ede3');
    btns.forEach(function (b) {
      b.setAttribute('aria-pressed', String(t === 'dark'));
      b.setAttribute('aria-label', t === 'dark' ? 'تفعيل الوضع النهاري' : 'تفعيل الوضع الليلي');
      b.title = t === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي';
    });
  }

  btns.forEach(function (b) {
    b.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      localStorage.setItem(KEY, next);
      apply(next);
    });
  });

  apply(root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
})();