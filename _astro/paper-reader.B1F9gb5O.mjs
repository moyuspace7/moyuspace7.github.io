// Loaded only on the paper's own pages. Native links and the citation work without JS.
const tools = document.querySelector('[data-paper]');
const body = document.querySelector('main .sl-markdown-content');
if (tools && body) {
  const source = formula => formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
  const formulas = [...body.querySelectorAll('.katex')].filter(formula => source(formula) && !formula.closest('a'));
  const links = [...body.querySelectorAll('a[href*="#"]')].filter(link =>
    link.origin === location.origin && link.pathname.startsWith(tools.dataset.paper) &&
    !link.search && /^#(?:lem|prop|thm|cor|rem|ref)-[\w-]+$/.test(link.hash)
  );
  const help = tools.querySelector('.paper-help');
  help.textContent = [
    links.length && '悬停或聚焦引用可预览',
    formulas.length && '点击公式或聚焦后按回车复制 LaTeX',
  ].filter(Boolean).join(' · ');
  help.hidden = !help.textContent;

  const status = tools.querySelector('.paper-status');
  let timer;
  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = label + ' 已复制';
      clearTimeout(timer);
      timer = setTimeout(() => { status.textContent = ''; }, 2000);
    } catch {
      const dialog = tools.querySelector('dialog');
      const field = dialog.querySelector('textarea');
      field.value = text;
      if (!dialog.open) dialog.showModal();
      field.focus();
      field.select();
    }
  }
  const bib = tools.querySelector('[data-copy-bibtex]');
  bib.hidden = false;
  bib.addEventListener('click', () => copy(tools.querySelector('code').textContent, 'BibTeX'));

  // Keep the MathML intact. Rove through inline symbols with the arrow keys,
  // while every overflowing display remains a separate, focusable scroll area.
  const targets = formulas.map(formula => formula.closest('.katex-display') || formula);
  let current = targets[0];
  function setTabStop(target) {
    target.tabIndex = target === current || target.hasAttribute('data-scrollable') ? 0 : -1;
  }
  const measure = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const display = target.closest('.katex-display');
      const wide = display.scrollWidth > display.clientWidth;
      display.toggleAttribute('data-scrollable', wide);
      display.title = wide ? '左右键滚动，回车复制 LaTeX' : '左右键切换公式，回车复制 LaTeX';
      setTabStop(display);
    }
  });
  for (const [index, formula] of formulas.entries()) {
    const target = targets[index];
    target.title = '左右键切换公式，回车复制 LaTeX';
    if (target !== formula) {
      // The viewport and the typeset width can change independently as fonts load.
      measure.observe(target);
      measure.observe(formula);
    }
    setTabStop(target);
    target.addEventListener('focus', () => {
      const previous = current;
      current = target;
      setTabStop(previous);
      setTabStop(target);
    });
    target.addEventListener('click', () => {
      if (window.getSelection()?.isCollapsed !== false) copy(source(formula), 'LaTeX');
    });
    target.addEventListener('keydown', event => {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!event.repeat) copy(source(formula), 'LaTeX');
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const step = event.key === 'ArrowRight' ? 1 : -1;
        const remaining = step > 0 ? target.scrollWidth - target.clientWidth - target.scrollLeft : target.scrollLeft;
        if (target.hasAttribute('data-scrollable') && remaining > 1) target.scrollBy(step * 64, 0);
        else targets[index + step]?.focus();
      }
    });
  }
  if (links.length) installPreviews(links);
  const pdfLinks = body.querySelector('.math-pdf-links');
  if (pdfLinks && navigator.pdfViewerEnabled !== false) installPdfPreview(pdfLinks, tools.dataset.paper);
}

function installPdfPreview(list, paperPath) {
  const wide = matchMedia('(min-width: 48rem)');
  const panel = document.createElement('div');
  panel.id = 'paper-pdf-view';
  panel.hidden = true;
  list.after(panel);

  let active;
  function mark(toggle, expanded) {
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = expanded ? '收起预览' : '页内预览';
    toggle.setAttribute('aria-label', toggle.textContent + ' ' + toggle.dataset.label);
  }
  function close() {
    if (!active) return;
    mark(active, false);
    active = null;
    panel.hidden = true;
    panel.replaceChildren();
  }
  for (const link of list.querySelectorAll('a[href]')) {
    if (link.origin !== location.origin || !link.pathname.startsWith(paperPath) ||
        !link.pathname.endsWith('.pdf')) continue;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'paper-pdf-toggle';
    toggle.dataset.label = link.textContent;
    toggle.setAttribute('aria-controls', panel.id);
    mark(toggle, false);
    link.after(toggle);
    toggle.addEventListener('click', () => {
      const alreadyOpen = active === toggle;
      close();
      if (!wide.matches || alreadyOpen) return;
      active = toggle;
      mark(active, true);
      const frame = document.createElement('iframe');
      frame.title = link.textContent;
      frame.src = link.pathname;
      frame.referrerPolicy = 'no-referrer';
      panel.replaceChildren(frame);
      panel.hidden = false;
    });
  }
  wide.addEventListener('change', event => { if (!event.matches) close(); });
}

