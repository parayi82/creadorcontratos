//! Portal del cliente · Reloj checador → «Transición a 40 horas» (dic 2026). Con el
//! horario pactado de cada trabajador activo (Expedientes → horario) calcula sus horas
//! semanales y quién excede el tope de cada año de la reforma (48 h en 2026, 46, 44, 42
//! y 40 en 2030; JornadaSTPS.topeSemanal en assets/js/jornada-stps.js). Solo lee datos.
//! Script clásico: todo lleva el prefijo `r40`.

let _r40 = null;   // { rfc, trabajadores, error, comida }

const R40_ANIOS = [2026, 2027, 2028, 2029, 2030];

function r40AnioMx() {
  return Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric' }).format(new Date()));
}

async function r40Cargar(rfc) {
  const base = 'id,nombre,puesto,hora_entrada_habitual,hora_salida_habitual,dias_descanso';
  const intentos = [base + ',hora_entrada_habitual_2,hora_salida_habitual_2', base, 'id,nombre,puesto'];
  let ultimo = null;
  for (const cols of intentos) {
    const r = await sbTodo(() => sbAuth.from('trabajadores').select(cols).eq('cliente_rfc', rfc).eq('activo', true).order('nombre').order('id'));
    if (!r.error) return { rfc, trabajadores: r.data || [], completo: r.completo !== false, sinHorarios: cols === 'id,nombre,puesto' };
    ultimo = r.error;
  }
  throw ultimo || new Error('No se pudo leer la plantilla');
}

// Horas a la semana según el horario pactado; null si no hay horario
function r40HorasSemana(t, comidaMin) {
  const J = window.JornadaSTPS;
  if (!J) return null;
  const dia = J.minutosPactados(t);
  if (dia == null || dia <= 0) return null;
  const descansos = Array.isArray(t.dias_descanso) && t.dias_descanso.length ? t.dias_descanso.length : 2;
  const dias = Math.max(0, 7 - descansos);
  const neto = Math.max(0, dia - (comidaMin || 0));
  return { dias, horasDia: neto / 60, semana: Math.round((neto * dias / 60) * 10) / 10 };
}

async function renderReforma40() {
  const el = document.getElementById('r40-contenido');
  if (!el || typeof clienteActual === 'undefined' || !clienteActual) return;
  const rfc = String(clienteActual.rfc || '').toUpperCase();
  if (!_r40 || _r40.rfc !== rfc) {
    el.innerHTML = '<div style="text-align:center;padding:60px;color:var(--ink3);">⏳ Cargando plantilla…</div>';
    try { _r40 = Object.assign({ comida: 0 }, await r40Cargar(rfc)); }
    catch (e) { console.warn('reforma40:', e && e.message); _r40 = { rfc, error: true, comida: 0 }; }
  }
  r40Pintar();
}

function r40CambiarComida(v) { if (_r40) { _r40.comida = Number(v) || 0; r40Pintar(); } }

