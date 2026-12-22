// netlify/functions/pago-transferencia.js — pago por transferencia SPEI a la CLABE
// de ClickLaboral (assets/js/pago-transferencia.js). /api/pago-transferencia
//
// POST { accion, ... }
//   Sin sesión (checkout.html):
//     alta         { plan, empresa, rfc, email, contacto, codigoReferido?, comprobante_base64? }
//                  → { pago, cuenta, concepto } con la referencia de 7 dígitos.
//                  Si ya hay un alta por confirmar del mismo RFC y correo, regresa esa.
//     comprobante  { referencia, email, comprobante_base64 } (solo altas, una vez)
//   Con sesión (portal, Mi suscripción; quien pueda operar ese RFC):
//     mensualidad  { rfc, monto?, comprobante_base64? } → { pago, cuenta, concepto }
//     mis_pagos    { rfc } → { pagos }
//     comprobante  { rfc, referencia, comprobante_base64 }
//   Solo admin (dashboard «🏦 Transferencias»):
//     admin_listar      { estado?:'pendiente'|'confirmado'|'rechazado'|'todos' } → { pagos, pendientes }
//     admin_comprobante { id } → { url } (5 minutos)
//     admin_confirmar   { id, monto_recibido, fecha_pago, clave_rastreo?, nota? }
//                       Un alta crea el acceso al portal y manda la bienvenida.
//     admin_rechazar    { id, motivo }
//
// Tablas de la migración 20261222100000_pagos_transferencia.sql (solo service_role).
// Nadie concilia en automático: el admin confirma contra su estado de cuenta.

'use strict';

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { handleCors, clientIp, safeJson, errorInterno, maskRfc, logSecurityEvent } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const { verificarSesion, verificarAdmin, puedeAccederRFC } = require('./_admin-auth');
const { conProtegidas } = require('./_auth-meta');
const { NOMBRES_PLAN, CUOTAS_PLAN } = require('./_planes');
const { provisionarClientePortal } = require('./_provisionar-cliente');
const { enviarCorreo, notificarAdmin, esc } = require('./_notificar-admin');
const PT = require('../../assets/js/pago-transferencia');

const BUCKET = 'comprobantes-pago';
const TABLA = 'pagos_transferencia';
const PLANES_ALTA = ['micro', 'pyme', 'mediana', 'empresa'];
const RFC_ALTA = /^[A-ZÑ&]{3,4}[0-9]{2}(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])[A-Z0-9]{2}[0-9A]$/;
const RFC_CLAVE = /^[A-ZÑ&0-9-]{10,20}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALTA_MIGRACION = 'El pago por transferencia todavía no está activado. Escríbanos por WhatsApp y le damos los datos.';
const faltaTabla = (e) => /42P01|PGRST205|does not exist|schema cache/i.test(((e && e.code) || '') + ' ' + ((e && e.message) || ''));
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
// Sin caracteres de control (se quitan por código para no usar un regex con ellos)
const texto = (v, max) => Array.from(String(v === null || v === undefined ? '' : v), (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch)).join('').trim().slice(0, max);

// Lo que ve el cliente (sin datos internos)
const paraCliente = (p) => ({
  id: p.id, referencia: p.referencia, tipo: p.tipo, cliente_rfc: p.cliente_rfc, empresa: p.empresa,
  plan: p.plan, monto: Number(p.monto), estado: p.estado, creado_en: p.creado_en,
  tiene_comprobante: !!p.comprobante_path, fecha_pago: p.fecha_pago, resuelto_en: p.resuelto_en,
  motivo_rechazo: p.motivo_rechazo,
});
// Lo que ve el admin (sin la ruta del archivo ni la IP)
const paraAdmin = ({ comprobante_path, ip: _ip, ...p }) => ({ ...p, monto: Number(p.monto), tiene_comprobante: !!comprobante_path });

