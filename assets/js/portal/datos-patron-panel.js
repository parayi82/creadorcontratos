// ════════════════════════════════════════════
// CONFIGURACIÓN → DATOS DEL PATRÓN (dic 2026)
// Razón social, RFC, registro patronal IMSS, domicilio fiscal y representante.
// Se leen y guardan solo por /api/datos-patron (la tabla no es accesible con
// la llave pública). Catálogo y validación: assets/js/datos-patron.js.
// Lo usan los recibos, contratos y demás documentos para llenarse solos.
// ════════════════════════════════════════════
const DP_ORIGEN_TXT = {
  checador: 'del registro de jornada STPS',
  cartera: 'de la cartera de la matriz',
  cuenta: 'de la cuenta del cliente',
  clave: 'de la clave del cliente',
};
let dpEstado = { rfc: null, cargando: false };

async function dpToken() {
  const { data } = await sbAuth.auth.getSession();
  const t = data && data.session && data.session.access_token;
  if (!t) throw new Error('Sesión expirada. Inicie sesión nuevamente.');
  return t;
}

function dpRfcActual() {
  return (clienteActual && clienteActual.rfc) ? String(clienteActual.rfc).toUpperCase() : '';
}

function dpPintarFormulario() {
  const caja = document.getElementById('dp-campos');
  if (!caja || caja.dataset.listo) return;
  const grupos = { empresa: '🏢 Empresa', domicilio: '📍 Domicilio fiscal', contacto: '👤 Representante y contacto' };
  caja.innerHTML = Object.entries(grupos).map(([g, titulo]) => `
    <div class="dp-grupo">
      <div class="dp-grupo-titulo">${titulo}</div>
      <div class="dp-rejilla">
        ${DatosPatron.CAMPOS.filter(c => c.grupo === g).map(c => `
          <div class="field">
            <label for="dp-${c.clave}">${c.etiqueta}${c.obligatorio ? ' *' : ''}</label>
            <input type="${c.tipo === 'email' ? 'email' : 'text'}" id="dp-${c.clave}" data-dp="${c.clave}" maxlength="${c.max + (c.tipo === 'registro_patronal' ? 6 : 0)}" autocomplete="off">
            <div class="dp-origen" id="dp-origen-${c.clave}"></div>
          </div>`).join('')}
      </div>
    </div>`).join('');
  caja.dataset.listo = '1';
}

function dpMensaje(txt, tipo) {
  const m = document.getElementById('dp-msg');
  if (!m) return;
  m.textContent = txt || '';
  m.className = 'dp-msg' + (tipo ? ' dp-msg-' + tipo : '');
}

