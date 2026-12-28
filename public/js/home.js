// L'image suit la leçon survolée ou atteinte au clavier.
{
  const preview = document.getElementById('preview');
  const show = (e) => {
    const src = e.target.closest?.('a[data-image]')?.dataset.image;
    if (src && preview.getAttribute('src') !== src) preview.src = src;
  };
  const list = document.querySelector('.series-list');
  list?.addEventListener('pointerover', show);
  list?.addEventListener('focusin', show);
}
