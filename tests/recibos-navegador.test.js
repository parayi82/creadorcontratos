// tests/recibos-navegador.test.js
//
// recibos-pagos.html con Supabase simulado y /api/datos-patron atendido por la
// función real (tests/_datos-patron-backend.js):
//   - los datos del patrón guardados llenan razón social, RFC, registro
//     patronal, domicilio, teléfono y correo, y salen impresos;
//   - aviso de lo que falta cuando no hay datos guardados;
//   - en aguinaldo, PTU y vacaciones aparece el selector de trabajador y al
//     elegirlo se llenan puesto, NSS, CURP, ingreso y salario, con los días
//     proporcionales (Art. 87) y sin pisar lo que se escribió a mano;
//   - la nómina se carga con los trabajadores activos;
//   - un despacho dentro de la empresa pide los datos de esa empresa;
//   - texto con HTML se imprime escapado;
//   - el panel «Datos del patrón» de Configuración del portal guarda.
//   node tests/recibos-navegador.test.js
// Con RECIBOS_PATH=<archivo> corre contra otra versión de la página.

'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('Playwright no está disponible: se omite la prueba.');
  process.exit(0);
}

const RAIZ = path.join(__dirname, '..');
const B = require('./_datos-patron-backend');
const PAGINA = process.env.RECIBOS_PATH ? path.resolve(process.env.RECIBOS_PATH) : path.join(RAIZ, 'recibos-pagos.html');

const RFC = 'SCM160921P7A';
const USUARIOS = {
  tcli: { id: 'c1', email: 'scm@clicklaboral.mx', user_metadata: { rfc: RFC, empresa: 'Cuenta SCM', tel: '3311112222' }, app_metadata: { rfc: RFC } },
  tdesp: { id: 'd1', user_metadata: { tipo: 'despacho' }, app_metadata: { tipo: 'despacho' } },
};
const ROSTER = [
  { id: 't1', nombre: 'Ana López', puesto: 'Contadora', nss: '12345678901', curp: 'LOPA900101MJCPNN01', salario_diario: 600, fecha_ingreso: '2026-05-02', fecha_baja: null, cliente_rfc: RFC, activo: true },
  { id: 't2', nombre: 'Bruno <b>Díaz</b>', puesto: 'Almacén', nss: '98765432109', curp: null, salario_diario: 350, fecha_ingreso: '2019-03-01', fecha_baja: null, cliente_rfc: RFC, activo: true },
];

function supabaseFalso(token) {
  const u = USUARIOS[token];
  return `
(function(){
  const sesion = { access_token: ${JSON.stringify(token)}, user: ${JSON.stringify(u)} };
  const ROSTER = ${JSON.stringify(ROSTER)};
  function consulta(tabla){
    const f = [];
    const q = new Proxy({}, { get(_, k){
      if (k === 'eq') return (c, v) => { f.push(r => r[c] === v); return q; };
      if (k === 'then') return (ok) => Promise.resolve({ data: tabla === 'trabajadores' ? ROSTER.filter(r => f.every(fn => fn(r))) : [], error: null }).then(ok);
      return () => q;
    } });
    return q;
  }
  window.supabase = { createClient(){ return {
    auth: { getSession: async () => ({ data:{ session: sesion } }), getUser: async () => ({ data:{ user: sesion.user } }),
            onAuthStateChange(){ return { data:{ subscription:{ unsubscribe(){} } } }; } },
    from: consulta, rpc: async () => ({ data: null, error: null }),
  }; } };
})();`;
}

let fallos = 0, total = 0;
function ok(cond, msg) { total++; if (cond) console.log('  ✓ ' + msg); else { fallos++; console.log('  ✗ ' + msg); } }

