// netlify/functions/despacho-cartera.js
//
// Auto-gestión de cartera para usuarios tipo despacho.
// Solo despachos autenticados pueden llamar esta función.
//
// Acciones (POST con JSON { accion: ... }):
//   { accion:'listar' }
//       → devuelve clientes activos del despacho (filtrado server-side por despacho_id)
//   { accion:'agregar', rfc, empresa, num_trabajadores?, sucursal?, estado?, ciudad?, registro_patronal? }
//       → agrega cliente/sucursal a despacho_clientes del despacho que llama
//         (rechaza si el RFC ya tiene datos en la plataforma — debe ir al admin)
//         Matriz (despachos.tipo = 'empresa'): si el RFC ya está en su cartera,
//         la nueva sucursal recibe una clave interna RFC-S02, RFC-S03… como
//         cliente_rfc, para que sus datos queden separados; rfc_fiscal guarda
//         el RFC real que se imprime en los documentos. Sin tope por plan: la
//         matriz se cobra manualmente (solo aplica despachos.max_clientes si el
//         admin lo fijó). Nada de esto pasa por Stripe.
//   { accion:'actualizar', rfc, empresa?, sucursal?, estado?, ciudad?, registro_patronal?, num_trabajadores? }
//       → corrige los datos de una sucursal (rfc = su clave, cliente_rfc)
//   { accion:'quitar', rfc }
//       → desactiva al cliente en la cartera del despacho
//
// Variables de entorno requeridas: SUPABASE_URL, SUPABASE_SERVICE_KEY

const { handleCors, clientIp, reportError } = require('./_security');
const { checkRateLimit, rateLimitResponse } = require('./_rate-limiter');
const { createClient } = require('@supabase/supabase-js');