function decodificarComprobante(b64) {
  const limpio = String(b64 || '').replace(/^data:[a-z/+-]+;base64,/i, '');
  if (!limpio || !/^[A-Za-z0-9+/=\s]+$/.test(limpio)) return { error: 'El comprobante no es válido.' };
  const buf = Buffer.from(limpio, 'base64');
  if (buf.length > PT.MAX_COMPROBANTE_BYTES) return { error: 'El comprobante pesa más de 3 MB.' };
  if (buf.length < PT.MIN_COMPROBANTE_BYTES) return { error: 'El comprobante está vacío o dañado.' };
  const tipo = PT.tipoComprobante(buf);
  if (!tipo) return { error: 'El comprobante debe ser PDF, JPG o PNG.' };
  return { buf, tipo };
}

// Plan guardado en la cuenta («plan pyme», «estándar mensual»…) → clave del catálogo
function clavePlan(plan) {
  const t = norm(plan).replace(/^plan\s+/, '').replace(/\s+(mensual|anual)$/, '');
  return Object.keys(NOMBRES_PLAN).find((k) => k === t || norm(NOMBRES_PLAN[k]).replace(/^plan\s+/, '') === t) || null;
}

async function cuentaDeRfc(sb, rfc) {
  const { data, error } = await sb.from('clientes_billing').select('auth_user_id').eq('rfc', rfc).maybeSingle();
  if (error || !data || !data.auth_user_id) return null;
  const { data: u } = await sb.auth.admin.getUserById(data.auth_user_id);
  return (u && u.user) || null;
}

async function nuevaReferencia(sb, fila) {
  for (let i = 0; i < 6; i++) {
    const referencia = String(crypto.randomInt(1000000, 10000000));
    const { data, error } = await sb.from(TABLA).insert({ ...fila, referencia }).select('*').single();
    if (!error) return { pago: data };
    if (error.code === '23505' && /referencia/.test(error.message || '')) continue;
    return { error };
  }
  return { error: { message: 'No se pudo generar una referencia única' } };
}

async function guardarComprobante(sb, pago, b64) {
  const dec = decodificarComprobante(b64);
  if (dec.error) return { error: dec.error, status: 400 };
  if (pago.estado !== 'pendiente') return { error: 'Ese pago ya se resolvió.', status: 409 };
  if (pago.comprobante_path) return { error: 'Ya se había subido el comprobante de ese pago.', status: 409 };
  const ext = dec.tipo === 'application/pdf' ? '.pdf' : dec.tipo === 'image/png' ? '.png' : '.jpg';
  const ruta = [pago.referencia, crypto.randomUUID() + ext].join('/');
  const up = await sb.storage.from(BUCKET).upload(ruta, dec.buf, { contentType: dec.tipo, upsert: false });
  if (up.error) throw up.error;
  const huella = crypto.createHash('sha256').update(dec.buf).digest('hex');
  const { data, error } = await sb.from(TABLA).update({ comprobante_path: ruta, comprobante_sha256: huella })
    .eq('id', pago.id).eq('estado', 'pendiente').is('comprobante_path', null).select('*');
  if (error) throw error;
  if (!data || !data.length) {
    await sb.storage.from(BUCKET).remove([ruta]).catch(() => null);
    return { error: 'Ese pago ya se resolvió o ya tiene comprobante.', status: 409 };
  }
  return { pago: data[0] };
}

function avisoAdmin(pago) {
  const tipo = pago.tipo === 'alta' ? 'Alta nueva' : 'Mensualidad';
  return notificarAdmin(
    '🏦 Transferencia por confirmar — ref. ' + pago.referencia,
    '<p><strong>' + esc(tipo) + '</strong> por transferencia.</p>'
    + '<p>Referencia: <strong>' + esc(pago.referencia) + '</strong><br>Empresa: ' + esc(pago.empresa || '—')
    + '<br>RFC: ' + esc(pago.cliente_rfc) + '<br>Plan: ' + esc(pago.plan || '—') + '<br>Monto: ' + esc(PT.dinero(pago.monto)) + '</p>'
    + '<p>Revise su estado de cuenta y confírmela en el dashboard → 🏦 Transferencias.</p>'
  );
}

