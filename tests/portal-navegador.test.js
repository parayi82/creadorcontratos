// tests/portal-navegador.test.js
//
// Prueba de navegador para la división de assets/js/portal-app.js: abre
// portal-cliente.html dos veces, con el original (PORTAL_ORIGINAL_REF, por
// omisión 2b5a1a7) y con los archivos actuales, y compara:
//   - los errores de la página al cargar y al navegar;
//   - el tipo de cada nombre global del original (178 funciones y variables);
//   - que cada onclick/oninput/onchange del HTML apunte a una función;
//   - el texto y las gráficas de cada panel del portal tras restaurar la sesión;
//   - el inicio de sesión desde la pantalla de login.
// Supabase, las funciones de Netlify y los CDN se simulan con datos fijos; la
// fecha y Math.random quedan fijas para que las dos corridas sean comparables.
//
//   node tests/portal-navegador.test.js
// Requiere Playwright con Chromium (ya instalados en el entorno de Claude Code).

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const espree = require('espree');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('  - Playwright no está instalado: se omite la prueba de navegador.');
  process.exit(0);
}

const RAIZ = path.join(__dirname, '..');
const REF = process.env.PORTAL_ORIGINAL_REF || '2b5a1a7';
const ORIGEN = 'http://portal.test';
const git = (p) => execFileSync('git', ['show', `${REF}:${p}`], { cwd: RAIZ, encoding: 'utf8', maxBuffer: 64 << 20 });

// Agregados a propósito después de la división: no existen en el original y se
// excluyen de la comparación (tienen su propia prueba: tests/corporativo-navegador.test.js
// y, la tarjeta «Datos del patrón» de Configuración, tests/recibos-navegador.test.js;
// la firma en pantalla: tests/firma-simple-navegador.test.js).
// Menú agrupado por módulo (dic 2026, tests/menu-modulos-navegador.test.js): el
// menú se compara como conjunto de las entradas que ya existían (con dos nombres
// nuevos) y el texto de cada panel se toma sin la barra lateral.
const NUEVOS_PANELES = ['corporativo', 'firma_simple', 'catalogo', 'desarrollo', 'reforma40'];
const RENOMBRADOS = { 'Firma NOM-151 (AllSign)': 'Mis firmas', 'Generar documentos': 'Generar nuevo' };
const NUEVOS_MENU = ['Compliance corporativo', 'Datos del patrón', 'Firma en pantalla'];
const NUEVAS_TARJETAS = ['dp-card', 'fs-atajo', 'nav-firma-simple', 'tr-card'];

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n').slice(0, 12).join('\n      ')); }
}

