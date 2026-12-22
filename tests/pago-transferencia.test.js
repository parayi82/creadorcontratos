// tests/pago-transferencia.test.js
//
// Pago por transferencia SPEI a la CLABE de ClickLaboral: reglas compartidas,
// la función con Supabase simulado (alta, comprobante, mensualidad, admin) y
// la migración.
//   node tests/pago-transferencia.test.js

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PT = require('../assets/js/pago-transferencia');
const B = require('./_pagos-transferencia-backend');

let fallos = 0, pasaron = 0;
const pendientes = [];
function test(nombre, fn) { pendientes.push([nombre, fn]); }

const ADMIN = { id: 'aaaaaaaa-0000-4000-8000-00000000000a', email: 'admin@x.mx', user_metadata: { role: 'admin' }, app_metadata: { role: 'admin' } };
const DATOS = { accion: 'alta', plan: 'pyme', empresa: 'SALUD Y CUIDADOS SA DE CV', rfc: 'SCM160921P7A', email: 'rh@salud.mx', contacto: 'Laura Pérez' };
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
const b64 = (buf) => buf.toString('base64');

test('la CLABE configurada es válida (dígito verificador) y es de Santander', () => {
  assert.ok(PT.validarClabe(PT.CUENTA.clabe));
  assert.strictEqual(PT.CUENTA.clabe.slice(0, 3), '014');
  assert.strictEqual(PT.CUENTA.banco, 'Santander');
  assert.ok(!PT.validarClabe('014320605848268240'));
  assert.ok(!PT.validarClabe('01432060584826824'));
  assert.strictEqual(PT.formatoClabe(PT.CUENTA.clabe), '014 320 60584826824 3');
  assert.ok(PT.concepto('1234567').length <= 40);
  assert.strictEqual(PT.tipoComprobante(Buffer.from('%PDF-1.4')), 'application/pdf');
  assert.strictEqual(PT.tipoComprobante(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.strictEqual(PT.tipoComprobante(Buffer.from('<html>')), null);
});

test('alta sin sesión: referencia de 7 dígitos, monto del plan, aviso al admin', async () => {
  B.reiniciar();
  const r = await B.llamar(null, DATOS);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(PT.validarReferencia(r.body.pago.referencia));
  assert.strictEqual(r.body.pago.monto, 1999);
  assert.strictEqual(r.body.pago.estado, 'pendiente');
  assert.strictEqual(r.body.cuenta.clabe, PT.CUENTA.clabe);
  assert.strictEqual(r.body.concepto, 'CLICKLABORAL ' + r.body.pago.referencia);
  assert.strictEqual(B.DB.pagos_transferencia.length, 1);
  assert.strictEqual(B.DB.pagos_transferencia[0].ip, '10.0.0.9');
  assert.ok(!('ip' in r.body.pago) && !('email' in r.body.pago), 'no regresa datos internos');
});

test('alta: el mismo RFC y correo recibe la misma referencia; otro correo, 409', async () => {
  B.reiniciar();
  const a = await B.llamar(null, DATOS);
  const b = await B.llamar(null, { ...DATOS, email: 'RH@salud.mx' });
  assert.strictEqual(b.status, 200);
  assert.strictEqual(b.body.pago.referencia, a.body.pago.referencia);
  assert.strictEqual(b.body.ya_existia, true);
  const c = await B.llamar(null, { ...DATOS, email: 'otro@x.mx' });
  assert.strictEqual(c.status, 409);
  assert.strictEqual(B.DB.pagos_transferencia.length, 1);
});

test('alta: valida plan, RFC, correo y largos; plan anterior no; empresa con cuenta, 409', async () => {
  B.reiniciar();
  assert.strictEqual((await B.llamar(null, { ...DATOS, plan: 'estandar' })).status, 400);
  assert.strictEqual((await B.llamar(null, { ...DATOS, rfc: 'NO-ES-RFC' })).status, 400);
  assert.strictEqual((await B.llamar(null, { ...DATOS, email: 'x' })).status, 400);
  assert.strictEqual((await B.llamar(null, { ...DATOS, empresa: 'x'.repeat(201) })).status, 400);
  B.DB.clientes_billing.push({ rfc: DATOS.rfc, auth_user_id: 'u1' });
  const r = await B.llamar(null, DATOS);
  assert.strictEqual(r.status, 409);
  assert.ok(/ya tiene cuenta/.test(r.body.error));
  assert.strictEqual(B.DB.pagos_transferencia.length, 0);
});

test('comprobante: solo con la referencia y el correo del alta, una vez, PDF/JPG/PNG', async () => {
  B.reiniciar();
  const { body } = await B.llamar(null, DATOS);
  const ref = body.pago.referencia;
  assert.strictEqual((await B.llamar(null, { accion: 'comprobante', referencia: ref, email: 'otro@x.mx', comprobante_base64: b64(B.pdfFalso()) })).status, 404);
  assert.strictEqual((await B.llamar(null, { accion: 'comprobante', referencia: ref, email: DATOS.email, comprobante_base64: b64(Buffer.alloc(3000, 0x41)) })).status, 400);
  assert.strictEqual((await B.llamar(null, { accion: 'comprobante', referencia: ref, email: DATOS.email, comprobante_base64: b64(B.pdfFalso(PT.MAX_COMPROBANTE_BYTES + 10)) })).status, 400);
  const ok = await B.llamar(null, { accion: 'comprobante', referencia: ref, email: DATOS.email, comprobante_base64: b64(B.pdfFalso()) });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual(ok.body.pago.tiene_comprobante, true);
  const fila = B.DB.pagos_transferencia[0];
  assert.ok(fila.comprobante_path.startsWith(ref + '/') && fila.comprobante_path.endsWith('.pdf'));
  assert.ok(/^[0-9a-f]{64}$/.test(fila.comprobante_sha256));
  assert.strictEqual(B.STORAGE.size, 1);
  const otra = await B.llamar(null, { accion: 'comprobante', referencia: ref, email: DATOS.email, comprobante_base64: b64(B.pdfFalso()) });
  assert.strictEqual(otra.status, 409);
  assert.strictEqual(B.STORAGE.size, 1, 'no deja archivos sueltos');
});

test('mensualidad con sesión: monto de la cuenta, solo su RFC, lista sus pagos', async () => {
  B.reiniciar();
  const cliente = { id: 'cccccccc-0000-4000-8000-000000000001', email: 'aev210902887@clicklaboral.mx',
    user_metadata: { rfc: 'AEV210902887', plan: 'plan mediana', empresa: 'AUTO EXPRESS', email_contacto: 'pagos@ae.mx' } };
  assert.strictEqual((await B.llamar(null, { accion: 'mensualidad', rfc: 'AEV210902887' })).status, 401);
  assert.strictEqual((await B.llamar(cliente, { accion: 'mensualidad', rfc: 'OTRO010101AB1' })).status, 403);
  const r = await B.llamar(cliente, { accion: 'mensualidad', rfc: 'AEV210902887', comprobante_base64: b64(B.pdfFalso()) });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.pago.monto, 4499);
  assert.strictEqual(r.body.pago.tipo, 'mensualidad');
  assert.strictEqual(r.body.pago.tiene_comprobante, true);
  assert.strictEqual(B.DB.pagos_transferencia[0].email, 'pagos@ae.mx');
  assert.strictEqual(B.DB.pagos_transferencia[0].registrado_por, cliente.id);
  // cuota personalizada manda sobre el catálogo
  cliente.user_metadata.cuota = 3200;
  const r2 = await B.llamar(cliente, { accion: 'mensualidad', rfc: 'AEV210902887' });
  assert.strictEqual(r2.body.pago.monto, 3200);
  const lista = await B.llamar(cliente, { accion: 'mis_pagos', rfc: 'AEV210902887' });
  assert.strictEqual(lista.status, 200);
  assert.strictEqual(lista.body.pagos.length, 2);
  assert.ok(!('nota' in lista.body.pagos[0]) && !('ip' in lista.body.pagos[0]));
  // Con sesión sube el comprobante de su propio pago sin correo
  const c = await B.llamar(cliente, { accion: 'comprobante', referencia: r2.body.pago.referencia, comprobante_base64: b64(B.pdfFalso()) });
  assert.strictEqual(c.status, 200);
});

test('solo el admin lista, ve comprobantes, confirma y rechaza', async () => {
  B.reiniciar();
  const cliente = { id: 'c2', email: 'x@x.mx', user_metadata: { rfc: DATOS.rfc } };
  for (const accion of ['admin_listar', 'admin_confirmar', 'admin_rechazar', 'admin_comprobante']) {
    assert.strictEqual((await B.llamar(null, { accion })).status, 401, accion);
    assert.strictEqual((await B.llamar(cliente, { accion })).status, 403, accion);
  }
  // el cliente no puede escalar escribiendo role en user_metadata si app_metadata ya manda
  const tramposo = { id: 'c3', email: 'y@x.mx', user_metadata: { rfc: DATOS.rfc, role: 'admin' }, app_metadata: { rfc: DATOS.rfc } };
  assert.strictEqual((await B.llamar(tramposo, { accion: 'admin_listar' })).status, 403);
});

test('confirmar un alta crea la cuenta, manda la bienvenida y anota la cuenta en el pago', async () => {
  B.reiniciar();
  process.env.RESEND_API_KEY = 'prueba';
  const { body } = await B.llamar(null, DATOS);
  B.CORREOS.length = 0;
  const lista = await B.llamar(ADMIN, { accion: 'admin_listar' });
  assert.strictEqual(lista.body.pendientes, 1);
  const id = lista.body.pagos[0].id;
  assert.strictEqual(lista.body.pagos[0].referencia, body.pago.referencia);
  // validaciones
  assert.strictEqual((await B.llamar(ADMIN, { accion: 'admin_confirmar', id, monto_recibido: 0, fecha_pago: hoy() })).status, 400);
  assert.strictEqual((await B.llamar(ADMIN, { accion: 'admin_confirmar', id, monto_recibido: 1999, fecha_pago: '2999-01-01' })).status, 400);
  assert.strictEqual((await B.llamar(ADMIN, { accion: 'admin_confirmar', id, monto_recibido: 1999, fecha_pago: hoy(), clave_rastreo: '<script>' })).status, 400);
  const r = await B.llamar(ADMIN, { accion: 'admin_confirmar', id, monto_recibido: 1999, fecha_pago: hoy(), clave_rastreo: 'MBAN01002612220001' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.cuenta_creada, true);
  assert.strictEqual(r.body.cuenta_activada, true);
  assert.strictEqual(r.body.correo_enviado, true);
  assert.strictEqual(r.body.credenciales, null, 'con correo no regresa la contraseña');
  const u = [...B.USUARIOS.values()][0];
  assert.strictEqual(u.email, 'scm160921p7a@clicklaboral.mx');
  assert.strictEqual(u.app_metadata.rfc, DATOS.rfc);
  assert.strictEqual(u.app_metadata.suscripcion_activa, true);
  assert.strictEqual(u.user_metadata.metodo_pago, 'transferencia');
  assert.strictEqual(B.DB.clientes_billing[0].auth_user_id, u.id, 'el alta queda en clientes_billing');
  assert.strictEqual(B.DB.pagos_transferencia[0].auth_user_id, u.id);
  assert.strictEqual(B.DB.pagos_transferencia[0].estado, 'confirmado');
  assert.ok(B.CORREOS.some((c) => c.to[0] === DATOS.email), 'bienvenida al cliente');
  // ya no se puede confirmar ni rechazar otra vez
  assert.strictEqual((await B.llamar(ADMIN, { accion: 'admin_confirmar', id, monto_recibido: 1999, fecha_pago: hoy() })).status, 409);
  assert.strictEqual((await B.llamar(ADMIN, { accion: 'admin_rechazar', id, motivo: 'no llegó nada' })).status, 409);
  delete process.env.RESEND_API_KEY;
});

test('sin correo configurado, el admin recibe usuario y contraseña para dárselos al cliente', async () => {
  B.reiniciar();
  delete process.env.RESEND_API_KEY;
  await B.llamar(null, DATOS);
  const id = B.DB.pagos_transferencia[0].id;
  const r = await B.llamar(ADMIN, { accion: 'admin_confirmar', id, monto_recibido: 1999, fecha_pago: hoy() });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.correo_enviado, false);
  assert.strictEqual(r.body.credenciales.email, 'scm160921p7a@clicklaboral.mx');
  const u = [...B.USUARIOS.values()][0];
  assert.strictEqual(u.password, r.body.credenciales.password);
});

test('si la cuenta ya existía en Auth pero no en clientes_billing, no manda una contraseña falsa', async () => {
  B.reiniciar();
  B.USUARIOS.set('viejo', { id: 'viejo', email: 'scm160921p7a@clicklaboral.mx', user_metadata: {}, app_metadata: {} });
  await B.llamar(null, DATOS);
  const id = B.DB.pagos_transferencia[0].id;
  const r = await B.llamar(ADMIN, { accion: 'admin_confirmar', id, monto_recibido: 1999, fecha_pago: hoy() });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.cuenta_creada, false);
  assert.strictEqual(r.body.credenciales, null);
  assert.ok(/no se pudo crear el acceso/.test(r.body.aviso));
  assert.strictEqual(B.DB.pagos_transferencia[0].estado, 'confirmado', 'el pago queda confirmado de todos modos');
});

