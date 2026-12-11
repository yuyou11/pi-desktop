// Progressive enhancement only: the page reads fine without this file.
(() => {
  const root = document.documentElement;
  // Marks that the enhancement script runs: `.js .reveal` stays hidden until it does.
  root.classList.add('js');
  const themeQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const toggle = document.querySelector('[data-theme-toggle]');

  // ---- theme: stored choice wins, otherwise the system decides.
  const effectiveTheme = () => root.dataset.theme || (themeQuery.matches ? 'dark' : 'light');
  const syncThemeButton = () => {
    if (!toggle) return;
    const dark = effectiveTheme() === 'dark';
    toggle.setAttribute('aria-label', dark ? '切换到浅色主题' : '切换到深色主题');
    toggle.setAttribute('title', dark ? '切换到浅色主题' : '切换到深色主题');
  };

  if (toggle) {
    toggle.addEventListener('click', () => {
      const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try {
        localStorage.setItem('pi-site-theme', next);
      } catch {
        /* private mode: the choice just will not survive a reload */
      }
      syncThemeButton();
    });
    themeQuery.addEventListener('change', syncThemeButton);
    syncThemeButton();
  }

  // ---- scroll progress + the hairline under the header.
  const progress = document.querySelector('[data-progress]');
  const header = document.querySelector('.site-header');
  let ticking = false;
  const paintScroll = () => {
    ticking = false;
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    const ratio = scrollable > 0 ? Math.min(1, window.scrollY / scrollable) : 0;
    if (progress) progress.style.transform = `scaleX(${ratio})`;
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 8);
    syncActiveNav();
  };
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(paintScroll);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });

  // ---- nav: highlight the section that owns the viewport.
  const navLinks = Array.from(document.querySelectorAll('.site-nav a'));
  const targets = navLinks
    .map((link) => ({ link, section: document.querySelector(link.getAttribute('href')) }))
    .filter((entry) => entry.section);

  function syncActiveNav() {
    if (!targets.length) return;
    const marker = Math.max(120, window.innerHeight * 0.3);
    let current = null;
    for (const entry of targets) {
      if (entry.section.getBoundingClientRect().top <= marker) current = entry;
    }
    for (const entry of targets) entry.link.classList.toggle('is-active', entry === current);
  }

  // ---- reveal on first view.
  const reveals = Array.from(document.querySelectorAll('.reveal'));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!('IntersectionObserver' in window) || reducedMotion) {
    reveals.forEach((element) => element.classList.add('is-visible'));
  } else {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -6% 0px' },
    );
    reveals.forEach((element) => observer.observe(element));
  }

  // ---- copy the install commands.
  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const code = button.parentElement?.querySelector('code');
      const text = code ? code.textContent.replace(/\u00a0/g, ' ') : '';
      const original = button.textContent;
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = '已复制';
      } catch {
        button.textContent = '复制失败';
      }
      window.setTimeout(() => {
        button.textContent = original;
      }, 1600);
    });
  });

  paintScroll();
})();
