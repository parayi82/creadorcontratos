// netlify/functions/buscar-cliente-admin.js
//
// (Reconstruida — la versión original se perdió del repositorio local.)
// Operaciones administrativas sobre cuentas de clientes, con la
// service_role key. PROTEGIDA: requiere sesión de administrador
// (Authorization: Bearer <token> con user_metadata.role === 'admin').
//
// GET  ?rfc=XXX    → { user }  usuario cuyo user_metadata.rfc coincide (sin
//                    distinguir espacios ni mayúsculas) o cuyo correo de acceso
//                    es <rfc>@clicklaboral.mx
// GET  ?id=<uuid>   → { user }  por id de cuenta (lo usa el dashboard desde la
//                    tabla de clientes, para no depender de cómo se escribió el RFC)
// GET  ?rfc=TODOS  → { users } todos los usuarios de auth
// POST { accion:'cambiar-password', userId, pass }
// POST { accion:'reset-email', email }
// POST { accion:'eliminar', userId }   (borra usuario + sus datos por RFC)
// POST { accion:'actualizar-plan', userId, plan, cuota?, trabajadores_contratados? }
//   Cambia el plan de un cliente ya creado (p. ej. de suscripción manual) sin
//   tocar sus datos: solo escribe esas llaves en user_metadata. cuota o
//   trabajadores_contratados en null quitan el valor (la cuota vuelve a la del
//   catálogo); si no vienen, no se tocan. No cambia ningún cobro en Stripe.
//
// Variables de entorno: SUPABASE_URL, SUPABASE_SERVICE_KEY

