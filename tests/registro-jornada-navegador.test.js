// tests/registro-jornada-navegador.test.js
//
// Panel de asistencias (asistencias-vacaciones.html) con Supabase simulado:
// modal «Registro de jornada STPS» (exportar CSV/JSON, datos del patrón,
// correcciones) y los campos nuevos del trabajador (CURP, modalidad, exento).
//   node tests/registro-jornada-navegador.test.js
// Con AV_PATH=<archivo.html> corre contra otra versión de la página.
// Necesita Playwright; si el proyecto fija otra versión usa /opt/pw-browsers/chromium.

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('Playwright no está disponible: se omite la prueba.');
  process.exit(0);
}

const RAIZ = path.join(__dirname, '..');
const PAGINA = process.env.AV_PATH || path.join(RAIZ, 'asistencias-vacaciones.html');

// Supabase falso: lecturas vacías salvo las tablas sembradas; registra escrituras y RPC.
const SUPABASE_FALSO = `
(function(){
  const db = window.__db = {
    trabajadores: [{ id:'t1', nombre:'Ana López', puesto:'Cajera', cliente_rfc:'AAA010101AAA', activo:true, fecha_ingreso:'2025-01-10' }],
    solicitudes_correccion_jornada: [{ id: 5, cliente_rfc:'AAA010101AAA', trabajador_id:'t1', fecha:'2026-12-15', descripcion:'Olvidé checar la salida, salí 18:00', origen:'telegram', estado:'pendiente', creada_ts:'2026-12-16T15:00:00Z' }],
    checador_config: [],
  };
  window.__escrituras = []; window.__rpc = [];
  function consulta(tabla){
    const filtros = []; let unico = false, op = null, valores = null;
    const q = {
      select(){ return q; }, order(){ return q; }, range(){ return q; }, limit(){ return q; },
      eq(c,v){ filtros.push(r => r[c] === v); return q; }, neq(){ return q; },
      in(c,vs){ filtros.push(r => vs.includes(r[c])); return q; },
      gte(){ return q; }, lte(){ return q; }, gt(){ return q; }, lt(){ return q; },
      not(){ return q; }, is(){ return q; }, or(){ return q; }, ilike(){ return q; }, like(){ return q; },
      maybeSingle(){ unico = true; return q; }, single(){ unico = true; return q; },
      insert(v){ op='insert'; valores=v; return q; }, update(v){ op='update'; valores=v; return q; },
      upsert(v){ op='upsert'; valores=v; return q; }, delete(){ op='delete'; return q; },
      then(ok, mal){
        let res;
        if(op){ window.__escrituras.push({ tabla, op, valores }); res = { data: null, error: null }; }
        else {
          const filas = (db[tabla] || []).filter(r => filtros.every(f => f(r)));
          res = { data: unico ? (filas[0] || null) : filas, error: null, count: filas.length };
        }
        return Promise.resolve(res).then(ok, mal);
      },
    };
    return q;
  }
  const sesion = { access_token:'tok', user:{ id:'u1', email:'aaa010101aaa@clicklaboral.mx', user_metadata:{ rfc:'AAA010101AAA', empresa:'Empresa Demo', plan:'pyme' } } };
  window.supabase = { createClient(){
    return {
      auth: {
        getSession: async () => ({ data:{ session: sesion } }),
        getUser: async () => ({ data:{ user: sesion.user } }),
        onAuthStateChange(){ return { data:{ subscription:{ unsubscribe(){} } } }; },
        signOut: async () => ({}),
      },
      from: consulta,
      channel(){ const c = { on(){ return c; }, subscribe(){ return c; } }; return c; },
      removeChannel(){},
      storage: { from(){ return { upload: async () => ({ error:null }), createSignedUrl: async () => ({ data:null }), list: async () => ({ data:[] }) }; } },
      rpc: async (fn, args) => { window.__rpc.push({ fn, args }); return { data: { id: args && args.p_id, estado: 'aceptada' }, error: null }; },
    };
  } };
})();`;

