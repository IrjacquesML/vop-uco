// Les deux dates ne servent qu'avec « Dates au choix ». Sans JavaScript, elles restent affichées.
(function () {
  var period = document.getElementById('periode');
  var dates = document.getElementById('dates');
  function show() {
    var on = period.value === 'dates';
    dates.hidden = !on;
    Array.prototype.forEach.call(dates.querySelectorAll('input'), function (i) { i.disabled = !on; i.required = on; });
  }
  period.addEventListener('change', show);
  window.addEventListener('pageshow', show);
  show();
})();
