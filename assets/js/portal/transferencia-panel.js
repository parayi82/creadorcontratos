// ════════════════════════════════════════════
// SUSCRIPCIÓN → PAGAR POR TRANSFERENCIA (dic 2026)
// Datos de la cuenta CLABE de ClickLaboral (assets/js/pago-transferencia.js),
// registro de la mensualidad con su referencia, comprobante y la lista de
// pagos por transferencia del cliente. Todo pasa por /api/pago-transferencia;
// el admin confirma cada pago en el dashboard («🏦 Transferencias»).
// Script clásico: todo lleva prefijo tr para no chocar con otros globales.
// ════════════════════════════════════════════
let trEstado = { rfc: null, cargando: false, ultimo: null };

async function trToken() {
  const { data } = await sbAuth.auth.getSession();
  const t = data && data.session && data.session.access_token;
  if (!t) throw new Error('Sesión expirada. Inicie sesión nuevamente.');
  return t;
}

async function trApi(cuerpo) {
  const resp = await fetch('/api/pago-transferencia', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await trToken() },
    body: JSON.stringify(cuerpo),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || 'No se pudo completar la operación.');
  return data;
}

function trRfc() {
  return (clienteActual && clienteActual.rfc) ? String(clienteActual.rfc).toUpperCase() : '';
}

function trMsg(txt, tipo) {
  const m = document.getElementById('tr-msg');
  if (!m) return;
  m.textContent = txt || '';
  m.className = 'tr-msg' + (tipo ? ' tr-msg-' + tipo : '');
}

function trPintarCuenta() {
  if (!window.PagoTransferencia) return;
  const c = PagoTransferencia.CUENTA;
  document.getElementById('tr-clabe').textContent = PagoTransferencia.formatoClabe(c.clabe);
  document.getElementById('tr-banco').textContent = c.banco;
  document.getElementById('tr-beneficiario').textContent = c.beneficiario;
  const cuota = clienteActual && Number(clienteActual.cuota);
  document.getElementById('tr-monto').textContent = cuota > 0 ? PagoTransferencia.dinero(cuota) : 'el de su plan';
}

async function trCopiar(valor) {
  try { await navigator.clipboard.writeText(valor); trMsg('Copiado: ' + valor, 'ok'); }
  catch (_) { window.prompt('Copie el dato:', valor); }
}

function trFecha(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? String(iso) : d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
}

function trPintarLista(pagos) {
  const cont = document.getElementById('tr-lista');
  if (!cont) return;
  if (!pagos.length) { cont.innerHTML = '<div class="tr-vacio">Aún no hay pagos por transferencia.</div>'; return; }
  const color = { pendiente: 'amber', confirmado: 'green', rechazado: 'red' };
  cont.innerHTML = pagos.map(p => `
    <div class="tr-pago">
      <div>
        <div class="tr-pago-ref">Ref. ${esc(p.referencia)} · ${esc(PagoTransferencia.dinero(p.monto))}</div>
        <div class="tr-pago-sub">${esc(trFecha(p.creado_en))}${p.tiene_comprobante ? ' · 📎 comprobante' : ''}${p.motivo_rechazo ? ' · ' + esc(p.motivo_rechazo) : ''}</div>
      </div>
      <div class="tr-pago-der">
        <span class="badge badge-${color[p.estado] || 'gray'}">${esc(PagoTransferencia.NOMBRE_ESTADO[p.estado] || p.estado)}</span>
        ${p.estado === 'pendiente' && !p.tiene_comprobante ? `<button class="btn btn-ghost btn-sm" onclick="trElegirComprobante('${esc(p.referencia)}')">📎 Subir comprobante</button>` : ''}
      </div>
    </div>`).join('');
}

async function trCargar() {
  const rfc = trRfc();
  if (!rfc || !window.PagoTransferencia || !document.getElementById('tr-card')) return;
  trPintarCuenta();
  if (trEstado.cargando) return;
  trEstado = { ...trEstado, rfc, cargando: true };
  try {
    const data = await trApi({ accion: 'mis_pagos', rfc });
    trPintarLista(data.pagos || []);
  } catch (e) {
    document.getElementById('tr-lista').innerHTML = '<div class="tr-vacio">No se pudo cargar la lista de pagos.</div>';
  } finally {
    trEstado.cargando = false;
  }
}

function trLeerBase64(archivo) {
  return new Promise((ok, mal) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] || '');
    r.onerror = () => mal(r.error);
    r.readAsDataURL(archivo);
  });
}

async function trArchivoValido(input) {
  const archivo = input && input.files && input.files[0];
  if (!archivo) return null;
  if (archivo.size > PagoTransferencia.MAX_COMPROBANTE_BYTES) throw new Error('El comprobante pesa más de 3 MB.');
  return trLeerBase64(archivo);
}

async function trRegistrar() {
  const rfc = trRfc();
  const btn = document.getElementById('tr-btn-registrar');
  btn.disabled = true;
  trMsg('Registrando…');
  try {
    const comprobante = await trArchivoValido(document.getElementById('tr-archivo'));
    const cuerpo = { accion: 'mensualidad', rfc };
    if (comprobante) cuerpo.comprobante_base64 = comprobante;
    const data = await trApi(cuerpo);
    trEstado.ultimo = data;
    document.getElementById('tr-ref').textContent = data.pago.referencia;
    document.getElementById('tr-concepto').textContent = data.concepto;
    document.getElementById('tr-ref-monto').textContent = PagoTransferencia.dinero(data.pago.monto);
    document.getElementById('tr-referencia').style.display = 'block';
    document.getElementById('tr-archivo').value = '';
    trMsg(data.aviso_comprobante
      ? 'Pago registrado, pero el comprobante no se subió: ' + data.aviso_comprobante
      : 'Pago registrado. Use la referencia en el concepto de su transferencia. Le avisaremos por correo cuando lo confirmemos.',
    data.aviso_comprobante ? 'error' : 'ok');
    trEstado.cargando = false;
    await trCargar();
  } catch (e) {
    trMsg(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

function trElegirComprobante(referencia) {
  const input = document.getElementById('tr-archivo-despues');
  input.dataset.referencia = referencia;
  input.value = '';
  input.click();
}

async function trSubirDespues(input) {
  const referencia = input.dataset.referencia;
  if (!referencia || !input.files || !input.files[0]) return;
  trMsg('Subiendo comprobante…');
  try {
    const b64 = await trArchivoValido(input);
    await trApi({ accion: 'comprobante', rfc: trRfc(), referencia, comprobante_base64: b64 });
    trMsg('Recibimos su comprobante de la referencia ' + referencia + '.', 'ok');
    trEstado.cargando = false;
    await trCargar();
  } catch (e) {
    trMsg(e.message, 'error');
  }
}
