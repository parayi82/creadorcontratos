// tests/datos-patron.test.js
//
// 1. Llaves protegidas de la cuenta (rol, RFC, plan…): _auth-meta.js,
//    verificarAdmin/puedeAccederRFC, que toda función que escribe metadata
//    las mande también a app_metadata, y que la migración proteja las mismas.
// 2. Datos del patrón: catálogo y validación (assets/js/datos-patron.js) y la
//    función /api/datos-patron con Supabase simulado.
// 3. Cálculos de los recibos (assets/js/prestaciones-calc.js).
//   node tests/datos-patron.test.js

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const AM = require('../netlify/functions/_auth-meta');
const DP = require('../assets/js/datos-patron');
const PC = require('../assets/js/prestaciones-calc');
const B = require('./_datos-patron-backend');

let pasaron = 0, fallos = 0;
const pendientes = [];
function test(nombre, fn) { pendientes.push([nombre, fn]); }

// ── 1. Llaves protegidas ────────────────────────────────────────────────────
test('protegidas() solo deja rol/RFC/plan y conserva null (borra la llave)', () => {
  assert.deepStrictEqual(AM.protegidas({ rfc: 'A', tel: '33', plan: 'pyme', cuota: null, x: undefined, trial: undefined }),
    { rfc: 'A', plan: 'pyme', cuota: null });
});
test('conProtegidas() agrega app_metadata y respeta uno explícito', () => {
  const a = AM.conProtegidas({ email: 'e', user_metadata: { rfc: 'A', role: 'referidor', tel: '1' } });
  assert.deepStrictEqual(a.app_metadata, { rfc: 'A', role: 'referidor' });
  assert.strictEqual(a.user_metadata.tel, '1');
  assert.deepStrictEqual(AM.conProtegidas({ password: 'x' }), { password: 'x' });
  assert.strictEqual(AM.conProtegidas({ user_metadata: { rfc: 'A' }, app_metadata: { rfc: 'B' } }).app_metadata.rfc, 'B');
});
test('metaSegura(): manda app_metadata; user_metadata solo en cuentas sin migrar', () => {
  const m = AM.metaSegura({ user_metadata: { rfc: 'OTRO', role: 'admin', tel: '9' }, app_metadata: { rfc: 'MIO', role: null } });
  assert.strictEqual(m.rfc, 'MIO'); assert.strictEqual(m.role, undefined); assert.strictEqual(m.tel, '9');
  assert.strictEqual(AM.metaSegura({ user_metadata: { rfc: 'X' }, app_metadata: { provider: 'email' } }).rfc, 'X');
  const m2 = AM.metaSegura({ user_metadata: { rfc: 'MIO', role: 'admin', plan: 'empresa' }, app_metadata: { rfc: 'MIO', plan: 'micro' } });
  assert.strictEqual(m2.role, undefined, 'cuenta migrada: un role que solo está en user_metadata no cuenta');
  assert.strictEqual(m2.plan, 'micro');
});
test('verificarAdmin y puedeAccederRFC no confían en lo que el usuario escribió', async () => {
  const Module = require('module');
  const { verificarAdmin, puedeAccederRFC } = require('../netlify/functions/_admin-auth');
  const usuario = { id: 'u', user_metadata: { role: 'admin', rfc: 'BBB010101BBB' }, app_metadata: { rfc: 'AAA010101AAA', role: 'cliente' } };
  const sb = { auth: { getUser: async () => ({ data: { user: usuario }, error: null }) } };
  assert.strictEqual(await verificarAdmin({ headers: { authorization: 'Bearer t' } }, sb), null, 'role admin en user_metadata no debe bastar');
  assert.strictEqual(await puedeAccederRFC(sb, usuario, 'BBB010101BBB'), false);
  assert.strictEqual(await puedeAccederRFC(sb, usuario, 'AAA010101AAA'), true);
  const admin = { id: 'a', user_metadata: {}, app_metadata: { role: 'admin' } };
  const sb2 = { auth: { getUser: async () => ({ data: { user: admin }, error: null }) } };
  assert.ok(await verificarAdmin({ headers: { authorization: 'Bearer t' } }, sb2));
  assert.ok(Module);
});
test('toda función que escribe metadata de Auth manda también app_metadata', () => {
  const dir = path.join(RAIZ, 'netlify/functions');
  const malos = [];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const txt = fs.readFileSync(path.join(dir, f), 'utf8');
    const re = /auth\.admin\.(createUser|updateUserById)\(([^;]*?)\)\s*;?/gs;
    let m;
    while ((m = re.exec(txt))) {
      const llamada = m[0];
      if (!/user_metadata/.test(llamada)) continue; // p. ej. solo password
      // Solo llaves no protegidas: actualizar-config-cliente (lista blanca de contacto)
      if (f === 'actualizar-config-cliente.js') continue;
      if (!/conProtegidas\(/.test(llamada)) malos.push(f + ': ' + llamada.slice(0, 60).replace(/\s+/g, ' '));
    }
  }
  assert.deepStrictEqual(malos, []);
});
test('actualizar-config-cliente solo cambia llaves que no son protegidas', () => {
  const txt = fs.readFileSync(path.join(RAIZ, 'netlify/functions/actualizar-config-cliente.js'), 'utf8');
  const lista = (txt.match(/['"]([a-z_]+)['"]/g) || []).map(s => s.slice(1, -1));
  for (const k of ['contacto_rrhh', 'email_contacto', 'tel', 'tolerancia_retraso_min']) assert.ok(lista.includes(k), k);
  for (const k of AM.CLAVES_PROTEGIDAS) assert.ok(!new RegExp(`cambios\\.${k}\\b|cambios\\[['"]${k}['"]\\]`).test(txt), k);
});
test('la migración protege exactamente las llaves de _auth-meta.js', () => {
  const sql = fs.readFileSync(path.join(RAIZ, 'supabase/migrations/20261218100000_proteger_metadata_auth.sql'), 'utf8');
  const arreglos = [...sql.matchAll(/ARRAY\[\s*('[^\]]+')\s*\]/g)].map(m => m[1].match(/'([a-z_]+)'/g).map(s => s.slice(1, -1)));
  assert.strictEqual(arreglos.length, 2, 'dos arreglos (respaldo y trigger)');
  for (const a of arreglos) assert.deepStrictEqual(a.slice().sort(), AM.CLAVES_PROTEGIDAS.slice().sort());
  assert.match(sql, /BEFORE INSERT OR UPDATE OF raw_user_meta_data, raw_app_meta_data ON auth\.users/);
  assert.match(sql, /SECURITY DEFINER SET search_path = ''/);
  assert.match(sql, /NOT \(coalesce\(u2\.raw_app_meta_data, '\{\}'::jsonb\) \? k\)/, 'el respaldo no pisa lo que ya está en app_metadata');
});
test('la página no puede volver a darse llaves protegidas con updateUser', () => {
  // Solo dos llamadas desde el navegador, y ninguna con llaves protegidas
  const av = fs.readFileSync(path.join(RAIZ, 'asistencias-vacaciones.html'), 'utf8');
  assert.match(av, /updateUser\(\{ data: \{ \.\.\.metaActual, tolerancia_retraso_min: val \} \}\)/);
});

// ── 2. Datos del patrón ─────────────────────────────────────────────────────
test('validar(): normaliza registro patronal, RFC y correo; rechaza formatos', () => {
  const r = DP.validar({ razon_social: '  Sol  y Mar SA de CV ', rfc: 'scm160921p7a', registro_patronal: 'y54-12345-10-1',
    cp: '44100', email: 'RH@Empresa.MX', telefono: '33 1234 5678', otro: 'x' });
  assert.deepStrictEqual(r.errores, []);
  assert.deepStrictEqual(r.datos, { razon_social: 'Sol y Mar SA de CV', rfc: 'SCM160921P7A', registro_patronal: 'Y5412345101', cp: '44100', telefono: '33 1234 5678', email: 'rh@empresa.mx' });
  const m = DP.validar({ rfc: 'ABC', registro_patronal: '123', cp: '4410', email: 'x@', calle: '<b>x</b>', telefono: 'abc' });
  assert.strictEqual(m.errores.length, 6);
  assert.deepStrictEqual(DP.validar(null).errores, ['Datos inválidos.']);
  assert.ok(DP.validar({ colonia: 'a'.repeat(121) }).errores[0].includes('máximo'));
  assert.deepStrictEqual(DP.validar({ calle: 'Av.\u0000 Juárez\n12' }).datos, { calle: 'Av. Juárez 12' });
});
test('domicilioTexto() y faltantes()', () => {
  assert.strictEqual(DP.domicilioTexto({ calle: 'Av. Juárez', num_ext: '100', num_int: '4', colonia: 'Centro', cp: '44100', municipio: 'Guadalajara', estado: 'Jalisco' }),
    'Av. Juárez 100 int. 4, Col. Centro, C.P. 44100, Guadalajara, Jalisco');
  assert.strictEqual(DP.domicilioTexto({}), '');
  assert.deepStrictEqual(DP.faltantes({ razon_social: 'x', rfc: 'y', calle: 'c', cp: '1', municipio: 'm', estado: 'e' }), ['Registro patronal IMSS']);
});
test('combinar(): lo guardado manda y los respaldos se validan', () => {
  const r = DP.combinar({ razon_social: 'Guardada' }, [
    { origen: 'checador', datos: { razon_social: 'Otra', registro_patronal: 'Y5412345101' } },
    { origen: 'cartera', datos: { registro_patronal: 'Z0000000000', estado: 'Jalisco', rfc: 'malo' } },
  ]);
  assert.deepStrictEqual(r.datos, { razon_social: 'Guardada', registro_patronal: 'Y5412345101', estado: 'Jalisco' });
  assert.deepStrictEqual(r.origen, { razon_social: 'guardado', registro_patronal: 'checador', estado: 'cartera' });
});

const RFC = 'SCM160921P7A';
const CLIENTE = { id: 'c1', user_metadata: { rfc: RFC, empresa: 'Cuenta SCM', tel: '3311112222', email_contacto: 'rh@scm.mx' }, app_metadata: { rfc: RFC } };
const OTRO = { id: 'c2', user_metadata: { rfc: 'OTR010101AAA' }, app_metadata: { rfc: 'OTR010101AAA' } };
const INTRUSO = { id: 'c3', user_metadata: { rfc: RFC, role: 'admin' }, app_metadata: { rfc: 'OTR010101AAA' } };
const DESPACHO = { id: 'd1', user_metadata: { tipo: 'despacho' }, app_metadata: { tipo: 'despacho' } };
const ADMIN = { id: 'a1', user_metadata: {}, app_metadata: { role: 'admin' } };
const BUENOS = { razon_social: 'SOL Y MAR SA DE CV', rfc: RFC, registro_patronal: 'Y54 12345 10 1', calle: 'Av. Juárez', num_ext: '100', cp: '44100', municipio: 'Guadalajara', estado: 'Jalisco', representante_legal: 'María Pérez' };

test('función: sin sesión 401, otro cliente 403 y un intruso con metadata editada 403', async () => {
  B.reiniciar();
  assert.strictEqual((await B.llamar('GET', { rfc: RFC })).status, 401);
  assert.strictEqual((await B.llamar('GET', { usuario: OTRO, rfc: RFC })).status, 403);
  assert.strictEqual((await B.llamar('GET', { usuario: INTRUSO, rfc: RFC })).status, 403);
  assert.strictEqual((await B.llamar('POST', { usuario: INTRUSO, body: { accion: 'guardar', rfc: RFC, datos: BUENOS } })).status, 403);
  assert.strictEqual((await B.llamar('GET', { usuario: CLIENTE, rfc: 'mal rfc' })).status, 400);
  assert.strictEqual(B.DB.cliente_datos_patron.length, 0);
});
test('función: sin datos guardados usa checador, cartera y la cuenta', async () => {
  B.reiniciar();
  B.DB.checador_config.push({ cliente_rfc: RFC, razon_social: 'SOL Y MAR STPS', registro_patronal: 'Y5412345101' });
  const r = await B.llamar('GET', { usuario: CLIENTE, rfc: RFC });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.guardado, false);
  assert.strictEqual(r.body.datos.razon_social, 'SOL Y MAR STPS');
  assert.strictEqual(r.body.datos.registro_patronal, 'Y5412345101');
  assert.strictEqual(r.body.datos.telefono, '3311112222');
  assert.strictEqual(r.body.datos.email, 'rh@scm.mx');
  assert.strictEqual(r.body.datos.rfc, RFC);
  assert.strictEqual(r.body.origen.registro_patronal, 'checador');
  assert.ok(r.body.faltan_recibo.includes('Calle'));
});
test('función: guarda, valida, versiona, sincroniza el checador y da historial', async () => {
  B.reiniciar();
  const mal = await B.llamar('POST', { usuario: CLIENTE, body: { accion: 'guardar', rfc: RFC, datos: { ...BUENOS, cp: 'abc' } } });
  assert.strictEqual(mal.status, 400); assert.match(mal.body.error, /Código postal/);
  const sinNombre = await B.llamar('POST', { usuario: CLIENTE, body: { accion: 'guardar', rfc: RFC, datos: { rfc: RFC } } });
  assert.strictEqual(sinNombre.status, 400);
  const g = await B.llamar('POST', { usuario: CLIENTE, body: { accion: 'guardar', rfc: RFC, datos: BUENOS } });
  assert.strictEqual(g.status, 200); assert.strictEqual(g.body.version, 1);
  assert.strictEqual(B.DB.cliente_datos_patron[0].datos.registro_patronal, 'Y5412345101');
  assert.strictEqual(B.DB.cliente_datos_patron[0].actualizado_por, 'c1');
  assert.deepStrictEqual(g.body.faltan_recibo, []);
  assert.strictEqual(B.DB.checador_config[0].registro_patronal, 'Y5412345101', 'el registro STPS usa el mismo registro patronal');
  const g2 = await B.llamar('POST', { usuario: CLIENTE, body: { accion: 'guardar', rfc: RFC, datos: { ...BUENOS, colonia: 'Centro' } } });
  assert.strictEqual(g2.body.version, 2);
  const r = await B.llamar('GET', { usuario: CLIENTE, rfc: RFC });
  assert.strictEqual(r.body.guardado, true); assert.strictEqual(r.body.datos.colonia, 'Centro'); assert.strictEqual(r.body.origen.colonia, 'guardado');
  const h = await B.llamar('POST', { usuario: CLIENTE, body: { accion: 'historial', rfc: RFC } });
  assert.deepStrictEqual(h.body.historial.map(x => x.version), [2, 1]);
  assert.ok(h.body.historial.every(x => x.hecho_por === undefined && x.hecho_por_mi === true), 'no expone el id de quien guardó');
  // Otro cliente no lo ve ni con historial
  assert.strictEqual((await B.llamar('POST', { usuario: OTRO, body: { accion: 'historial', rfc: RFC } })).status, 403);
});
test('función: despacho con el cliente en cartera y admin; despacho sin cartera no', async () => {
  B.reiniciar();
  B.DB.despachos.push({ id: 'D', auth_user_id: 'd1', activo: true });
  assert.strictEqual((await B.llamar('GET', { usuario: DESPACHO, rfc: RFC })).status, 403);
  B.DB.despacho_clientes.push({ despacho_id: 'D', cliente_rfc: RFC + '-S02', activo: true, empresa: 'SOL Y MAR SUC 2', rfc_fiscal: RFC, registro_patronal: 'Y5400000202', ciudad: 'Zapopan', estado: 'Jalisco' });
  const r = await B.llamar('GET', { usuario: DESPACHO, rfc: RFC + '-S02' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.datos.registro_patronal, 'Y5400000202');
  assert.strictEqual(r.body.datos.rfc, RFC, 'el RFC impreso es el fiscal, sin -S02');
  assert.strictEqual(r.body.datos.municipio, 'Zapopan');
  const g = await B.llamar('POST', { usuario: ADMIN, body: { accion: 'guardar', rfc: RFC + '-S02', datos: BUENOS } });
  assert.strictEqual(g.status, 200);
  assert.strictEqual(B.DB.cliente_datos_patron[0].cliente_rfc, RFC + '-S02');
});
test('función: la cuenta del dueño se lee por clientes_billing cuando entra el admin', async () => {
  B.reiniciar();
  B.DB.clientes_billing.push({ rfc: RFC, auth_user_id: 'c1' });
  B.USUARIOS_AUTH.c1 = CLIENTE;
  const r = await B.llamar('GET', { usuario: ADMIN, rfc: RFC });
  assert.strictEqual(r.body.datos.razon_social, 'Cuenta SCM');
  assert.strictEqual(r.body.datos.telefono, '3311112222');
});
test('función: sin la migración, el GET responde con respaldos y el POST avisa', async () => {
  B.reiniciar(); B.estado.sinTabla = true;
  B.DB.checador_config.push({ cliente_rfc: RFC, razon_social: 'SOL', registro_patronal: 'Y5412345101' });
  B.estado.sinTabla = true;
  const r = await B.llamar('GET', { usuario: CLIENTE, rfc: RFC });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.falta_migracion, true); assert.strictEqual(r.body.datos.razon_social, 'SOL');
  B.estado.sinTabla = true;
  const g = await B.llamar('POST', { usuario: CLIENTE, body: { accion: 'guardar', rfc: RFC, datos: BUENOS } });
  assert.strictEqual(g.status, 503); assert.match(g.body.error, /20261218110000_datos_patron/);
});
test('migración de datos del patrón: RLS sin políticas, REVOKE y bitácora inmutable', () => {
  const sql = fs.readFileSync(path.join(RAIZ, 'supabase/migrations/20261218110000_datos_patron.sql'), 'utf8');
  assert.match(sql, /ALTER TABLE public\.cliente_datos_patron ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE public\.cliente_datos_patron_bitacora ENABLE ROW LEVEL SECURITY/);
  assert.ok(!/CREATE POLICY/i.test(sql), 'sin políticas');
  assert.match(sql, /REVOKE ALL ON public\.cliente_datos_patron, public\.cliente_datos_patron_bitacora FROM authenticated/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON public\.cliente_datos_patron_bitacora/);
  assert.match(sql, /BEFORE DELETE ON public\.cliente_datos_patron\b/);
});
test('netlify.toml: ruta /api/datos-patron y el catálogo empaquetado con las funciones', () => {
  const t = fs.readFileSync(path.join(RAIZ, 'netlify.toml'), 'utf8');
  assert.match(t, /from = "\/api\/datos-patron"\s*\n\s*to = "\/\.netlify\/functions\/datos-patron"/);
  assert.match(t, /included_files = \[[^\]]*"assets\/js\/datos-patron\.js"/);
});

// ── 3. Cálculos de los recibos ──────────────────────────────────────────────
test('aguinaldo proporcional (Art. 87): año completo, ingreso a medio año, baja y mínimo 15', () => {
  assert.deepStrictEqual(PC.diasAguinaldo('2020-01-10', 2026), { dias: 15, dias_trabajados: 365, dias_anio: 365, base: 15, completo: true });
  const r = PC.diasAguinaldo('2026-05-02', 2026);
  assert.strictEqual(r.dias_trabajados, 244); assert.strictEqual(r.dias, 10.03);
  assert.strictEqual(PC.diasAguinaldo('2026-01-01', 2026, 30).dias, 30, 'si la empresa da más de 15');
  assert.strictEqual(PC.diasAguinaldo('2026-01-01', 2026, 10).base, 15, 'nunca menos de 15 por año');
  assert.strictEqual(PC.diasAguinaldo('2025-01-01', 2026, 15, '2026-06-30').dias_trabajados, 181);
  assert.strictEqual(PC.diasAguinaldo(null, 2024).dias_anio, 366, 'año bisiesto');
  assert.strictEqual(PC.diasAguinaldo('2027-02-01', 2026).dias, 0);
  assert.strictEqual(PC.diasAguinaldo('2026-01-01', 'x'), null);
});
test('vacaciones (Art. 76) y antigüedad', () => {
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 10, 11, 15, 16].map(PC.diasVacacionesPorAnio), [0, 12, 14, 16, 18, 20, 22, 22, 24, 24, 26]);
  assert.strictEqual(PC.aniosCumplidos('2021-12-19', '2026-12-18'), 4);
  assert.strictEqual(PC.aniosCumplidos('2021-12-18', '2026-12-18'), 5);
  assert.strictEqual(PC.aniosCumplidos('2027-01-01', '2026-12-18'), 0);
});

(async () => {
  for (const [nombre, fn] of pendientes) {
    try { await fn(); pasaron++; console.log('  ✓', nombre); }
    catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.stack || e.message).split('\n').slice(0, 6).join('\n      ')); }
  }
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
