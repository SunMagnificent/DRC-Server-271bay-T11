(() => {
  const toggle = document.getElementById('sidebar-toggle');
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const main = document.querySelector('.admin-main');
  const mobile = window.matchMedia('(max-width: 767px)');
  const links = [...sidebar.querySelectorAll('a[href]')];
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';

  function setOpen(open, restoreFocus = true) {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
    toggle.title = toggle.getAttribute('aria-label');
    sidebar.classList.toggle('is-open', open);
    backdrop.hidden = !open;
    main.inert = open;
    document.body.classList.toggle('admin-menu-open', open);
    if (open) (sidebar.querySelector('[aria-current="page"]') || links[0]).focus();
    else if (restoreFocus) toggle.focus();
  }

  toggle.addEventListener('click', () => setOpen(!isOpen()));
  backdrop.addEventListener('click', () => setOpen(false));
  mobile.addEventListener('change', () => setOpen(false, false));
  document.addEventListener('keydown', event => {
    if (!isOpen()) return;
    if (event.key === 'Escape') setOpen(false);
    if (event.key !== 'Tab') return;
    const first = event.shiftKey ? toggle : links.at(-1);
    if (document.activeElement === first) {
      event.preventDefault();
      (event.shiftKey ? links.at(-1) : toggle).focus();
    }
  });
})();
