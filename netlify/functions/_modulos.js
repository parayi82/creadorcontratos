// netlify/functions/_modulos.js
//
// Catálogo de módulos del portal del cliente que el admin puede encender o
// apagar por cliente (o por sucursal: cada sucursal es su propia clave
// cliente_rfc). Es la única fuente de verdad: el portal y el admin reciben
// este catálogo desde /.netlify/functions/modulos-cliente.
//
// En la tabla cliente_modulos solo se guardan los cambios hechos por el
// admin; lo que no tiene renglón toma el valor `default` de aquí.
// Para agregar un módulo nuevo: agrégalo aquí (default false si solo
// algunos clientes lo tendrán) y ponle data-modulo="<clave>" a su entrada
// del menú en portal-cliente.html.

'use strict';

const MODULOS = [
  { clave: 'simulador',        nombre: 'Simulador de riesgo',         grupo: 'Mi empresa', default: true },
  { clave: 'contratos_sector', nombre: 'Contratos por sector',        grupo: 'Mi empresa', default: true },
  { clave: 'reportes',         nombre: 'Reportes gerenciales',        grupo: 'Mi empresa', default: true },
  { clave: 'firmas',           nombre: 'Mis firmas',                  grupo: 'Mi empresa', default: true },
  { clave: 'compliance',       nombre: 'Mi compliance',               grupo: 'Mi empresa', default: true },
  { clave: 'alertas',          nombre: 'Alertas',                     grupo: 'Mi empresa', default: true },
  { clave: 'comisiones',       nombre: 'Comisiones mixtas',           grupo: 'Mi empresa', default: true },
  { clave: 'nom035',           nombre: 'NOM-035',                     grupo: 'Mi empresa', default: true },
  { clave: 'nomtransporte',    nombre: 'NOM transporte',              grupo: 'Mi empresa', default: false },
  { clave: 'corporativo',      nombre: 'Compliance corporativo',      grupo: 'Mi empresa', default: false },
  { clave: 'historial',        nombre: 'Historial de plantilla',      grupo: 'Mi empresa', default: true },
  { clave: 'generadores',      nombre: 'Generar documentos',          grupo: 'Documentos', default: true },
  { clave: 'firma_simple',     nombre: 'Firma en pantalla',           grupo: 'Documentos', default: true },
  { clave: 'solicitudes',      nombre: 'Solicitar asesoría',          grupo: 'Documentos', default: true },
  { clave: 'expedientes',      nombre: 'Expedientes de trabajadores', grupo: 'Personal',   default: true },
  { clave: 'checador',         nombre: 'Checador digital',            grupo: 'Personal',   default: true },
  { clave: 'psicometricas',    nombre: 'Pruebas psicométricas',       grupo: 'Personal',   default: true },
  { clave: 'auditor',          nombre: 'Auditor virtual',             grupo: 'Personal',   default: true },
  { clave: 'calculadora',      nombre: 'Calculadora laboral',         grupo: 'Asistente IA', default: true },
  { clave: 'asistente',        nombre: 'Consultas legales',           grupo: 'Asistente IA', default: true },
];

const CLAVES = new Set(MODULOS.map(m => m.clave));

// renglones: [{ modulo, habilitado }] de cliente_modulos para un RFC
function modulosEfectivos(renglones = []) {
  const res = {};
  for (const m of MODULOS) res[m.clave] = m.default;
  for (const r of renglones || []) {
    if (CLAVES.has(r.modulo) && typeof r.habilitado === 'boolean') res[r.modulo] = r.habilitado;
  }
  return res;
}

// Valida { clave: boolean }; regresa solo las claves conocidas o lanza error
function validarCambios(cambios) {
  if (!cambios || typeof cambios !== 'object' || Array.isArray(cambios)) throw new Error('cambios inválidos');
  const limpio = {};
  for (const [k, v] of Object.entries(cambios)) {
    if (!CLAVES.has(k)) throw new Error('Módulo desconocido: ' + k);
    if (typeof v !== 'boolean') throw new Error('El valor de ' + k + ' debe ser true o false');
    limpio[k] = v;
  }
  if (!Object.keys(limpio).length) throw new Error('Sin cambios');
  return limpio;
}

module.exports = { MODULOS, CLAVES, modulosEfectivos, validarCambios };
