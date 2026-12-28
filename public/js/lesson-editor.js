// Éditeur des questions et des versets d'une leçon.
{
  const form = document.getElementById('editor');
  const list = document.getElementById('questions');
  const data = document.getElementById('questions-data');
  const clone = (id) => document.getElementById(id).content.firstElementChild.cloneNode(true);

  const addPassage = (box, p = { ref: '', text: '' }) => {
    const el = clone('t-passage');
    el.querySelector('[data-f=ref]').value = p.ref;
    el.querySelector('[data-f=ptext]').value = p.text;
    box.querySelector('.passages').append(el);
    return el;
  };
  const addChoice = (box, c = { id: null, text: '', correct: false }) => {
    const el = clone('t-choice');
    el.dataset.id = c.id ?? '';
    el.querySelector('[data-f=correct]').name = box.dataset.group; // un seul bouton coché par question
    el.querySelector('[data-f=correct]').checked = c.correct;
    el.querySelector('[data-f=ctext]').value = c.text;
    box.querySelector('.choices-edit').append(el);
    return el;
  };
  let groups = 0;
  const addQuestion = (q = { id: null, text: '', answer: '', choices: [], passages: [{ ref: '', text: '' }] }) => {
    const el = clone('t-question');
    el.dataset.id = q.id ?? '';
    el.querySelector('[data-f=text]').value = q.text;
    el.querySelector('[data-f=answer]').value = q.answer;
    el.dataset.group = `juste-${++groups}`;
    q.choices.forEach((c) => addChoice(el, c));
    if (!q.choices.length) for (let i = 0; i < 4; i++) addChoice(el);
    q.passages.forEach((p) => addPassage(el, p));
    list.append(el);
    return el;
  };
  const renumber = () => [...list.children].forEach((el, i) => { el.querySelector('h3').textContent = `Question ${i + 1}`; });

  JSON.parse(data.value).forEach(addQuestion);
  if (!list.children.length) addQuestion();
  renumber();

  let dirty = false;
  form.addEventListener('input', () => { dirty = true; });
  document.getElementById('add-question').addEventListener('click', () => {
    const el = addQuestion();
    renumber();
    dirty = true;
    el.querySelector('input').focus();
  });
  list.addEventListener('click', (e) => {
    const action = e.target.dataset.do;
    if (!action) return;
    const box = e.target.closest('.q-edit');
    if (action === 'add-passage') addPassage(box).querySelector('input').focus();
    if (action === 'add-choice') addChoice(box).querySelector('[data-f=ctext]').focus();
    if (action === 'remove-choice') e.target.closest('.c-edit').remove();
    if (action === 'remove-passage') e.target.closest('.p-edit').remove();
    if (action === 'up') box.previousElementSibling?.before(box);
    if (action === 'down') box.nextElementSibling?.after(box);
    if (action === 'remove' && (!box.dataset.id || confirm('Retirer cette question ? Elle disparaîtra du site à l’enregistrement.'))) box.remove();
    if (action === 'up' || action === 'down') e.target.focus();
    dirty = true;
    renumber();
  });

  form.addEventListener('submit', () => {
    dirty = false;
    data.value = JSON.stringify([...list.children].map((el) => ({
      id: Number(el.dataset.id) || null,
      text: el.querySelector('[data-f=text]').value,
      answer: el.querySelector('[data-f=answer]').value,
      choices: [...el.querySelectorAll('.c-edit')].map((c) => ({
        id: Number(c.dataset.id) || null, text: c.querySelector('[data-f=ctext]').value, correct: c.querySelector('[data-f=correct]').checked,
      })),
      passages: [...el.querySelectorAll('.p-edit')].map((p) => ({
        ref: p.querySelector('[data-f=ref]').value, text: p.querySelector('[data-f=ptext]').value,
      })),
    })));
  });
  window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

  document.getElementById('image').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const img = document.getElementById('image-preview');
    img.src = URL.createObjectURL(file);
    img.hidden = false;
  });
}
