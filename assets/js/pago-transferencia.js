/* assets/js/pago-transferencia.js — pago por transferencia SPEI a la cuenta de ClickLaboral.
 *
 * Reglas compartidas entre checkout.html, el portal (Mi suscripción), el
 * dashboard del admin y netlify/functions/pago-transferencia.js (UMD).
 *
 * A diferencia de la tarjeta (Stripe), el dinero llega directo a la cuenta de
 * abajo y nadie lo concilia solo: el cliente registra su pago y recibe una
 * referencia; el admin revisa su estado de cuenta y confirma en el dashboard
 * («🏦 Transferencias»). Al confirmar un alta se crea el acceso al portal.
 *
 * Si cambia la cuenta, cámbiala solo aquí (validarClabe revisa el dígito
 * verificador y la prueba falla si no cuadra).
 */
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.PagoTransferencia = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CUENTA = Object.freeze({
    clabe: '014320605848268243',
    banco: 'Santander',
    beneficiario: 'Juan José Salas Llamas',
  });

  var MAX_COMPROBANTE_BYTES = 3 * 1024 * 1024;
  var MIN_COMPROBANTE_BYTES = 1024;
  var TIPOS = ['alta', 'mensualidad'];
  var ESTADOS = ['pendiente', 'confirmado', 'rechazado'];
  var NOMBRE_ESTADO = { pendiente: 'Por confirmar', confirmado: 'Confirmado', rechazado: 'Rechazado' };

  // Dígito verificador de la CLABE (Banxico): pesos 3,7,1 sobre los 17 primeros.
  function validarClabe(clabe) {
    var c = String(clabe || '').replace(/\s/g, '');
    if (!/^\d{18}$/.test(c)) return false;
    var pesos = [3, 7, 1];
    var suma = 0;
    for (var i = 0; i < 17; i++) suma += (Number(c[i]) * pesos[i % 3]) % 10;
    return (10 - (suma % 10)) % 10 === Number(c[17]);
  }

  // 014 320 60584826824 3 → bloques fáciles de dictar o comparar
  function formatoClabe(clabe) {
    var c = String(clabe || '').replace(/\s/g, '');
    return [c.slice(0, 3), c.slice(3, 6), c.slice(6, 17), c.slice(17)].filter(Boolean).join(' ');
  }

  // La referencia numérica de SPEI admite hasta 7 dígitos; el concepto, 40 caracteres.
  function validarReferencia(ref) {
    return /^\d{7}$/.test(String(ref || ''));
  }
  function concepto(ref) {
    return 'CLICKLABORAL ' + ref;
  }

  function dinero(n) {
    var v = Number(n) || 0;
    return '$' + v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' MXN';
  }

  // Tipo de archivo por sus primeros bytes (no por el nombre)
  function tipoComprobante(bytes) {
    if (!bytes || bytes.length < 4) return null;
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'application/pdf';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    return null;
  }

  return {
    CUENTA: CUENTA,
    MAX_COMPROBANTE_BYTES: MAX_COMPROBANTE_BYTES,
    MIN_COMPROBANTE_BYTES: MIN_COMPROBANTE_BYTES,
    TIPOS: TIPOS,
    ESTADOS: ESTADOS,
    NOMBRE_ESTADO: NOMBRE_ESTADO,
    validarClabe: validarClabe,
    formatoClabe: formatoClabe,
    validarReferencia: validarReferencia,
    concepto: concepto,
    dinero: dinero,
    tipoComprobante: tipoComprobante,
  };
});