(async () => {
  const servidor = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = u === '/recibos-pagos.html' ? PAGINA : path.join(RAIZ, u);
    if (!f.startsWith(RAIZ) && f !== PAGINA) { res.writeHead(404); return res.end(); }
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    const tipo = f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'application/javascript' : f.endsWith('.css') ? 'text/css' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': tipo + '; charset=utf-8' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => servidor.listen(0, r));
  const ORIGEN = 'http://127.0.0.1:' + servidor.address().port;
  const navegador = await chromium.launch().catch(() =>
    chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless', '--no-sandbox'] }));

  async function abrir(token, gestion, pagina = 'recibos-pagos.html', ancho = 1300) {
    const ctx = await navegador.newContext({ viewport: { width: ancho, height: 900 } });
    const page = await ctx.newPage();
    const errores = [];
    page.on('pageerror', e => errores.push(String(e.message || e)));
    page.on('dialog', d => d.accept());
    const pedidos = [];
    if (gestion) await page.addInitScript(g => sessionStorage.setItem('cl_gestion', JSON.stringify(g)), gestion);
    await page.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: supabaseFalso(token) });
      if (url.origin === ORIGEN && url.pathname === '/api/datos-patron') {
        const tk = String(req.headers().authorization || '').replace('Bearer ', '');
        pedidos.push({ metodo: req.method(), url: url.search, auth: tk, body: req.postData() });
        B.estado.usuario = USUARIOS[tk] || null;
        const l = console.log, e = console.error; console.log = console.error = () => {};
        let r;
        try {
          r = await B.handler({ httpMethod: req.method(), headers: { origin: 'https://clicklaboral.mx', authorization: req.headers().authorization },
            queryStringParameters: Object.fromEntries(url.searchParams), body: req.postData() });
        } finally { console.log = l; console.error = e; }
        return route.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
      }
      if (url.origin === ORIGEN && url.pathname.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      if (url.origin === ORIGEN) return route.continue();
      if (/cdnjs|jsdelivr|unpkg/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
      return route.abort();
    });
    await page.goto(ORIGEN + '/' + pagina);
    return { page, errores, pedidos, ctx };
  }
  const val = (page, id) => page.$eval('#' + id, e => e.value).catch(() => null);
  const vista = page => page.$eval('#doc-preview', e => e.textContent.replace(/\s+/g, ' '));

  // ── 1. Sin datos guardados: respaldo y aviso ──
  console.log('\nSin datos del patrón guardados');
  B.reiniciar();
  B.DB.checador_config.push({ cliente_rfc: RFC, razon_social: 'SOL Y MAR STPS', registro_patronal: 'Y5412345101' });
  {
    const { page, errores, pedidos, ctx } = await abrir('tcli');
    await page.waitForFunction(() => document.getElementById('dp-aviso').style.display === 'block', null, { timeout: 5000 }).catch(() => {});
    ok(pedidos.length >= 1 && pedidos[0].url === '?rfc=' + RFC && pedidos[0].auth === 'tcli', 'pide /api/datos-patron con la clave del cliente y el token');
    ok(await val(page, 'f-imss') === 'Y5412345101', 'registro patronal tomado del registro STPS');
    ok(await val(page, 'f-empresa') === 'SOL Y MAR STPS' && await val(page, 'f-rfc') === RFC, 'razón social y RFC');
    ok(await val(page, 'mem-tel') === '3311112222', 'teléfono de la cuenta');
    const aviso = await page.$eval('#dp-aviso', e => e.textContent);
    ok(/Faltan datos del patrón: .*Calle/.test(aviso) && /Configuración/.test(aviso), 'avisa qué falta y dónde capturarlo');
    ok(errores.length === 0, 'sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
    await ctx.close();
  }

  // ── 2. Con datos guardados y aguinaldo ──
  console.log('\nDatos guardados y recibo de aguinaldo');
  B.reiniciar();
  B.DB.cliente_datos_patron.push({ cliente_rfc: RFC, version: 3, actualizado_en: '2026-12-18T10:00:00Z', datos: {
    razon_social: 'SOL Y MAR SA DE CV', rfc: RFC, registro_patronal: 'Y5412345101', calle: 'Av. Juárez', num_ext: '100',
    colonia: 'Centro', cp: '44100', municipio: 'Guadalajara', estado: 'Jalisco', telefono: '33 3333 3333', email: 'rh@solymar.mx',
    representante_legal: 'María Pérez' } });
  {
    const { page, errores, ctx } = await abrir('tcli');
    await page.waitForFunction(() => window._datosPatron, null, { timeout: 5000 }).catch(() => {});
    ok(await val(page, 'f-domicilio') === 'Av. Juárez 100, Col. Centro, C.P. 44100, Guadalajara, Jalisco', 'domicilio fiscal armado');
    ok(await page.$eval('#dp-aviso', e => e.style.display) === 'none', 'sin aviso cuando está completo');
    let v = await vista(page);
    ok(v.includes('Registro patronal IMSS: Y5412345101'), 'la lista de nómina imprime el registro patronal');

    ok(await page.$('#expediente-select-trabajador') === null, 'en nómina no hay selector (no hay campo de nombre)');
    await page.click('#tab-aguinaldo');
    await page.waitForSelector('#expediente-select-trabajador', { timeout: 5000 }).catch(() => {});
    ok(!!await page.$('#expediente-select-trabajador'), 'aguinaldo: aparece el selector de trabajador');
    ok(await val(page, 'wk-periodo') === String(new Date().getFullYear()) && await val(page, 'wk-dias-anual') === '15', 'año actual y 15 días por omisión');
    await page.selectOption('#expediente-select-trabajador', 't1');
    ok(await val(page, 'wk-nombre') === 'Ana López' && await val(page, 'wk-puesto') === 'Contadora', 'nombre y puesto');
    ok(await val(page, 'wk-nss') === '12345678901' && await val(page, 'wk-curp') === 'LOPA900101MJCPNN01', 'NSS y CURP');
    ok(await val(page, 'wk-salario') === '600' && await val(page, 'wk-ingreso') === '2026-05-02', 'salario diario e ingreso');
    // En 2026: del 2 de mayo al 31 de diciembre = 244 días → 15 × 244 / 365 = 10.03
    await page.fill('#wk-periodo', '2026'); await page.dispatchEvent('#wk-periodo', 'input');
    ok(await val(page, 'wk-dias') === '10.03', 'días de aguinaldo proporcionales (10.03)');
    ok(/15 × 244 ÷ 365/.test(await page.$eval('#wk-calc-hint', e => e.textContent)), 'explica el cálculo');
    v = await vista(page);
    ok(v.includes('Y5412345101') && v.includes(RFC) && v.includes('LOPA900101MJCPNN01'), 'el recibo imprime registro patronal, RFC del patrón y CURP');
    ok(v.includes('6,018.00'), 'monto = 600 × 10.03 = $6,018.00');
    ok(v.includes('María Pérez'), 'firma del representante legal');
    // Días escritos a mano no se recalculan
    await page.fill('#wk-dias', '15');
    await page.fill('#wk-dias-anual', '20'); await page.dispatchEvent('#wk-dias-anual', 'input');
    ok(await val(page, 'wk-dias') === '15', 'no pisa los días escritos a mano');
    // Al elegir otro trabajador se recalcula y el nombre con HTML sale escapado
    await page.selectOption('#expediente-select-trabajador', 't2');
    ok(await val(page, 'wk-dias') === '20' && await val(page, 'wk-curp') === '', 'otro trabajador: recalcula (año completo, 20 días) y limpia la CURP');
    ok(await page.$('#doc-preview b') === null && (await vista(page)).includes('Bruno <b>Díaz</b>'), 'el nombre con HTML se imprime como texto');

    // Vacaciones: antigüedad desde 2019-03-01
    await page.click('#tab-vacaciones');
    await page.waitForSelector('#expediente-select-trabajador');
    ok(await page.$eval('#expediente-select-trabajador', e => e.value) === 't2', 'al cambiar de pestaña conserva al trabajador elegido');
    const anios = new Date().getFullYear() - 2019 - ((new Date().getMonth() < 2) ? 1 : 0);
    const esperado = anios <= 5 ? 10 + anios * 2 : 20 + Math.ceil((anios - 5) / 5) * 2;
    ok(await val(page, 'wk-dias') === String(esperado) && await val(page, 'wk-prima') === '25', `vacaciones: ${esperado} días (Art. 76) y prima 25%`);
    // PTU
    await page.click('#tab-ptu');
    await page.waitForSelector('#expediente-select-trabajador');
    const ej = new Date().getFullYear() - 1;
    const diasEj = ((ej % 4 === 0 && ej % 100) || ej % 400 === 0) ? 366 : 365;
    ok(await val(page, 'wk-ejercicio') === String(ej) && await val(page, 'wk-dias') === String(diasEj), 'PTU: días trabajados en el ejercicio anterior');

    // Nómina con trabajadores activos
    await page.click('#tab-nomina');
    await page.click('text=Cargar trabajadores activos');
    const filas = await page.$$eval('.emp-row', rs => rs.map(r => [r.querySelector('.e-nombre').value, r.querySelector('.e-sdi').value]));
    ok(filas.length === 2 && filas[0][0] === 'Ana López' && filas[0][1] === '600', 'nómina: carga los 2 trabajadores activos con su salario');
    await page.click('text=Cargar trabajadores activos');
    ok((await page.$$('.emp-row')).length === 2, 'no los duplica al volver a cargar');
    ok(errores.length === 0, 'sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
    await ctx.close();
  }

  // ── 3. Despacho dentro de una sucursal ──
  console.log('\nDespacho o matriz dentro de una sucursal');
  B.reiniciar();
  B.DB.despachos.push({ id: 'D', auth_user_id: 'd1', activo: true });
  B.DB.despacho_clientes.push({ despacho_id: 'D', cliente_rfc: RFC + '-S02', activo: true, empresa: 'SOL Y MAR SUC 2', rfc_fiscal: RFC, registro_patronal: 'Y5400000202', estado: 'Jalisco' });
  {
    const { page, errores, pedidos, ctx } = await abrir('tdesp', { rfc: RFC + '-S02', rfc_fiscal: RFC, empresa: 'SOL Y MAR SUC 2' });
    await page.waitForFunction(() => window._datosPatron, null, { timeout: 5000 }).catch(() => {});
    ok(pedidos[0] && pedidos[0].url === '?rfc=' + RFC + '-S02', 'pide los datos de la sucursal en gestión');
    ok(await val(page, 'f-imss') === 'Y5400000202' && await val(page, 'f-rfc') === RFC, 'registro patronal de la sucursal y RFC fiscal sin -S02');
    ok(errores.length === 0, 'sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
    await ctx.close();
  }

  // ── 4. Configuración del portal ──
  console.log('\nPortal → Configuración → Datos del patrón');
  B.reiniciar();
  // El portal completo necesita muchas tablas: el panel se prueba con su HTML y scripts reales.
  {
    const ctx = await navegador.newContext({ viewport: { width: 1300, height: 900 } });
    const page = await ctx.newPage();
    const errores = [];
    page.on('pageerror', e => errores.push(String(e.message || e)));
    await page.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === ORIGEN && url.pathname === '/api/datos-patron') {
        const tk = String(req.headers().authorization || '').replace('Bearer ', '');
        B.estado.usuario = USUARIOS[tk] || null;
        const l = console.log; console.log = () => {};
        const r = await B.handler({ httpMethod: req.method(), headers: { origin: 'https://clicklaboral.mx', authorization: req.headers().authorization },
          queryStringParameters: Object.fromEntries(url.searchParams), body: req.postData() }).finally(() => { console.log = l; });
        return route.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
      }
      if (url.origin === ORIGEN) return route.continue();
      return route.abort();
    });
    // Página mínima con el HTML real de la tarjeta y los scripts reales del panel
    const html = fs.readFileSync(path.join(RAIZ, 'portal-cliente.html'), 'utf8');
    const ini = html.indexOf('<div class="panel" id="panel-configuracion">');
    const fin = html.indexOf('</div><!-- /content -->');
    const estilos = html.slice(html.indexOf('<style>'), html.indexOf('</style>') + 8);
    await page.route(ORIGEN + '/prueba-config.html', r => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">${estilos}
      <div id="sb-mi-cuenta-sec"><div class="nav-item">Configuración</div></div>
      ${html.slice(ini, fin)}
      <script>
        function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
        let _modoDespacho = null; let clienteActual = { rfc: '${RFC}' };
        const sbAuth = { auth: { getSession: async () => ({ data: { session: { access_token: 'tcli' } } }) } };
      </script>
      <script src="/assets/js/datos-patron.js"></script>
      <script src="/assets/js/portal/datos-patron-panel.js"></script>` }));
    await page.goto(ORIGEN + '/prueba-config.html');
    await page.evaluate(() => { document.getElementById('panel-configuracion').style.display = 'block'; return dpCargar(); });
    ok(await page.$$eval('#dp-campos [data-dp]', e => e.length) === 17, 'el panel muestra los 17 campos');
    ok(/Todavía no se han guardado/.test(await page.$eval('#dp-msg', e => e.textContent)), 'avisa que no hay datos guardados');
    ok(await page.$eval('#dp-razon_social', e => e.value) === 'Cuenta SCM' && /cuenta del cliente/.test(await page.$eval('#dp-origen-razon_social', e => e.textContent)), 'propone la razón social de la cuenta y dice de dónde salió');
    await page.fill('#dp-registro_patronal', '123');
    await page.click('#dp-guardar');
    ok(/Registro patronal IMSS: deben ser 11/.test(await page.$eval('#dp-msg', e => e.textContent)) && B.DB.cliente_datos_patron.length === 0, 'valida en el navegador antes de mandar');
    await page.fill('#dp-registro_patronal', 'y54-12345-10-1');
    await page.fill('#dp-calle', 'Av. Juárez'); await page.fill('#dp-cp', '44100');
    await page.click('#dp-guardar');
    await page.waitForFunction(() => /Guardado/.test(document.getElementById('dp-msg').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(B.DB.cliente_datos_patron.length === 1 && B.DB.cliente_datos_patron[0].datos.registro_patronal === 'Y5412345101', 'guarda por la función, normalizado');
    ok(await page.$eval('#dp-registro_patronal', e => e.value) === 'Y5412345101', 'muestra el valor normalizado que quedó guardado');
    ok(/municipio|Estado/i.test(await page.$eval('#dp-faltan', e => e.textContent)), 'dice qué falta todavía para los recibos');
    await page.click('text=Historial');
    await page.waitForFunction(() => /Versión 1/.test(document.getElementById('dp-historial').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(/Versión 1.*por usted/.test(await page.$eval('#dp-historial', e => e.textContent.replace(/\s+/g, ' '))), 'historial con la versión guardada');
    // En modo despacho: entrada propia en el menú y sin los datos de contacto de la cuenta
    await page.evaluate(() => { _modoDespacho = { rfc: 'X' }; window.dispatchEvent(new Event('portalListo')); });
    ok(await page.$eval('#sb-dp-empresa', e => e.style.display) === '' && await page.$eval('#panel-configuracion > .two-col', e => e.style.display) === 'none', 'despacho: menú «Datos del patrón» y sin contacto de la cuenta');
    // Celular: sin desborde horizontal
    await page.setViewportSize({ width: 390, height: 800 });
    const ancho = await page.evaluate(() => document.getElementById('dp-card').scrollWidth <= document.getElementById('dp-card').clientWidth + 1);
    ok(ancho, 'celular: la tarjeta no se desborda');
    ok(errores.length === 0, 'sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
    if (process.env.RECIBOS_CAPTURAS) {
      await page.setViewportSize({ width: 1100, height: 900 });
      await page.screenshot({ path: path.join(process.env.RECIBOS_CAPTURAS, 'config-datos-patron.png'), fullPage: true });
    }
    await ctx.close();
  }

  await navegador.close();
  servidor.close();
  console.log(`\n${total - fallos} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
