// tests/corporativo.test.js — reglas del módulo de compliance corporativo
// (assets/js/portal/corporativo-reglas.js): capital y beneficiario controlador,
// quórum, convocatoria, calendario de obligaciones y formatos imprimibles.
//   node tests/corporativo.test.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require('../assets/js/portal/corporativo-reglas.js');

let fallos = 0, pasaron = 0;
function test(nombre, fn) {
  try { fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

const SA = { razon_social: 'Demo', tipo_sociedad: 'sa', capital_variable: true, fecha_constitucion: '2015-03-02',
  folio_mercantil: 'N-2015-001', capital_fijo: 50000, capital_variable_monto: 50000, valor_nominal: 100, cierre_ejercicio_mes: 12 };
const SOCIOS = [
  { id: 's1', nombre: 'Ana', tipo_persona: 'fisica', acciones: 600, rfc_socio: 'AAAA800101AAA', nacionalidad: 'Mexicana' },
  { id: 's2', nombre: 'Holding SA', tipo_persona: 'moral', acciones: 300, rfc_socio: 'HOL010101AAA', nacionalidad: 'Mexicana' },
  { id: 's3', nombre: 'Beto', tipo_persona: 'fisica', acciones: 100, rfc_socio: '', nacionalidad: 'Mexicana' },
];

// ── Capital ──
test('capital: porcentajes, beneficiario posible ≥15% y cadena para persona moral', () => {
  const c = R.corpCapital(SOCIOS, SA);
  assert.strictEqual(c.total, 1000);
  assert.deepStrictEqual(c.filas.map(f => [f.nombre, Math.round(f.pct), f.bc]), [['Ana', 60, 'posible'], ['Holding SA', 30, 'cadena'], ['Beto', 10, null]]);
  assert.deepStrictEqual(c.beneficiarios.map(b => b.nombre), ['Ana']);
  assert.ok(c.avisos.some(a => /sin RFC/.test(a)), 'avisa del socio sin RFC');
  assert.ok(!c.avisos.some(a => /no cuadran/.test(a)), '1000 acciones × $100 = $100,000: cuadra');
});
test('capital: avisa cuando las acciones no cuadran con capital / valor nominal', () => {
  const c = R.corpCapital(SOCIOS, Object.assign({}, SA, { valor_nominal: 1000 }));
  assert.ok(c.avisos.some(a => /no cuadran/.test(a)));
});
test('capital: S. de R.L. mide por aportación y respeta socios inactivos y marcados', () => {
  const c = R.corpCapital([
    { nombre: 'A', aportacion: 9000, tipo_persona: 'fisica' },
    { nombre: 'B', aportacion: 1000, tipo_persona: 'fisica', beneficiario_controlador: true },
    { nombre: 'C', aportacion: 5000, activo: false },
  ], { tipo_sociedad: 'srl' });
  assert.strictEqual(c.total, 10000);
  assert.deepStrictEqual(c.filas.map(f => f.bc), ['posible', 'marcado']);
});

// ── Quórum ──
const q = (o) => R.corpQuorum(Object.assign({ tipoSociedad: 'sa', tipoAsamblea: 'ordinaria', convocatoria: 'primera', total: 1000 }, o));
test('S.A. ordinaria 1ª: 50% instala (Art. 189); 49.9% no', () => {
  assert.strictEqual(q({ presentes: 500 }).instalada, true);
  assert.strictEqual(q({ presentes: 499 }).instalada, false);
  assert.strictEqual(q({ presentes: 500 }).fundamento, 'LGSM Art. 189');
  assert.strictEqual(q({ presentes: 500 }).votosNecesarios, 251);
});
test('S.A. ordinaria 2ª: cualquier número (Art. 191)', () => {
  const r = q({ presentes: 10, convocatoria: 'segunda' });
  assert.strictEqual(r.instalada, true); assert.strictEqual(r.fundamento, 'LGSM Art. 191');
});
test('S.A. extraordinaria 1ª: 75% instala y resuelve con la mitad del capital (Art. 190)', () => {
  assert.strictEqual(q({ tipoAsamblea: 'extraordinaria', presentes: 750 }).instalada, true);
  assert.strictEqual(q({ tipoAsamblea: 'extraordinaria', presentes: 749 }).instalada, false);
  assert.strictEqual(q({ tipoAsamblea: 'extraordinaria', presentes: 800 }).votosNecesarios, 500);
});
test('S.A. extraordinaria 2ª: requiere la mitad del capital', () => {
  assert.strictEqual(q({ tipoAsamblea: 'extraordinaria', convocatoria: 'segunda', presentes: 499 }).instalada, false);
  assert.strictEqual(q({ tipoAsamblea: 'extraordinaria', convocatoria: 'segunda', presentes: 500 }).instalada, true);
});
test('totalitaria: solo con 100% (Art. 188); unánime fuera de asamblea (Art. 178)', () => {
  assert.strictEqual(q({ convocatoria: 'totalitaria', presentes: 999 }).instalada, false);
  assert.strictEqual(q({ convocatoria: 'totalitaria', presentes: 1000 }).instalada, true);
  assert.strictEqual(q({ convocatoria: 'unanime_fuera', presentes: 1000 }).fundamento, 'LGSM Art. 178');
});
test('S. de R.L.: mitad del capital (Art. 77) y 3/4 para modificar el contrato (Art. 83)', () => {
  assert.strictEqual(q({ tipoSociedad: 'srl', presentes: 500 }).instalada, true);
  assert.strictEqual(q({ tipoSociedad: 'srl', tipoAsamblea: 'extraordinaria', presentes: 700 }).instalada, false);
  assert.strictEqual(q({ tipoSociedad: 'srl', tipoAsamblea: 'extraordinaria', presentes: 750 }).fundamento, 'LGSM Art. 83');
});
test('SAS y civiles: remiten a estatutos (instalada = null)', () => {
  assert.strictEqual(q({ tipoSociedad: 'sas', presentes: 900 }).instalada, null);
  assert.strictEqual(q({ tipoSociedad: 'ac', presentes: 900 }).instalada, null);
});
test('consejo: mitad de los consejeros (Art. 143)', () => {
  assert.strictEqual(q({ tipoAsamblea: 'consejo', total: 5, presentes: 2 }).instalada, false);
  assert.strictEqual(q({ tipoAsamblea: 'consejo', total: 5, presentes: 3 }).instalada, true);
});

// ── Convocatoria ──
test('S.A.: 15 días (Art. 186); 14 días es insuficiente', () => {
  const ok = R.corpRevisarConvocatoria(SA, { tipo: 'ordinaria', fecha: '2026-04-20', convocatoria_fecha: '2026-04-05' });
  assert.strictEqual(ok.ok, true); assert.strictEqual(ok.dias, 15); assert.strictEqual(ok.certeza, 'ley');
  const mal = R.corpRevisarConvocatoria(SA, { tipo: 'ordinaria', fecha: '2026-04-20', convocatoria_fecha: '2026-04-06' });
  assert.strictEqual(mal.ok, false);
  assert.strictEqual(R.corpRevisarConvocatoria(SA, { tipo: 'ordinaria', fecha: '2026-04-20' }).fechaLimite, '2026-04-05');
});
test('estatutos mandan sobre la regla supletoria; totalitaria no requiere convocatoria', () => {
  const r = R.corpRevisarConvocatoria(Object.assign({}, SA, { dias_convocatoria: 20 }), { tipo: 'ordinaria', fecha: '2026-04-20', convocatoria_fecha: '2026-04-05' });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.certeza, 'estatutos');
  assert.strictEqual(R.corpRevisarConvocatoria(SA, { tipo: 'ordinaria', convocatoria: 'totalitaria' }).aplica, false);
});
test('SAS: días hábiles de referencia; la fecha límite deja ese número de días hábiles', () => {
  const sas = { tipo_sociedad: 'sas' };
  const r = R.corpRevisarConvocatoria(sas, { tipo: 'ordinaria', fecha: '2026-12-18' });   // viernes
  assert.strictEqual(r.certeza, 'referencia');
  assert.strictEqual(R.corpDiasHabilesEntre(r.fechaLimite, '2026-12-18'), 5);
  assert.strictEqual(R.corpDiasHabilesEntre(R.corpSumarDias(r.fechaLimite, 1), '2026-12-18') < 5, true);
});

// ── Obligaciones ──
const HOY = '2026-12-09';
const base = { sociedad: SA, socios: SOCIOS, hoy: HOY,
  cargos: [{ id: 'c1', nombre: 'Ana', cargo: 'administrador_unico', vigente: true }, { id: 'c2', nombre: 'Luis', cargo: 'comisario', vigente: true }] };
const ob = (extra) => R.corpObligaciones(Object.assign({}, base, extra));
const por = (lista, clave) => lista.find(o => o.clave === clave);
test('asamblea anual del ejercicio anterior: vencida si no se celebró, cumplida si sí', () => {
  assert.strictEqual(por(ob(), 'asamblea_anual:2025').estado, 'vencida');
  assert.strictEqual(por(ob(), 'asamblea_anual:2025').vence, '2026-04-30');
  const conAsamblea = ob({ asambleas: [{ id: 'a1', tipo: 'ordinaria_anual', fecha: '2026-04-10', estado: 'celebrada', en_libro: true }] });
  assert.strictEqual(por(conAsamblea, 'asamblea_anual:2025').estado, 'cumplida');
  assert.strictEqual(por(conAsamblea, 'asamblea_anual:2026').estado, 'pendiente');
});
test('cierre de ejercicio en junio: vence a fin de octubre', () => {
  const r = R.corpObligaciones(Object.assign({}, base, { sociedad: Object.assign({}, SA, { cierre_ejercicio_mes: 6 }) }));
  assert.strictEqual(por(r, 'asamblea_anual:2026').vence, '2026-10-31');
});
test('marcar como cumplida desde corp_cumplimiento', () => {
  const r = ob({ cumplimiento: [{ clave: 'asamblea_anual:2025', cumplido_fecha: '2026-04-28' }] });
  assert.strictEqual(por(r, 'asamblea_anual:2025').estado, 'cumplida');
});
test('acta extraordinaria: libro, protocolización e inscripción', () => {
  const r = ob({ asambleas: [{ id: 'x', tipo: 'extraordinaria', fecha: '2026-06-01', estado: 'celebrada' }] });
  assert.ok(por(r, 'libro:x')); assert.strictEqual(por(r, 'protocolizar:x').estado, 'vencida'); assert.ok(por(r, 'rpc_acta:x'));
  const lista = ob({ asambleas: [{ id: 'x', tipo: 'extraordinaria', fecha: '2026-06-01', estado: 'celebrada', en_libro: true, protocolizada: true, inscrita_rpc: true }] });
  assert.ok(!por(lista, 'libro:x') && !por(lista, 'protocolizar:x') && !por(lista, 'rpc_acta:x'));
});
test('poderes: vencido, por vencer e inscripción del poder general', () => {
  const r = ob({ poderes: [
    { id: 'p1', apoderado: 'Uno', facultades: ['pleitos_cobranzas'], vigencia_hasta: '2026-11-30' },
    { id: 'p2', apoderado: 'Dos', facultades: ['especial'], vigencia_hasta: '2027-01-15', inscrito_rpc: true },
    { id: 'p3', apoderado: 'Tres', facultades: ['dominio'], revocado: true, fecha_revocacion: '2026-10-01' },
  ] });
  assert.strictEqual(por(r, 'poder_vigencia:p1').estado, 'vencida');
  assert.strictEqual(por(r, 'poder_vigencia:p2').estado, 'proxima');
  assert.ok(por(r, 'poder_rpc:p1')); assert.ok(!por(r, 'poder_rpc:p2'));
  assert.ok(por(r, 'revocacion_rpc:p3')); assert.ok(!por(r, 'poder_vigencia:p3'));
});
test('movimientos de socios: aviso al SAT (30 días) y beneficiario controlador (15); anulados no cuentan', () => {
  const r = ob({ movimientos: [
    { id: 7, tipo: 'transmision', fecha: '2026-11-20' },
    { id: 8, tipo: 'transmision', fecha: '2026-11-25' }, { id: 9, tipo: 'anulacion', anula_id: 8, fecha: '2026-11-26' },
  ] });
  assert.strictEqual(por(r, 'aviso_socios:7').vence, '2026-12-20');
  assert.strictEqual(por(r, 'aviso_socios:7').estado, 'proxima');
  assert.strictEqual(por(r, 'bc:7').vence, '2026-12-05');
  assert.strictEqual(por(r, 'bc:7').estado, 'vencida');
  assert.ok(!por(r, 'aviso_socios:8'));
});
test('libros, comisario, beneficiario y extranjeros', () => {
  const r = R.corpObligaciones({ hoy: HOY, sociedad: Object.assign({}, SA, { organo_administracion: 'consejo', clausula_extranjeros: 'exclusion' }),
    socios: [{ nombre: 'Foreign LLC', tipo_persona: 'moral', acciones: 100, nacionalidad: 'Estadounidense' }], cargos: [] });
  for (const k of ['libro_actas', 'libro_acciones', 'libro_variaciones', 'libro_consejo', 'comisario', 'administracion', 'bc_identificar', 'bc_cadena', 'clausula_exclusion', 'rnie']) {
    assert.ok(por(r, k), 'falta ' + k);
  }
  const s = R.corpSemaforo(r);
  assert.strictEqual(s.color, 'rojo');
});
test('SAS: informe anual en marzo; S. de R.L.: asamblea de socios en el año', () => {
  const sas = R.corpObligaciones({ hoy: HOY, sociedad: { tipo_sociedad: 'sas', fecha_constitucion: '2020-01-01' } });
  assert.strictEqual(por(sas, 'sas_informe:2025').vence, '2026-03-31');
  const srl = R.corpObligaciones({ hoy: HOY, sociedad: { tipo_sociedad: 'srl' } });
  assert.strictEqual(por(srl, 'asamblea_socios:2026').estado, 'proxima');
  assert.ok(por(srl, 'libro_socios'));
});
test('no pide la asamblea de un ejercicio anterior a la constitución', () => {
  const r = R.corpObligaciones({ hoy: HOY, sociedad: Object.assign({}, SA, { fecha_constitucion: '2026-02-01' }) });
  assert.ok(!por(r, 'asamblea_anual:2025')); assert.ok(por(r, 'asamblea_anual:2026'));
});

// ── Formatos ──
test('acta: escapa HTML, quita el sufijo de sucursal y avisa si no hay quórum', () => {
  const html = R.corpDocActa(Object.assign({}, SA, { razon_social: 'Demo <script>' }),
    { tipo: 'extraordinaria', fecha: '2026-12-01', convocatoria: 'primera', acciones_presentes: 600, acciones_totales: 1000, orden_del_dia: '1. Aumento de capital\n2. Delegado' },
    SOCIOS, 'AAA010101AAA-S02');
  assert.ok(!html.includes('<script>')); assert.ok(html.includes('Demo &lt;script&gt;'));
  assert.ok(html.includes('RFC AAA010101AAA<') || html.includes('RFC AAA010101AAA '));
  assert.ok(!html.includes('-S02'));
  assert.ok(html.includes('no se reúne el quórum'));
  assert.ok(html.includes('delegado especial'));
  assert.ok(html.includes('Aumento de capital'));
});
test('convocatoria, lista, resoluciones y libro generan HTML con los datos', () => {
  const a = { tipo: 'ordinaria_anual', fecha: '2026-04-20', convocatoria_fecha: '2026-04-01', hora: '10:00', orden_del_dia: 'Estados financieros' };
  assert.ok(R.corpDocConvocatoria(SA, a, 'AAA').includes('Estados financieros'));
  assert.ok(R.corpDocConvocatoria(SA, a, 'AAA').includes('LGSM Art. 186'));
  const lista = R.corpDocListaAsistencia(SA, a, SOCIOS, 'AAA');
  assert.ok(lista.includes('Holding SA') && lista.includes('100.00'));
  assert.ok(R.corpDocResolucionesUnanimes(SA, a, SOCIOS, 'AAA').includes('artículo 178'));
  const libro = R.corpDocLibroRegistro(SA, [{ id: 1, fecha: '2026-01-01', tipo: 'transmision', socio_origen: 'Ana', socio_destino: 'Beto', acciones: 10 }, { id: 2, fecha: '2026-01-02', tipo: 'anulacion', anula_id: 1, notas: 'Error de captura' }], 'AAA');
  assert.ok(libro.includes('class="anulado"') && libro.includes('Anulación de #1'));
});

// ── Integración con el portal ──
const RAIZ = path.join(__dirname, '..');
test('catálogo de módulos: corporativo existe y viene apagado por omisión', () => {
  const { MODULOS } = require('../netlify/functions/_modulos.js');
  const m = MODULOS.find(x => x.clave === 'corporativo');
  assert.ok(m, 'falta en _modulos.js'); assert.strictEqual(m.default, false);
});
test('portal: entrada de menú oculta, panel y scripts', () => {
  const html = fs.readFileSync(path.join(RAIZ, 'portal-cliente.html'), 'utf8');
  // Desde dic 2026 cada apartado tiene su entrada (menú agrupado por módulo), todas ocultas por omisión
  const entradas = [...html.matchAll(/<div class="nav-item" data-modulo="corporativo" data-corp="(\w+)" hidden onclick="menuCorp\('\1'\)">/g)].map(m => m[1]);
  assert.deepStrictEqual(entradas, ['resumen', 'sociedad', 'socios', 'organos', 'asambleas', 'escrituras', 'libro']);
  assert.ok(html.includes('id="panel-corporativo"'));
  const pos = (f) => html.indexOf('<script src="' + f + '?v=');
  const iR = pos('assets/js/portal/corporativo-reglas.js'), iC = pos('assets/js/portal/corporativo.js'), iA = pos('assets/js/portal-app.js');
  assert.ok(iR > 0 && iR < iC && iC < iA, 'orden: reglas → corporativo → portal-app');
});
test('migración: RLS en todas las tablas, movimientos solo-agregar, bucket sin UPDATE/DELETE', () => {
  const sql = fs.readFileSync(path.join(RAIZ, 'supabase/migrations/20261210000000_compliance_corporativo.sql'), 'utf8');
  for (const t of ['corp_sociedad', 'corp_socios', 'corp_cargos', 'corp_documentos', 'corp_poderes', 'corp_asambleas', 'corp_cumplimiento']) {
    assert.ok(sql.includes(`'${t}'`), 'falta ' + t + ' en el bloque de RLS');
    assert.ok(new RegExp(`CREATE TABLE IF NOT EXISTS ${t} \\(`).test(sql));
  }
  assert.ok(/ALTER TABLE corp_movimientos ENABLE ROW LEVEL SECURITY/.test(sql));
  assert.ok(/ALTER TABLE corp_bitacora ENABLE ROW LEVEL SECURITY/.test(sql));
  assert.ok(!/ON corp_movimientos FOR (UPDATE|DELETE)/.test(sql));
  assert.ok(/trg_corp_mov_inmutable BEFORE UPDATE OR DELETE/.test(sql));
  assert.ok(!/"corporativo_(update|delete)"/.test(sql));
  assert.ok(/fn_puede_operar_cliente\(\(storage\.foldername\(name\)\)\[1\]\)/.test(sql));
});

console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
process.exit(fallos ? 1 : 0);
