//! Portal del cliente · base: cliente de Supabase, estado compartido (cliente actual,
//! trabajadores, documentos, solicitudes) y utilidades de lectura (sbTodo, restTodo, esc).
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ════════════════════════════════════════════
// AUTH — Conectado a Supabase Auth real
// ════════════════════════════════════════════
const SUPABASE_URL = 'https://hpzgqaplrywwjuvrzhcp.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_1g8US8iFJ8CxnSaF_4MHgA_gqyyAr3W';
const sbAuth = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let clienteActual = null;
// Variables globales de datos — accesibles por renderReportes y otras funciones
let _gTrabajadores = [], _gTrabajadoresBaja = [], _gDocumentos = [], _gSolicitudes = [];

// ── Lecturas completas ───────────────────────────────────────────────────────
// PostgREST regresa máximo 1,000 renglones por respuesta. Con plantillas de
// más de 1,000 trabajadores (o un periodo largo de asistencias) las lecturas
// sin paginar se cortaban en silencio y los porcentajes salían mal.
// sbTodo(crear): crear() devuelve un query builder NUEVO con order estable.
async function sbTodo(crear, maxFilas = 200000) {
  const filas = [];
  for (let desde = 0; desde < maxFilas; desde += 1000) {
    const { data, error } = await crear().range(desde, desde + 999);
    if (error) return { data: filas.length ? filas : null, error };
    filas.push(...(data || []));
    if (!data || data.length < 1000) return { data: filas, error: null, completo: true };
  }
  return { data: filas, error: null, completo: false };
}
// restTodo(url, headers): misma idea con fetch directo a /rest/v1 (limit/offset).
async function restTodo(url, headers, maxFilas = 200000) {
  let filas = [];
  for (let off = 0; off < maxFilas; off += 1000) {
    const r = await fetch(url + '&limit=1000&offset=' + off, { headers });
    if (!r.ok) return { filas, ok: off > 0, completo: false, status: r.status };
    const d = await r.json();
    filas = filas.concat(d);
    if (d.length < 1000) return { filas, ok: true, completo: true };
  }
  return { filas, ok: true, completo: false };
}
let _sbAuth  = null;   // cliente Supabase autenticado (global para reportes)

// esc() — escapa HTML antes de insertar datos de usuario vía innerHTML
function esc(s){
  if(s==null)return'';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
let _rfcReal = null;   // RFC del cliente autenticado (global para reportes)
let _modoDespacho = null; // {rfc, empresa, despacho, color} cuando viene desde panel-despacho


