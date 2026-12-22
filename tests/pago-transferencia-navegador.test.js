// tests/pago-transferencia-navegador.test.js
//
// Pago por transferencia de punta a punta en el navegador, con la CSP real de
// netlify.toml y la función real (netlify/functions/pago-transferencia.js) con
// Supabase simulado:
//   1. checkout.html: elegir «Transferencia», ver la CLABE, obtener la
//      referencia, subir el comprobante (escritorio y celular).
//   2. Portal → Mi suscripción: registrar la mensualidad y ver la lista.
//   3. Dashboard → 🏦 Transferencias: ver el comprobante, confirmar el alta
//      (se crea la cuenta) y rechazar con motivo.
//   node tests/pago-transferencia-navegador.test.js
// Con PT_CAPTURAS=<carpeta> guarda capturas.

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('  - Playwright no está instalado: se omite la prueba de navegador.');
  process.exit(0);
}

process.env.PT_STORAGE_ORIGEN = 'https://prueba.supabase.co';
const B = require('./_pagos-transferencia-backend');
const PT = require('../assets/js/pago-transferencia');

const RAIZ = path.join(__dirname, '..');
const CAPTURAS = process.env.PT_CAPTURAS;
const ADMIN = { id: 'aaaaaaaa-0000-4000-8000-00000000000a', email: 'admin@x.mx', user_metadata: { role: 'admin' }, app_metadata: { role: 'admin' } };
const CLIENTE = { id: 'cccccccc-0000-4000-8000-000000000001', email: 'aev210902887@clicklaboral.mx',
  user_metadata: { rfc: 'AEV210902887', plan: 'plan pyme', empresa: 'AUTO EXPRESS', email_contacto: 'pagos@ae.mx' },
  app_metadata: { rfc: 'AEV210902887', plan: 'plan pyme' } };

const STRIPE_FALSO = `window.Stripe = function(){ return {
  elements: () => ({ create: () => ({ mount(){}, on(){} }) }),
  createPaymentMethod: async () => ({ error: { message: 'no se usa en esta prueba' } }),
  confirmCardPayment: async () => ({}) }; };`;
const SUPABASE_FALSO = `
window.supabase = { createClient: () => {
  const q = { select(){return q}, eq(){return q}, neq(){return q}, order(){return q}, limit(){return q}, gte(){return q},
    in(){return q}, range(){return q}, maybeSingle(){return q}, single(){return q},
    then(res){ return Promise.resolve({ data: [], error: null }).then(res); } };
  const user = { email: 'admin@x.mx', user_metadata: { role: 'admin' } };
  return { from: () => q, rpc: async () => ({ data: null, error: null }),
    auth: { getSession: async () => ({ data: { session: { access_token: 'tk-admin', user } } }),
            getUser: async () => ({ data: { user } }),
            onAuthStateChange(){ return { data: { subscription: { unsubscribe(){} } } }; },
            signOut: async () => ({}) } };
} };`;

let fallos = 0, total = 0;
function ok(cond, msg) { total++; if (cond) console.log('  ✓ ' + msg); else { fallos++; console.log('  ✗ ' + msg); } }
const texto = (page, sel) => page.$eval(sel, (e) => e.innerText).catch(() => '');