test('confirmar una mensualidad reactiva la cuenta y avisa al cliente; rechazar pide motivo', async () => {
  B.reiniciar();
  process.env.RESEND_API_KEY = 'prueba';
  const u = { id: 'dddddddd-0000-4000-8000-000000000001', email: 'aev210902887@clicklaboral.mx',
    user_metadata: { rfc: 'AEV210902887', plan: 'plan pyme', empresa: 'AUTO EXPRESS', email_contacto: 'pagos@ae.mx', suspendida_por_pago: true, suscripcion_activa: false },
    app_metadata: { rfc: 'AEV210902887', plan: 'plan pyme', suspendida_por_pago: true, suscripcion_activa: false } };
  B.USUARIOS.set(u.id, u);
  B.DB.clientes_billing.push({ rfc: 'AEV210902887', auth_user_id: u.id });
  await B.llamar(u, { accion: 'mensualidad', rfc: 'AEV210902887' });
  await B.llamar(u, { accion: 'mensualidad', rfc: 'AEV210902887' });
  const [p1, p2] = B.DB.pagos_transferencia;
  B.CORREOS.length = 0;
  const r = await B.llamar(ADMIN, { accion: 'admin_confirmar', id: p1.id, monto_recibido: 1999, fecha_pago: hoy() });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.cuenta_creada, false);
  assert.strictEqual(r.body.cuenta_activada, true);
  assert.strictEqual(u.app_metadata.suscripcion_activa, true);
  assert.strictEqual(u.app_metadata.suspendida_por_pago, false);
  assert.ok(B.CORREOS.some((c) => c.to[0] === 'pagos@ae.mx' && /Recibimos su pago/.test(c.subject)));
  assert.strictEqual((await B.llamar(ADMIN, { accion: 'admin_rechazar', id: p2.id, motivo: 'no' })).status, 400);
  const rr = await B.llamar(ADMIN, { accion: 'admin_rechazar', id: p2.id, motivo: 'No aparece en el estado de cuenta' });
  assert.strictEqual(rr.status, 200);
  assert.strictEqual(B.DB.pagos_transferencia[1].estado, 'rechazado');
  assert.ok(B.CORREOS.some((c) => /No pudimos confirmar/.test(c.subject)));
  // el cliente ve el motivo
  const lista = await B.llamar(u, { accion: 'mis_pagos', rfc: 'AEV210902887' });
  assert.ok(lista.body.pagos.some((p) => p.motivo_rechazo === 'No aparece en el estado de cuenta'));
  delete process.env.RESEND_API_KEY;
});

