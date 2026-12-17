// netlify/functions/telegram-bot.js
//
// Webhook del bot de Telegram del trabajador. El trabajador consulta SOLO su
// propia información: checadas (entrada, pausas, salida), horas de la semana,
// vacaciones, aguinaldo estimado, y pide correcciones de su registro dentro de
// los 15 días siguientes (Disposiciones STPS del registro electrónico de
// jornada, DOF 16-12-2026).
//
// Seguridad:
//   • Telegram manda X-Telegram-Bot-Api-Secret-Token; se compara en tiempo
//     constante con TELEGRAM_WEBHOOK_SECRET. Sin esa variable, no responde.
//   • Solo chats privados. Un chat queda ligado a un trabajador con un código
//     de un solo uso que genera RH (telegram-vincular.js); se guarda su hash.
//   • Límite por chat (30 mensajes/min) y de intentos de código (5 por hora).
//   • Siempre responde 200 a Telegram (si no, reintenta el mismo update).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET

'use strict';

const { createClient } = require('@supabase/supabase-js');
const { reportError } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const { leerTodo } = require('./_paginar');
const { hoyCDMX } = require('./_fecha-mx');
const T = require('./_telegram');
const J = require('../../assets/js/jornada-stps');

const OK = { statusCode: 200, body: 'ok' };

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: '' };
  const secreto = process.env.TELEGRAM_WEBHOOK_SECRET;
  const recibido = (event.headers || {})['x-telegram-bot-api-secret-token'] || (event.headers || {})['X-Telegram-Bot-Api-Secret-Token'];
  if (!secreto || !T.secretoValido(recibido, secreto)) return { statusCode: 401, body: '' };
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY || !process.env.TELEGRAM_BOT_TOKEN) return OK;

  let update;
  try { update = JSON.parse(event.body || '{}'); } catch { return OK; }
  const msg = update.message;
  if (!msg || msg.chat?.type !== 'private' || typeof msg.text !== 'string') return OK;
  const chatId = msg.chat.id;

  try {
    const rl = await checkRateLimit('tg:' + chatId, 'telegram-bot', 30, 60);
    if (rl.limited) return OK;
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    const respuesta = await atender(sb, chatId, msg.text);
    if (respuesta) await T.enviarMensaje(chatId, respuesta);
  } catch (e) {
    reportError('telegram-bot', e).catch(() => {});
    await T.enviarMensaje(chatId, 'Ocurrió un error. Intenta de nuevo en unos minutos.').catch(() => {});
  }
  return OK;
};

async function atender(sb, chatId, texto) {
  const { cmd, args } = T.parsearComando(texto);
  const hoy = hoyCDMX();

  if (cmd === 'vincular' || (cmd === 'start' && args)) return vincular(sb, chatId, args);

  const { data: v, error: vErr } = await sb.from('telegram_vinculos')
    .select('trabajador_id,cliente_rfc').eq('chat_id', chatId).eq('activo', true).maybeSingle();
  if (vErr) throw vErr;
  if (!v) return T.BIENVENIDA;
  sb.from('telegram_vinculos').update({ ultimo_uso_ts: new Date().toISOString() }).eq('chat_id', chatId).then(() => {}, () => {});

  const { data: trab } = await sb.from('trabajadores').select('*').eq('id', v.trabajador_id).maybeSingle();
  if (!trab) return 'No encontramos tu expediente. Pide a RH un código nuevo.';

  switch (cmd) {
    case 'start':
    case 'ayuda':
    case 'help':
      return 'Hola, ' + T.esc(String(trab.nombre || '').split(' ')[0]) + '.\n\n' + T.AYUDA;

    case 'hoy':
      return T.textoChecadas(await diasConRegistros(sb, trab, hoy, hoy), trab);

    case 'checadas': {
      const n = Math.min(31, Math.max(1, parseInt(args, 10) || 7));
      const dias = await diasConRegistros(sb, trab, T.sumarDias(hoy, -(n - 1)), hoy);
      return T.textoChecadas(dias, trab);
    }

    case 'semana':
      return T.textoSemana(await diasConRegistros(sb, trab, J.lunesDe(hoy), hoy), trab, hoy);

    case 'vacaciones': {
      if (!trab.fecha_ingreso) return 'RH no ha registrado tu fecha de ingreso.';
      const ua = T.ultimoAniversario(trab.fecha_ingreso, hoy);
      let tomados = 0, programados = 0;
      if (ua) {
        const { count } = await sb.from('asistencias').select('*', { count: 'exact', head: true })
          .eq('trabajador_id', trab.id).eq('status', 'vacaciones').gte('fecha', ua.fecha).lte('fecha', hoy);
        tomados = count || 0;
        const { data: prog } = await sb.from('vacaciones_programadas').select('fecha_inicio,fecha_fin,dias')
          .eq('trabajador_id', trab.id).eq('estado', 'autorizada').gt('fecha_fin', hoy);
        for (const p of prog || []) {
          const ini = p.fecha_inicio > hoy ? p.fecha_inicio : T.sumarDias(hoy, 1);
          const total = Math.max(1, T.diasEntre(p.fecha_inicio, p.fecha_fin) + 1);
          // Parte que aún no llega, proporcional a los días hábiles capturados
          programados += Math.round((p.dias || total) * (T.diasEntre(ini, p.fecha_fin) + 1) / total);
        }
      }
      return T.textoVacaciones(T.calcVacaciones(trab.fecha_ingreso, hoy, tomados, programados));
    }

    case 'aguinaldo': {
      const anio = hoy.slice(0, 4);
      const { count: fi } = await sb.from('asistencias').select('*', { count: 'exact', head: true })
        .eq('trabajador_id', trab.id).eq('status', 'falta_injustificada').gte('fecha', anio + '-01-01').lte('fecha', hoy);
      return T.textoAguinaldo(T.calcAguinaldo(trab.salario_diario, trab.fecha_ingreso, hoy, fi || 0));
    }

    case 'corregir': {
      const m = args.match(/^(\S+)\s+([\s\S]{5,})$/);
      if (!m) return 'Escribe la fecha y qué pasó. Ejemplo:\n/corregir 15/12 olvidé checar la salida, salí a las 18:00';
      const fecha = T.parsearFecha(m[1], hoy);
      if (!fecha) return 'No entendí la fecha. Usa DD/MM (por ejemplo 15/12) o AAAA-MM-DD.';
      if (!J.dentroPlazoCorreccion(fecha, hoy)) return `Solo puedes pedir corrección de los últimos ${J.DIAS_CORRECCION} días (desde el ${T.sumarDias(hoy, -J.DIAS_CORRECCION)}).`;
      const { data, error } = await sb.rpc('solicitar_correccion_jornada', {
        p_trabajador_id: trab.id, p_fecha: fecha, p_descripcion: m[2].slice(0, 1000), p_origen: 'telegram',
      });
      if (error) {
        if (/pendientes|15 días|mínimo/i.test(error.message || '')) return T.esc(error.message);
        throw error;
      }
      return `📝 Solicitud #${data.id} registrada para el ${T.fechaCorta(fecha)}. RH la revisará y te avisaremos por aquí. Tu registro original no se borra: si se corrige, queda la corrección con su motivo.`;
    }

    case 'solicitudes': {
      const { data } = await sb.from('solicitudes_correccion_jornada')
        .select('id,fecha,estado,respuesta,creada_ts').eq('trabajador_id', trab.id)
        .order('creada_ts', { ascending: false }).limit(10);
      if (!data?.length) return 'No tienes solicitudes de corrección.';
      return '<b>Tus solicitudes</b>\n' + data.map(s =>
        `#${s.id} · ${T.fechaCorta(s.fecha)} · ${s.estado}` + (s.respuesta ? `\n  RH: ${T.esc(s.respuesta).slice(0, 200)}` : '')).join('\n');
    }

    case 'desvincular':
      await sb.from('telegram_vinculos').update({ activo: false }).eq('chat_id', chatId);
      return 'Listo: este chat ya no está ligado a tu registro. Para volver, pide a RH un código nuevo.';

    default:
      return T.AYUDA;
  }
}

