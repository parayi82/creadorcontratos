// tests/seguridad-funciones.test.js
//
// Revisión de seguridad (dic 2026):
//   1. ia-claude exige sesión, limita por usuario y por tamaño.
//   2. Los errores internos (Supabase, Stripe, código) no llegan al navegador.
//   3. Límite de peticiones en funciones que no lo tenían, y firma de Meta en
//      el bot de WhatsApp.
// Sin red ni credenciales:
//   node tests/seguridad-funciones.test.js

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Module = require('module');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

// ── Simulaciones ────────────────────────────────────────────────────────────
const estado = { usuario: null, limitar: new Set(), errorDB: null, llamadasRL: [] };
function q() {
  const o = new Proxy({}, {
    get(_t, k) {
      if (k === 'then') return (res, rej) => Promise.resolve(estado.errorDB ? { data: null, error: estado.errorDB } : { data: [], error: null, count: 0 }).then(res, rej);
      return () => o;
    },
  });
  return o;
}
const fakeSupabase = {
  createClient: () => ({
    from: q,
    rpc: async () => (estado.errorDB ? { data: null, error: estado.errorDB } : { data: 1, error: null }),
    auth: { getUser: async () => (estado.usuario ? { data: { user: estado.usuario }, error: null } : { data: { user: null }, error: { message: 'invalid JWT' } }) },
  }),
};
const fakeRL = {
  checkRateLimit: async (clave, endpoint) => { estado.llamadasRL.push([clave, endpoint]); return { limited: estado.limitar.has(endpoint) }; },
  rateLimitResponse: () => ({ statusCode: 429 }),
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@supabase/supabase-js') return fakeSupabase;
  if (req === './_rate-limiter') return fakeRL;
  return origLoad.call(this, req, ...rest);
};
process.env.SUPABASE_URL = 'http://x';
process.env.SUPABASE_SERVICE_KEY = 'k';
process.env.ANTHROPIC_API_KEY = 'k';
process.env.ALLSIGN_API_KEY = 'k';
let llamadasAnthropic = 0;
global.fetch = async (url) => {
  if (String(url).includes('anthropic.com')) { llamadasAnthropic++; return { ok: true, json: async () => ({ content: [{ text: '{"ok":1}' }] }) }; }
  return { ok: true, json: async () => ({}) };
};
const silenciar = fn => async (...a) => {
  const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {};
  try { return await fn(...a); } finally { console.error = e; console.warn = w; }
};
const fn = p => require('../netlify/functions/' + p);
const ORIGEN = { origin: 'https://clicklaboral.mx' };
const reiniciar = () => { estado.usuario = null; estado.limitar = new Set(); estado.errorDB = null; estado.llamadasRL = []; llamadasAnthropic = 0; };

