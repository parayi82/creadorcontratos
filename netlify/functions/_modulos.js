// netlify/functions/_modulos.js
//
// Catálogo de módulos del portal del cliente que el admin puede encender o
// apagar por cliente (o por sucursal: cada sucursal es su propia clave
// cliente_rfc). Es la única fuente de verdad: el portal y el admin reciben
// este catálogo desde /.netlify/functions/modulos-cliente.
//
// En la tabla cliente_modulos solo se guardan los cambios hechos por el
// admin; lo que no tiene renglón toma el valor `default` de aquí.
// Para agregar un módulo nuevo: agrégalo en assets/js/modulos-catalogo.js
// (default false si solo algunos clientes lo tendrán) y ponle
// data-modulo="<clave>" a su entrada del menú en portal-cliente.html, dentro
// del bloque de su sección.

'use strict';

// Desde diciembre 2026 el catálogo completo (secciones vendibles, entradas
// del menú y paquetes) vive en assets/js/modulos-catalogo.js, que también
// usan el portal y el dashboard. Aquí se arma la lista con la forma de
// siempre: { clave, nombre, grupo, default } + seccion, estado, ia y extra.
// `grupo` es el nombre de la sección: el modal 🧩 del admin agrupa por él.
const CATALOGO = require('../../assets/js/modulos-catalogo');
const { SECCIONES, PAQUETES } = CATALOGO;

const MODULOS = CATALOGO.MODULOS.map(m => ({
  clave: m.clave,
  nombre: m.nombre,
  grupo: CATALOGO.SECCION[m.seccion].nombre,
  seccion: m.seccion,
  default: m.default,
  estado: m.estado,
  ia: !!m.ia,
  extra: m.extra,
}));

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

module.exports = { MODULOS, SECCIONES, PAQUETES, CLAVES, modulosEfectivos, validarCambios };
