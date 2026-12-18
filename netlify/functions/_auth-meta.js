// _auth-meta.js — llaves de la cuenta que deciden permisos o cobro.
//
// Supabase deja que cualquier usuario con sesión cambie su propio
// user_metadata desde el navegador (supabase.auth.updateUser({ data })) con la
// llave pública. Y las políticas RLS, verificarAdmin y puedeAccederRFC leen el
// rol y el RFC de ahí. Hasta diciembre 2026, un cliente podía ponerse
// role='admin' o el RFC de otra empresa.
//
// Arreglo: estas llaves viven en app_metadata (solo la escribe service_role) y
// el trigger trg_proteger_metadata_auth (migración
// 20261218100000_proteger_metadata_auth.sql) copia su valor a user_metadata en
// cada INSERT/UPDATE de auth.users. Lo que el usuario escriba en esas llaves se
// descarta. Las demás (tel, contacto, tolerancia…) siguen siendo editables.
//
// Por eso toda función que escriba alguna de estas llaves debe mandarlas
// también en app_metadata: usa conProtegidas(). Si no, el trigger regresa el
// valor anterior.
//
// Si agregas una llave aquí, agrégala también al arreglo de la migración.

const CLAVES_PROTEGIDAS = Object.freeze([
  'role', 'rfc', 'tipo', 'tipo_despacho', 'rango_clientes',
  'plan', 'cuota', 'trabajadores_contratados', 'trial', 'trial_expires',
  'suscripcion_activa', 'suspendida_por_pago', 'pago_fallido_intentos', 'ultimo_pago_fallido',
  'stripe_customer_id', 'stripe_subscription_id', 'codigo_referidor',
]);

// Solo las llaves protegidas presentes en meta (null se conserva: borra la llave).
function protegidas(meta) {
  const out = {};
  if (!meta || typeof meta !== 'object') return out;
  for (const k of CLAVES_PROTEGIDAS) {
    if (Object.prototype.hasOwnProperty.call(meta, k) && meta[k] !== undefined) out[k] = meta[k];
  }
  return out;
}

// Atributos para auth.admin.createUser/updateUserById: agrega app_metadata con
// las llaves protegidas de user_metadata (conserva un app_metadata explícito).
function conProtegidas(attrs) {
  const app = protegidas(attrs && attrs.user_metadata);
  if (!Object.keys(app).length) return attrs;
  return { ...attrs, app_metadata: { ...app, ...((attrs && attrs.app_metadata) || {}) } };
}

// Metadata confiable de un usuario: user_metadata con las llaves protegidas
// tomadas de app_metadata. Si la cuenta ya tiene alguna llave protegida en
// app_metadata (ya pasó por la migración o la creó una función), las demás
// protegidas que traiga user_metadata se ignoran. Solo en una cuenta sin
// ninguna (migración sin aplicar) se usa user_metadata, como antes.
function metaSegura(user) {
  const um = (user && user.user_metadata) || {};
  const am = (user && user.app_metadata) || {};
  const tiene = k => Object.prototype.hasOwnProperty.call(am, k);
  const migrada = CLAVES_PROTEGIDAS.some(tiene);
  const out = { ...um };
  for (const k of CLAVES_PROTEGIDAS) {
    if (tiene(k)) {
      if (am[k] === null || am[k] === undefined) delete out[k];
      else out[k] = am[k];
    } else if (migrada) {
      delete out[k];
    }
  }
  return out;
}

module.exports = { CLAVES_PROTEGIDAS, protegidas, conProtegidas, metaSegura };