// ── Datos simulados ──────────────────────────────────────────────────────────
const RFC = 'AAA010101AAA';
const SESION = {
  access_token: 'token-de-prueba',
  user: {
    id: 'u-1', email: 'aaa010101aaa@clicklaboral.mx', created_at: '2025-01-10T00:00:00Z',
    user_metadata: { rfc: RFC, empresa: 'Empresa Demo SA de CV', plan: 'pyme', contacto_rrhh: 'Ana López', email_contacto: 'rh@demo.mx', tel: '3312345678', stripe_customer_id: 'cus_prueba', giro: 'Comercio', domicilio: 'Guadalajara' },
  },
};
const TABLAS = {
  trabajadores: [
    { id: 1, nombre: 'Ana López', puesto: 'Contadora', activo: true, fecha_ingreso: '2021-03-15', fecha_baja: null, motivo_baja: null, nss: '12345678901', salario_diario: 600, cliente_rfc: RFC },
    { id: 2, nombre: 'Bruno Díaz', puesto: 'Almacén', activo: true, fecha_ingreso: '2025-11-01', fecha_baja: null, motivo_baja: null, nss: '', salario_diario: 350, cliente_rfc: RFC },
    { id: 3, nombre: 'Carla Ruiz', puesto: 'Ventas', activo: false, fecha_ingreso: '2019-06-01', fecha_baja: '2026-08-31', motivo_baja: 'renuncia', nss: '98765432109', salario_diario: 450, cliente_rfc: RFC },
  ],
  documentos_expediente: [
    { id: 10, nombre: 'Contrato indeterminado — Ana López', tipo: 'contrato_indeterminado', fecha: '2026-11-20', generado_en: 'contrato-indeterminado.html', trabajador_id: 1 },
    { id: 11, nombre: 'Reglamento interior', tipo: 'reglamento', fecha: '2026-10-05', generado_en: 'reglamento-interior.html', trabajador_id: null },
    { id: 12, nombre: 'Alta IMSS — Bruno Díaz', tipo: 'imss', fecha: '2026-11-02', generado_en: null, trabajador_id: 2 },
  ],
  documentos_identidad: [{ id: 20, trabajador_id: 1, tipo: 'ine', nombre_archivo: 'ine.pdf' }],
  solicitudes: [{ id: 30, tipo: 'Asesoría', descripcion: 'Duda sobre un finiquito', status: 'pendiente', created_at: '2026-12-01T10:00:00Z', cliente_rfc: RFC }],
  alertas_laborales: [{ tipo: 'periodo_prueba', trabajador_nombre: 'Bruno Díaz', mensaje: 'El periodo de prueba vence el 1 de enero', urgencia: 'alta', fecha_alerta: '2026-12-08' }],
  asistencias: [
    { trabajador_id: 1, fecha: '2026-12-07', status: 'presente', hora_entrada: '09:00', hora_salida: '18:00' },
    { trabajador_id: 1, fecha: '2026-12-08', status: 'retraso', hora_entrada: '09:25', hora_salida: '18:00' },
    { trabajador_id: 2, fecha: '2026-12-07', status: 'falta_injustificada', hora_entrada: null, hora_salida: null },
    { trabajador_id: 2, fecha: '2026-12-08', status: 'presente', hora_entrada: '08:55', hora_salida: '17:30' },
  ],
  firmas_electronicas: [{ id: 40, cliente_rfc: RFC, nombre_documento: 'Contrato Ana López', documento_nombre: 'Contrato Ana López', estado: 'firmado', status: 'firmado', created_at: '2026-11-21T10:00:00Z', allsign_id: 'as-1', proveedor: 'allsign', firmantes: [{ nombre: 'Ana López', email: 'ana@demo.mx' }] }],
};
const APIS = {
  'modulos-cliente': { modulos: { nomtransporte: true } },
  'firmas-creditos': { saldo: 5 },
  'historial-pagos': { pagos: [{ fecha: '2026-11-01', monto: 1999, estado: 'pagado', numero: 'F-001' }] },
};

