// netlify/functions/telegram-vincular.js
//
// Lado del patrón del bot de Telegram del trabajador.
//
// POST { accion, cliente_rfc, ... }   (sesión del cliente, su despacho/matriz o admin)
//   'generar'            { trabajador_id } → { codigo, enlace, expira }
//                        Código de un solo uso (24 h). Se guarda solo su SHA-256.
//   'estado'             { trabajador_id } → { vinculado, vinculado_ts }
//   'desvincular'        { trabajador_id } → { ok }
//   'resumen'            → { configurado, bot, vinculados }
//   'notificar_marcacion'{ marcacion_id }  → { enviado }   (lo llama el kiosco al checar)
//   'avisar_correccion'  { solicitud_id }  → { enviado }   (al resolver una corrección)
// POST { accion:'configurar_webhook' }    (solo admin) registra el webhook y los comandos.
//
// Tablas: telegram_vinculos, telegram_codigos, solicitudes_correccion_jornada
// (migración 20261217000000_registro_jornada_stps.sql).

'use strict';

const { createClient } = require('@supabase/supabase-js');
const { handleCors, clientIp, safeJson, errorInterno } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const { verificarSesion, verificarAdmin, puedeAccederRFC } = require('./_admin-auth');
const T = require('./_telegram');

const RFC_VALIDO = /^[A-ZÑ&0-9-]{10,20}$/;
const UUID = /^[0-9a-f-]{36}$/i;
const tablaFaltante = e => /42P01|PGRST205|telegram_|solicitudes_correccion/i.test(`${e?.code || ''} ${e?.message || ''}`);

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = { ...corsResult._corsHeaders, 'Content-Type': 'application/json' };
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  if (event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return responder(503, { error: 'Servicio no configurado.' });

  const rl = await checkRateLimit(clientIp(event), 'telegram-vincular', 60, 60);
  if (rl.limited) return responder(429, { error: 'Demasiadas solicitudes. Intente en un minuto.' });

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const { data: body, error: parseError } = safeJson(event);
  if (parseError || !body) return responder(400, { error: 'JSON inválido.' });
  const accion = String(body.accion || '');
  const configurado = !!process.env.TELEGRAM_BOT_TOKEN;
  const bot = process.env.TELEGRAM_BOT_USERNAME || '';

  try {
    // ── Admin: registrar el webhook en Telegram ─────────────────────────────
    if (accion === 'configurar_webhook') {
      const admin = await verificarAdmin(event, sb);
      if (!admin) return responder(403, { error: 'Solo el administrador.' });
      if (!configurado || !process.env.TELEGRAM_WEBHOOK_SECRET) {
        return responder(400, { error: 'Faltan TELEGRAM_BOT_TOKEN y TELEGRAM_WEBHOOK_SECRET en Netlify.' });
      }
      const base = process.env.URL || 'https://clicklaboral.mx';
      await T.telegramApi('setWebhook', {
        url: base + '/api/telegram-bot',
        secret_token: process.env.TELEGRAM_WEBHOOK_SECRET,
        allowed_updates: ['message'],
        drop_pending_updates: true,
      });
      await T.telegramApi('setMyCommands', { commands: [
        { command: 'hoy', description: 'Tu registro de hoy' },
        { command: 'checadas', description: 'Últimos días (ej. /checadas 15)' },
        { command: 'semana', description: 'Horas de esta semana' },
        { command: 'vacaciones', description: 'Días que te corresponden' },
        { command: 'aguinaldo', description: 'Estimado de este año' },
        { command: 'corregir', description: 'Pedir corrección (hasta 15 días)' },
        { command: 'solicitudes', description: 'Estado de tus correcciones' },
        { command: 'ayuda', description: 'Ver comandos' },
      ] });
      const yo = await T.telegramApi('getMe', {});
      return responder(200, { ok: true, bot: yo.username, webhook: base + '/api/telegram-bot' });
    }

    const user = await verificarSesion(event, sb);
    if (!user) return responder(401, { error: 'Sesión no válida.' });
    const rfc = String(body.cliente_rfc || user.user_metadata?.rfc || '').toUpperCase().trim();
    if (!RFC_VALIDO.test(rfc)) return responder(400, { error: 'RFC inválido.' });
    if (!await puedeAccederRFC(sb, user, rfc)) return responder(403, { error: 'Sin acceso a ese RFC.' });

    if (accion === 'resumen') {
      const { count, error } = await sb.from('telegram_vinculos')
        .select('*', { count: 'exact', head: true }).eq('cliente_rfc', rfc).eq('activo', true);
      if (error && !tablaFaltante(error)) throw error;
      return responder(200, { configurado, bot, vinculados: count || 0 });
    }

    // Trabajador del RFC (para generar / estado / desvincular)
    const trabajadorDelRfc = async (id) => {
      if (!UUID.test(String(id || ''))) return null;
      const { data } = await sb.from('trabajadores').select('id,nombre,cliente_rfc,activo')
        .eq('id', id).eq('cliente_rfc', rfc).maybeSingle();
      return data || null;
    };

    if (accion === 'generar') {
      if (!configurado) return responder(400, { error: 'El bot de Telegram todavía no está configurado (TELEGRAM_BOT_TOKEN).' });
      const t = await trabajadorDelRfc(body.trabajador_id);
      if (!t) return responder(404, { error: 'Trabajador no encontrado.' });
      // Un código vigente a la vez por trabajador
      const del = await sb.from('telegram_codigos').delete().eq('trabajador_id', t.id).is('usado_ts', null);
      if (del.error) {
        if (tablaFaltante(del.error)) return responder(400, { error: 'Falta aplicar la migración del registro de jornada (Telegram).' });
        throw del.error;
      }
      const codigo = T.generarCodigo();
      const expira = new Date(Date.now() + T.VIGENCIA_CODIGO_H * 3600e3).toISOString();
      const { error } = await sb.from('telegram_codigos').insert({
        codigo_hash: T.hashCodigo(codigo), trabajador_id: t.id, cliente_rfc: rfc, creado_por_uid: user.id, expira_ts: expira,
      });
      if (error) throw error;
      return responder(200, { codigo, expira, enlace: bot ? 'https://t.me/' + bot + '?start=' + codigo : null });
    }

    if (accion === 'estado') {
      const t = await trabajadorDelRfc(body.trabajador_id);
      if (!t) return responder(404, { error: 'Trabajador no encontrado.' });
      const { data, error } = await sb.from('telegram_vinculos').select('vinculado_ts')
        .eq('trabajador_id', t.id).eq('activo', true).maybeSingle();
      if (error && !tablaFaltante(error)) throw error;
      return responder(200, { vinculado: !!data, vinculado_ts: data?.vinculado_ts || null });
    }

    if (accion === 'desvincular') {
      const t = await trabajadorDelRfc(body.trabajador_id);
      if (!t) return responder(404, { error: 'Trabajador no encontrado.' });
      const { data: vs, error } = await sb.from('telegram_vinculos').update({ activo: false })
        .eq('trabajador_id', t.id).eq('activo', true).select('chat_id');
      if (error) throw error;
      for (const v of vs || []) {
        await T.enviarMensaje(v.chat_id, 'Recursos Humanos desvinculó este chat de tu registro de jornada. Si fue un error, pide un código nuevo.').catch(() => {});
      }
      return responder(200, { ok: true });
    }

    if (accion === 'notificar_marcacion') {
      if (!configurado) return responder(200, { enviado: false });
      const id = Number(body.marcacion_id);
      if (!Number.isInteger(id) || id <= 0) return responder(400, { error: 'marcacion_id inválido.' });
      const { data: m } = await sb.from('marcaciones')
        .select('id,trabajador_id,cliente_rfc,fecha,tipo,hora_dispositivo,ts_servidor,sin_conexion')
        .eq('id', id).eq('cliente_rfc', rfc).maybeSingle();
      // Solo checadas recientes: evita que se reenvíen avisos viejos
      if (!m || Date.now() - new Date(m.ts_servidor).getTime() > 15 * 60e3) return responder(200, { enviado: false });
      const { data: v } = await sb.from('telegram_vinculos').select('chat_id')
        .eq('trabajador_id', m.trabajador_id).eq('activo', true).maybeSingle();
      if (!v) return responder(200, { enviado: false });
      const horaDec = String(m.hora_dispositivo || '').slice(11, 16);
      const sello = new Date(m.ts_servidor).toLocaleTimeString('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      await T.enviarMensaje(v.chat_id,
        `✅ <b>${T.TIPO[m.tipo] || m.tipo}</b> registrada el ${T.fechaCorta(m.fecha)} a las ${horaDec || sello}.\n` +
        `Sello del servidor: ${sello}` + (m.sin_conexion ? '\n📶 Se tomó sin conexión y se integró después.' : '') +
        '\nSi no fuiste tú, avisa a RH o escribe /corregir.');
      return responder(200, { enviado: true });
    }

    if (accion === 'avisar_correccion') {
      if (!configurado) return responder(200, { enviado: false });
      const id = Number(body.solicitud_id);
      if (!Number.isInteger(id) || id <= 0) return responder(400, { error: 'solicitud_id inválido.' });
      const { data: s } = await sb.from('solicitudes_correccion_jornada')
        .select('id,trabajador_id,fecha,estado,respuesta').eq('id', id).eq('cliente_rfc', rfc).maybeSingle();
      if (!s || s.estado === 'pendiente') return responder(200, { enviado: false });
      const { data: v } = await sb.from('telegram_vinculos').select('chat_id')
        .eq('trabajador_id', s.trabajador_id).eq('activo', true).maybeSingle();
      if (!v) return responder(200, { enviado: false });
      await T.enviarMensaje(v.chat_id,
        `${s.estado === 'aceptada' ? '✅' : '❌'} Tu solicitud de corrección #${s.id} del ${T.fechaCorta(s.fecha)} fue <b>${s.estado}</b>.\n` +
        `Respuesta de RH: ${T.esc(s.respuesta || '')}`);
      return responder(200, { enviado: true });
    }

    return responder(400, { error: 'Acción no válida.' });
  } catch (e) {
    return responder(500, { error: errorInterno('telegram-vincular', e, 'No se pudo completar la operación.').mensaje });
  }
};
