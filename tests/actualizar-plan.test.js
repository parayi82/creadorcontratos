// tests/actualizar-plan.test.js
//
// Cambiar el plan y los trabajadores contratados de un cliente ya creado
// (buscar-cliente-admin, acción 'actualizar-plan') sin borrar sus datos.
//   node tests/actualizar-plan.test.js

'use strict';

const assert = require('assert');
const Module = require('module');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

const ADMIN = { id: 'adm', user_metadata: { role: 'admin' } };
const usuarios = {};
const borrados = [];
const tablasTocadas = [];
const estado = { sesion: ADMIN };
function reiniciar() {
  for (const k of Object.keys(usuarios)) delete usuarios[k];
  usuarios.u1 = { id: 'u1', email: 'aev210902887@clicklaboral.mx', user_metadata: {
    rfc: 'AEV210902887', empresa: 'AUTO EXPRESS', plan: 'estándar mensual',
    email_contacto: 'x@y.mx', suscripcion_activa: true, stripe_customer_id: 'cus_1' } };
  usuarios.d1 = { id: 'd1', user_metadata: { tipo: 'despacho', empresa: 'Despacho' } };
  usuarios.a2 = { id: 'a2', user_metadata: { role: 'admin', rfc: 'XAXX010101000' } };
  borrados.length = 0; tablasTocadas.length = 0;
  estado.sesion = ADMIN;
}
const auth = {
  getUser: async () => (estado.sesion ? { data: { user: estado.sesion }, error: null } : { data: { user: null }, error: { message: 'jwt' } }),
  admin: {
    getUserById: async id => (usuarios[id] ? { data: { user: usuarios[id] }, error: null } : { data: { user: null }, error: { message: 'User not found' } }),
    updateUserById: async (id, attrs) => {
      // Igual que GoTrue: user_metadata se fusiona por llave.
      usuarios[id] = { ...usuarios[id], user_metadata: { ...usuarios[id].user_metadata, ...attrs.user_metadata } };
      return { data: { user: usuarios[id] }, error: null };
    },
    deleteUser: async id => { borrados.push(id); return { error: null }; },
    listUsers: async () => ({ data: { users: Object.values(usuarios) } }),
  },
};
const from = t => { tablasTocadas.push(t); const o = { select: () => o, eq: () => o, delete: () => o, maybeSingle: async () => ({ data: null }) }; return o; };
const fake = { createClient: () => ({ auth, from }) };
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@supabase/supabase-js') return fake;
  if (req === './_rate-limiter') return { checkRateLimit: async () => ({ limited: false }) };
  return origLoad.call(this, req, ...rest);
};
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
const { handler } = require('../netlify/functions/buscar-cliente-admin.js');
const silencio = async p => { const l = console.log, e = console.error, w = console.warn; console.log = console.error = console.warn = () => {}; try { return await p; } finally { console.log = l; console.error = e; console.warn = w; } };
const H = { origin: 'https://clicklaboral.mx', authorization: 'Bearer t' };
const post = async b => { const r = await silencio(handler({ httpMethod: 'POST', headers: H, body: JSON.stringify(b) })); return { code: r.statusCode, ...JSON.parse(r.body) }; };

