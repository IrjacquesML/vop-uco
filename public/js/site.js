// Menu mobile. Syntaxe volontairement simple, pour les anciens téléphones.
(function () {
  var menu = document.querySelector('.menu');
  var nav = document.getElementById('nav');
  if (!menu || !nav) return;

  // Le menu ouvert défile seul, dans la place qui reste sous l'en-tête.
  function fit() {
    nav.style.maxHeight = nav.classList.contains('open') ? window.innerHeight - menu.closest('.top').getBoundingClientRect().bottom + 'px' : '';
  }
  function setMenu(open) {
    nav.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', String(open));
    fit();
  }
  function toggle(e) {
    e.preventDefault();
    setMenu(!nav.classList.contains('open'));
  }
  menu.setAttribute('role', 'button');
  menu.setAttribute('aria-controls', 'nav');
  document.documentElement.classList.add('js');
  setMenu(false);

  window.addEventListener('resize', fit);
  menu.addEventListener('click', toggle);
  menu.addEventListener('keydown', function (e) { if (e.key === ' ') toggle(e); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && nav.classList.contains('open')) { setMenu(false); menu.focus(); }
  });
  document.addEventListener('click', function (e) {
    if (!nav.contains(e.target) && !menu.contains(e.target)) setMenu(false);
  });
  // Au retour arrière, le navigateur peut réafficher la page telle quelle : on referme le menu.
  window.addEventListener('pageshow', function (e) { if (e.persisted) setMenu(false); });
})();

// Bouton « Afficher » dans chaque champ de mot de passe.
(function () {
  var inputs = document.querySelectorAll('input[type=password]');
  Array.prototype.forEach.call(inputs, function (input) {
    var label = document.querySelector('label[for="' + input.id + '"]');
    var name = label ? label.textContent.trim() : 'Mot de passe';
    var box = document.createElement('div');
    var button = document.createElement('button');
    box.className = 'secret';
    button.type = 'button';
    button.setAttribute('aria-controls', input.id);
    input.parentNode.insertBefore(box, input);
    box.appendChild(input);
    box.appendChild(button);

    function show(visible) {
      input.type = visible ? 'text' : 'password';
      button.textContent = visible ? 'Masquer' : 'Afficher';
      button.setAttribute('aria-label', button.textContent + ' : ' + name);
    }
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('spellcheck', 'false');
    show(false);
    button.addEventListener('click', function () { show(input.type === 'password'); });
    // Masqué à l'envoi : le navigateur le reconnaît comme un mot de passe et ne le garde pas parmi les textes saisis.
    input.form.addEventListener('submit', function () { show(false); });
    window.addEventListener('pageshow', function (e) { if (e.persisted) show(false); });
  });
})();

// Administration : la rubrique ouverte reste visible dans la colonne de gauche.
(function () {
  var side = document.querySelector('.side');
  var here = side && side.querySelector('[aria-current]');
  if (!here) return;
  side.scrollTop = here.offsetTop - side.offsetTop - side.clientHeight / 2;
  side.scrollLeft = here.offsetLeft - side.offsetLeft - side.clientWidth / 2;
})();