function r40Pintar() {
  const el = document.getElementById('r40-contenido');
  if (!el || !_r40) return;
  const J = window.JornadaSTPS;
  const anio = r40AnioMx();
  const anios = R40_ANIOS.map(a => ({ a, tope: J ? J.topeSemanal(a) : null }));
  const cab = '<div class="card" style="margin-bottom:14px;">'
    + '<div class="card-title">La jornada máxima baja de 48 a 40 horas por semana</div>'
    + '<div class="card-sub" style="line-height:1.55;">La reforma a la Ley Federal del Trabajo reduce el tope semanal de forma gradual. Con el horario pactado de cada trabajador activo, este análisis le muestra quién excede el tope de cada año para que ajuste horarios, turnos o contrataciones con tiempo.</div>'
    + '<div class="r40-anios">' + anios.map(x => '<div class="r40-anio' + (x.a === anio ? ' actual' : '') + '"><span style="font-size:11px;color:var(--ink3);">' + x.a + '</span><b>' + (x.tope == null ? '—' : x.tope + ' h') + '</b><span style="font-size:10.5px;color:var(--ink3);">' + (x.a === anio ? 'este año' : 'por semana') + '</span></div>').join('') + '</div>'
    + '</div>';
  if (_r40.error) {
    el.innerHTML = cab + '<div class="card">No se pudo leer la plantilla. Revise su conexión e intente de nuevo. <button class="btn btn-primary btn-sm" onclick="_r40=null;renderReforma40()">Reintentar</button></div>';
    return;
  }
  const comida = _r40.comida || 0;
  const filas = _r40.trabajadores.map(t => ({ t, h: _r40.sinHorarios ? null : r40HorasSemana(t, comida) }));
  const con = filas.filter(f => f.h);
  const sin = filas.filter(f => !f.h);
  const futuros = anios.filter(x => x.a >= anio && x.tope != null);
  const resumen = futuros.map(x => {
    const n = con.filter(f => f.h.semana > x.tope).length;
    return '<div class="stat-card" style="flex:1;min-width:130px;background:var(--white);border:1px solid var(--border);border-radius:var(--r);padding:12px 14px;">'
      + '<div style="font-size:11px;color:var(--ink3);">' + x.a + ' · tope ' + x.tope + ' h</div>'
      + '<div style="font-size:24px;font-weight:800;" class="' + (n ? 'r40-exc' : 'r40-ok') + '">' + n + '</div>'
      + '<div style="font-size:11px;color:var(--ink2);">' + (n === 1 ? 'trabajador excede' : 'trabajadores exceden') + '</div></div>';
  }).join('');
  const hhmm = v => (J && v ? J.hhmm(J.aMinutos(v)) : '');
  const horario = t => [[t.hora_entrada_habitual, t.hora_salida_habitual], [t.hora_entrada_habitual_2, t.hora_salida_habitual_2]]
    .filter(([a, b]) => a && b).map(([a, b]) => hhmm(a) + '–' + hhmm(b)).join(' y ');
  const cols = futuros.filter(x => x.a > 2026 || anio <= 2026);
  const tabla = con.length ? '<div class="card" style="overflow-x:auto;"><table class="r40-tabla"><thead><tr><th>Trabajador</th><th class="r40-opc">Horario</th><th class="num">Días</th><th class="num">Horas/sem</th>'
    + cols.map(x => '<th class="num">' + x.a + '<br><span style="font-weight:400;">' + x.tope + ' h</span></th>').join('') + '</tr></thead><tbody>'
    + con.sort((a, b) => b.h.semana - a.h.semana).map(f => '<tr><td><b>' + esc(f.t.nombre || '') + '</b><div style="font-size:11px;color:var(--ink3);">' + esc(f.t.puesto || '') + '</div></td>'
      + '<td class="r40-opc">' + esc(horario(f.t)) + '</td><td class="num">' + f.h.dias + '</td><td class="num"><b>' + f.h.semana + '</b></td>'
      + cols.map(x => { const d = Math.round((f.h.semana - x.tope) * 10) / 10; return '<td class="num ' + (d > 0 ? 'r40-exc' : 'r40-ok') + '">' + (d > 0 ? '+' + d + ' h' : '✓') + '</td>'; }).join('')
      + '</tr>').join('') + '</tbody></table></div>' : '';
  el.innerHTML = cab
    + '<div class="card" style="margin-bottom:14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">'
    + '<label style="font-size:12.5px;color:var(--ink2);">Descontar comida o descanso fuera de la jornada: '
    + '<select onchange="r40CambiarComida(this.value)" style="margin-left:6px;padding:4px 8px;border-radius:6px;border:1px solid var(--border2);">'
    + [0, 30, 60].map(v => '<option value="' + v + '"' + (v === comida ? ' selected' : '') + '>' + (v ? v + ' min por día' : 'no descontar') + '</option>').join('') + '</select></label>'
    + '<button class="btn btn-ghost btn-sm" onclick="menuAbrir(\'asistencias-vacaciones.html\', false)">✏️ Ajustar horarios en Expedientes</button></div>'
    + (con.length ? '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">' + resumen + '</div>' : '')
    + tabla
    + (sin.length ? '<div class="card" style="margin-top:14px;"><div class="card-title" style="font-size:13px;">' + sin.length + (sin.length === 1 ? ' trabajador sin horario capturado' : ' trabajadores sin horario capturado') + '</div>'
      + '<div class="card-sub">Capture su horario habitual en Expedientes para incluirlos en el análisis: '
      + sin.slice(0, 12).map(f => esc(f.t.nombre || '')).join(', ') + (sin.length > 12 ? ' y ' + (sin.length - 12) + ' más' : '') + '.</div></div>' : '')
    + (!filas.length ? '<div class="card">No hay trabajadores activos todavía.</div>' : '')
    + (_r40.completo === false ? '<div class="card-sub" style="margin-top:10px;">⚠️ La plantilla es muy grande: el análisis muestra solo una parte.</div>' : '')
    + '<div class="mc-base" style="margin-top:14px;line-height:1.55;">Referencia para planear. Las horas se cuentan de la entrada a la salida pactadas, con los días de descanso de cada trabajador (sábado y domingo si no se capturaron). No sustituye la revisión de su asesor sobre las fechas de cada etapa, la jornada nocturna o mixta (Art. 61 LFT) y las horas extra (Arts. 66 a 68 LFT).</div>';
}
