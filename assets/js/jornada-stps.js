/* assets/js/jornada-stps.js
 *
 * Cálculo y formato del REGISTRO ELECTRÓNICO DE LA JORNADA LABORAL
 * (Art. 132 fr. XXXIV LFT y Disposiciones de carácter general de la STPS,
 * DOF 16-12-2026).
 *
 * Funciones puras, sin red ni DOM: las usan el panel de asistencias
 * (exportación CSV / JSON / PDF) y el bot de Telegram del trabajador
 * (netlify/functions/telegram-bot.js). Funciona como script clásico en el
 * navegador (window.JornadaSTPS) y como módulo de Node (require).
 *
 * Qué pide el registro, según las disposiciones (resumen de la publicación;
 * confirmar contra el DOF):
 *   - Patrón: nombre o razón social, RFC o registro patronal.
 *   - Trabajador: nombre, CURP y puesto o categoría.
 *   - Por día: fecha, hora de inicio y de término, horas ordinarias y
 *     extraordinarias, incidencias y, en su caso, periodos de descanso.
 *   - Fecha y hora automáticas, inalterables y con historial de cambios;
 *     registro alternativo si falla la luz o el internet.
 *   - Exportable (JSON, CSV y PDF) y consultable por el trabajador, que puede
 *     pedir corrección dentro de los 15 días siguientes al registro.
 */
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.JornadaSTPS = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION_FORMATO = '2026-12-17';
  const DIAS_CORRECCION = 15;

  // Jornada máxima semanal por año (reforma LFT, DOF 01-05-2026, transitorios):
  // 48 h hasta 2026, 46 en 2027, 44 en 2028, 42 en 2029 y 40 desde 2030.
  function topeSemanal(anio) {
    const a = Number(anio);
    if (a <= 2026) return 48;
    if (a === 2027) return 46;
    if (a === 2028) return 44;
    if (a === 2029) return 42;
    return 40;
  }

  // Jornada diaria máxima sin pacto (Art. 61 LFT): 8 h diurna, 7 nocturna,
  // 7.5 mixta. Sin horario pactado se usa la diurna.
  const MIN_JORNADA_DIURNA = 480;

  const INCIDENCIAS = {
    presente: 'Asistencia',
    retraso: 'Retardo',
    falta_injustificada: 'Falta injustificada',
    falta_justificada: 'Falta justificada',
    vacaciones: 'Vacaciones',
    permiso: 'Permiso',
    incapacidad: 'Incapacidad',
    festivo: 'Descanso obligatorio (Art. 74)',
    descanso: 'Día de descanso',
    sin_registro: 'Sin registro',
  };

  const ORIGEN = {
    checador: 'Checador digital',
    adms: 'Reloj biométrico (ADMS)',
    correccion: 'Corrección con motivo',
    manual: 'Captura de RH',
    csv_zkteco: 'Importación de reloj',
    csv_generico: 'Importación CSV',
    sistema: 'Sistema',
    control_diario: 'Cierre automático de jornada',
    programacion: 'Programación de vacaciones',
    api: 'API',
    webhook: 'Webhook',
  };

  // 'HH:MM[:SS]' o 'YYYY-MM-DD[T ]HH:MM[:SS]' → minutos desde medianoche
  function aMinutos(v) {
    if (!v) return null;
    // Sello con zona horaria (ts_servidor, UTC): se lleva a la hora de México
    if (/\d[T ]\d{2}:\d{2}.*([zZ]|[+-]\d{2}:?\d{2})$/.test(String(v))) {
      const d = new Date(v);
      if (!isNaN(d)) {
        const p = {};
        new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
          .formatToParts(d).forEach(x => { p[x.type] = x.value; });
        return Number(p.hour) * 60 + Number(p.minute) + Number(p.second) / 60;
      }
    }
    const m = String(v).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/) || String(v).match(/[T ](\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 60 : 0);
  }

  function hhmm(min) {
    if (min == null || !isFinite(min)) return '';
    const t = Math.round(min);
    const h = Math.floor(t / 60) % 24, m = t % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function horas(min) { return Math.round((min || 0) / 6) / 10; } // 1 decimal

  // Diferencia fin - inicio; si fin es menor, la jornada cruzó la medianoche.
  function duracion(ini, fin) {
    if (ini == null || fin == null) return 0;
    return fin >= ini ? fin - ini : fin + 1440 - ini;
  }

  // Minutos de la jornada pactada (uno o dos turnos)
  function minutosPactados(t) {
    if (!t) return null;
    let total = 0, alguno = false;
    for (const [e, s] of [[t.hora_entrada_habitual, t.hora_salida_habitual],
                          [t.hora_entrada_habitual_2, t.hora_salida_habitual_2]]) {
      const a = aMinutos(e), b = aMinutos(s);
      if (a != null && b != null) { total += duracion(a, b); alguno = true; }
    }
    return alguno ? total : null;
  }

  // Marcaciones vigentes: sin las anuladas ni las anulaciones
  function vigentes(marcs) {
    const lista = Array.isArray(marcs) ? marcs : [];
    const anuladas = new Set(lista.filter(m => m.tipo === 'anulacion').map(m => String(m.anula_id)));
    return lista
      .filter(m => m.tipo !== 'anulacion' && !anuladas.has(String(m.id)))
      .slice()
      .sort((a, b) => String(a.hora_dispositivo || a.ts_servidor).localeCompare(String(b.hora_dispositivo || b.ts_servidor)));
  }

  // Jornada de un día. `asis` = renglón de asistencias (resumen), `marcs` =
  // marcaciones del día, `trab` = trabajador (horario pactado).
  function jornadaDelDia(asis, marcs, trab) {
    const v = vigentes(marcs);
    const correcciones = (Array.isArray(marcs) ? marcs : []).filter(m => m.fuente === 'correccion');
    let entrada = null, salida = null;
    const pausas = [];
    let entradaTs = asis?.entrada_ts || null, salidaTs = asis?.salida_ts || null;

    if (v.length) {
      const ent = v.find(m => m.tipo === 'entrada');
      const sal = [...v].reverse().find(m => m.tipo === 'salida');
      entrada = ent ? aMinutos(ent.hora_dispositivo || ent.ts_servidor) : null;
      salida = sal ? aMinutos(sal.hora_dispositivo || sal.ts_servidor) : null;
      if (ent) entradaTs = ent.ts_servidor || entradaTs;
      if (sal) salidaTs = sal.ts_servidor || salidaTs;
      let abierta = null;
      for (const m of v) {
        if (m.tipo === 'inicio_pausa') abierta = aMinutos(m.hora_dispositivo || m.ts_servidor);
        else if (m.tipo === 'fin_pausa' && abierta != null) {
          const fin = aMinutos(m.hora_dispositivo || m.ts_servidor);
          pausas.push({ inicio: abierta, fin, min: duracion(abierta, fin) });
          abierta = null;
        }
      }
      if (abierta != null) pausas.push({ inicio: abierta, fin: null, min: 0 });
    }
    if (entrada == null) entrada = aMinutos(asis?.hora_entrada);
    if (salida == null) salida = aMinutos(asis?.hora_salida);

    let minBruto = entrada != null && salida != null ? duracion(entrada, salida) : 0;
    // Segundo turno (jornada partida) guardado en el resumen
    const e2 = aMinutos(asis?.hora_entrada_2), s2 = aMinutos(asis?.hora_salida_2);
    if (e2 != null && s2 != null) minBruto += duracion(e2, s2);

    const minPausa = pausas.reduce((s, p) => s + p.min, 0);
    const minTrab = Math.max(0, minBruto - minPausa);
    const limite = minutosPactados(trab) || MIN_JORNADA_DIURNA;
    const minOrd = Math.min(minTrab, limite);
    // Extras capturadas por RH mandan sobre el cálculo
    const extrasCapturadas = (Number(asis?.horas_extra_dobles) || 0) + (Number(asis?.horas_extra_triples) || 0);
    const minExtra = extrasCapturadas > 0 ? Math.round(extrasCapturadas * 60) : Math.max(0, minTrab - limite);

    return {
      entrada, salida, pausas,
      min_pausa: minPausa,
      min_trabajados: minTrab,
      min_ordinarios: minOrd,
      min_extra: minExtra,
      status: asis?.status || (v.length ? 'presente' : null),
      fuente: asis?.fuente || (v[0]?.fuente) || null,
      entrada_ts: entradaTs,
      salida_ts: salidaTs,
      sin_conexion: v.some(m => m.sin_conexion === true),
      correcciones: correcciones.map(m => m.motivo).filter(Boolean),
      marcaciones: v.length,
    };
  }

  // Lunes (YYYY-MM-DD) de la semana de una fecha
  function lunesDe(fecha) {
    const d = new Date(fecha + 'T12:00:00Z');
    const dow = d.getUTCDay();
    d.setUTCDate(d.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
    return d.toISOString().slice(0, 10);
  }

  // Totales por semana: horas trabajadas contra el tope legal del año.
  function semanas(filas) {
    const out = {};
    for (const f of filas) {
      const k = `${f.trabajador_id}|${lunesDe(f.fecha)}`;
      const s = out[k] ||= { trabajador_id: f.trabajador_id, trabajador: f.trabajador, semana: lunesDe(f.fecha), min_trabajados: 0, min_extra: 0 };
      s.min_trabajados += f._min_trabajados || 0;
      s.min_extra += f._min_extra || 0;
    }
    return Object.values(out).map(s => {
      const tope = topeSemanal(s.semana.slice(0, 4));
      return { ...s, horas_trabajadas: horas(s.min_trabajados), horas_extra: horas(s.min_extra),
        tope_semanal: tope, excede_tope: s.min_trabajados - s.min_extra > tope * 60 };
    }).sort((a, b) => a.trabajador.localeCompare(b.trabajador) || a.semana.localeCompare(b.semana));
  }

  const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

  // Renglones del registro a partir de la respuesta de /api/reporte-asistencias.
  // patron = { razon_social, rfc, registro_patronal }
  // ¿Descansa ese día? (dias_descanso: 0=domingo..6=sábado; sin configurar,
  // sábado y domingo, igual que el motor de faltas)
  function esDescanso(t, fecha) {
    const dow = new Date(fecha + 'T12:00:00Z').getUTCDay();
    return Array.isArray(t?.dias_descanso) && t.dias_descanso.length ? t.dias_descanso.includes(dow) : (dow === 0 || dow === 6);
  }

  // hoy (YYYY-MM-DD, opcional): los días posteriores sin registro no se listan.
  function filasRegistro(rep, patron, hoy) {
    const filas = [];
    const p = patron || {};
    for (const t of rep?.trabajadores || []) {
      const regs = rep.registros?.[t.id] || {};
      const marcs = rep.marcaciones?.[t.id] || {};
      for (const fecha of rep.dias || []) {
        let asis = regs[fecha];
        const ms = marcs[fecha];
        if (!asis && !(ms && ms.length)) continue;
        // Huecos que el reporte rellena con 'sin_registro': fuera de la relación
        // laboral o a futuro no se listan; en su día de descanso, se dice así.
        if (asis?.status === 'sin_registro' && !(ms && ms.length)) {
          if ((hoy && fecha > hoy) || (t.fecha_ingreso && fecha < t.fecha_ingreso) || (t.fecha_baja && fecha > t.fecha_baja)) continue;
          if (esDescanso(t, fecha)) asis = { ...asis, status: 'descanso' };
        }
        const j = jornadaDelDia(asis, ms, t);
        const incidencia = INCIDENCIAS[j.status] || j.status || '';
        filas.push({
          patron_razon_social: p.razon_social || '',
          patron_rfc: p.rfc || '',
          patron_registro_patronal: p.registro_patronal || '',
          trabajador_id: t.id,
          trabajador: t.nombre || '',
          curp: t.curp || '',
          nss: t.nss || '',
          puesto: t.puesto || '',
          modalidad: t.modalidad || 'presencial',
          fecha,
          dia: DIAS[new Date(fecha + 'T12:00:00Z').getUTCDay()],
          hora_inicio: hhmm(j.entrada),
          hora_termino: hhmm(j.salida),
          descansos: j.pausas.map(x => `${hhmm(x.inicio)}-${x.fin == null ? '(abierta)' : hhmm(x.fin)}`).join(' '),
          minutos_descanso: Math.round(j.min_pausa),
          horas_trabajadas: horas(j.min_trabajados),
          horas_ordinarias: horas(j.min_ordinarios),
          horas_extra: horas(j.min_extra),
          incidencia,
          origen: ORIGEN[j.fuente] || j.fuente || '',
          sello_servidor_entrada: j.entrada_ts || asis?.registrado_ts || '',
          sello_servidor_salida: j.salida_ts || '',
          registro_sin_conexion: j.sin_conexion ? 'sí' : 'no',
          correcciones: j.correcciones.join(' | '),
          notas: asis?.notas || '',
          _min_trabajados: j.min_trabajados,
          _min_extra: j.min_extra,
        });
      }
    }
    return filas;
  }

  const COLUMNAS = [
    ['patron_razon_social', 'Patrón (razón social)'],
    ['patron_rfc', 'RFC del patrón'],
    ['patron_registro_patronal', 'Registro patronal'],
    ['trabajador', 'Trabajador'],
    ['curp', 'CURP'],
    ['nss', 'NSS'],
    ['puesto', 'Puesto o categoría'],
    ['modalidad', 'Modalidad'],
    ['fecha', 'Fecha'],
    ['dia', 'Día'],
    ['hora_inicio', 'Hora de inicio'],
    ['hora_termino', 'Hora de término'],
    ['descansos', 'Periodos de descanso'],
    ['minutos_descanso', 'Minutos de descanso'],
    ['horas_trabajadas', 'Horas trabajadas'],
    ['horas_ordinarias', 'Horas ordinarias'],
    ['horas_extra', 'Horas extraordinarias'],
    ['incidencia', 'Incidencia'],
    ['origen', 'Origen del registro'],
    ['sello_servidor_entrada', 'Sello de servidor (entrada)'],
    ['sello_servidor_salida', 'Sello de servidor (salida)'],
    ['registro_sin_conexion', 'Registrado sin conexión'],
    ['correcciones', 'Correcciones (motivo)'],
    ['notas', 'Notas'],
  ];

  function celdaCSV(v) {
    let s = v == null ? '' : String(v);
    // Evita que Excel interprete fórmulas (inyección CSV)
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function aCSV(filas) {
    const enc = COLUMNAS.map(c => c[1]).map(celdaCSV).join(',');
    const cuerpo = filas.map(f => COLUMNAS.map(([k]) => celdaCSV(f[k])).join(','));
    return '\uFEFF' + [enc, ...cuerpo].join('\r\n');
  }

  function aJSON(filas, meta) {
    const limpias = filas.map(f => {
      const o = {};
      for (const [k] of COLUMNAS) o[k] = f[k];
      return o;
    });
    return {
      formato: 'registro_electronico_jornada',
      version: VERSION_FORMATO,
      fundamento: 'Art. 132 fr. XXXIV LFT; Disposiciones de carácter general de la STPS (DOF 16-12-2026)',
      generado_en: new Date().toISOString(),
      ...(meta || {}),
      semanas: semanas(filas).map(({ min_trabajados, min_extra, ...s }) => s),
      registros: limpias,
    };
  }

  // ¿El trabajador todavía puede pedir corrección de este día?
  function dentroPlazoCorreccion(fecha, hoy) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(hoy))) return false;
    if (fecha > hoy) return false;
    const dias = (new Date(hoy + 'T12:00:00Z') - new Date(fecha + 'T12:00:00Z')) / 86400000;
    return dias <= DIAS_CORRECCION;
  }

  return {
    VERSION_FORMATO, DIAS_CORRECCION, INCIDENCIAS, ORIGEN, COLUMNAS,
    topeSemanal, aMinutos, hhmm, horas, duracion, minutosPactados, vigentes,
    jornadaDelDia, lunesDe, semanas, filasRegistro, aCSV, aJSON, celdaCSV,
    dentroPlazoCorreccion,
  };
});
