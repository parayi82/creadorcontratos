// tests/dashboard-plan-navegador.test.js
//
// Cambiar el plan de un cliente desde dashboard-compliance.html, en el
// navegador y con el backend simulado. La primera versión (PR #133) vaciaba la
// lista de clientes en memoria al guardar: la pestaña «Lista» decía «Sin
// clientes registrados todavía», como si se hubieran borrado los demás.
//   node tests/dashboard-plan-navegador.test.js
// Con DASH_PATH=<archivo.html> corre contra otra versión de la página.

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('  - Playwright no está instalado: se omite la prueba de navegador.');
  process.exit(0);
}

const RAIZ = path.join(__dirname, '..');
const PAGINA = process.env.DASH_PATH ? path.resolve(process.env.DASH_PATH) : path.join(RAIZ, 'dashboard-compliance.html');
const ORIGEN = 'https://admin.test';

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n').slice(0, 6).join('\n      ')); }
}

const SUPABASE_FALSO = `
window.supabase = { createClient: () => {
  const q = { select(){return q}, eq(){return q}, neq(){return q}, order(){return q}, limit(){return q}, gte(){return q},
    in(){return q}, range(){return q}, maybeSingle(){return q}, single(){return q},
    then(res){ return Promise.resolve({ data: [], error: null }).then(res); } };
  const user = { email: 'admin@x.mx', user_metadata: { role: 'admin' } };
  return { from: () => q, rpc: async () => ({ data: null, error: null }),
    auth: { getSession: async () => ({ data: { session: { access_token: 't', user } } }),
            getUser: async () => ({ data: { user } }),
            onAuthStateChange(){ return { data: { subscription: { unsubscribe(){} } } }; },
            signOut: async () => ({}) } };
} };`;

async function abrir(browser, opciones = {}) {
  const usuarios = {
    'aaaaaaaa-0000-4000-8000-000000000001': { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'a@clicklaboral.mx',
      user_metadata: { rfc: opciones.rfcU1 || 'AEV210902887', empresa: 'AUTO EXPRESS VENCEDORES', plan: 'estándar mensual' } },
    'aaaaaaaa-0000-4000-8000-000000000002': { id: 'aaaaaaaa-0000-4000-8000-000000000002', email: 'b@clicklaboral.mx',
      user_metadata: { rfc: 'BBB010101AB1', empresa: 'SEGUNDO CLIENTE', plan: 'pyme' } },
    'aaaaaaaa-0000-4000-8000-000000000003': { id: 'aaaaaaaa-0000-4000-8000-000000000003', email: 'c@clicklaboral.mx',
      user_metadata: { rfc: 'CCC010101AB1', empresa: 'TERCER CLIENTE', plan: 'micro' } },
  };
  const posts = [];
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO });
    if (url.origin !== ORIGEN) return route.abort();
    if (url.pathname === '/.netlify/functions/buscar-cliente-admin') {
      if (req.method() === 'GET') {
        const rfc = url.searchParams.get('rfc');
        const id = url.searchParams.get('id');
        if (rfc === 'TODOS') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ users: Object.values(usuarios) }) });
        if (opciones.limitado) return route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'Too many requests' }) });
        // Igual que el servidor publicado: el RFC se compara exacto (con espacios).
        const user = id ? usuarios[id] : Object.values(usuarios).find(u => u.user_metadata.rfc === rfc);
        return route.fulfill({ status: user ? 200 : 404, contentType: 'application/json', body: JSON.stringify({ user: user || null }) });
      }
      const b = JSON.parse(req.postData());
      posts.push(b);
      const u = usuarios[b.userId];
      u.user_metadata = { ...u.user_metadata, plan: b.plan.toLowerCase(), cuota: b.cuota, trabajadores_contratados: b.trabajadores_contratados };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, user: u }) });
    }
    if (url.pathname === '/dashboard-compliance.html') return route.fulfill({ status: 200, contentType: 'text/html', body: fs.readFileSync(PAGINA) });
    const archivo = path.join(RAIZ, decodeURIComponent(url.pathname));
    if (archivo.startsWith(RAIZ) && fs.existsSync(archivo) && fs.statSync(archivo).isFile()) return route.fulfill({ status: 200, body: fs.readFileSync(archivo) });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(ORIGEN + '/dashboard-compliance.html');
  await page.waitForFunction(() => typeof CLIENTES !== 'undefined' && CLIENTES.length === 3, null, { timeout: 5000 });
  return { page, posts, errores };
}