(async () => {
  console.log('\nactualizar-plan (buscar-cliente-admin)');

  await test('cambia plan, cuota y trabajadores sin perder el resto de la metadata', async () => {
    reiniciar();
    const r = await post({ accion: 'actualizar-plan', userId: 'u1', plan: 'mediana', cuota: 4499, trabajadores_contratados: 60 });
    assert.strictEqual(r.code, 200, JSON.stringify(r));
    const m = usuarios.u1.user_metadata;
    assert.strictEqual(m.plan, 'mediana');
    assert.strictEqual(m.cuota, 4499);
    assert.strictEqual(m.trabajadores_contratados, 60);
    assert.strictEqual(m.rfc, 'AEV210902887');
    assert.strictEqual(m.empresa, 'AUTO EXPRESS');
    assert.strictEqual(m.stripe_customer_id, 'cus_1');
    assert.strictEqual(m.suscripcion_activa, true);
    assert.strictEqual(r.user.user_metadata.plan, 'mediana');
  });

  await test('no borra la cuenta ni toca ninguna tabla de datos', async () => {
    reiniciar();
    await post({ accion: 'actualizar-plan', userId: 'u1', plan: 'pyme', trabajadores_contratados: 20 });
    assert.deepStrictEqual(borrados, []);
    assert.deepStrictEqual(tablasTocadas, []);
  });

  await test('guarda el plan en minúsculas, igual que el alta', async () => {
    reiniciar();
    await post({ accion: 'actualizar-plan', userId: 'u1', plan: 'REPSE / Especializado' });
    assert.strictEqual(usuarios.u1.user_metadata.plan, 'repse / especializado');
  });

  await test('si no vienen cuota ni trabajadores, no se tocan', async () => {
    reiniciar();
    usuarios.u1.user_metadata.cuota = 1500; usuarios.u1.user_metadata.trabajadores_contratados = 9;
    await post({ accion: 'actualizar-plan', userId: 'u1', plan: 'micro' });
    assert.strictEqual(usuarios.u1.user_metadata.cuota, 1500);
    assert.strictEqual(usuarios.u1.user_metadata.trabajadores_contratados, 9);
  });

  await test('cuota y trabajadores en null se quitan (la cuota vuelve al catálogo)', async () => {
    reiniciar();
    usuarios.u1.user_metadata.cuota = 1500; usuarios.u1.user_metadata.trabajadores_contratados = 9;
    await post({ accion: 'actualizar-plan', userId: 'u1', plan: 'micro', cuota: null, trabajadores_contratados: null });
    assert.strictEqual(usuarios.u1.user_metadata.cuota, null);
    assert.strictEqual(usuarios.u1.user_metadata.trabajadores_contratados, null);
  });

  await test('valida los datos', async () => {
    reiniciar();
    for (const b of [
      { userId: 'u1' },
      { userId: 'u1', plan: '   ' },
      { userId: 'u1', plan: 'x'.repeat(61) },
      { userId: 'u1', plan: 'pyme', cuota: -1 },
      { userId: 'u1', plan: 'pyme', cuota: 'abc' },
      { userId: 'u1', plan: 'pyme', trabajadores_contratados: 0 },
      { userId: 'u1', plan: 'pyme', trabajadores_contratados: 2.5 },
      { plan: 'pyme' },
    ]) {
      const r = await post({ accion: 'actualizar-plan', ...b });
      assert.strictEqual(r.code, 400, JSON.stringify(b));
    }
    assert.strictEqual(usuarios.u1.user_metadata.plan, 'estándar mensual');
  });

  await test('no edita cuentas de admin ni de despacho; 404 si no existe', async () => {
    reiniciar();
    assert.strictEqual((await post({ accion: 'actualizar-plan', userId: 'd1', plan: 'pyme' })).code, 400);
    assert.strictEqual((await post({ accion: 'actualizar-plan', userId: 'a2', plan: 'pyme' })).code, 400);
    assert.strictEqual(usuarios.a2.user_metadata.role, 'admin');
    assert.strictEqual((await post({ accion: 'actualizar-plan', userId: 'nadie', plan: 'pyme' })).code, 404);
  });

  await test('solo un administrador puede usarla', async () => {
    reiniciar();
    estado.sesion = { id: 'u1', user_metadata: usuarios.u1.user_metadata };
    assert.strictEqual((await post({ accion: 'actualizar-plan', userId: 'u1', plan: 'empresa' })).code, 401);
    estado.sesion = null;
    assert.strictEqual((await post({ accion: 'actualizar-plan', userId: 'u1', plan: 'empresa' })).code, 401);
    assert.strictEqual(usuarios.u1.user_metadata.plan, 'estándar mensual');
  });

  const get = async q => { const r = await silencio(handler({ httpMethod: 'GET', headers: H, queryStringParameters: q })); return { code: r.statusCode, ...JSON.parse(r.body) }; };

  await test('GET por id de cuenta', async () => {
    reiniciar();
    const r = await get({ id: 'u1' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.user.id, 'u1');
    assert.strictEqual((await get({ id: 'nadie' })).code, 404);
  });

  await test('GET por RFC ignora espacios y mayúsculas, y prueba el correo de acceso', async () => {
    reiniciar();
    usuarios.u1.user_metadata.rfc = ' aev210902887 ';
    assert.strictEqual((await get({ rfc: 'AEV210902887' })).user.id, 'u1');
    assert.strictEqual((await get({ rfc: ' aev210902887' })).user.id, 'u1');
    delete usuarios.u1.user_metadata.rfc;
    assert.strictEqual((await get({ rfc: 'AEV210902887' })).user.id, 'u1');
    assert.strictEqual((await get({ rfc: 'ZZZ010101ZZZ' })).code, 404);
  });

  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