const { handleCors, clientIp, errorInterno } = require('./_security');
const { conProtegidas } = require('./_auth-meta');
const { checkRateLimit, rateLimitResponse } = require('./_rate-limiter');
const { createClient } = require('@supabase/supabase-js');
const { verificarAdmin } = require('./_admin-auth');

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = corsResult._corsHeaders;
  const rl = await checkRateLimit(clientIp(event), 'buscar-cliente-admin', 30, 60);
  if (rl.limited) return rateLimitResponse(headers, rl.resetAt);
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Faltan variables de entorno de Supabase.' }) };
  }
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  const admin = await verificarAdmin(event, supabase);
  if (!admin) return responder(401, { error: 'No autorizado. Inicie sesión como administrador.' });

  try {
    if (event.httpMethod === 'GET') {
      const id = (event.queryStringParameters?.id || '').trim();
      if (id) {
        const { data: uData } = await supabase.auth.admin.getUserById(id);
        if (!uData?.user) return responder(404, { error: 'No se encontró la cuenta del cliente.', user: null });
        return responder(200, { user: uData.user });
      }
      const rfc = (event.queryStringParameters?.rfc || '').trim().toUpperCase();
      if (!rfc) return responder(400, { error: 'Falta el parámetro rfc.' });
      if (rfc.toUpperCase() === 'TODOS') {
        const { data } = await supabase.auth.admin.listUsers({ perPage: 1000 });
        return responder(200, { users: data?.users || [] });
      }
      // 1. Buscar primero en clientes_billing (registro completo con auth_user_id)
      const { data: billingRow } = await supabase
        .from('clientes_billing').select('auth_user_id').eq('rfc', rfc.toUpperCase()).maybeSingle();

      let user = null;
      if (billingRow?.auth_user_id) {
        const { data: uData } = await supabase.auth.admin.getUserById(billingRow.auth_user_id);
        user = uData?.user || null;
      }

      // 2. Fallback: buscar en auth.users por user_metadata.rfc (clientes antiguos sin fila en billing).
      //    Se ignoran espacios y mayúsculas: un RFC guardado con un espacio al final
      //    salía en la lista de clientes pero la búsqueda decía que no existía.
      if (!user) {
        const { data: allUsers } = await supabase.auth.admin.listUsers({ perPage: 1000 });
        const lista = allUsers?.users || [];
        const norm = s => String(s || '').trim().toUpperCase();
        user = lista.find(u => norm(u.user_metadata?.rfc) === rfc)
          || lista.find(u => {
            const [local, dominio] = (u.email || '').toLowerCase().split('@');
            return local === rfc.toLowerCase() && dominio === 'clicklaboral.mx';
          })
          || null;
      }

      if (!user) return responder(404, { error: 'No se encontró ningún usuario con ese RFC.', user: null });
      return responder(200, { user });
    }

    if (event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
    let body;
    try { body = JSON.parse(event.body || '{}'); }
    catch { return responder(400, { error: 'JSON inválido' }); }

    switch (body.accion) {

      case 'cambiar-password': {
        const { userId, pass } = body;
        if (!userId || !pass || pass.length < 8) return responder(400, { error: 'userId y contraseña (mín. 8) son obligatorios.' });
        const { error } = await supabase.auth.admin.updateUserById(userId, { password: pass });
        if (error) throw error;
        return responder(200, { ok: true });
      }

      case 'reset-email': {
        const { email } = body;
        if (!email) return responder(400, { error: 'Falta el email.' });
        const { error } = await supabase.auth.resetPasswordForEmail(email);
        if (error) throw error;
        return responder(200, { ok: true });
      }

      case 'eliminar': {
        const { userId } = body;
        if (!userId) return responder(400, { error: 'Falta userId.' });
        // Obtener el RFC antes de borrar, para limpiar sus datos
        const { data: uData } = await supabase.auth.admin.getUserById(userId);
        const rfc = uData?.user?.user_metadata?.rfc || null;

        const { error: delErr } = await supabase.auth.admin.deleteUser(userId);
        if (delErr) throw delErr;

        // Limpieza de datos del cliente (tolerante a tablas inexistentes)
        if (rfc) {
          for (const tabla of ['asistencias', 'documentos_identidad', 'documentos_expediente', 'solicitudes', 'trabajadores']) {
            try { await supabase.from(tabla).delete().eq('cliente_rfc', rfc); }
            catch (e) { console.warn(`No se pudo limpiar ${tabla}:`, e.message || e); }
          }
        }
        return responder(200, { ok: true });
      }

      case 'actualizar-plan': {
        const { userId } = body;
        const plan = typeof body.plan === 'string' ? body.plan.trim() : '';
        if (!userId) return responder(400, { error: 'Falta userId.' });
        if (!plan || plan.length > 60) return responder(400, { error: 'Indique el plan (máximo 60 caracteres).' });

        const cambios = { plan: plan.toLowerCase() };
        if (body.cuota !== undefined) {
          if (body.cuota === null || body.cuota === '') cambios.cuota = null;
          else {
            const n = Number(body.cuota);
            if (!Number.isFinite(n) || n < 0 || n > 1000000) return responder(400, { error: 'La cuota debe ser un número entre 0 y 1,000,000.' });
            cambios.cuota = Math.round(n * 100) / 100;
          }
        }
        if (body.trabajadores_contratados !== undefined) {
          if (body.trabajadores_contratados === null || body.trabajadores_contratados === '') cambios.trabajadores_contratados = null;
          else {
            const n = Number(body.trabajadores_contratados);
            if (!Number.isInteger(n) || n < 1 || n > 100000) return responder(400, { error: 'El número de trabajadores debe ser un entero entre 1 y 100,000.' });
            cambios.trabajadores_contratados = n;
          }
        }

        const { data: uData, error: getErr } = await supabase.auth.admin.getUserById(userId);
        if (getErr || !uData?.user) return responder(404, { error: 'No se encontró el cliente.' });
        const meta = uData.user.user_metadata || {};
        if (meta.role === 'admin' || meta.tipo === 'despacho' || !meta.rfc) {
          return responder(400, { error: 'Esta cuenta no es de un cliente; su plan no se edita aquí.' });
        }

        // Se conservan todas las llaves existentes (RFC, Stripe, empresa…):
        // solo cambian las de este formulario. No se toca ninguna tabla de datos.
        const { data: upd, error: updErr } = await supabase.auth.admin.updateUserById(userId, conProtegidas({
          user_metadata: { ...meta, ...cambios },
        }));
        if (updErr) throw updErr;
        return responder(200, { ok: true, user: upd?.user || null });
      }

      default:
        return responder(400, { error: 'Acción no reconocida.' });
    }
  } catch (e) {
    console.error('buscar-cliente-admin:', e.message || e);
    return responder(500, { error: errorInterno('buscar-cliente-admin', e).mensaje });
  }
};