function hoyMx() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
}

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = { ...corsResult._corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  if (event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return responder(503, { error: 'Servicio no configurado.' });
  if (String(event.body || '').length > 4.5 * 1024 * 1024) return responder(413, { error: 'El comprobante pesa más de 3 MB.' });

  const ip = clientIp(event);
  const rl = await checkRateLimit(ip, 'pago-transferencia', 60, 60);
  if (rl.limited) return responder(429, { error: 'Demasiadas solicitudes. Intente en un minuto.' });

  const { data: body, error: parseError } = safeJson(event);
  if (parseError || !body || typeof body !== 'object') return responder(400, { error: 'Cuerpo inválido.' });
  const accion = String(body.accion || '');

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const cuenta = { ...PT.CUENTA };

  try {
    // ── Alta desde checkout (sin sesión) ───────────────────────────────
    if (accion === 'alta') {
      const rla = await checkRateLimit(ip, 'pago-transferencia-alta', 5, 600);
      if (rla.limited) return responder(429, { error: 'Demasiados intentos. Intente en unos minutos.' });

      const plan = String(body.plan || '');
      const empresa = texto(body.empresa, 201);
      const rfc = String(body.rfc || '').toUpperCase().trim();
      const email = texto(body.email, 320).toLowerCase();
      const contacto = texto(body.contacto, 121);
      const referido = texto(body.codigoReferido, 40);
      if (!PLANES_ALTA.includes(plan)) return responder(400, { error: 'Plan no válido. Debe ser micro, pyme, mediana o empresa.' });
      if (!empresa || !rfc || !email) return responder(400, { error: 'Faltan datos obligatorios (empresa, RFC o email).' });
      if (!RFC_ALTA.test(rfc)) return responder(400, { error: 'RFC inválido. Verifique el formato (ej: XAXX010101000).' });
      if (!EMAIL.test(email)) return responder(400, { error: 'Correo electrónico inválido.' });
      if (empresa.length > 200) return responder(400, { error: 'Nombre de empresa demasiado largo (máximo 200 caracteres).' });
      if (contacto.length > 120) return responder(400, { error: 'Nombre de contacto demasiado largo (máximo 120 caracteres).' });

      const { data: yaCliente } = await sb.from('clientes_billing').select('rfc').eq('rfc', rfc).maybeSingle();
      if (yaCliente) {
        return responder(409, { error: 'Esta empresa ya tiene cuenta en ClickLaboral. Inicie sesión en su portal y pague desde «Mi suscripción».' });
      }

      const { data: previas, error: ePrev } = await sb.from(TABLA).select('*').eq('cliente_rfc', rfc).eq('tipo', 'alta').eq('estado', 'pendiente');
      if (ePrev) {
        if (faltaTabla(ePrev)) return responder(503, { error: FALTA_MIGRACION });
        throw ePrev;
      }
      let pago = previas && previas[0];
      let yaExistia = false;
      if (pago) {
        if (norm(pago.email) !== norm(email)) {
          return responder(409, { error: 'Ya hay un alta por transferencia de este RFC esperando confirmación. Escríbanos por WhatsApp si necesita cambiarla.' });
        }
        yaExistia = true;
      } else {
        const r = await nuevaReferencia(sb, {
          tipo: 'alta', cliente_rfc: rfc, empresa, contacto: contacto || null, email, plan,
          monto: CUOTAS_PLAN[plan], codigo_referido: referido || null, ip,
        });
        if (r.error) {
          if (faltaTabla(r.error)) return responder(503, { error: FALTA_MIGRACION });
          throw r.error;
        }
        pago = r.pago;
        avisoAdmin(pago).catch(() => null);
      }

      let avisoComprobante = null;
      if (body.comprobante_base64) {
        const c = await guardarComprobante(sb, pago, body.comprobante_base64);
        if (c.error) avisoComprobante = c.error; else pago = c.pago;
      }
      return responder(200, { pago: paraCliente(pago), cuenta, concepto: PT.concepto(pago.referencia), ya_existia: yaExistia, aviso_comprobante: avisoComprobante });
    }

    const user = await verificarSesion(event, sb);

    // ── Comprobante (alta sin sesión, o cualquier pago con sesión) ─────
    if (accion === 'comprobante') {
      const rlc = await checkRateLimit(ip, 'pago-transferencia-comprobante', 10, 600);
      if (rlc.limited) return responder(429, { error: 'Demasiados intentos. Intente en unos minutos.' });
      const referencia = String(body.referencia || '');
      if (!PT.validarReferencia(referencia)) return responder(400, { error: 'Referencia inválida.' });
      const { data: pago, error } = await sb.from(TABLA).select('*').eq('referencia', referencia).maybeSingle();
      if (error) {
        if (faltaTabla(error)) return responder(503, { error: FALTA_MIGRACION });
        throw error;
      }
      let permitido = false;
      if (pago && user) permitido = await puedeAccederRFC(sb, user, pago.cliente_rfc);
      if (pago && !permitido && pago.tipo === 'alta') permitido = norm(pago.email) === norm(body.email) && !!body.email;
      if (!pago || !permitido) {
        logSecurityEvent('pago_transferencia_comprobante_rechazado', { ip });
        return responder(404, { error: 'No encontramos un pago con esa referencia y ese correo.' });
      }
      const c = await guardarComprobante(sb, pago, body.comprobante_base64);
      if (c.error) return responder(c.status, { error: c.error });
      return responder(200, { pago: paraCliente(c.pago) });
    }

    if (!user) return responder(401, { error: 'Sesión no válida. Vuelva a iniciar sesión.' });

    // ── Portal: mensualidad y mis pagos ────────────────────────────────
    if (accion === 'mensualidad' || accion === 'mis_pagos') {
      const rfc = String(body.rfc || '').toUpperCase().trim();
      if (!RFC_CLAVE.test(rfc)) return responder(400, { error: 'RFC inválido.' });
      if (!await puedeAccederRFC(sb, user, rfc)) {
        logSecurityEvent('pago_transferencia_sin_acceso', { usuario: user.id, rfc: maskRfc(rfc), ip });
        return responder(403, { error: 'Sin acceso a ese RFC.' });
      }

      if (accion === 'mis_pagos') {
        const { data, error } = await sb.from(TABLA).select('*').eq('cliente_rfc', rfc).order('creado_en', { ascending: false }).limit(50);
        if (error) {
          if (faltaTabla(error)) return responder(200, { pagos: [], sin_migracion: true, cuenta });
          throw error;
        }
        return responder(200, { pagos: (data || []).map(paraCliente), cuenta });
      }

      const rlu = await checkRateLimit('u:' + user.id, 'pago-transferencia-mensualidad', 10, 3600);
      if (rlu.limited) return responder(429, { error: 'Demasiados registros seguidos. Intente más tarde.' });

      const titular = (user.user_metadata && String(user.user_metadata.rfc || '').toUpperCase() === rfc) ? user : await cuentaDeRfc(sb, rfc);
      const meta = (titular && titular.user_metadata) || {};
      const clave = clavePlan(meta.plan);
      let monto = Number(meta.cuota) > 0 ? Number(meta.cuota) : (clave ? CUOTAS_PLAN[clave] : null);
      if (!monto) {
        const pedido = Number(body.monto);
        if (!(pedido > 0 && pedido <= 1000000)) return responder(400, { error: 'Indique el monto que va a transferir.' });
        monto = Math.round(pedido * 100) / 100;
      }
      const r = await nuevaReferencia(sb, {
        tipo: 'mensualidad', cliente_rfc: rfc, empresa: texto(meta.empresa, 200) || null,
        email: texto(meta.email_contacto || (titular && titular.email), 320) || null,
        contacto: texto(meta.contacto, 120) || null,
        plan: clave || (meta.plan ? texto(meta.plan, 60) : null), monto, registrado_por: user.id, ip,
      });
      if (r.error) {
        if (faltaTabla(r.error)) return responder(503, { error: FALTA_MIGRACION });
        throw r.error;
      }
      let pago = r.pago;
      avisoAdmin(pago).catch(() => null);
      let avisoComprobante = null;
      if (body.comprobante_base64) {
        const c = await guardarComprobante(sb, pago, body.comprobante_base64);
        if (c.error) avisoComprobante = c.error; else pago = c.pago;
      }
      return responder(200, { pago: paraCliente(pago), cuenta, concepto: PT.concepto(pago.referencia), aviso_comprobante: avisoComprobante });
    }

    // ── Admin ──────────────────────────────────────────────────────────
    if (!accion.startsWith('admin_')) return responder(400, { error: 'Acción no válida.' });
    const admin = await verificarAdmin(event, sb);
    if (!admin) {
      logSecurityEvent('pago_transferencia_admin_rechazado', { usuario: user.id, ip });
      return responder(403, { error: 'Solo administradores.' });
    }

    if (accion === 'admin_listar') {
      const estado = String(body.estado || 'pendiente');
      if (estado !== 'todos' && !PT.ESTADOS.includes(estado)) return responder(400, { error: 'Estado inválido.' });
      let q = sb.from(TABLA).select('*');
      if (estado !== 'todos') q = q.eq('estado', estado);
      const { data, error } = await q.order('creado_en', { ascending: false }).limit(300);
      if (error) {
        if (faltaTabla(error)) return responder(200, { pagos: [], pendientes: 0, sin_migracion: true });
        throw error;
      }
      const { count } = await sb.from(TABLA).select('id', { count: 'exact', head: true }).eq('estado', 'pendiente');
      return responder(200, { pagos: (data || []).map(paraAdmin), pendientes: count || 0 });
    }

    const id = String(body.id || '');
    if (!UUID.test(id)) return responder(400, { error: 'Pago inválido.' });
    const { data: pago, error: ePago } = await sb.from(TABLA).select('*').eq('id', id).maybeSingle();
    if (ePago) throw ePago;
    if (!pago) return responder(404, { error: 'No existe ese pago.' });

    if (accion === 'admin_comprobante') {
      if (!pago.comprobante_path) return responder(404, { error: 'Ese pago no tiene comprobante.' });
      const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(pago.comprobante_path, 300);
      if (error) throw error;
      return responder(200, { url: data.signedUrl });
    }

    if (accion === 'admin_rechazar') {
      const motivo = texto(body.motivo, 500);
      if (motivo.length < 5) return responder(400, { error: 'Escriba el motivo (al menos 5 caracteres).' });
      const { data, error } = await sb.from(TABLA).update({ estado: 'rechazado', motivo_rechazo: motivo, resuelto_por: admin.id })
        .eq('id', id).eq('estado', 'pendiente').select('*');
      if (error) throw error;
      if (!data || !data.length) return responder(409, { error: 'Ese pago ya se había resuelto.' });
      enviarCorreo({
        para: pago.email,
        asunto: 'No pudimos confirmar su transferencia — ref. ' + pago.referencia,
        html: '<p>No pudimos confirmar la transferencia con referencia <strong>' + esc(pago.referencia) + '</strong> por '
          + esc(PT.dinero(pago.monto)) + '.</p><p>Motivo: ' + esc(motivo) + '</p>'
          + '<p>Si ya transfirió, responda este correo o escríbanos por WhatsApp con su comprobante.</p>',
      }).catch(() => null);
      return responder(200, { pago: paraAdmin(data[0]) });
    }

    if (accion === 'admin_confirmar') {
      const montoRecibido = Math.round(Number(body.monto_recibido) * 100) / 100;
      const fecha = String(body.fecha_pago || '');
      const rastreo = texto(body.clave_rastreo, 40);
      const nota = texto(body.nota, 500);
      if (!(montoRecibido > 0 && montoRecibido <= 1000000)) return responder(400, { error: 'Monto recibido inválido.' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || isNaN(Date.parse(fecha + 'T12:00:00Z'))) return responder(400, { error: 'Fecha del pago inválida.' });
      if (fecha > hoyMx()) return responder(400, { error: 'La fecha del pago no puede ser futura.' });
      if (rastreo && !/^[A-Za-z0-9 -]{1,40}$/.test(rastreo)) return responder(400, { error: 'Clave de rastreo inválida.' });

      const { data, error } = await sb.from(TABLA).update({
        estado: 'confirmado', monto_recibido: montoRecibido, fecha_pago: fecha,
        clave_rastreo: rastreo || null, nota: nota || null, resuelto_por: admin.id,
      }).eq('id', id).eq('estado', 'pendiente').select('*');
      if (error) throw error;
      if (!data || !data.length) return responder(409, { error: 'Ese pago ya se había resuelto.' });
      let confirmado = data[0];

      // Activar la cuenta (y crearla, si es un alta)
      const resultado = { cuenta_creada: false, cuenta_activada: false, correo_enviado: false, credenciales: null, aviso: null };
      try {
        let usuario = await cuentaDeRfc(sb, pago.cliente_rfc);
        if (!usuario && pago.tipo === 'alta') {
          const cred = await provisionarClientePortal({
            supabase: sb, rfc: pago.cliente_rfc, plan: PLANES_ALTA.includes(pago.plan) ? pago.plan : 'pyme',
            empresa: pago.empresa, email: pago.email, contacto: pago.contacto, customerId: null, subscriptionId: null,
          });
          if (cred) {
            resultado.cuenta_creada = true;
            resultado.correo_enviado = !!process.env.RESEND_API_KEY;
            // Sin correo configurado, el admin necesita los datos para dárselos al cliente
            if (!process.env.RESEND_API_KEY) resultado.credenciales = cred;
          }
          usuario = await cuentaDeRfc(sb, pago.cliente_rfc);
        }
        if (usuario) {
          await sb.auth.admin.updateUserById(usuario.id, conProtegidas({
            user_metadata: {
              ...usuario.user_metadata,
              suscripcion_activa: true,
              suspendida_por_pago: false,
              pago_fallido_intentos: 0,
              ultimo_pago_fallido: null,
              metodo_pago: 'transferencia',
            },
          }));
          resultado.cuenta_activada = true;
          const { data: anotado } = await sb.from(TABLA).update({ auth_user_id: usuario.id }).eq('id', id).is('auth_user_id', null).select('*');
          if (anotado && anotado.length) confirmado = anotado[0];
        } else {
          resultado.aviso = pago.tipo === 'alta'
            ? 'El pago quedó confirmado, pero no se pudo crear el acceso al portal. Créelo en Gestión de clientes.'
            : 'El pago quedó confirmado. Ese RFC no tiene cuenta propia (puede ser una sucursal).';
        }
      } catch (e) {
        resultado.aviso = 'El pago quedó confirmado, pero no se pudo activar la cuenta: ' + errorInterno('pago-transferencia:activar', e, 'revise los registros').mensaje;
      }

      if (pago.tipo === 'mensualidad' && pago.email) {
        enviarCorreo({
          para: pago.email,
          asunto: 'Recibimos su pago — ref. ' + pago.referencia,
          html: '<p>Recibimos su transferencia de <strong>' + esc(PT.dinero(montoRecibido)) + '</strong> (referencia '
            + esc(pago.referencia) + ', ' + esc(fecha) + ').</p><p>Gracias. Su suscripción sigue activa.</p>',
        }).catch(() => null);
      }
      return responder(200, { pago: paraAdmin(confirmado), ...resultado });
    }

    return responder(400, { error: 'Acción no válida.' });
  } catch (e) {
    const err = errorInterno('pago-transferencia', e, 'No se pudo procesar el pago por transferencia.', { accion });
    return responder(500, { error: err.mensaje, ref: err.ref });
  }
};
