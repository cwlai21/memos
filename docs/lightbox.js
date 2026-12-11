// ---- Photo viewer: tapping a photo opens it full-screen in the page (no new tab).
// Tap the photo to zoom to full size (then scroll/drag around), ‹ › or swipe for the
// memo's other photos; ×, Esc, the backdrop or the phone's Back gesture close it.
// Used by index.html and share.html; works on any `.attachments a.img-link`.
(() => {
  let box, img, counter, urls = [], idx = 0, opened = false;

  function build() {
    box = document.createElement('div');
    box.className = 'lb hidden';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Photo viewer');
    box.innerHTML = `
      <div class="lb-stage"><img class="lb-img" alt="" /></div>
      <button class="lb-btn lb-close" aria-label="Close">×</button>
      <button class="lb-btn lb-prev" aria-label="Previous photo">‹</button>
      <button class="lb-btn lb-next" aria-label="Next photo">›</button>
      <span class="lb-count"></span>`;
    document.body.appendChild(box);
    img = box.querySelector('.lb-img');
    counter = box.querySelector('.lb-count');

    box.addEventListener('click', e => {
      if (e.target.closest('.lb-close')) return close();
      if (e.target.closest('.lb-prev')) return show(idx - 1);
      if (e.target.closest('.lb-next')) return show(idx + 1);
      if (e.target === img) return toggleZoom(e);
      if (!box.classList.contains('zoomed')) close();   // backdrop
    });

    // Swipe left/right to change photo (only when not zoomed in).
    let sx = null, sy = null;
    box.addEventListener('touchstart', e => { if (e.touches.length === 1) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; } }, { passive: true });
    box.addEventListener('touchend', e => {
      if (sx == null || box.classList.contains('zoomed')) return;
      const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      sx = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) show(idx + (dx < 0 ? 1 : -1));
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) close();   // swipe down to dismiss
    });

    document.addEventListener('keydown', e => {
      if (box.classList.contains('hidden')) return;
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'ArrowLeft') show(idx - 1);
      if (e.key === 'ArrowRight') show(idx + 1);
    }, true);
    window.addEventListener('popstate', () => { if (opened) close(true); });
  }

  function show(i) {
    if (!urls.length) return;
    idx = (i + urls.length) % urls.length;
    box.classList.remove('zoomed');
    img.src = urls[idx];
    counter.textContent = urls.length > 1 ? `${idx + 1} / ${urls.length}` : '';
    box.classList.toggle('single', urls.length < 2);
  }

  // Zoom to the image's real size, keeping the tapped point under the finger.
  function toggleZoom(e) {
    const stage = box.querySelector('.lb-stage');
    if (box.classList.contains('zoomed')) { box.classList.remove('zoomed'); return; }
    const r = img.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    if (img.naturalWidth <= r.width + 1 && img.naturalHeight <= r.height + 1) return;   // already full size
    box.classList.add('zoomed');
    stage.scrollLeft = fx * img.naturalWidth - e.clientX;
    stage.scrollTop = fy * img.naturalHeight - e.clientY;
  }

  function open(list, i) {
    if (!box) build();
    urls = list;
    box.classList.remove('hidden');
    document.body.classList.add('lb-open');
    show(i);
    if (!opened) { history.pushState({ lb: true }, ''); opened = true; }   // Back closes the viewer
  }

  function close(fromPop = false) {
    if (!box || box.classList.contains('hidden')) return;
    box.classList.add('hidden');
    box.classList.remove('zoomed');
    document.body.classList.remove('lb-open');
    img.removeAttribute('src');
    if (opened) { opened = false; if (!fromPop) history.back(); }
  }

  // Capture phase: runs before other handlers, so a photo tap never opens a tab.
  document.addEventListener('click', e => {
    const a = e.target.closest('.attachments a.img-link');
    if (!a || document.body.classList.contains('batching')) return;
    e.preventDefault();
    e.stopPropagation();
    const links = [...a.closest('.attachments').querySelectorAll('a.img-link')];
    open(links.map(l => l.href), links.indexOf(a));
  }, true);

  window.openLightbox = open;
  window.closeLightbox = () => close();
})();
