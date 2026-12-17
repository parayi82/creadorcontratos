// netlify/functions/_fecha-mx.js
//
// Fechas en hora de la Ciudad de México. Las funciones de Netlify corren en
// UTC: `new Date().toISOString().split('T')[0]` da el día siguiente desde las
// 18:00 (horario del centro) y fechaba alertas y cierres de jornada un día
// adelantado. Usa siempre estas funciones para "hoy", "ayer" o "mañana".

const FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
});

// YYYY-MM-DD de `ahora` en CDMX, desplazado `offsetDias` días.
function fechaCDMX(offsetDias = 0, ahora = new Date()) {
  const p = {};
  FMT.formatToParts(ahora).forEach(x => { p[x.type] = x.value; });
  if (!offsetDias) return `${p.year}-${p.month}-${p.day}`;
  const d = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDias);
  return d.toISOString().slice(0, 10);
}

const hoyCDMX = (ahora = new Date()) => fechaCDMX(0, ahora);

module.exports = { fechaCDMX, hoyCDMX };