// Cliente de Supabase simulado: se sirve en lugar de supabase-js del CDN.
const SUPABASE_FALSO = `
(function(){
  var TABLAS = ${JSON.stringify(TABLAS)};
  var SESION = ${JSON.stringify(SESION)};
  var sesion = window.__SIN_SESION ? null : SESION;
  function consulta(tabla){
    var filas = (TABLAS[tabla] || []).slice(), uno = false;
    var q = new Proxy({}, { get: function(_t, k){
      if (k === 'then') return function(res, rej){
        var data = uno ? (filas[0] || null) : filas;
        return Promise.resolve({ data: data, error: null, count: filas.length }).then(res, rej);
      };
      if (k === 'range') return function(a, b){ filas = filas.slice(a, b + 1); return q; };
      if (k === 'single' || k === 'maybeSingle') return function(){ uno = true; return q; };
      if (k === 'insert' || k === 'update' || k === 'upsert' || k === 'delete') return function(){ filas = []; return q; };
      return function(){ return q; };
    }});
    return q;
  }
  var cliente = {
    auth: {
      getSession: function(){ return Promise.resolve({ data: { session: sesion }, error: null }); },
      refreshSession: function(){ return Promise.resolve({ data: { session: sesion }, error: null }); },
      getUser: function(){ return Promise.resolve({ data: { user: sesion && sesion.user }, error: null }); },
      signInWithPassword: function(){ sesion = SESION; return Promise.resolve({ data: { session: SESION, user: SESION.user }, error: null }); },
      signOut: function(){ sesion = null; return Promise.resolve({ error: null }); },
      onAuthStateChange: function(){ return { data: { subscription: { unsubscribe: function(){} } } }; },
      updateUser: function(){ return Promise.resolve({ data: {}, error: null }); },
    },
    from: consulta,
    rpc: function(){ return Promise.resolve({ data: null, error: null }); },
    storage: { from: function(){ return {
      upload: function(){ return Promise.resolve({ data: {}, error: null }); },
      createSignedUrl: function(){ return Promise.resolve({ data: { signedUrl: 'about:blank' }, error: null }); },
      remove: function(){ return Promise.resolve({ data: [], error: null }); },
      download: function(){ return Promise.resolve({ data: new Blob(['x']), error: null }); },
    }; } },
  };
  window.supabase = { createClient: function(){ return cliente; } };
})();`;

// Math.random con semilla fija y sin abrir ventanas ni diálogos.
const PREPARAR = `
(function(){
  var s = 12345;
  Math.random = function(){ s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  window.open = function(){ return { document: { write: function(){}, close: function(){} }, focus: function(){}, print: function(){}, close: function(){} }; };
  try { sessionStorage.clear(); localStorage.clear(); } catch (_) {}
})();`;

const TIPOS_MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

async function abrir(navegador, variante, { sinSesion = false } = {}) {
  const contexto = await navegador.newContext({ viewport: { width: 1280, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
  const page = await contexto.newPage();
  await page.clock.setFixedTime(new Date('2026-12-09T12:00:00-06:00'));
  await page.addInitScript((sin) => { if (sin) window.__SIN_SESION = true; }, sinSesion);
  await page.addInitScript(PREPARAR);
  const errores = [];
  page.on('pageerror', (e) => errores.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errores.push('console: ' + m.text()); });
  page.on('dialog', (d) => d.dismiss().catch(() => {}));

  const sobrescritos = variante === 'original'
    ? { '/portal-cliente.html': git('portal-cliente.html'), '/assets/js/portal-app.js': git('assets/js/portal-app.js') }
    : {};
  let enVuelo = 0;
  await page.route('**/*', async (route) => {
    enVuelo++;
    try {
      const url = new URL(route.request().url());
      if (url.origin === ORIGEN) {
        const p = decodeURIComponent(url.pathname);
        if (p.startsWith('/api/') || p.startsWith('/.netlify/functions/')) {
          const nombre = p.split('/').pop();
          return await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(APIS[nombre] || {}) });
        }
        if (sobrescritos[p] != null) return await route.fulfill({ status: 200, contentType: TIPOS_MIME[path.extname(p)] || 'text/plain', body: sobrescritos[p] });
        const archivo = path.join(RAIZ, p);
        if (archivo.startsWith(RAIZ) && fs.existsSync(archivo) && fs.statSync(archivo).isFile()) {
          return await route.fulfill({ status: 200, contentType: TIPOS_MIME[path.extname(p)] || 'application/octet-stream', body: fs.readFileSync(archivo) });
        }
        return await route.fulfill({ status: 404, body: '' });
      }
      if (/supabase-js/.test(url.href)) return await route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO });
      if (/\.supabase\.co$/.test(url.hostname) && url.pathname.startsWith('/rest/v1/')) {
        const tabla = url.pathname.split('/').pop();
        const off = Number(url.searchParams.get('offset') || 0);
        return await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(off ? [] : (TABLAS[tabla] || [])) });
      }
      if (/cdnjs|jsdelivr/.test(url.hostname)) return await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
      return await route.abort();
    } finally { enVuelo--; }
  });
  const quieto = async () => {
    for (let i = 0; i < 60; i++) {
      await page.waitForTimeout(100);
      if (enVuelo === 0) { await page.waitForTimeout(600); if (enVuelo === 0) return; }
    }
  };
  await page.goto(ORIGEN + '/portal-cliente.html');
  await quieto();
  return { contexto, page, errores, quieto };
}

