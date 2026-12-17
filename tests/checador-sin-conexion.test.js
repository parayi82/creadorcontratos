// tests/checador-sin-conexion.test.js
//
// Registro alternativo del kiosco (checador.html): sin internet la checada se
// guarda en el dispositivo con su hora y se integra sola al volver la conexión
// (registrar_marcacion con p_sin_conexion = true). Supabase simulado en memoria.
//   node tests/checador-sin-conexion.test.js
// Con CHECADOR_PATH=<archivo.html> corre contra otra versión de la página.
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
const PAGINA = process.env.CHECADOR_PATH || path.join(RAIZ, 'checador.html');

// Supabase falso: tablas en memoria y registrar_marcacion simulada. Sin red
// (navigator.onLine = false) todo responde como «Failed to fetch».
const SUPABASE_FALSO = `
(function(){
  const db = window.__db = {
    trabajadores: [{ id:'t1', nombre:'Ana López', puesto:'Cajera', nip:'1234', hora_entrada_habitual:'09:00', dias_descanso:[], cliente_rfc:'CLI010101AAA', activo:true }],
    asistencias: [], marcaciones: [], consentimientos_trabajador: [], checador_config: [],
  };
  window.__rpc = []; window.__modo = { rechazar:false, sinFirmaNueva:false };
  const sinRed = () => !navigator.onLine;
  const errRed = { message:'TypeError: Failed to fetch', details:'', hint:'', code:'' };
  function consulta(tabla){
    const filtros = []; let unico = false;
    const q = {
      select(){ return q; }, order(){ return q; }, range(){ return q; }, limit(){ return q; },
      eq(c,v){ filtros.push(r => r[c] === v); return q; },
      in(c,vs){ filtros.push(r => vs.includes(r[c])); return q; },
      not(c,op,v){ filtros.push(r => r[c] !== null && r[c] !== undefined); return q; },
      is(c,v){ filtros.push(r => r[c] === null || r[c] === undefined); return q; },
      maybeSingle(){ unico = true; return q; },
      then(ok, mal){
        let res;
        if(sinRed()) res = { data:null, error:errRed };
        else {
          const filas = (db[tabla] || []).filter(r => filtros.every(f => f(r)));
          res = { data: unico ? (filas[0] || null) : filas, error:null };
        }
        return Promise.resolve(res).then(ok, mal);
      },
    };
    return q;
  }
  window.supabase = { createClient(){
    return {
      auth: {
        getSession: async () => ({ data:{ session:{ access_token:'tok', user:{ user_metadata:{ rfc:'CLI010101AAA', empresa:'Cliente Demo' } } } } }),
        onAuthStateChange(){ return { data:{ subscription:{ unsubscribe(){} } } }; },
      },
      from: consulta,
      storage: { from(){ return { upload: async () => sinRed() ? { error:errRed } : { error:null } }; } },
      rpc: async (fn, args) => {
        window.__rpc.push({ fn, args: JSON.parse(JSON.stringify(args)) });
        if(sinRed()) return { data:null, error:errRed };
        if(fn !== 'registrar_marcacion') return { data:null, error:null };
        if(window.__modo.sinFirmaNueva && 'p_sin_conexion' in args)
          return { data:null, error:{ code:'PGRST202', message:'Could not find the function public.registrar_marcacion(...)' } };
        if(window.__modo.rechazar) return { data:null, error:{ code:'P0001', message:'Secuencia inválida: ya hay una entrada abierta' } };
        const id = db.marcaciones.length + 1;
        db.marcaciones.push({ id, trabajador_id:args.p_trabajador_id, cliente_rfc:'CLI010101AAA', fecha:args.p_fecha,
          tipo:args.p_tipo, anula_id:null, hora_dispositivo:args.p_hora_dispositivo, sin_conexion:!!args.p_sin_conexion });
        const h = String(args.p_hora_dispositivo).slice(11);
        let a = db.asistencias.find(x => x.trabajador_id === args.p_trabajador_id && x.fecha === args.p_fecha);
        if(args.p_tipo === 'entrada' && !a) db.asistencias.push({ id:'a'+id, trabajador_id:args.p_trabajador_id, cliente_rfc:'CLI010101AAA', fecha:args.p_fecha, status:args.p_status, hora_entrada:h, hora_salida:null });
        if(args.p_tipo === 'salida' && a) a.hora_salida = h;
        return { data:{ id, tipo:args.p_tipo, sin_conexion:!!args.p_sin_conexion }, error:null };
      },
    };
  } };
})();`;

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message.split('\n')[0]); }
}
function ok(c, msg) { if (!c) throw new Error(msg); }

