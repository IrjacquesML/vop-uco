// Le champ « précisez » n'apparaît que pour la confession « Autre ».
{
  const select = document.getElementById('f-confession');
  const other = document.getElementById('other-confession');
  const sync = () => {
    other.hidden = select.value !== 'Autre';
    other.querySelector('input').required = !other.hidden;
  };
  select.addEventListener('change', sync);
  sync();
}