test('admin_comprobante da una liga de 5 minutos; sin comprobante, 404', async () => {
  B.reiniciar();
  await B.llamar(null, { ...DATOS, comprobante_base64: b64(B.pdfFalso()) });
  await B.llamar(null, { ...DATOS, rfc: 'OTR010101AB1', email: 'o@x.mx' });
  const [con, sin] = B.DB.pagos_transferencia;
  const r = await B.llamar(ADMIN, { accion: 'admin_comprobante', id: con.id });
  assert.strictEqual(r.status, 200);
  assert.ok(/exp=300/.test(r.body.url));
  assert.strictEqual((await B.llamar(ADMIN, { accion: 'admin_comprobante', id: sin.id })).status, 404);
  const lista = await B.llamar(ADMIN, { accion: 'admin_listar', estado: 'todos' });
  assert.ok(lista.body.pagos.every((p) => !('comprobante_path' in p) && !('ip' in p)));
});

test('sin la migración: el checkout responde 503 con mensaje claro y el admin ve el aviso', async () => {
  B.reiniciar();
  B.estado.sinTabla = true;
  const r = await B.llamar(null, DATOS);
  assert.strictEqual(r.status, 503);
  assert.ok(/WhatsApp/.test(r.body.error));
  const l = await B.llamar(ADMIN, { accion: 'admin_listar' });
  assert.strictEqual(l.status, 200);
  assert.strictEqual(l.body.sin_migracion, true);
});