(async () => {
  const servidor = http.createServer((req, res) => {
    if (req.url.startsWith('/checador.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(PAGINA));
    }
    res.writeHead(404); res.end();
  }).listen(0);
  const ORIGEN = 'http://127.0.0.1:' + servidor.address().port;

  const sistema = '/opt/pw-browsers/chromium';
  const navegador = await chromium.launch().catch(() =>
    chromium.launch({ executablePath: sistema, args: ['--headless', '--no-sandbox'] }));
  const contexto = await navegador.newContext({ serviceWorkers: 'block', permissions: [] });
  const page = await contexto.newPage();
  page.setDefaultTimeout(8000);
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  const avisosTelegram = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO });
    if (url.pathname === '/api/telegram-vincular') {
      avisosTelegram.push(JSON.parse(req.postData() || '{}'));
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"enviado":false}' });
    }
    if (url.origin === ORIGEN) return route.continue();
    return route.abort();
  });

  console.log('\nchecador: registro sin conexión');
  await page.goto(ORIGEN + '/checador.html');
  await page.waitForSelector('.trab-card');

  const checar = async (boton) => {
    await page.click('.trab-card');
    await page.fill('#m-nip', '1234');
    await page.click(`#m-botones button:has-text("${boton}")`);
  };
  const cola = () => page.evaluate(() => JSON.parse(localStorage.getItem('cl_checador_cola_v1') || '[]'));
  const estado = () => page.textContent('.trab-card .trab-status');

  await test('sin internet la entrada se guarda en el dispositivo', async () => {
    await contexto.setOffline(true);
    await checar('ENTRADA');
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Sin conexión'));
    const c = await cola();
    ok(c.length === 1 && c[0].tipo === 'entrada', 'cola: ' + JSON.stringify(c));
    ok(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(c[0].hora_dispositivo), 'hora original: ' + c[0].hora_dispositivo);
    ok(c[0].args.p_nip === '1234', 'conserva el NIP para validarlo en el servidor');
  });

  await test('la pantalla la muestra como hecha y avisa que está pendiente', async () => {
    ok(/Dentro (desde|\(retraso)/.test(await estado()), 'estado: ' + await estado());
    const aviso = await page.textContent('#conexion');
    ok(/Sin conexión/.test(aviso) && /Pendientes:\s*1/.test(aviso), 'aviso: ' + aviso);
  });

  await test('el refresco automático sin internet no borra el estado', async () => {
    await page.evaluate(() => { trabajadores = []; registrosHoy = {}; return cargarDatos(); });
    await page.waitForSelector('.trab-card');
    ok(/Dentro (desde|\(retraso)/.test(await estado()), 'estado tras refresco: ' + await estado());
  });

  await test('la salida también se encola, en orden', async () => {
    await checar('SALIDA');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('cl_checador_cola_v1') || '[]').length === 2);
    const c = await cola();
    ok(c[0].tipo === 'entrada' && c[1].tipo === 'salida', JSON.stringify(c.map(x => x.tipo)));
    ok(/Jornada completa/.test(await estado()), 'estado: ' + await estado());
  });

  await test('al volver internet se integran con p_sin_conexion y su hora original', async () => {
    const horas = (await cola()).map(x => x.hora_dispositivo);
    await page.evaluate(() => { window.__rpc = []; });
    await contexto.setOffline(false);
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('cl_checador_cola_v1') || '[]').length, null, { timeout: 8000 });
    const rpc = await page.evaluate(() => window.__rpc.filter(r => r.fn === 'registrar_marcacion'));
    ok(rpc.length === 2, 'llamadas: ' + rpc.length);
    ok(rpc.every(r => r.args.p_sin_conexion === true), 'sin la bandera');
    ok(rpc[0].args.p_tipo === 'entrada' && rpc[1].args.p_tipo === 'salida', 'orden');
    ok(rpc[0].args.p_hora_dispositivo === horas[0] && rpc[1].args.p_hora_dispositivo === horas[1], 'cambió la hora');
    const m = await page.evaluate(() => window.__db.marcaciones);
    ok(m.length === 2 && m.every(x => x.sin_conexion), 'marcaciones: ' + JSON.stringify(m));
  });

  await test('avisa por Telegram de cada checada integrada', async () => {
    await page.waitForTimeout(300);
    const n = avisosTelegram.filter(a => a.accion === 'notificar_marcacion').length;
    ok(n === 2, 'avisos: ' + JSON.stringify(avisosTelegram));
    ok(avisosTelegram.every(a => a.cliente_rfc === 'CLI010101AAA' && Number.isInteger(a.marcacion_id)), 'cuerpo del aviso');
  });

  await test('lo que el servidor rechaza se aparta para RH (no se pierde)', async () => {
    await page.evaluate(() => { window.__db.asistencias = []; window.__db.marcaciones = []; return cargarDatos(); });
    await contexto.setOffline(true);
    await checar('ENTRADA');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('cl_checador_cola_v1') || '[]').length === 1);
    await page.evaluate(() => { window.__modo.rechazar = true; });
    await contexto.setOffline(false);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('cl_checador_rechazadas_v1') || '[]').length === 1, null, { timeout: 8000 });
    ok(!(await cola()).length, 'quedó en la cola');
    const r = await page.evaluate(() => JSON.parse(localStorage.getItem('cl_checador_rechazadas_v1'))[0]);
    ok(/Secuencia/.test(r.motivo) && r.nombre === 'Ana López' && !('nip' in r) && !r.args, 'rechazada: ' + JSON.stringify(r));
    const aviso = await page.textContent('#conexion');
    ok(/no se pudieron integrar/.test(aviso), 'aviso: ' + aviso);
    await page.evaluate(() => { window.__modo.rechazar = false; localStorage.removeItem('cl_checador_rechazadas_v1'); pintarConexion(); });
  });

  await test('sin la migración nueva reintenta con la firma anterior', async () => {
    await page.evaluate(() => { window.__db.asistencias = []; window.__db.marcaciones = []; return cargarDatos(); });
    await contexto.setOffline(true);
    await checar('ENTRADA');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('cl_checador_cola_v1') || '[]').length === 1);
    await page.evaluate(() => { window.__modo.sinFirmaNueva = true; window.__rpc = []; });
    await contexto.setOffline(false);
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('cl_checador_cola_v1') || '[]').length, null, { timeout: 8000 });
    const rpc = await page.evaluate(() => window.__rpc.filter(r => r.fn === 'registrar_marcacion'));
    ok(rpc.length === 2 && rpc[0].args.p_sin_conexion === true && !('p_sin_conexion' in rpc[1].args), JSON.stringify(rpc.map(r => r.args)));
    await page.evaluate(() => { window.__modo.sinFirmaNueva = false; });
  });

  await test('con internet: llamada normal (sin bandera) y aviso por Telegram', async () => {
    await page.evaluate(() => { window.__db.asistencias = []; window.__db.marcaciones = []; window.__rpc = []; return cargarDatos(); });
    const antes = avisosTelegram.length;
    await checar('ENTRADA');
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Entrada registrada'));
    const rpc = await page.evaluate(() => window.__rpc.filter(r => r.fn === 'registrar_marcacion'));
    ok(rpc.length === 1 && !('p_sin_conexion' in rpc[0].args), JSON.stringify(rpc));
    await page.waitForTimeout(300);
    ok(avisosTelegram.length === antes + 1, 'sin aviso de Telegram');
    ok(!(await page.textContent('#conexion')).trim(), 'el aviso de conexión sigue visible');
  });

  await test('sin errores de JavaScript', async () => {
    ok(!errores.length, errores.join(' | '));
  });

  await navegador.close();
  servidor.close();
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