const REPORTE = {
  trabajadores: [
    { id: 't1', nombre: 'Ana López', puesto: 'Cajera', curp: null, modalidad: 'hibrida', fecha_ingreso: '2025-01-10',
      hora_entrada_habitual: '08:00', hora_salida_habitual: '16:00', registro_exento: false },
    { id: 't2', nombre: 'Gerente General', puesto: 'Director', curp: 'AAAA000000HDFAAA09', registro_exento: true },
  ],
  dias: ['2026-12-14', '2026-12-15'],
  registros: {
    t1: { '2026-12-14': { status: 'presente', hora_entrada: '08:00:00', hora_salida: '18:00:00', fuente: 'checador', entrada_ts: '2026-12-14T14:00:02Z' },
          '2026-12-15': { status: 'sin_registro' } },
    t2: { '2026-12-14': { status: 'presente', hora_entrada: '09:00:00' } },
  },
  marcaciones: { t1: { '2026-12-14': [
    { id: 1, tipo: 'entrada', hora_dispositivo: '2026-12-14 08:00:00', ts_servidor: '2026-12-14T14:00:02Z' },
    { id: 2, tipo: 'inicio_pausa', hora_dispositivo: '2026-12-14 13:00:00' },
    { id: 3, tipo: 'fin_pausa', hora_dispositivo: '2026-12-14 14:00:00' },
    { id: 4, tipo: 'salida', hora_dispositivo: '2026-12-14 18:00:00', sin_conexion: true },
  ] } },
  patron: { rfc: 'AAA010101AAA', razon_social: 'Empresa Demo SA de CV', registro_patronal: null },
  siguiente_offset: null, resumen: [],
};

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n')[0]); }
}
function ok(c, msg) { if (!c) throw new Error(msg); }