test('límites: cuerpo grande 413, método 405, intentos de alta 429; los errores no exponen detalles', async () => {
  B.reiniciar();
  assert.strictEqual((await B.llamar(null, 'x'.repeat(4.6 * 1024 * 1024))).status, 413);
  const r = await B.silencio(() => B.handler({ httpMethod: 'GET', headers: { origin: 'https://clicklaboral.mx' }, body: '' }));
  assert.strictEqual(r.statusCode, 405);
  B.estado.limitar = ['pago-transferencia-alta'];
  assert.strictEqual((await B.llamar(null, DATOS)).status, 429);
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'netlify/functions/pago-transferencia.js'), 'utf8');
  assert.ok(!/e\.message|error\.message\s*\}/.test(fuente.replace(/\(e && e\.message\)/g, '')), 'no regresa e.message');
});

test('la migración: RLS sin políticas, solo-agregar, guard y verificación', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations/20261222100000_pagos_transferencia.sql'), 'utf8');
  assert.ok(/ENABLE ROW LEVEL SECURITY/.test(sql));
  assert.ok(!/CREATE POLICY/i.test(sql));
  assert.ok(/REVOKE ALL ON public\.pagos_transferencia FROM anon, authenticated/.test(sql));
  assert.ok(/BEFORE INSERT OR UPDATE OR DELETE ON public\.pagos_transferencia/.test(sql));
  assert.ok(/BEFORE TRUNCATE ON public\.pagos_transferencia_bitacora/.test(sql));
  assert.ok(/ux_pagos_transferencia_alta_pendiente/.test(sql));
  assert.ok(/'comprobantes-pago', 'comprobantes-pago', false, 3145728/.test(sql));
  assert.ok(/Espera: true \| true \| 0 \| 5 \| 1 \| false/.test(sql));
  assert.ok((sql.match(/CREATE TRIGGER/g) || []).length === 5);
});

test('la página de pago, el portal y el dashboard usan la misma cuenta', () => {
  const raiz = path.join(__dirname, '..');
  const checkout = fs.readFileSync(path.join(raiz, 'checkout.html'), 'utf8');
  assert.ok(checkout.includes('assets/js/pago-transferencia.js'));
  assert.ok(checkout.includes("accion: 'alta'"));
  assert.ok(!checkout.includes("fetch('/api/crear-checkout-spei'"), 'el checkout ya no usa la CLABE de Stripe');
  for (const f of ['checkout.html', 'portal-cliente.html', 'dashboard-compliance.html']) {
    const h = fs.readFileSync(path.join(raiz, f), 'utf8');
    assert.ok(!h.includes(PT.CUENTA.clabe), f + ' no repite la CLABE: la toma de pago-transferencia.js');
  }
  assert.ok(fs.readFileSync(path.join(raiz, 'netlify.toml'), 'utf8').includes('"assets/js/pago-transferencia.js"'));
});

(async () => {
  console.log('\npago por transferencia');
  for (const [nombre, fn] of pendientes) {
    try { await fn(); pasaron++; console.log('  ✓', nombre); }
    catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.stack || e.message).split('\n').slice(0, 4).join('\n      ')); }
  }
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
