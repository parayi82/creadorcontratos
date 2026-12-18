/* assets/js/prestaciones-calc.js — cálculos de prestaciones para los recibos.
 * UMD (navegador y pruebas en Node). Mismas reglas que el bot de Telegram
 * (netlify/functions/_telegram.js).
 *
 *   diasTrabajadosEnAnio(ingreso, anio, baja?)   días del año dentro de la relación laboral
 *   diasAguinaldo(ingreso, anio, diasAnuales?, baja?)
 *        Art. 87 LFT: 15 días como mínimo, proporcional al tiempo trabajado.
 *   diasVacacionesPorAnio(anios)                 Art. 76 LFT (reforma 2023)
 *   aniosCumplidos(ingreso, fecha)
 * Fechas en texto AAAA-MM-DD.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PrestacionesCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const esIso = s => typeof s === 'string' && ISO.test(s) && !isNaN(new Date(s + 'T12:00:00Z'));
  const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000);

  function diasDelAnio(anio) {
    return diasEntre(`${anio}-01-01`, `${anio}-12-31`) + 1;
  }

  function diasTrabajadosEnAnio(ingreso, anio, baja) {
    anio = Number(anio);
    if (!Number.isInteger(anio) || anio < 1900 || anio > 2200) return null;
    const ini = (esIso(ingreso) && ingreso > `${anio}-01-01`) ? ingreso : `${anio}-01-01`;
    const fin = (esIso(baja) && baja < `${anio}-12-31`) ? baja : `${anio}-12-31`;
    if (esIso(ingreso) && ingreso > `${anio}-12-31`) return 0;
    return Math.max(0, diasEntre(ini, fin) + 1);
  }

  function diasAguinaldo(ingreso, anio, diasAnuales, baja) {
    const base = Math.max(15, Number(diasAnuales) || 15);
    const trab = diasTrabajadosEnAnio(ingreso, anio, baja);
    if (trab === null) return null;
    const total = diasDelAnio(Number(anio));
    return {
      dias: Math.round(base * trab / total * 100) / 100,
      dias_trabajados: trab,
      dias_anio: total,
      base,
      completo: trab === total,
    };
  }

  function diasVacacionesPorAnio(anios) {
    anios = Math.floor(Number(anios) || 0);
    if (anios < 1) return 0;
    if (anios <= 5) return 10 + anios * 2;
    return 20 + Math.ceil((anios - 5) / 5) * 2;
  }

  function aniosCumplidos(ingreso, fecha) {
    if (!esIso(ingreso) || !esIso(fecha) || fecha < ingreso) return 0;
    let n = Number(fecha.slice(0, 4)) - Number(ingreso.slice(0, 4));
    if (fecha.slice(5) < ingreso.slice(5)) n--;
    return Math.max(0, n);
  }

  return { diasTrabajadosEnAnio, diasAguinaldo, diasVacacionesPorAnio, aniosCumplidos, diasDelAnio, esIso };
});