(async () => {
  const servidor = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    const archivo = p === '/asistencias-vacaciones.html' ? PAGINA : path.join(RAIZ, p);
    if (!archivo.startsWith(RAIZ) && archivo !== PAGINA) { res.writeHead(403); return res.end(); }
    if (!fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) { res.writeHead(404); return res.end(); }
    const tipo = archivo.endsWith('.html') ? 'text/html; charset=utf-8' : archivo.endsWith('.js') ? 'application/javascript' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': tipo });
    res.end(fs.readFileSync(archivo));
  }).listen(0);
  const ORIGEN = 'http://127.0.0.1:' + servidor.address().port;

  const navegador = await chromium.launch().catch(() =>
    chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless', '--no-sandbox'] }));
  const contexto = await navegador.newContext({ acceptDownloads: true });
  const page = await contexto.newPage();
  page.setDefaultTimeout(8000);
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  const llamadas = [];
  const manejar = async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO });
    if (url.origin === ORIGEN && url.pathname.startsWith('/api/')) {
      const cuerpo = JSON.parse(req.postData() || '{}');
      llamadas.push({ ruta: url.pathname, cuerpo });
      if (url.pathname === '/api/reporte-asistencias') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(REPORTE) });
      if (url.pathname === '/api/telegram-vincular') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"configurado":false,"vinculados":0,"total":1}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    if (url.origin === ORIGEN) return route.continue();
    if (/cdnjs|jsdelivr/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    return route.abort();
  };
  await page.route('**/*', manejar);

  console.log('\nasistencias: registro de jornada STPS');
  await page.goto(ORIGEN + '/asistencias-vacaciones.html');
  await page.waitForFunction(() => typeof clienteRFC !== 'undefined' && clienteRFC === 'AAA010101AAA');
  await page.waitForTimeout(800);

  await test('el menú tiene «Registro de jornada STPS» y abre el modal', async () => {
    await page.evaluate(() => abrirModalSTPS());
    ok(await page.isVisible('#modal-stps'), 'modal no visible');
    ok(/^\d{4}-\d\d-01$/.test(await page.inputValue('#stps-desde')), 'periodo por omisión');
  });

  await test('la pestaña de correcciones lista la solicitud pendiente', async () => {
    await page.evaluate(() => tabSTPS('correcciones'));
    await page.waitForFunction(() => /Olvidé checar la salida/.test(document.getElementById('stps-correcciones-lista').textContent));
    ok(/1/.test(await page.textContent('#stps-badge')), 'sin contador: ' + await page.textContent('#stps-badge'));
  });

  await test('exportar CSV: incluye horas, pausas, sin conexión y excluye al exceptuado', async () => {
    await page.evaluate(() => tabSTPS('exportar'));
    await page.fill('#stps-desde', '2026-12-14'); await page.fill('#stps-hasta', '2026-12-15');
    const [descarga] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportarRegistroSTPS('csv'))]);
    const csv = fs.readFileSync(await descarga.path(), 'utf8');
    ok(descarga.suggestedFilename() === 'registro_jornada_AAA010101AAA_2026-12-14_2026-12-15.csv', descarga.suggestedFilename());
    ok(/Ana López/.test(csv) && !/Gerente General/.test(csv), 'trabajadores');
    ok(/13:00-14:00/.test(csv), 'pausa');
    ok(/,9,8,1,/.test(csv), 'horas trabajadas/ordinarias/extra');
    ok(/,sí,/.test(csv), 'sin conexión');
    ok(/Empresa Demo SA de CV/.test(csv), 'patrón');
    const r = llamadas.find(l => l.ruta === '/api/reporte-asistencias');
    ok(r && r.cuerpo.incluir_bajas === true && r.cuerpo.cliente_rfc === 'AAA010101AAA', JSON.stringify(r && r.cuerpo));
  });

  await test('avisa de CURP y registro patronal faltantes', async () => {
    const m = await page.textContent('#stps-export-msg');
    ok(/sin CURP/.test(m) && /registro patronal/.test(m) && /exceptuado/.test(m), m);
  });

  await test('exportar JSON: versión del formato, semanas y exceptuados', async () => {
    const [descarga] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportarRegistroSTPS('json'))]);
    const j = JSON.parse(fs.readFileSync(await descarga.path(), 'utf8'));
    ok(j.formato === 'registro_electronico_jornada' && j.version, 'formato');
    ok(j.registros.length === 2 && j.semanas.length === 1, `registros ${j.registros.length}, semanas ${j.semanas.length}`);
    ok(j.trabajadores_exceptuados[0].nombre === 'Gerente General', 'exceptuados');
  });

  await test('datos del patrón: valida y guarda el registro patronal', async () => {
    await page.evaluate(() => tabSTPS('patron'));
    await page.fill('#stps-regpat', 'abc');
    await page.evaluate(() => guardarPatronSTPS());
    ok(/8 a 11/.test(await page.textContent('#stps-patron-msg')), 'no validó');
    await page.fill('#stps-regpat', 'Y12-34567-10');
    await page.evaluate(() => guardarPatronSTPS());
    const w = await page.evaluate(() => window.__escrituras.filter(e => e.tabla === 'checador_config'));
    ok(w.length === 1 && w[0].valores.registro_patronal === 'Y123456710', JSON.stringify(w));
  });

  await test('aceptar una corrección llama a la RPC y avisa al trabajador', async () => {
    const antes = llamadas.length;
    await page.evaluate(() => tabSTPS('correcciones'));
    await page.fill('#scj-resp-5', 'Se agregó tu salida de las 18:00');
    await page.selectOption('#scj-tipo-5', 'salida');
    await page.fill('#scj-hora-5', '18:00');
    await page.evaluate(() => resolverCorreccion(5, true));
    const rpc = await page.evaluate(() => window.__rpc.filter(r => r.fn === 'resolver_correccion_jornada'));
    ok(rpc.length === 1 && rpc[0].args.p_id === 5 && rpc[0].args.p_aceptar === true
      && rpc[0].args.p_tipo === 'salida' && rpc[0].args.p_hora === '18:00', JSON.stringify(rpc));
    await page.waitForTimeout(300);
    ok(llamadas.slice(antes).some(l => l.ruta === '/api/telegram-vincular' && l.cuerpo.accion === 'avisar_correccion'), 'sin aviso');
  });

  await test('formulario del trabajador: CURP, modalidad y exención', async () => {
    await page.evaluate(() => cerrarModalSTPS());
    for (const id of ['#trab-curp', '#trab-modalidad', '#trab-exento', '#trab-exento-motivo'])
      ok(await page.$(id), 'falta ' + id);
    const opciones = await page.$$eval('#trab-modalidad option', o => o.map(x => x.value));
    ok(opciones.join() === 'presencial,teletrabajo,hibrida', opciones.join());
  });

  // Pendientes del expediente: solo días laborables ya pasados sin registro.
  // Antes la lista mostraba también los días de descanso y los festivos del
  // mes, incluso los que no han llegado («No se registró entrada… esperando
  // justificación» el domingo siguiente o en Navidad), y dejaba fuera el día
  // de ayer.
  const page2 = await contexto.newPage();
  page2.setDefaultTimeout(8000);
  page2.on('pageerror', e => errores.push(e.message));
  await page2.clock.setFixedTime(new Date('2026-12-18T16:39:00-06:00')); // viernes
  await page2.route('**/*', manejar);
  await page2.goto(ORIGEN + '/asistencias-vacaciones.html');
  await page2.waitForFunction(() => typeof clienteRFC !== 'undefined' && clienteRFC === 'AAA010101AAA');
  await page2.waitForTimeout(500);
  const pendientes = () => page2.evaluate(() => {
    trabajadorActual = { id: 't9', nombre: 'Prueba', fecha_ingreso: '2026-12-01', dias_descanso: [0] };
    mesActual = new Date(2026, 11, 1);
    // Con registro: del 1 al 14; sin registro: 15, 16 y 17 (ayer).
    asistenciasMes = {};
    for (let d = 1; d <= 14; d++) {
      const f = '2026-12-' + String(d).padStart(2, '0');
      asistenciasMes[f] = { fecha: f, status: 'presente' };
    }
    faltasVirtualesMes = detectarFaltasSinRegistro(trabajadorActual);
    actasPendientes = [];
    renderPendientes();
    return [...document.querySelectorAll('#pendientes-list .pendiente-item strong')].map(e => e.textContent);
  });

  await test('pendientes: sin domingos, festivos ni días que no han llegado', async () => {
    const l = await pendientes();
    const txt = l.join(' | ');
    ok(!/2[0-9] dic/.test(txt.replace(/\b1[5-7] dic/g, '')), 'días futuros o de descanso: ' + txt);
    ok(!/\b25 dic/.test(txt) && !/\b20 dic/.test(txt) && !/\b27 dic/.test(txt), txt);
  });

  await test('pendientes: incluye ayer y los días laborables pasados sin registro', async () => {
    const l = await pendientes();
    ok(l.length === 3 && /17 dic/.test(l[0]) && /16 dic/.test(l[1]) && /15 dic/.test(l[2]), l.join(' | '));
  });

  await test('calendario: descanso y festivo siguen marcados', async () => {
    const v = await page2.evaluate(() => ({ d20: faltasVirtualesMes['2026-12-20']?.status, d25: faltasVirtualesMes['2026-12-25']?.status, d18: faltasVirtualesMes['2026-12-18'] }));
    ok(v.d20 === 'descanso' && v.d25 === 'festivo' && !v.d18, JSON.stringify(v));
  });

  await test('sin errores de JavaScript', async () => {
    ok(!errores.length, errores.join(' | '));
  });

  await navegador.close();
  servidor.close();
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