async function vincular(sb, chatId, args) {
  const codigo = T.normalizarCodigo(args);
  if (codigo.length < 6) return 'Escribe el código que te dio RH, por ejemplo:\n/vincular ABCD2345';
  const rl = await checkRateLimit('tgv:' + chatId, 'telegram-vincular-codigo', 5, 3600);
  if (rl.limited) return 'Demasiados intentos. Espera una hora o pide a RH un código nuevo.';

  const { data: c, error } = await sb.from('telegram_codigos')
    .select('codigo_hash,trabajador_id,cliente_rfc,expira_ts,usado_ts').eq('codigo_hash', T.hashCodigo(codigo)).maybeSingle();
  if (error) throw error;
  if (!c || c.usado_ts || new Date(c.expira_ts) < new Date()) return 'El código no es válido o ya venció. Pide a RH uno nuevo.';

  // Marcar el código como usado antes de ligar (un solo uso aunque lleguen dos mensajes)
  const { data: usado } = await sb.from('telegram_codigos').update({ usado_ts: new Date().toISOString() })
    .eq('codigo_hash', c.codigo_hash).is('usado_ts', null).select('codigo_hash');
  if (!usado?.length) return 'El código ya fue usado. Pide a RH uno nuevo.';

  await sb.from('telegram_vinculos').update({ activo: false }).eq('trabajador_id', c.trabajador_id).eq('activo', true);
  const { error: vErr } = await sb.from('telegram_vinculos').upsert({
    chat_id: chatId, trabajador_id: c.trabajador_id, cliente_rfc: c.cliente_rfc,
    vinculado_ts: new Date().toISOString(), activo: true,
  }, { onConflict: 'chat_id' });
  if (vErr) throw vErr;
  const { data: t } = await sb.from('trabajadores').select('nombre').eq('id', c.trabajador_id).maybeSingle();
  return '✅ Listo, ' + T.esc(String(t?.nombre || '').split(' ')[0]) + '. Este chat quedó ligado a tu registro de jornada. ' +
    'Recibirás un aviso cada vez que cheques.\n\n' + T.AYUDA;
}

// Días (más reciente primero) con su resumen y sus marcaciones
async function diasConRegistros(sb, trab, desde, hasta) {
  const [asis, marcs] = await Promise.all([
    leerTodo(() => sb.from('asistencias').select('*').eq('trabajador_id', trab.id)
      .gte('fecha', desde).lte('fecha', hasta).order('fecha')),
    leerTodo(() => sb.from('marcaciones').select('*').eq('trabajador_id', trab.id)
      .gte('fecha', desde).lte('fecha', hasta).order('ts_servidor').order('id')).catch(() => []),
  ]);
  const porDia = {};
  for (const a of asis) (porDia[a.fecha] ||= { fecha: a.fecha, asis: null, marcs: [] }).asis = a;
  for (const m of marcs) (porDia[m.fecha] ||= { fecha: m.fecha, asis: null, marcs: [] }).marcs.push(m);
  return Object.values(porDia).sort((a, b) => b.fecha.localeCompare(a.fecha));
}

module.exports._atender = atender; // pruebas