(async () => {
  const CSP = fs.readFileSync(path.join(RAIZ, 'netlify.toml'), 'utf8').match(/Content-Security-Policy = "([^"]+)"/)[1];
  const servidor = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = path.join(RAIZ, u);
    if (!f.startsWith(RAIZ) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    const html = f.endsWith('.html');
    const h = { 'Content-Type': (html ? 'text/html' : f.endsWith('.js') ? 'application/javascript' : 'application/octet-stream') + '; charset=utf-8' };
    if (html) h['Content-Security-Policy'] = CSP;
    res.writeHead(200, h);
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const ORIGEN = 'http://127.0.0.1:' + servidor.address().port;
  const navegador = await chromium.launch().catch(() =>
    chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless', '--no-sandbox'] }));

  async function contexto(opts = {}) {
    const ctx = await navegador.newContext(opts.movil
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: CAPTURAS ? 2 : 1, isMobile: true, hasTouch: true }
      : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: CAPTURAS ? 2 : 1 });
    ctx.errores = [];
    await ctx.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.hostname === 'js.stripe.com') return route.fulfill({ status: 200, contentType: 'application/javascript', body: STRIPE_FALSO });
      if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO });
      if (url.hostname === 'prueba.supabase.co') {
        const p = url.pathname.replace(/^\/comprobante\//, '');
        const o = B.STORAGE.get(decodeURIComponent(p));
        return route.fulfill(o ? { status: 200, contentType: o.tipo, body: o.buf } : { status: 404, body: 'no' });
      }
      if (url.origin === ORIGEN && (url.pathname === '/api/pago-transferencia' || url.pathname === '/.netlify/functions/pago-transferencia')) {
        const auth = req.headers().authorization || '';
        const usuario = /tk-admin/.test(auth) ? ADMIN : /tk-cliente/.test(auth) ? CLIENTE : null;
        B.estado.usuario = usuario;
        const r = await B.silencio(() => B.handler({ httpMethod: req.method(), headers: { origin: ORIGEN, authorization: usuario ? 'Bearer x' : '', 'x-forwarded-for': '189.1.2.3' }, queryStringParameters: {}, body: req.postData() }));
        return route.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
      }
      if (url.origin === ORIGEN && url.pathname === '/.netlify/functions/buscar-cliente-admin') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ users: [] }) });
      }
      if (url.origin === ORIGEN) return route.continue();
      return route.abort();
    });
    return ctx;
  }
  async function pagina(ctx) {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => ctx.errores.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused/.test(m.text())) ctx.errores.push(m.text()); });
    page.on('dialog', (d) => { ctx.ultimoDialogo = d.message(); d.dismiss().catch(() => {}); });
    return page;
  }
  async function llenarCheckout(page, datos) {
    await page.fill('#f-empresa', datos.empresa);
    await page.fill('#f-rfc', datos.rfc);
    await page.fill('#f-email', datos.email);
    await page.fill('#f-contacto', datos.contacto);
  }

  // ── 1. Checkout ──
  console.log('\ncheckout.html → Transferencia');
  B.reiniciar();
  for (const movil of [false, true]) {
    const ctx = await contexto({ movil });
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/checkout.html?plan=mediana');
    await page.click('#btn-metodo-spei');
    const aviso = await texto(page, '#pago-spei-aviso');
    const etiqueta = movil ? ' (celular)' : '';
    ok(aviso.includes(PT.formatoClabe(PT.CUENTA.clabe)) && aviso.includes('Santander') && aviso.includes(PT.CUENTA.beneficiario), 'muestra CLABE, banco y beneficiario' + etiqueta);
    ok(aviso.includes('$4,499.00 MXN'), 'muestra el monto del plan elegido' + etiqueta);
    ok(!(await page.isVisible('#card-element')), 'oculta los campos de tarjeta' + etiqueta);
    const rfc = movil ? 'MOV010101AB1' : 'SCM160921P7A';
    await llenarCheckout(page, { empresa: 'SALUD Y CUIDADOS', rfc, email: 'rh@salud.mx', contacto: 'Laura' });
    await page.click('#pay-btn');
    await page.waitForSelector('#transfer-screen', { state: 'visible', timeout: 8000 }).catch(() => {});
    const fila = B.DB.pagos_transferencia.find((p) => p.cliente_rfc === rfc);
    ok(!!fila && fila.tipo === 'alta' && fila.plan === 'mediana' && Number(fila.monto) === 4499, 'registra el alta en la base' + etiqueta);
    ok(fila && (await texto(page, '#tr-ref')) === fila.referencia && (await texto(page, '#tr-concepto')) === 'CLICKLABORAL ' + fila.referencia, 'muestra la referencia y el concepto' + etiqueta);
    const pantalla = await texto(page, '#transfer-screen');
    ok(pantalla.includes(PT.formatoClabe(PT.CUENTA.clabe)) && pantalla.includes('$4,499.00 MXN') && pantalla.includes('rh@salud.mx'), 'pantalla con datos para transferir' + etiqueta);
    if (movil) {
      const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
      ok(ancho <= 392, 'en celular no se sale de la pantalla (ancho ' + ancho + ')');
    }
    await page.click('#tr-btn-comprobante');
    ok(/Elija el archivo/.test(await texto(page, '#tr-msg-comprobante')), 'pide el archivo antes de subir' + etiqueta);
    await page.setInputFiles('#tr-archivo', { name: 'comprobante.pdf', mimeType: 'application/pdf', buffer: B.pdfFalso() });
    await page.click('#tr-btn-comprobante');
    await page.waitForFunction(() => /Recibimos su comprobante/.test(document.getElementById('tr-msg-comprobante').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(/Recibimos su comprobante/.test(await texto(page, '#tr-msg-comprobante')) && !!B.DB.pagos_transferencia.find((p) => p.cliente_rfc === rfc).comprobante_path, 'sube el comprobante' + etiqueta);
    if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'checkout-transferencia' + (movil ? '-celular' : '') + '.png'), fullPage: true });
    ok(ctx.errores.length === 0, 'sin errores ni bloqueos de CSP' + etiqueta + (ctx.errores.length ? ': ' + ctx.errores.join(' | ') : ''));
    await ctx.close();
  }
  {
    // Empresa que ya tiene cuenta: avisa y no muestra la pantalla
    B.DB.clientes_billing.push({ rfc: 'YAA010101AB1', auth_user_id: 'u-ya' });
    const ctx = await contexto();
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/checkout.html');
    await page.click('#btn-metodo-spei');
    await llenarCheckout(page, { empresa: 'YA CLIENTE', rfc: 'YAA010101AB1', email: 'a@b.mx', contacto: 'X' });
    await page.click('#pay-btn');
    await page.waitForTimeout(500);
    ok(/ya tiene cuenta/.test(ctx.ultimoDialogo || '') && !(await page.isVisible('#transfer-screen')), 'empresa con cuenta: lo manda a pagar desde su portal');
    await ctx.close();
  }

  // ── 2. Portal → Mi suscripción ──
  console.log('\nPortal → Mi suscripción → Pagar por transferencia');
  {
    const ctx = await contexto();
    const page = await pagina(ctx);
    const html = fs.readFileSync(path.join(RAIZ, 'portal-cliente.html'), 'utf8');
    const ini = html.indexOf('<div class="panel" id="panel-suscripcion">');
    const fin = html.indexOf('<!-- ── CONFIGURACIÓN ── -->');
    const estilos = html.slice(html.indexOf('<style>'), html.indexOf('</style>') + 8);
    await page.route(ORIGEN + '/prueba-portal.html', (r) => r.fulfill({ status: 200, contentType: 'text/html', headers: { 'Content-Security-Policy': CSP }, body: `<!doctype html><meta charset="utf-8">${estilos}
      <div class="content">${html.slice(ini, fin)}</div>
      <script src="/assets/js/pago-transferencia.js"></script>
      <script src="/tests/_portal-transferencia-stub.js"></script>
      <script src="/assets/js/portal/transferencia-panel.js"></script>` }));
    fs.writeFileSync(path.join(RAIZ, 'tests/_portal-transferencia-stub.js'), `
      function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
      let clienteActual = { rfc: 'AEV210902887', empresa: 'AUTO EXPRESS', cuota: 1999 };
      const sbAuth = { auth: { getSession: async () => ({ data: { session: { access_token: 'tk-cliente' } } }) } };`);
    try {
      await page.goto(ORIGEN + '/prueba-portal.html');
      await page.evaluate(() => { document.getElementById('panel-suscripcion').style.display = 'block'; return trCargar(); });
      ok((await texto(page, '#tr-clabe')) === PT.formatoClabe(PT.CUENTA.clabe) && (await texto(page, '#tr-monto')) === '$1,999.00 MXN', 'muestra la cuenta y el monto mensual');
      ok(/Aún no hay pagos/.test(await texto(page, '#tr-lista')), 'lista vacía');
      await page.setInputFiles('#tr-archivo', { name: 'pago.pdf', mimeType: 'application/pdf', buffer: B.pdfFalso() });
      await page.click('#tr-btn-registrar');
      await page.waitForFunction(() => document.getElementById('tr-referencia').style.display === 'block', null, { timeout: 5000 }).catch(() => {});
      const m1 = B.DB.pagos_transferencia.find((p) => p.cliente_rfc === 'AEV210902887');
      ok(!!m1 && m1.tipo === 'mensualidad' && Number(m1.monto) === 1999 && !!m1.comprobante_path, 'registra la mensualidad con su comprobante');
      ok(m1 && (await texto(page, '#tr-ref')) === m1.referencia, 'muestra la referencia');
      await page.waitForFunction(() => /Por confirmar/.test(document.getElementById('tr-lista').textContent), null, { timeout: 5000 }).catch(() => {});
      ok(/Por confirmar/.test(await texto(page, '#tr-lista')) && /📎 comprobante/.test(await texto(page, '#tr-lista')), 'aparece en «Mis pagos» por confirmar');
      // Otra sin comprobante y se sube después
      await page.click('#tr-btn-registrar');
      await page.waitForFunction(() => document.querySelectorAll('#tr-lista .tr-pago').length === 2, null, { timeout: 5000 }).catch(() => {});
      const [eleccion] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null), page.click('#tr-lista >> text=📎 Subir comprobante')]);
      if (eleccion) await eleccion.setFiles({ name: 'pago2.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 1)]) });
      await page.waitForFunction(() => /Recibimos su comprobante/.test(document.getElementById('tr-msg').textContent), null, { timeout: 5000 }).catch(() => {});
      ok(B.DB.pagos_transferencia.filter((p) => p.cliente_rfc === 'AEV210902887' && p.comprobante_path).length === 2, 'sube el comprobante después, desde la lista');
      if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'portal-transferencia.png'), fullPage: true });
      ok(ctx.errores.length === 0, 'sin errores' + (ctx.errores.length ? ': ' + ctx.errores.join(' | ') : ''));
    } finally {
      fs.unlinkSync(path.join(RAIZ, 'tests/_portal-transferencia-stub.js'));
    }
    await ctx.close();
  }

  // ── 3. Dashboard del admin ──
  console.log('\nDashboard → 🏦 Transferencias');
  {
    const ctx = await contexto();
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/dashboard-compliance.html');
    await page.waitForFunction(() => document.getElementById('trad-badge') && document.getElementById('trad-badge').style.display !== 'none', null, { timeout: 8000 }).catch(() => {});
    const pendientes = B.DB.pagos_transferencia.filter((p) => p.estado === 'pendiente').length;
    ok((await texto(page, '#trad-badge')) === String(pendientes), 'el menú muestra cuántas hay por confirmar (' + pendientes + ')');
    await page.evaluate(() => goPanel('transferencias'));
    await page.waitForFunction(() => document.querySelectorAll('#trad-tabla tbody tr').length > 0, null, { timeout: 5000 }).catch(() => {});
    ok((await page.$$('#trad-tabla tbody tr')).length === pendientes, 'lista las pendientes');
    ok((await texto(page, '#panel-transferencias')).includes(PT.formatoClabe(PT.CUENTA.clabe)), 'recuerda la cuenta donde debe buscar el depósito');

    const alta = B.DB.pagos_transferencia.find((p) => p.cliente_rfc === 'SCM160921P7A');
    const fila = page.locator('#trad-tabla tbody tr', { hasText: alta.referencia });
    const [ventana] = await Promise.all([ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null), fila.locator('text=📎 Comprobante').click()]);
    if (ventana) await ventana.waitForURL(/prueba\.supabase\.co/, { timeout: 5000 }).catch(() => {});
    ok(!!ventana && /prueba\.supabase\.co\/comprobante\/.+\.pdf\?exp=300/.test(ventana.url()), 'abre el comprobante con liga de 5 minutos');
    if (ventana) await ventana.close();

    await fila.locator('text=✅ Confirmar').click();
    ok(await page.isVisible('#modal-transferencia') && (await page.inputValue('#trad-m-monto')) === '4499.00', 'el formulario propone el monto esperado');
    await page.fill('#trad-m-rastreo', 'MBAN01002612220001');
    await page.click('#trad-m-guardar');
    await page.waitForFunction(() => /Pago confirmado/.test(document.getElementById('trad-m-msg').textContent), null, { timeout: 8000 }).catch(() => {});
    const msg = await texto(page, '#trad-m-msg');
    ok(/Se creó el acceso al portal/.test(msg) && /Usuario: scm160921p7a@clicklaboral\.mx/.test(msg), 'confirma, crea la cuenta y (sin correo configurado) muestra los datos de acceso');
    const u = [...B.USUARIOS.values()].find((x) => x.email === 'scm160921p7a@clicklaboral.mx');
    ok(!!u && u.app_metadata.suscripcion_activa === true && B.DB.pagos_transferencia.find((p) => p.id === alta.id).estado === 'confirmado', 'la cuenta queda activa y el pago confirmado');
    await page.click('#modal-transferencia >> text=Cerrar');

    await page.waitForFunction((n) => document.querySelectorAll('#trad-tabla tbody tr').length === n, pendientes - 1, { timeout: 5000 }).catch(() => {});
    const otra = B.DB.pagos_transferencia.find((p) => p.estado === 'pendiente' && p.tipo === 'mensualidad');
    await page.locator('#trad-tabla tbody tr', { hasText: otra.referencia }).locator('text=❌ Rechazar').click();
    await page.fill('#trad-m-motivo', 'no');
    await page.click('#trad-m-guardar');
    await page.waitForFunction(() => /motivo/.test(document.getElementById('trad-m-msg').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(/motivo/.test(await texto(page, '#trad-m-msg')), 'rechazar pide un motivo');
    await page.fill('#trad-m-motivo', 'No aparece en el estado de cuenta');
    await page.click('#trad-m-guardar');
    await page.waitForFunction(() => /rechazado/.test(document.getElementById('trad-m-msg').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(B.DB.pagos_transferencia.find((p) => p.id === otra.id).estado === 'rechazado', 'rechaza con motivo');
    await page.click('#modal-transferencia >> text=Cerrar');
    await page.selectOption('#trad-filtro', 'todos');
    await page.waitForFunction((n) => document.querySelectorAll('#trad-tabla tbody tr').length === n, B.DB.pagos_transferencia.length, { timeout: 5000 }).catch(() => {});
    const todos = await texto(page, '#trad-tabla');
    ok(/Confirmado/.test(todos) && /Rechazado/.test(todos) && /No aparece en el estado de cuenta/.test(todos) && /Rastreo MBAN01002612220001/.test(todos), '«Todos» muestra estados, motivo y clave de rastreo');
    if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'dashboard-transferencias.png'), fullPage: true });
    ok(ctx.errores.length === 0, 'sin errores' + (ctx.errores.length ? ': ' + ctx.errores.join(' | ') : ''));
    await ctx.close();
  }

  await navegador.close();
  servidor.close();
  console.log(`\n${total - fallos} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