function installPreviews(links) {
  const popup = document.createElement('div');
  popup.className = 'paper-preview sl-markdown-content';
  popup.id = 'paper-preview';
  popup.setAttribute('role', 'tooltip');
  popup.hidden = true;
  document.body.append(popup);

  // Load only the cited chapter, once, after deliberate hover or keyboard focus.
  const chapters = new Map([[location.pathname, Promise.resolve(document)]]);
  async function loadChapter(pathname) {
    const result = await fetch(pathname, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!result.ok || !result.headers.get('content-type')?.startsWith('text/html')) throw Error();
    return new DOMParser().parseFromString(await result.text(), 'text/html');
  }

  let anchor, opening, closing;
  function close() {
    clearTimeout(opening);
    clearTimeout(closing);
    anchor?.removeAttribute('aria-describedby');
    anchor = null;
    popup.hidden = true;
    popup.replaceChildren();
  }
  function postponeClose() {
    clearTimeout(closing);
    closing = setTimeout(close, 200);
  }
  function position() {
    if (popup.hidden) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return close();
    const left = Math.min(rect.left, innerWidth - popup.offsetWidth - 16);
    const above = rect.top - 20;
    const below = innerHeight - rect.bottom - 20;
    const up = below < popup.offsetHeight && above > below;
    const top = up ? rect.top - popup.offsetHeight - 8 : rect.bottom + 8;
    popup.style.left = Math.max(12, left) + 'px';
    popup.style.top = Math.max(8, Math.min(top, innerHeight - popup.offsetHeight - 8)) + 'px';
  }
  async function show(link) {
    const path = link.pathname;
    if (!chapters.has(path)) chapters.set(path, loadChapter(path));
    try {
      const doc = await chapters.get(path);
      if (anchor !== link) return;
      const target = doc.getElementById(link.hash.slice(1));
      if (!target?.matches('main .sl-markdown-content :is(.math-env, p[id^="ref-"])')) return close();
      const node = target.cloneNode(true);
      node.removeAttribute('id');
      node.querySelectorAll('[id], [tabindex], [aria-describedby]').forEach(el => {
        el.removeAttribute('id');
        el.removeAttribute('tabindex');
        el.removeAttribute('aria-describedby');
      });
      node.querySelectorAll('a').forEach(el => el.replaceWith(...el.childNodes));
      node.querySelectorAll('.katex, .katex-display').forEach(el => el.removeAttribute('title'));
      popup.replaceChildren(node);
      popup.hidden = false;
      popup.scrollTop = 0;
      link.setAttribute('aria-describedby', popup.id);
      position();
    } catch {
      chapters.delete(path);
      if (anchor === link) close();
    }
  }
  function open(link, delay) {
    clearTimeout(closing);
    if (anchor === link) return;
    close();
    anchor = link;
    opening = setTimeout(() => show(link), delay);
  }
  for (const link of links) {
    // The tooltip already fetches and caches this chapter on focus or hover.
    link.dataset.astroPrefetch = 'false';
    link.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') open(link, 180);
    });
    link.addEventListener('pointerleave', postponeClose);
    link.addEventListener('focus', () => {
      if (link.matches(':focus-visible')) open(link, 0);
    });
    link.addEventListener('blur', close);
    link.addEventListener('click', close);
    link.addEventListener('keydown', event => {
      if (!popup.hidden && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        popup.scrollBy(0, event.key === 'ArrowDown' ? 64 : -64);
      }
    });
  }
  popup.addEventListener('pointerenter', () => clearTimeout(closing));
  popup.addEventListener('pointerleave', postponeClose);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
  window.addEventListener('scroll', position, { passive: true });
  window.addEventListener('resize', position);
  window.addEventListener('pagehide', close);
}