async function fotoPanel(page) {
  const foto = await page.evaluate((ocultar) => {
    const app = document.getElementById('portal-app');
    for (const id of ocultar) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
    const visible = (el) => el && getComputedStyle(el).display !== 'none';
    const canvases = [...document.querySelectorAll('.panel.active canvas')].map((c) => { try { return c.toDataURL().length + ':' + c.toDataURL().slice(-40); } catch (_) { return 'x'; } });
    const nav = document.querySelector('.sb-nav');
    if (nav) nav.style.display = 'none';
    const texto = visible(app) ? app.innerText : document.body.innerText;
    if (nav) nav.style.display = '';
    return {
      texto,
      titulo: document.getElementById('topbar-title')?.textContent,
      canvases,
      menu: [...document.querySelectorAll('.nav-item')].map((n) => (n.hidden ? '-' : '+') + n.textContent.trim().replace(/\s+/g, ' ')),
    };
  }, NUEVAS_TARJETAS);
  foto.menu = foto.menu.filter((m) => !NUEVOS_MENU.some((n) => m.endsWith(n)))
    .map((m) => Object.entries(RENOMBRADOS).reduce((t, [nuevo, viejo]) => t.replace(nuevo, viejo), m));
  return foto;
}

async function recorrido(navegador, variante, nombresGlobales) {
  const { contexto, page, errores, quieto } = await abrir(navegador, variante);
  const tipos = await page.evaluate((ns) => Object.fromEntries(ns.map((n) => { try { return [n, (0, eval)('typeof ' + n)]; } catch (e) { return [n, 'ERROR ' + e.message]; } })), nombresGlobales);
  const paneles = (await page.evaluate(() => [...document.querySelectorAll('.panel[id^="panel-"]')].map((p) => p.id.slice(6))))
    .filter((id) => !NUEVOS_PANELES.includes(id));
  const fotos = { _inicio: await fotoPanel(page) };
  for (const id of paneles) {
    await page.evaluate((x) => goPanel(x), id).catch((e) => errores.push(`goPanel('${id}'): ${e.message.split('\n')[0]}`));
    await quieto();
    fotos[id] = await fotoPanel(page);
  }
  await contexto.close();
  return { errores, tipos, paneles, fotos };
}

async function login(navegador, variante) {
  const { contexto, page, errores, quieto } = await abrir(navegador, variante, { sinSesion: true });
  const antes = await page.evaluate(() => ({ login: getComputedStyle(document.getElementById('login-screen')).display, app: getComputedStyle(document.getElementById('portal-app')).display }));
  await page.fill('#login-rfc', RFC.toLowerCase());
  await page.fill('#login-pass', 'secreta');
  await page.evaluate(() => loginSubmit());
  await quieto();
  const despues = await fotoPanel(page);
  await contexto.close();
  return { errores, antes, despues };
}

