{
  const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/’/g, "'").toLowerCase();
  const input = document.getElementById('filter');
  const cards = [...document.querySelectorAll('#cards > li')];
  input.addEventListener('input', () => {
    const words = plain(input.value).split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const card of cards) {
      const text = plain(card.dataset.text);
      card.hidden = !words.every((w) => text.includes(w));
      if (!card.hidden) shown++;
    }
    document.getElementById('none').hidden = shown > 0;
  });
}