(async () => {
  console.log('1. ia-claude');
  const ia = fn('ia-claude.js').handler;
  const pedirIA = (body, auth) => silenciar(ia)({ httpMethod: 'POST', headers: { ...ORIGEN, ...(auth ? { authorization: 'Bearer t' } : {}) }, body: JSON.stringify(body) });

  await test('sin sesión → 401 y no llama a Anthropic', async () => {
    reiniciar();
    const r = await pedirIA({ modo: 'proactivo', contexto: { empresa: 'X' } }, false);
    assert.strictEqual(r.statusCode, 401);
    assert.strictEqual(llamadasAnthropic, 0);
  });
  await test('token inválido → 401', async () => {
    reiniciar();
    const r = await pedirIA({ modo: 'proactivo', contexto: { empresa: 'X' } }, true);
    assert.strictEqual(r.statusCode, 401);
    assert.strictEqual(llamadasAnthropic, 0);
  });
  await test('con sesión → 200, límite por IP y por usuario', async () => {
    reiniciar(); estado.usuario = { id: 'u1', user_metadata: {} };
    const r = await pedirIA({ modo: 'proactivo', contexto: { empresa: 'X' } }, true);
    assert.strictEqual(r.statusCode, 200, r.body);
    assert.strictEqual(llamadasAnthropic, 1);
    assert.ok(estado.llamadasRL.some(([c, e]) => e === 'ia-claude-usuario' && c === 'u:u1'));
    assert.ok(estado.llamadasRL.some(([, e]) => e === 'ia-claude'));
  });
  await test('usuario en su límite → 429', async () => {
    reiniciar(); estado.usuario = { id: 'u1', user_metadata: {} }; estado.limitar.add('ia-claude-usuario');
    const r = await pedirIA({ modo: 'proactivo', contexto: { empresa: 'X' } }, true);
    assert.strictEqual(r.statusCode, 429);
    assert.strictEqual(llamadasAnthropic, 0);
  });
  await test('cuerpo de más de 32 KB → 413', async () => {
    reiniciar(); estado.usuario = { id: 'u1', user_metadata: {} };
    const r = await pedirIA({ modo: 'clausulas', pregunta: 'x'.repeat(40000) }, true);
    assert.strictEqual(r.statusCode, 413);
    assert.strictEqual(llamadasAnthropic, 0);
  });

  console.log('2. Errores internos');
  const { errorInterno } = fn('_security.js');
  await test('errorInterno: texto genérico con referencia, sin el mensaje interno', silenciar(async () => {
    const { mensaje, ref } = errorInterno('x', { code: '42P01', message: 'relation "public.trabajadores" does not exist' });
    assert.ok(/^[0-9a-f]{8}$/.test(ref));
    assert.ok(mensaje.includes(ref));
    assert.ok(!/relation|trabajadores|42P01/.test(mensaje));
  }));
  await test('mutar-datos-cliente: un error de la base no llega al navegador', async () => {
    reiniciar(); estado.usuario = { id: 'u1', user_metadata: { rfc: 'GNO150301AB1' } };
    estado.errorDB = { code: '42703', message: 'column trabajadores.secreto does not exist' };
    const r = await silenciar(fn('mutar-datos-cliente.js').handler)({ httpMethod: 'POST', headers: { ...ORIGEN, authorization: 'Bearer t' }, body: JSON.stringify({ tabla: 'trabajadores', accion: 'select', cliente_rfc: 'GNO150301AB1', columnas: 'id' }) });
    assert.ok(r.statusCode >= 400, 'esperaba error, llegó ' + r.statusCode);
    assert.ok(!/column|secreto|42703/.test(r.body), r.body);
  });
  await test('firmas-creditos: el error de la RPC no llega al navegador', async () => {
    reiniciar(); estado.usuario = { id: 'u1', user_metadata: { role: 'admin' } };
    estado.errorDB = { message: 'function agregar_firma_creditos(text) does not exist' };
    const r = await silenciar(fn('firmas-creditos.js').handler)({ httpMethod: 'POST', headers: { ...ORIGEN, authorization: 'Bearer t' }, body: JSON.stringify({ accion: 'ajuste_admin', cliente_rfc: 'GNO150301AB1', cantidad: 5 }) });
    assert.ok(!/agregar_firma_creditos|does not exist/.test(r.body), r.body);
  });

  console.log('3. Límite de peticiones y firma de WhatsApp');
  for (const [archivo, metodo] of [['mi-perfil', 'GET'], ['firmas-creditos', 'GET'], ['firmas-creditos-compra', 'POST'], ['allsign-download', 'GET'], ['allsign-resync', 'POST']]) {
    await test(`${archivo}: 429 al pasar el límite, antes de tocar la sesión`, async () => {
      reiniciar(); estado.limitar.add(archivo); process.env.STRIPE_SECRET_KEY = 'k';
      const r = await silenciar(fn(archivo + '.js').handler)({ httpMethod: metodo, headers: { ...ORIGEN, authorization: 'Bearer t' }, queryStringParameters: {}, body: '{}' });
      assert.strictEqual(r.statusCode, 429, r.body);
    });
  }

  const wa = fn('whatsapp-bot.js').handler;
  const cuerpo = JSON.stringify({ entry: [{ changes: [{ value: {} }] }] });
  const firmar = (s, b) => 'sha256=' + crypto.createHmac('sha256', s).update(b).digest('hex');
  await test('WhatsApp: firma válida → 200', async () => {
    process.env.WHATSAPP_APP_SECRET = 'secreto-de-prueba';
    const r = await silenciar(wa)({ httpMethod: 'POST', headers: { 'x-hub-signature-256': firmar('secreto-de-prueba', cuerpo) }, body: cuerpo });
    assert.strictEqual(r.statusCode, 200);
  });
  await test('WhatsApp: firma inválida o ausente → 401', async () => {
    process.env.WHATSAPP_APP_SECRET = 'secreto-de-prueba';
    const r1 = await silenciar(wa)({ httpMethod: 'POST', headers: { 'x-hub-signature-256': firmar('otro', cuerpo) }, body: cuerpo });
    const r2 = await silenciar(wa)({ httpMethod: 'POST', headers: {}, body: cuerpo });
    assert.strictEqual(r1.statusCode, 401);
    assert.strictEqual(r2.statusCode, 401);
  });
  await test('WhatsApp: cuerpo en base64 (Netlify) también se verifica', async () => {
    process.env.WHATSAPP_APP_SECRET = 'secreto-de-prueba';
    const r = await silenciar(wa)({ httpMethod: 'POST', isBase64Encoded: true, headers: { 'x-hub-signature-256': firmar('secreto-de-prueba', cuerpo) }, body: Buffer.from(cuerpo).toString('base64') });
    assert.strictEqual(r.statusCode, 200);
  });
  await test('WhatsApp: sin WHATSAPP_APP_SECRET sigue funcionando (con aviso en logs)', async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    const r = await silenciar(wa)({ httpMethod: 'POST', headers: {}, body: cuerpo });
    assert.strictEqual(r.statusCode, 200);
  });

  await test('CORS: ninguna función abre Access-Control-Allow-Origin a cualquier origen', async () => {
    const fs = require('fs'), path = require('path');
    const dir = path.join(__dirname, '..', 'netlify', 'functions');
    const abiertas = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))
      .filter((f) => /['"]Access-Control-Allow-Origin['"]\s*:\s*['"]\*['"]/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    assert.deepStrictEqual(abiertas, [], 'usa corsHeaders/handleCors de _security.js');
  });
  await test('CORS: mi-perfil responde solo a clicklaboral.mx', async () => {
    const mp = fn('mi-perfil').handler;
    const r = await mp({ httpMethod: 'OPTIONS', headers: { origin: 'https://sitio-ajeno.example' } });
    assert.strictEqual(r.headers['Access-Control-Allow-Origin'], 'https://clicklaboral.mx');
    const r2 = await mp({ httpMethod: 'OPTIONS', headers: { origin: 'https://www.clicklaboral.mx' } });
    assert.strictEqual(r2.headers['Access-Control-Allow-Origin'], 'https://www.clicklaboral.mx');
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