(async () => {
  const original = git('assets/js/portal-app.js');
  const ast = espree.parse(original, { ecmaVersion: 'latest', sourceType: 'script' });
  const nombres = [];
  for (const st of ast.body) {
    if (st.type === 'FunctionDeclaration') nombres.push(st.id.name);
    if (st.type === 'VariableDeclaration') st.declarations.forEach((d) => d.id.type === 'Identifier' && nombres.push(d.id.name));
  }

  // Si el proyecto fija otra versión de Playwright, usa el Chromium del sistema.
  const sistema = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
  const navegador = await chromium.launch().catch((e) => {
    if (fs.existsSync(sistema)) return chromium.launch({ executablePath: sistema, args: ['--headless', '--no-sandbox'] });
    throw e;
  });
  try {
    const [o, a] = [await recorrido(navegador, 'original', nombres), await recorrido(navegador, 'actual', nombres)];

    if (process.env.PORTAL_DIAG) console.log(JSON.stringify({ errores: o.errores, canvases: Object.fromEntries(Object.entries(o.fotos).map(([k, f]) => [k, f.canvases.length + ' canvas, ' + f.texto.length + ' chars'])) }, null, 1));
    await test('la página carga y navega sin errores nuevos', () => {
      assert.deepStrictEqual(a.errores, o.errores);
    });
    await test(`los ${nombres.length} nombres globales del original existen con el mismo tipo`, () => {
      const distintos = nombres.filter((n) => a.tipos[n] !== o.tipos[n]).map((n) => `${n}: ${o.tipos[n]} → ${a.tipos[n]}`);
      assert.deepStrictEqual(distintos, []);
      assert.ok(nombres.every((n) => o.tipos[n] !== 'undefined'), 'el original debería definirlos todos');
    });
    await test('cada manejador del HTML (onclick, oninput, onchange…) apunta a una función', () => {
      const html = fs.readFileSync(path.join(RAIZ, 'portal-cliente.html'), 'utf8');
      const usados = [...new Set([...html.matchAll(/\son[a-z]+="\s*(?:return\s+)?([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]))];
      const faltan = usados.filter((n) => a.tipos[n] !== 'function' && !['event', 'this', 'document', 'window', 'alert', 'history', 'location'].includes(n) && o.tipos[n] === 'function');
      assert.deepStrictEqual(faltan, []);
      assert.ok(usados.length >= 30, `solo se encontraron ${usados.length} manejadores`);
    });
    await test(`los mismos ${o.paneles.length} paneles`, () => assert.deepStrictEqual(a.paneles, o.paneles));
    for (const id of Object.keys(o.fotos)) {
      await test(`panel "${id}": mismo texto, título, menú y gráficas`, () => {
        // Menú: mismas entradas de antes (y en el mismo estado), sin importar el orden ni las nuevas
        const antes = new Set(o.fotos[id].menu.map((m) => m.slice(1)));
        const menuA = [...new Set(a.fotos[id].menu.filter((m) => antes.has(m.slice(1))))].sort();
        assert.deepStrictEqual({ ...a.fotos[id], menu: menuA }, { ...o.fotos[id], menu: [...new Set(o.fotos[id].menu)].sort() });
      });
    }
    await test('el original sí muestra el portal (la prueba compara algo real)', () => {
      assert.ok(o.fotos.inicio.texto.includes('Empresa Demo SA de CV'), 'no aparece la empresa simulada');
      assert.ok(o.fotos.reportes.texto.includes('Ana López'), 'el reporte no muestra a los trabajadores simulados');
    });

    const [lo, la] = [await login(navegador, 'original'), await login(navegador, 'actual')];
    await test('inicio de sesión desde la pantalla de login: mismo resultado', () => {
      assert.strictEqual(lo.antes.login, 'flex');
      assert.deepStrictEqual(la.antes, lo.antes);
      const antes = new Set(lo.despues.menu.map((m) => m.slice(1)));
      const menuA = [...new Set(la.despues.menu.filter((m) => antes.has(m.slice(1))))].sort();
      assert.deepStrictEqual({ ...la.despues, menu: menuA }, { ...lo.despues, menu: [...new Set(lo.despues.menu)].sort() });
      assert.deepStrictEqual(la.errores, lo.errores);
      assert.ok(lo.despues.texto.includes('Empresa Demo SA de CV'), 'el login simulado no entró al portal');
    });
  } finally {
    await navegador.close();
  }
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
