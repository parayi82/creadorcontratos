// netlify/functions/_telegram.js
//
// Bot de Telegram del trabajador: lógica pura (comandos, cálculos y textos)
// y el envío a la API de Telegram. Lo usan telegram-bot.js (webhook) y
// telegram-vincular.js (RH, kiosco y admin).
//
// Variables de entorno (Netlify):
//   TELEGRAM_BOT_TOKEN       token que da @BotFather (secreto)
//   TELEGRAM_WEBHOOK_SECRET  texto aleatorio; Telegram lo manda en el encabezado
//                            X-Telegram-Bot-Api-Secret-Token de cada update
//   TELEGRAM_BOT_USERNAME    nombre del bot sin @ (para el enlace t.me/...)

'use strict';

const crypto = require('crypto');
const J = require('../../assets/js/jornada-stps');

const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I
const VIGENCIA_CODIGO_H = 24;

function generarCodigo(largo = 8) {
  let s = '';
  for (let i = 0; i < largo; i++) s += ALFABETO[crypto.randomInt(ALFABETO.length)];
  return s;
}

function normalizarCodigo(c) {
  return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashCodigo(c) {
  return crypto.createHash('sha256').update(normalizarCodigo(c)).digest('hex');
}

function secretoValido(recibido, esperado) {
  if (!esperado || typeof recibido !== 'string') return false;
  const a = Buffer.from(recibido), b = Buffer.from(esperado);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// "/corregir@MiBot 2026-12-15 texto" → { cmd:'corregir', args:'2026-12-15 texto' }
function parsearComando(texto) {
  const t = String(texto || '').trim();
  const m = t.match(/^\/([a-zA-Z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (!m) return { cmd: null, args: t };
  return { cmd: m[1].toLowerCase(), args: (m[2] || '').trim() };
}

// 'AAAA-MM-DD', 'DD/MM/AAAA', 'DD/MM' (año en curso) o 'hoy'/'ayer'
function parsearFecha(s, hoy) {
  const v = String(s || '').trim().toLowerCase();
  if (v === 'hoy') return hoy;
  if (v === 'ayer') return sumarDias(hoy, -1);
  let m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return valida(`${m[1]}-${m[2]}-${m[3]}`);
  m = v.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/);
  if (m) {
    const anio = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : hoy.slice(0, 4);
    return valida(`${anio}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
  }
  return null;
}
function valida(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === iso ? iso : null;
}
function sumarDias(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function diasEntre(a, b) {
  return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000);
}

// Vacaciones (Art. 76 LFT, reforma 2023): 12 días el primer año, +2 por año
// hasta 20 al quinto; después +2 por cada 5 años.
function diasVacacionesPorAnio(anios) {
  if (anios < 1) return 0;
  if (anios <= 5) return 10 + anios * 2;
  return 20 + Math.ceil((anios - 5) / 5) * 2;
}

// Último aniversario cumplido (o null si no cumple el primer año)
function ultimoAniversario(ingreso, hoy) {
  if (!ingreso) return null;
  const [y, m, d] = ingreso.split('-').map(Number);
  let anio = Number(hoy.slice(0, 4));
  const cand = a => valida(`${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`) ||
    `${a}-${String(m).padStart(2, '0')}-28`; // 29 feb en año no bisiesto
  if (cand(anio) > hoy) anio--;
  if (anio <= y) return null;
  return { fecha: cand(anio), anios: anio - y };
}

// diasTomados: días con status 'vacaciones' desde el último aniversario.
// programados: días de vacaciones autorizadas que todavía no llegan.
function calcVacaciones(ingreso, hoy, diasTomados, programados = 0) {
  const ua = ultimoAniversario(ingreso, hoy);
  if (!ua) {
    const [y, m, d] = ingreso.split('-');
    return { derecho: false, proximo: `${Number(y) + 1}-${m}-${d}`, dias_proximo: 12 };
  }
  const corresponden = diasVacacionesPorAnio(ua.anios);
  const disponibles = Math.max(0, corresponden - diasTomados - programados);
  return {
    derecho: true, aniversario: ua.fecha, anios: ua.anios, corresponden,
    tomados: diasTomados, programados, disponibles,
    disfrutar_antes: sumarMesesISO(ua.fecha, 6), // Art. 81: dentro de los 6 meses siguientes
  };
}
function sumarMesesISO(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

// Aguinaldo (Art. 87 LFT): 15 días de salario como mínimo, proporcional al
// tiempo trabajado en el año. Estimado con el salario diario registrado.
function calcAguinaldo(salarioDiario, ingreso, hoy, faltasInjustificadas = 0) {
  const anio = Number(hoy.slice(0, 4));
  const ini = ingreso && ingreso > `${anio}-01-01` ? ingreso : `${anio}-01-01`;
  const fin = `${anio}-12-31`;
  const diasAnio = diasEntre(`${anio}-01-01`, fin) + 1;
  const diasLaborados = Math.max(0, diasEntre(ini, fin) + 1);
  const diasAguinaldo = 15 * diasLaborados / diasAnio;
  const sd = Number(salarioDiario) || 0;
  return {
    anio, desde: ini, dias_laborados: diasLaborados, dias_aguinaldo: Math.round(diasAguinaldo * 100) / 100,
    monto: sd > 0 ? Math.round(sd * diasAguinaldo * 100) / 100 : null,
    faltas_injustificadas: faltasInjustificadas,
    fecha_limite: `${anio}-12-20`,
  };
}

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const nada = v => v === null || v === undefined;
const dinero = n => nada(n) ? '—' : '$' + Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function fechaCorta(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  return `${dias[d.getUTCDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

const TIPO = { entrada: 'Entrada', inicio_pausa: 'Inicio de pausa', fin_pausa: 'Fin de pausa', salida: 'Salida' };

// Texto de checadas: dias = [{fecha, asis, marcs}] (más reciente primero)
function textoChecadas(dias, trab) {
  if (!dias.length) return 'No hay registros en ese periodo.';
  const lineas = ['<b>Tus registros de jornada</b>'];
  for (const { fecha, asis, marcs } of dias) {
    const j = J.jornadaDelDia(asis, marcs, trab);
    const inc = J.INCIDENCIAS[j.status] || j.status || 'Sin registro';
    let l = `\n<b>${fechaCorta(fecha)}</b> · ${esc(inc)}`;
    if (!nada(j.entrada)) l += `\n  Entrada ${J.hhmm(j.entrada)}` + (!nada(j.salida) ? ` · Salida ${J.hhmm(j.salida)}` : ' · sin salida');
    if (j.pausas.length) l += `\n  Pausas: ${j.pausas.map(p => J.hhmm(p.inicio) + '-' + (nada(p.fin) ? '…' : J.hhmm(p.fin))).join(', ')}`;
    if (j.min_trabajados) l += `\n  ${J.horas(j.min_trabajados)} h trabajadas` + (j.min_extra ? ` (${J.horas(j.min_extra)} h extra)` : '');
    if (j.sin_conexion) l += '\n  📶 Registrada sin conexión';
    if (j.correcciones.length) l += `\n  ✍️ Corregida: ${esc(j.correcciones[0]).slice(0, 120)}`;
    lineas.push(l);
  }
  lineas.push('\n¿Algo está mal? Escribe /corregir con la fecha y qué pasó (tienes 15 días).');
  return lineas.join('\n');
}

function textoSemana(dias, trab, hoy) {
  let min = 0, ext = 0;
  for (const { asis, marcs } of dias) {
    const j = J.jornadaDelDia(asis, marcs, trab);
    min += j.min_trabajados; ext += j.min_extra;
  }
  const tope = J.topeSemanal(hoy.slice(0, 4));
  return `<b>Semana del ${fechaCorta(J.lunesDe(hoy))}</b>\n` +
    `Horas trabajadas: <b>${J.horas(min)} h</b>\nHoras extra: ${J.horas(ext)} h\n` +
    `Jornada máxima legal de ${hoy.slice(0, 4)}: ${tope} h por semana.`;
}

function textoVacaciones(v) {
  if (!v.derecho) {
    return `<b>Vacaciones</b>\nTodavía no cumples tu primer año. El ${v.proximo} te corresponderán ${v.dias_proximo} días (Art. 76 LFT).`;
  }
  return `<b>Vacaciones</b>\nCumpliste ${v.anios} año(s) el ${v.aniversario}: te corresponden <b>${v.corresponden} días</b>.\n` +
    `Tomados desde entonces: ${v.tomados}` + (v.programados ? ` · Programados: ${v.programados}` : '') +
    `\nDisponibles: <b>${v.disponibles}</b>\n` +
    `Se deben disfrutar antes del ${v.disfrutar_antes} (Art. 81). Prima vacacional: al menos 25% del salario de esos días (Art. 80).\n` +
    'Es un cálculo con lo registrado en el sistema; tu contrato puede darte más días.';
}

function textoAguinaldo(a) {
  return `<b>Aguinaldo ${a.anio}</b> (estimado)\n` +
    `Días que te tocan: <b>${a.dias_aguinaldo}</b> (15 días al año, proporcional desde ${a.desde})\n` +
    `Monto estimado: <b>${dinero(a.monto)}</b>` + (nada(a.monto) ? ' (RH no ha registrado tu salario diario)' : '') +
    `\nSe paga a más tardar el 20 de diciembre (Art. 87 LFT).` +
    (a.faltas_injustificadas ? `\nTienes ${a.faltas_injustificadas} falta(s) injustificada(s) registradas este año; pregunta a RH si afectan el cálculo.` : '') +
    '\nEs una estimación; el monto final lo calcula la nómina de tu empresa.';
}

const AYUDA =
  '<b>Comandos</b>\n' +
  '/hoy — tu registro de hoy\n' +
  '/checadas — últimos 7 días (o /checadas 15)\n' +
  '/semana — horas de esta semana\n' +
  '/vacaciones — días que te corresponden y disponibles\n' +
  '/aguinaldo — estimado de este año\n' +
  '/corregir 15/12 olvidé checar la salida a las 18:00 — pedir corrección (hasta 15 días)\n' +
  '/solicitudes — estado de tus correcciones\n' +
  '/desvincular — quitar este chat de tu expediente';

const BIENVENIDA =
  'Hola. Este bot muestra tu registro de jornada (Art. 132 fr. XXXIV LFT): entradas, salidas, pausas, vacaciones y aguinaldo.\n\n' +
  'Para empezar, pide a Recursos Humanos tu código y escríbelo así:\n/vincular ABCD2345';

module.exports = {
  VIGENCIA_CODIGO_H, generarCodigo, normalizarCodigo, hashCodigo, secretoValido,
  parsearComando, parsearFecha, sumarDias, diasEntre,
  diasVacacionesPorAnio, ultimoAniversario, calcVacaciones, calcAguinaldo,
  textoChecadas, textoSemana, textoVacaciones, textoAguinaldo, fechaCorta, esc,
  AYUDA, BIENVENIDA, TIPO,
};

// ── API de Telegram ─────────────────────────────────────────────────────────
async function telegramApi(metodo, cuerpo) {
  const tk = process.env.TELEGRAM_BOT_TOKEN;
  if (!tk) throw new Error('TELEGRAM_BOT_TOKEN no configurado');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch('https://api.telegram.org/bot' + tk + '/' + metodo, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo), signal: ctrl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error('Telegram ' + metodo + ': ' + (j.description || r.status));
    return j.result;
  } finally { clearTimeout(timer); }
}

function enviarMensaje(chatId, texto) {
  return telegramApi('sendMessage', {
    chat_id: chatId, text: String(texto).slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true,
  });
}

module.exports.telegramApi = telegramApi;
module.exports.enviarMensaje = enviarMensaje;
