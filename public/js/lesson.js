// Enregistrement automatique des réponses.
{
  const form = document.getElementById('study');
  if (form && !('locked' in form.dataset)) {
    const saved = document.getElementById('saved');
    const count = document.getElementById('count');
    let timer, dirty = false, saving = false, leaving = false;

    const save = async () => {
      if (saving || !dirty) return;
      saving = true;
      dirty = false;
      saved.textContent = ' · Enregistrement…';
      try {
        const res = await fetch(form.getAttribute('action'), { // form.action désignerait les boutons nommés « action »
          method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams(new FormData(form)),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        saved.textContent = ' · Enregistré';
      } catch (err) {
        dirty = true;
        saved.textContent = ` · Non enregistré. ${err instanceof TypeError || !err.message ? 'Vérifiez votre connexion.' : err.message}`;
        clearTimeout(timer);
        timer = setTimeout(save, 10000);
        saving = false;
        return;
      }
      saving = false;
      if (dirty) save();
    };

    form.addEventListener('input', (e) => {
      dirty = true;
      if (e.target.type === 'radio') e.target.closest('.question').querySelector('.err')?.remove();
      count.textContent = form.querySelectorAll('.choices input:checked').length;
      clearTimeout(timer);
      timer = setTimeout(save, 1200);
    });
    form.addEventListener('submit', () => { leaving = true; clearTimeout(timer); });
    window.addEventListener('beforeunload', (e) => { if (dirty && !leaving) e.preventDefault(); });
  }
}