const filasLista = page => page.locator('#tabla-clientes .client-name').allTextContents();

(async () => {
  console.log('\ndashboard: cambiar plan de un cliente (navegador)');
  const sistema = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
  const browser = await chromium.launch().catch((e) => {
    if (fs.existsSync(sistema)) return chromium.launch({ executablePath: sistema, args: ['--headless', '--no-sandbox'] });
    throw e;
  });

  await test('guardar el plan conserva a todos los clientes en la lista', async () => {
    const { page, posts, errores } = await abrir(browser);
    await page.evaluate(() => goPanel('clientes'));
    await page.locator('#tabla-clientes button', { hasText: '✏️ Plan' }).first().click();
    await page.locator('#gp-plan').waitFor({ state: 'visible' });
    await page.selectOption('#gp-plan', 'pyme');
    await page.fill('#gp-trab', '30');
    await page.click('#btn-gp-plan');
    await page.locator('#gp-plan-msg', { hasText: 'Plan actualizado' }).waitFor();
    assert.deepStrictEqual(posts.map(p => [p.accion, p.userId, p.plan, p.trabajadores_contratados]), [['actualizar-plan', 'aaaaaaaa-0000-4000-8000-000000000001', 'pyme', 30]]);
    assert.strictEqual(await page.evaluate(() => CLIENTES.length), 3);
    await page.click('#ctab-lista');
    assert.deepStrictEqual((await filasLista(page)).sort(), ['AUTO EXPRESS VENCEDORES', 'SEGUNDO CLIENTE', 'TERCER CLIENTE']);
    const fila = await page.locator('#tabla-clientes tr', { hasText: 'AUTO EXPRESS' }).innerText();
    assert.ok(/pyme/i.test(fila) && fila.includes('/ 30'), fila);
    assert.deepStrictEqual(errores, []);
    await page.close();
  });

  await test('«Cambiar plan» desde la ficha deja visible el formulario aunque la lista esté cargando', async () => {
    const { page } = await abrir(browser);
    await page.evaluate(() => { CLIENTES = []; });   // fuerza la carga dentro de goPanel
    await page.evaluate(() => irAEditarPlan('BBB010101AB1'));
    await page.waitForTimeout(300);
    assert.ok(await page.locator('#gp-plan').isVisible(), 'el formulario quedó oculto por la pestaña Lista');
    assert.strictEqual(await page.inputValue('#gp-plan'), 'pyme');
    await page.close();
  });

  await test('abre el formulario aunque el RFC de la cuenta tenga un espacio de más', async () => {
    const { page, posts } = await abrir(browser, { rfcU1: 'AEV210902887 ' });
    await page.evaluate(() => goPanel('clientes'));
    await page.locator('#tabla-clientes tr', { hasText: 'AUTO EXPRESS' }).locator('button', { hasText: '✏️ Plan' }).click();
    await page.locator('#gp-plan').waitFor({ state: 'visible', timeout: 3000 });
    assert.strictEqual(await page.inputValue('#gp-plan'), 'Estándar Mensual');
    await page.selectOption('#gp-plan', 'mediana');
    await page.click('#btn-gp-plan');
    await page.locator('#gp-plan-msg', { hasText: 'Plan actualizado' }).waitFor();
    assert.strictEqual(posts.length, 1);
    await page.close();
  });

  await test('un error del servidor no se muestra como «no se encontró»', async () => {
    const { page } = await abrir(browser, { limitado: true });
    await page.evaluate(() => irAAcceso('AEV210902887'));
    const txt = await page.locator('#gp-resultado').innerText();
    assert.ok(/Demasiadas consultas/.test(txt) && !/No se encontró/.test(txt), txt);
    await page.close();
  });

  await browser.close();
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