async function dpCargar() {
  const rfc = dpRfcActual();
  if (!rfc || !window.DatosPatron || !document.getElementById('dp-card')) return;
  dpPintarFormulario();
  if (dpEstado.cargando) return;
  dpEstado = { rfc, cargando: true };
  document.getElementById('dp-clave').textContent = rfc.replace(/-S\d{2,3}$/, '') + (/-S\d{2,3}$/.test(rfc) ? ' · sucursal ' + rfc.match(/-S(\d{2,3})$/)[1] : '');
  dpMensaje('Cargando…');
  try {
    const r = await fetch('/api/datos-patron?rfc=' + encodeURIComponent(rfc), { headers: { Authorization: 'Bearer ' + await dpToken() } });
    const j = await r.json().catch(() => ({}));
    if (dpRfcActual() !== rfc) return; // cambió de empresa mientras cargaba
    if (!r.ok) throw new Error(j.error || ('Error ' + r.status));
    for (const c of DatosPatron.CAMPOS) {
      const inp = document.getElementById('dp-' + c.clave);
      inp.value = (j.datos && j.datos[c.clave]) || '';
      const o = j.origen && j.origen[c.clave];
      const el = document.getElementById('dp-origen-' + c.clave);
      el.textContent = (o && o !== 'guardado') ? 'Tomado ' + (DP_ORIGEN_TXT[o] || '') + '. Revíselo y guarde.' : '';
    }
    const faltan = j.faltan_recibo || [];
    document.getElementById('dp-faltan').innerHTML = faltan.length
      ? '⚠️ Para que los recibos de nómina y aguinaldo salgan completos falta: <strong>' + faltan.map(esc).join(', ') + '</strong>.'
      : '✅ Los recibos tienen todos los datos del patrón.';
    if (j.falta_migracion) dpMensaje('Aún no se puede guardar: falta aplicar una actualización de la base de datos. Avise a ClickLaboral.', 'error');
    else dpMensaje(j.guardado ? 'Versión ' + j.version + ' · guardada el ' + new Date(j.actualizado_en).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' }) : 'Todavía no se han guardado. Complete y guarde.');
  } catch (e) {
    dpMensaje('No se pudieron leer los datos: ' + (e.message || 'error de conexión'), 'error');
  } finally {
    dpEstado.cargando = false;
  }
}

async function dpGuardar() {
  const rfc = dpRfcActual();
  if (!rfc) return;
  const entrada = {};
  document.querySelectorAll('#dp-campos [data-dp]').forEach(i => { entrada[i.dataset.dp] = i.value; });
  const { datos, errores } = DatosPatron.validar(entrada);
  if (!datos.razon_social) errores.unshift('La razón social es obligatoria.');
  if (errores.length) { dpMensaje(errores.join(' '), 'error'); return; }
  const btn = document.getElementById('dp-guardar');
  btn.disabled = true; btn.textContent = 'Guardando…';
  try {
    const r = await fetch('/api/datos-patron', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await dpToken() },
      body: JSON.stringify({ accion: 'guardar', rfc, datos }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('Error ' + r.status));
    for (const c of DatosPatron.CAMPOS) {
      const inp = document.getElementById('dp-' + c.clave);
      if (inp) inp.value = (j.datos && j.datos[c.clave]) || '';
    }
    dpMensaje('✅ Guardado (versión ' + j.version + '). Los recibos y documentos ya lo usan.', 'ok');
    document.querySelectorAll('.dp-origen').forEach(el => { el.textContent = ''; });
    const faltan = j.faltan_recibo || [];
    document.getElementById('dp-faltan').innerHTML = faltan.length
      ? '⚠️ Para que los recibos de nómina y aguinaldo salgan completos falta: <strong>' + faltan.map(esc).join(', ') + '</strong>.'
      : '✅ Los recibos tienen todos los datos del patrón.';
  } catch (e) {
    dpMensaje('❌ No se guardó: ' + (e.message || 'error de conexión'), 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Guardar datos del patrón';
  }
}

async function dpHistorial() {
  const caja = document.getElementById('dp-historial');
  if (caja.style.display === 'block') { caja.style.display = 'none'; return; }
  caja.style.display = 'block';
  caja.textContent = 'Cargando…';
  try {
    const r = await fetch('/api/datos-patron', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await dpToken() },
      body: JSON.stringify({ accion: 'historial', rfc: dpRfcActual() }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('Error ' + r.status));
    const h = j.historial || [];
    caja.innerHTML = h.length ? h.map(x => `
      <div class="dp-hist-item">
        <strong>Versión ${esc(x.version)}</strong> · ${esc(new Date(x.hecho_en).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' }))}${x.hecho_por_mi ? ' · por usted' : ''}
        <div>${esc(x.datos.razon_social || '')}${x.datos.registro_patronal ? ' · Reg. patronal ' + esc(x.datos.registro_patronal) : ''}${DatosPatron.domicilioTexto(x.datos) ? ' · ' + esc(DatosPatron.domicilioTexto(x.datos)) : ''}</div>
      </div>`).join('') : 'Sin cambios guardados todavía.';
  } catch (e) {
    caja.textContent = 'No se pudo leer el historial: ' + (e.message || 'error de conexión');
  }
}

// Un despacho o matriz que entra a una empresa no ve «Mi cuenta» (es la cuenta
// del despacho), pero sí debe poder capturar los datos del patrón de esa
// empresa: se agrega su propia entrada al menú y se ocultan los datos de
// contacto, que son de la cuenta que inició sesión.
function dpAjustarMenu() {
  const enEmpresa = !!_modoDespacho;
  let item = document.getElementById('sb-dp-empresa');
  const sec = document.getElementById('sb-mi-cuenta-sec');
  if (!item && sec && sec.parentElement) {
    item = document.createElement('div');
    item.id = 'sb-dp-empresa';
    item.innerHTML = '<div class="sb-sec">Empresa</div><div class="nav-item" onclick="goPanel(\'configuracion\')"><span class="nav-icon">🏢</span> Datos del patrón</div>';
    sec.parentElement.insertBefore(item, sec);
  }
  if (item) item.style.display = enEmpresa ? '' : 'none';
  const contacto = document.querySelector('#panel-configuracion > .two-col');
  if (contacto) contacto.style.display = enEmpresa ? 'none' : '';
}
window.addEventListener('portalListo', dpAjustarMenu);