const RFC_RE = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;
const COLS_BASE = 'cliente_rfc, empresa, num_trabajadores';
const COLS_SUCURSAL = COLS_BASE + ', rfc_fiscal, sucursal, estado, ciudad, registro_patronal';
// La migración 20261129000000_matriz_sucursales.sql agrega estas columnas;
// mientras no se aplique, el panel funciona con las columnas base.
const esColumnaFaltante = e => /42703|column .* does not exist|rfc_fiscal|sucursal|registro_patronal/i.test(`${e?.code || ''} ${e?.message || ''}`);
// Campos opcionales de la sucursal, recortados y sin vacíos
function datosSucursal(b) {
  const out = {};
  for (const k of ['sucursal', 'estado', 'ciudad', 'registro_patronal']) {
    if (b[k] === undefined || b[k] === null) continue;
    const v = String(b[k]).trim().slice(0, 120);
    out[k] = v || null;
  }
  if (out.registro_patronal) out.registro_patronal = out.registro_patronal.toUpperCase();
  return out;
}

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = corsResult._corsHeaders;

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Método no permitido' }) };
  }

  const rl = await checkRateLimit(clientIp(event), 'despacho-cartera', 20, 60);
  if (rl.limited) return rateLimitResponse(headers, rl.resetAt);

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Faltan variables de entorno.' }) };
  }

  const token = (event.headers?.authorization || event.headers?.Authorization || '')
    .replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return { statusCode: 401, headers, body: JSON.stringify({ error: 'Token de sesión requerido.' }) };
  }

  // Supabase client con timeout de 5 s por llamada.
  // Netlify corta a 10 s; con 5 s queda margen suficiente para el manejo de errores.
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    global: {
      fetch: (url, options = {}) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
      },
    },
  });

  const ok  = (obj)       => ({ statusCode: 200, headers, body: JSON.stringify(obj) });
  const err = (code, msg) => ({ statusCode: code, headers, body: JSON.stringify({ error: msg }) });

  // Todo dentro del try-catch principal para que cualquier cuelgue quede atrapado
  try {
    const { data: uData, error: uErr } = await sb.auth.getUser(token);
    if (uErr || !uData?.user) return err(401, 'Sesión no válida.');

    const user = uData.user;
    const meta = user.user_metadata || {};

    if (meta.tipo !== 'despacho') {
      return err(403, 'Esta función es solo para cuentas de despacho.');
    }

    let body;
    try { body = JSON.parse(event.body || '{}'); }
    catch { return err(400, 'JSON inválido'); }

    // Obtener perfil del despacho (id, tipo y límites)
    let { data: desp, error: despErr } = await sb
      .from('despachos')
      .select('id, rango, tipo, max_clientes')
      .eq('auth_user_id', user.id)
      .eq('activo', true)
      .maybeSingle();
    if (despErr && /max_clientes|42703/.test(despErr.message || '')) {
      ({ data: desp, error: despErr } = await sb.from('despachos').select('id, rango, tipo')
        .eq('auth_user_id', user.id).eq('activo', true).maybeSingle());
    }
    if (despErr) return err(500, `Error al buscar perfil de despacho: ${despErr.message}`);
    if (!desp) return err(404, 'No se encontró perfil de despacho activo. Contacte a su asesor para verificar su cuenta.');

    // ─────────────────────────────────────────────────────────────────
    switch (body.accion) {

      // ── LISTAR ───────────────────────────────────────────────────
      case 'listar': {
        const lista = cols => sb.from('despacho_clientes').select(cols)
          .eq('despacho_id', desp.id).eq('activo', true).order('empresa').order('cliente_rfc');
        let { data: clientes, error: cErr } = await lista(COLS_SUCURSAL);
        if (cErr && esColumnaFaltante(cErr)) ({ data: clientes, error: cErr } = await lista(COLS_BASE));
        if (cErr) throw cErr;
        return ok({ tipo: desp.tipo || 'otro', clientes: clientes || [] });
      }

      // ── AGREGAR ───────────────────────────────────────────────────
      case 'agregar': {
        const { rfc, empresa, num_trabajadores } = body;
        if (!rfc) return err(400, 'Falta el RFC.');
        const rfcFiscal = String(rfc).toUpperCase().replace(/[\s-]/g, '').trim();
        if (!RFC_RE.test(rfcFiscal)) return err(400, 'Formato de RFC inválido.');
        const esMatriz = desp.tipo === 'empresa';
        const extra = datosSucursal(body);

        // Límite de empresas/sucursales: max_clientes (si el admin lo fijó) manda;
        // si no, una matriz no tiene tope (cobro manual) y un despacho usa su rango.
        const LIMITES = { '3-9': 9, '10-24': 24, '25-49': 49, '50+': Infinity };
        const maximo = desp.max_clientes > 0 ? desp.max_clientes
          : esMatriz ? Infinity : (LIMITES[desp.rango] ?? Infinity);
        if (isFinite(maximo)) {
          const { count: totalActivos } = await sb.from('despacho_clientes')
            .select('*', { count: 'exact', head: true }).eq('despacho_id', desp.id).eq('activo', true);
          if ((totalActivos || 0) >= maximo) {
            return err(403, `Límite alcanzado (${maximo}). Contacte a su asesor para ampliar.`);
          }
        }

        // ¿Este RFC ya está en esta cuenta (como clave propia o como RFC-Snn)?
        const [{ data: mismaClave }, { data: conSufijo }] = await Promise.all([
          sb.from('despacho_clientes').select('cliente_rfc, activo').eq('despacho_id', desp.id).eq('cliente_rfc', rfcFiscal),
          sb.from('despacho_clientes').select('cliente_rfc, activo').like('cliente_rfc', rfcFiscal + '-S%'),
        ]);
        const propias = [...(mismaClave || []), ...(conSufijo || [])];
        const yaActivo = (mismaClave || []).some(r => r.activo);

        let clave = rfcFiscal;
        if (yaActivo) {
          // El RFC ya está activo: solo una matriz puede tener varias sucursales con él
          if (!esMatriz) return err(409, 'Ese RFC ya está en su cartera.');
          if (!extra.sucursal) return err(400, 'Ese RFC ya tiene una sucursal registrada. Escriba el nombre de la nueva sucursal para distinguirla.');
          // Siguiente número libre en TODA la plataforma (la clave es la llave de los datos)
          const usados = new Set(propias.map(r => r.cliente_rfc));
          let n = 2;
          for (; n < 1000; n++) {
            const k = rfcFiscal + '-S' + String(n).padStart(2, '0');
            if (usados.has(k)) continue;
            const { count } = await sb.from('trabajadores').select('*', { count: 'exact', head: true }).eq('cliente_rfc', k);
            if (!count) { clave = k; break; }
          }
          if (n >= 1000) return err(409, 'No hay claves de sucursal disponibles para ese RFC.');
        } else {
          // RFC nuevo en la cuenta. Si ya tiene trabajadores en la plataforma y no es
          // una sucursal propia dada de baja, la vinculación la hace el admin.
          const reactivacion = (mismaClave || []).length > 0;
          if (!reactivacion) {
            const { count: trabCount } = await sb.from('trabajadores')
              .select('*', { count: 'exact', head: true }).eq('cliente_rfc', rfcFiscal);
            if ((trabCount || 0) > 0) {
              return err(409, 'Este RFC ya tiene información en la plataforma. Para vincularlo a su cuenta, solicítelo a su asesor ClickLaboral.');
            }
          }
        }

        const numTrab = (num_trabajadores !== undefined && num_trabajadores !== null) ? parseInt(num_trabajadores, 10) : null;
        const fila = {
          despacho_id:      desp.id,
          cliente_rfc:      clave,
          empresa:          String(empresa || rfcFiscal).trim().slice(0, 200),
          activo:           true,
          agregado_at:      new Date().toISOString(),
          num_trabajadores: Number.isFinite(numTrab) && numTrab > 0 ? numTrab : null,
        };
        let { error: insErr } = await sb.from('despacho_clientes')
          .upsert({ ...fila, rfc_fiscal: rfcFiscal, ...extra }, { onConflict: 'despacho_id,cliente_rfc' });
        if (insErr && esColumnaFaltante(insErr)) {
          // Migración 20261129000000 aún sin aplicar: sin ella no hay dónde guardar
          // el RFC real de una clave RFC-Snn.
          if (clave !== rfcFiscal) return err(409, 'Para registrar varias sucursales con el mismo RFC falta aplicar la actualización de base de datos de sucursales. Contacte a su asesor.');
          ({ error: insErr } = await sb.from('despacho_clientes').upsert(fila, { onConflict: 'despacho_id,cliente_rfc' }));
        }
        if (insErr) throw insErr;

        return ok({ ok: true, rfc: clave, rfc_fiscal: rfcFiscal, clave_interna: clave !== rfcFiscal });
      }

      // ── ACTUALIZAR (datos de la sucursal) ────────────────────────
      case 'actualizar': {
        const rfcU = String(body.rfc || '').toUpperCase().trim();
        if (!rfcU) return err(400, 'Falta la clave de la sucursal.');
        const cambios = datosSucursal(body);
        if (typeof body.empresa === 'string') cambios.empresa = String(body.empresa).trim().slice(0, 200) || null;
        if (body.num_trabajadores !== undefined && body.num_trabajadores !== null) {
          const n = parseInt(body.num_trabajadores, 10);
          cambios.num_trabajadores = Number.isFinite(n) && n > 0 ? n : null;
        }
        if (!Object.keys(cambios).length) return err(400, 'Nada que actualizar.');
        const { data: upd, error: updErr } = await sb.from('despacho_clientes').update(cambios)
          .eq('despacho_id', desp.id).eq('cliente_rfc', rfcU).eq('activo', true).select('cliente_rfc');
        if (updErr && esColumnaFaltante(updErr)) return err(409, 'Falta aplicar la actualización de base de datos de sucursales.');
        if (updErr) throw updErr;
        if (!upd || !upd.length) return err(404, 'Esa sucursal no está activa en su cuenta.');
        return ok({ ok: true });
      }

      // ── QUITAR ────────────────────────────────────────────────────
      case 'quitar': {
        const { rfc } = body;
        if (!rfc) return err(400, 'Falta el RFC del cliente.');
        const rfcU = String(rfc).toUpperCase().trim();

        // Verificar que el cliente pertenece a este despacho antes de actualizar
        const { count: existe } = await sb
          .from('despacho_clientes')
          .select('*', { count: 'exact', head: true })
          .eq('despacho_id', desp.id)
          .eq('cliente_rfc', rfcU)
          .eq('activo', true);

        if ((existe || 0) === 0) {
          return err(404, 'Ese cliente no está en su cartera activa.');
        }

        const { error: updErr } = await sb
          .from('despacho_clientes')
          .update({ activo: false })
          .eq('despacho_id', desp.id)
          .eq('cliente_rfc', rfcU);
        if (updErr) throw updErr;

        return ok({ ok: true, rfc: rfcU });
      }

      default:
        return err(400, 'Acción no reconocida.');
    }

  } catch (e) {
    console.error('despacho-cartera:', e?.message || e);
    // Fire-and-forget: no await para no acercarnos al límite de 10 s de Netlify
    reportError('despacho-cartera', e).catch(() => {});
    return { statusCode: 500, headers, body: JSON.stringify({ error: e?.message || 'Error interno.' }) };
  }
};
