//! Portal del cliente · firmas electrónicas: envío a AllSign, Mis firmas y créditos de firma.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ── Integración AllSign ──────────────────────────────────────────────────────
var _allsign = { tipo: null, firmantes: [], archivoBase64: null, archivoNombre: null };

function abrirModalAllSign(tipo) {
  _allsign.tipo = tipo || 'documento';
  _allsign.firmantes = [];
  _allsign.archivoBase64 = null;
  _allsign.archivoNombre = null;

  var uploadSec = document.getElementById('allsign-upload-section');
  var subtitle  = document.getElementById('allsign-subtitle');
  if (tipo === 'upload') {
    uploadSec.style.display = '';
    if (subtitle) subtitle.textContent = 'Subir PDF existente · Powered by AllSign';
  } else {
    uploadSec.style.display = 'none';
    if (subtitle) subtitle.textContent = 'Reporte gerencial · Powered by AllSign';
  }

  // Limpiar input de archivo
  var fi = document.getElementById('allsign-file-input');
  if (fi) fi.value = '';
  var fl = document.getElementById('allsign-file-label');
  if (fl) fl.textContent = '📂 Haz clic para seleccionar un PDF';

  allsignMostrarForm();
  _allsign.firmantes = [];
  if (clienteActual) {
    _allsign.firmantes.push({ nombre: clienteActual.empresa || clienteActual.rfc || '', email: clienteActual.email || '' });
  } else {
    _allsign.firmantes.push({ nombre: '', email: '' });
  }
  allsignRenderFirmantes();
  document.getElementById('allsign-overlay').style.display = 'flex';
}

function cerrarModalAllSign() {
  document.getElementById('allsign-overlay').style.display = 'none';
}

function allsignMostrarForm() {
  document.getElementById('allsign-form').style.display = '';
  document.getElementById('allsign-sending').style.display = 'none';
  document.getElementById('allsign-success').style.display = 'none';
  document.getElementById('allsign-error').style.display = 'none';
  document.getElementById('allsign-footer').style.display = 'flex';
}

function allsignAgregarFirmante() {
  _allsign.firmantes.push({ nombre: '', email: '' });
  allsignRenderFirmantes();
}

function allsignRenderFirmantes() {
  var cont = document.getElementById('allsign-firmantes-list');
  if (!cont) return;
  cont.innerHTML = '';
  _allsign.firmantes.forEach(function(f, i) {
    var div = document.createElement('div');
    div.style.cssText = 'background:var(--surface);border-radius:8px;padding:12px;margin-bottom:8px;position:relative;';
    div.innerHTML = '<div style="font-size:11px;font-weight:700;color:var(--ink3);margin-bottom:8px;">Firmante ' + (i+1) + '</div>'
      + '<div style="display:grid;gap:6px;">'
      + '<input placeholder="Nombre completo *" value="' + esc(f.nombre) + '" oninput="_allsign.firmantes['+i+'].nombre=this.value" style="padding:7px 10px;border:1.5px solid var(--border);border-radius:6px;font-size:12px;background:var(--white);width:100%;box-sizing:border-box;">'
      + '<input placeholder="Correo electrónico *" type="email" value="' + esc(f.email) + '" oninput="_allsign.firmantes['+i+'].email=this.value" style="padding:7px 10px;border:1.5px solid var(--border);border-radius:6px;font-size:12px;background:var(--white);width:100%;box-sizing:border-box;">'
      + '</div>';
    if (_allsign.firmantes.length > 1) {
      var btn = document.createElement('button');
      btn.textContent = '✕';
      btn.style.cssText = 'position:absolute;top:8px;right:10px;background:none;border:none;cursor:pointer;font-size:14px;color:var(--ink3);';
      btn.onclick = (function(idx){ return function(){ _allsign.firmantes.splice(idx,1); allsignRenderFirmantes(); }; })(i);
      div.appendChild(btn);
    }
    cont.appendChild(div);
  });
}

function allsignArchivoSeleccionado(input) {
  var file = input.files && input.files[0];
  var label = document.getElementById('allsign-file-label');
  if (!file) { label.textContent = '📂 Haz clic para seleccionar un PDF'; return; }
  label.textContent = '📄 ' + file.name;
  _allsign.archivoNombre = file.name;
  var reader = new FileReader();
  reader.onload = function(e) { _allsign.archivoBase64 = e.target.result.split(',')[1]; };
  reader.readAsDataURL(file);
}

async function allsignEnviar() {
  var validos = _allsign.firmantes.filter(function(f){ return f.nombre.trim() && f.email.trim(); });
  if (validos.length === 0) { alert('Agrega al menos un firmante con nombre y correo.'); return; }

  document.getElementById('allsign-form').style.display = 'none';
  document.getElementById('allsign-footer').style.display = 'none';
  document.getElementById('allsign-sending').style.display = '';

  try {
    var pdfBase64, filename, tipo, folio;
    var hoy = new Date().toISOString().split('T')[0];

    if (_allsign.tipo === 'upload') {
      // Modo subida de archivo
      if (!_allsign.archivoBase64) throw new Error('Selecciona un archivo PDF primero.');
      pdfBase64 = _allsign.archivoBase64;
      filename  = _allsign.archivoNombre || ('Documento-' + hoy + '.pdf');
      tipo  = (document.getElementById('allsign-doc-tipo')?.value || '').trim() || 'documento';
      folio = (document.getElementById('allsign-doc-folio')?.value || '').trim() || ('DOC-' + hoy);
      document.getElementById('allsign-sending-msg').textContent = 'Enviando PDF a AllSign…';
    } else {
      // Modo reporte: generar PDF de #rep-contenido
      document.getElementById('allsign-sending-msg').textContent = 'Generando PDF y enviando a AllSign…';
      var contenido = document.getElementById('rep-contenido');
      if (!contenido) throw new Error('No hay contenido de reporte para generar el PDF.');
      var empresa = window._repEmpresa || window._repRFC || 'Empresa';
      filename = 'Reporte-' + empresa.replace(/\s+/g,'-') + '-' + hoy + '.pdf';
      tipo  = 'reporte_gerencial';
      folio = 'REP-' + hoy;

      var pdfBlob = await html2pdf().set({
        filename: filename,
        html2canvas: { scale: 2, useCORS: true, logging: false },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      }).from(contenido).outputPdf('blob');

      pdfBase64 = await new Promise(function(resolve, reject) {
        var reader = new FileReader();
        reader.onload = function(){ resolve(reader.result.split(',')[1]); };
        reader.onerror = reject;
        reader.readAsDataURL(pdfBlob);
      });
    }

    var token = '';
    try {
      var sesResult = await sbAuth.auth.getSession();
      token = sesResult?.data?.session?.access_token || '';
    } catch(e) { console.error('allsign getSession:', e); }
    if (!token) throw new Error('Sesión expirada. Recarga la página.');

    var clienteRfc = (clienteActual?.rfc || _rfcReal || '').toUpperCase();

    var res = await fetch('/api/allsign-enviar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({
        pdf_base64:  pdfBase64,
        filename:    filename,
        tipo:        tipo,
        folio:       folio,
        firmantes:   validos.map(function(f){ return { nombre: f.nombre, email: f.email }; }),
        cliente_rfc: clienteRfc,
      }),
    });

    var data = await res.json();

    // Sin créditos → cerrar modal y mostrar diálogo de compra
    if (res.status === 402 || data.error === 'sin_creditos') {
      document.getElementById('modal-allsign').style.display = 'none';
      mostrarDialogoSinCreditos(data.saldo_actual || 0, data.requeridos || 1);
      return;
    }

    if (!res.ok || !data.ok) {
      var detMsg = '';
      if (data.detalle) {
        try { detMsg = ' — ' + (typeof data.detalle === 'string' ? data.detalle : JSON.stringify(data.detalle)); } catch(_) {}
      }
      throw new Error((data.error || 'Error al enviar a AllSign.') + detMsg);
    }

    document.getElementById('allsign-sending').style.display = 'none';
    document.getElementById('allsign-success').style.display = '';

    var resContainer = document.getElementById('allsign-firmantes-result');
    resContainer.innerHTML = (data.firmantes_con_id || []).map(function(f) {
      return '<div style="padding:10px 14px;background:var(--surface);border-radius:8px;font-size:12px;">'
        + '<div style="font-weight:700;color:var(--navy);">' + esc(f.nombre || f.email) + '</div>'
        + '<div style="color:var(--ink3);margin-top:2px;">' + esc(f.email) + '</div>'
        + '<div style="margin-top:6px;color:#166534;font-size:11px;">📧 Invitación enviada por AllSign</div>'
        + '</div>';
    }).join('');

    // Refrescar panel de firmas y créditos
    if (document.getElementById('panel-firmas')?.style.display !== 'none') {
      cargarMisFirmas(true);
    }
    cargarCreditosFirma();

  } catch(err) {
    document.getElementById('allsign-sending').style.display = 'none';
    document.getElementById('allsign-error').style.display = '';
    document.getElementById('allsign-error-msg').textContent = err.message || 'Error inesperado.';
  }
}
// ── Mis Firmas ──────────────────────────────────────────────────────────────
var _firmasLoaded = false;

async function cargarMisFirmas(force) {
  if (_firmasLoaded && !force) return;
  _firmasLoaded = true;
  var contenedor = document.getElementById('firmas-lista');
  if (!contenedor) return;
  contenedor.innerHTML = '<div style="text-align:center;padding:48px;color:var(--ink3);">Cargando…</div>';
  try {
    var rfc = clienteActual && clienteActual.rfc;
    if (!rfc) throw new Error('No se pudo identificar el RFC del cliente.');
    var { data, error } = await sbTodo(function(){ return sbAuth
      .from('firmas_electronicas')
      .select('*')
      .eq('cliente_rfc', rfc)
      .order('timestamp_servidor', { ascending: false }).order('id'); }, 50000);
    if (error) throw error;
    renderFirmas(data || []);
  } catch (err) {
    contenedor.innerHTML = '<div style="text-align:center;padding:48px;color:var(--error);">Error al cargar firmas: ' + esc(err.message) + '</div>';
  }
}

function renderFirmas(rows) {
  var contenedor = document.getElementById('firmas-lista');
  if (!rows.length) {
    contenedor.innerHTML = '<div class="card" style="text-align:center;padding:48px;color:var(--ink3);">'
      + '<div style="font-size:32px;margin-bottom:12px;">✍️</div>'
      + '<div style="font-size:14px;font-weight:600;color:var(--navy2);">Sin documentos enviados todavía</div>'
      + '<div style="font-size:12px;margin-top:4px;">Usa "Subir PDF para firma" o el botón "Firmar con AllSign" en Reportes gerenciales.</div>'
      + '</div>';
    return;
  }
  var estadoColor = { pendiente: '#d97706', firmado: '#166534', rechazado: '#dc2626', expirado: '#6b7280', eliminado: '#6b7280' };
  var estadoBg    = { pendiente: '#fef3c7', firmado: '#dcfce7', rechazado: '#fee2e2', expirado: '#f3f4f6', eliminado: '#f3f4f6' };

  contenedor.innerHTML = rows.map(function(r) {
    var firmantes = Array.isArray(r.firmantes) ? r.firmantes : [];
    var estado = r.allsign_estado || r.estado || 'pendiente';
    var fecha = r.timestamp_servidor ? new Date(r.timestamp_servidor).toLocaleDateString('es-MX', { day:'2-digit', month:'short', year:'numeric' }) : '—';
    var firmanteHtml = firmantes.map(function(f) {
      var icono = f.firmado ? '✅' : '⏳';
      return '<div style="font-size:11px;color:var(--ink2);padding:2px 0;">'
        + icono + ' ' + esc(f.nombre || f.email) + ' <span style="color:var(--ink3);">(' + esc(f.email) + ')</span></div>';
    }).join('');
    var descargas = '';
    if (estado === 'firmado' && r.allsign_id) {
      // Descarga directa desde AllSign vía proxy (evita archivos corruptos en Supabase)
      descargas += '<button onclick="descargarFirmaAllSign(\'' + esc(r.allsign_id) + '\',\'' + esc(r.cliente_rfc) + '\',this)" '
        + 'class="btn btn-outline" style="font-size:11px;padding:4px 10px;">📄 Descargar PDF</button> ';
    } else if (r.signed_pdf_path) {
      descargas += '<button onclick="descargarFirma(\'' + r.signed_pdf_path.replace(/'/g,"\'") + '\',\'pdf\')" '
        + 'class="btn btn-outline" style="font-size:11px;padding:4px 10px;">📄 Descargar PDF</button> ';
    }
    if (estado === 'pendiente' && r.allsign_id) {
      descargas += '<button onclick="resyncFirma(\'' + esc(r.allsign_id) + '\',\'' + esc(r.cliente_rfc) + '\',this)" '
        + 'class="btn btn-outline" style="font-size:11px;padding:4px 10px;">↻ Sincronizar estado</button>';
    }
    return '<div class="card" style="margin-bottom:10px;">'
      + '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;">'
      + '<div>'
      + '<div style="font-weight:700;color:var(--navy);font-size:13px;">'
        + esc(r.documento_tipo || 'Documento') + (r.documento_folio ? ' — ' + esc(r.documento_folio) : '') + '</div>'
      + '<div style="font-size:11px;color:var(--ink3);margin-top:2px;">' + fecha + (r.folio_firma ? ' · Folio ' + esc(r.folio_firma) : '') + '</div>'
      + '</div>'
      + '<span style="font-size:11px;font-weight:700;padding:3px 9px;border-radius:99px;'
        + 'color:' + (estadoColor[estado]||'#374151') + ';background:' + (estadoBg[estado]||'#f3f4f6') + ';">'
        + estado.charAt(0).toUpperCase() + estado.slice(1) + '</span>'
      + '</div>'
      + (firmanteHtml ? '<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">' + firmanteHtml + '</div>' : '')
      + (descargas ? '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">' + descargas + '</div>' : '')
      + '</div>';
  }).join('');
}

async function descargarFirma(path, ext) {
  try {
    var { data, error } = await sbAuth.storage.from('expedientes').createSignedUrl(path, 300);
    if (error) throw error;
    var a = document.createElement('a');
    a.href = data.signedUrl;
    a.download = path.split('/').pop() || ('firma.' + ext);
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (err) {
    alert('Error al descargar: ' + err.message);
  }
}
async function descargarFirmaAllSign(allsignId, clienteRfc, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Descargando…'; }
  try {
    var sesResult = await sbAuth.auth.getSession();
    var token = sesResult?.data?.session?.access_token || '';
    if (!token) throw new Error('Sesión expirada.');
    var url = '/api/allsign-download?allsign_id=' + encodeURIComponent(allsignId)
      + '&cliente_rfc=' + encodeURIComponent(clienteRfc);
    var res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) {
      var errData = await res.json().catch(() => ({}));
      console.error('[allsign-download] debug completo:', JSON.stringify(errData, null, 2));
      var debugStr = JSON.stringify(errData.debug || errData, null, 2);
      var msg = 'Error al descargar PDF firmado.\n\n'
        + 'Diagnóstico AllSign:\n' + debugStr.slice(0, 1200)
        + (debugStr.length > 1200 ? '\n...(ver consola para detalle completo)' : '');
      alert(msg);
      return;
    }
    var blob = await res.blob();
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'firma-' + allsignId + '.pdf';
    document.body.appendChild(a);
    a.click();
    URL.revokeObjectURL(a.href);
    document.body.removeChild(a);
  } catch (err) {
    alert('Error al descargar: ' + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📄 Descargar PDF'; }
  }
}

async function resyncFirma(allsignId, clienteRfc, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Sincronizando…'; }
  try {
    var sesResult = await sbAuth.auth.getSession();
    var token = sesResult?.data?.session?.access_token || '';
    if (!token) throw new Error('Sesión expirada.');
    var res = await fetch('/api/allsign-resync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ allsign_id: allsignId, cliente_rfc: clienteRfc }),
    });
    var data = await res.json();
    console.log('[allsign-resync] respuesta:', JSON.stringify(data));
    if (!res.ok) throw new Error(data.error || 'Error al sincronizar.');
    await cargarMisFirmas(true);
  } catch (err) {
    alert('Error al sincronizar: ' + err.message);
    if (btn) { btn.disabled = false; btn.textContent = '↻ Sincronizar estado'; }
  }
}
// ── Créditos de firma electrónica ────────────────────────────────────────────

async function cargarCreditosFirma() {
  var rfc = clienteActual && clienteActual.rfc;
  if (!rfc) return;
  try {
    var sesResult = await sbAuth.auth.getSession();
    var token = sesResult?.data?.session?.access_token || '';
    if (!token) return;
    var res = await fetch('/api/firmas-creditos?cliente_rfc=' + encodeURIComponent(rfc), {
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!res.ok) return;
    var data = await res.json();
    var saldo = data.saldo ?? 0;
    // Actualizar número en el panel
    var numEl = document.getElementById('firmas-saldo-num');
    if (numEl) numEl.textContent = saldo;
    // Badge en sidebar
    var badge = document.getElementById('sb-firmas-creditos-badge');
    if (badge) {
      badge.textContent = saldo;
      badge.style.display = saldo > 0 ? '' : 'none';
    }
  } catch (e) { console.warn('[creditos-firma]', e.message); }
}

async function comprarCreditosFirma(paquete) {
  var rfc = clienteActual && clienteActual.rfc;
  if (!rfc) { alert('No se identificó el RFC.'); return; }
  try {
    var sesResult = await sbAuth.auth.getSession();
    var token = sesResult?.data?.session?.access_token || '';
    if (!token) throw new Error('Sesión expirada.');
    var res = await fetch('/api/firmas-creditos-compra', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ paquete, cliente_rfc: rfc }),
    });
    var data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al iniciar pago.');
    if (data.url) window.location.href = data.url;
  } catch (e) {
    alert('Error al procesar pago: ' + e.message);
  }
}

function mostrarDialogoSinCreditos(saldoActual, requeridos) {
  var overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;';
  var box = document.createElement('div');
  box.style.cssText = 'background:var(--bg,#fff);border-radius:16px;padding:28px;max-width:400px;width:90%;box-shadow:0 8px 40px rgba(0,0,0,.18);';
  box.innerHTML = '<div style="font-size:32px;margin-bottom:8px;">✍️</div>'
    + '<div style="font-size:18px;font-weight:800;color:var(--navy,#1a3a5c);margin-bottom:6px;">Créditos insuficientes</div>'
    + '<div style="font-size:13px;color:var(--ink3,#666);margin-bottom:20px;">'
    + 'Tiene <strong>' + saldoActual + '</strong> crédito(s) y necesita <strong>' + requeridos + '</strong> para enviar este documento.</div>'
    + '<div style="display:flex;flex-direction:column;gap:10px;">'
    + '<button onclick="this.closest(\'div[data-cl-overlay]\').remove();comprarCreditosFirma(\'unitaria\')" '
    + 'style="background:#4f46e5;color:#fff;border:none;border-radius:8px;padding:12px;font-size:14px;font-weight:700;cursor:pointer;">➕ 1 firma — $89 MXN</button>'
    + '<button onclick="this.closest(\'div[data-cl-overlay]\').remove();comprarCreditosFirma(\'paquete6\')" '
    + 'style="background:#6366f1;color:#fff;border:none;border-radius:8px;padding:12px;font-size:14px;font-weight:700;cursor:pointer;">📦 6 firmas — $350 MXN</button>'
    + '<a href="https://wa.me/5213339263817?text=Hola%2C%20necesito%20m%C3%A1s%20cr%C3%A9ditos%20de%20firma%20electr%C3%B3nica" target="_blank" rel="noopener" '
    + 'style="display:block;text-align:center;color:#25d366;font-size:13px;font-weight:600;padding:6px;">💬 Más firmas — WhatsApp</a>'
    + '<button onclick="this.closest(\'div[data-cl-overlay]\').remove()" '
    + 'style="background:none;border:1px solid var(--border,#e5e7eb);border-radius:8px;padding:10px;font-size:13px;cursor:pointer;color:var(--ink3,#666);">Cancelar</button>'
    + '</div>';
  overlay.setAttribute('data-cl-overlay', '1');
  overlay.appendChild(box);
  // Cerrar al clic en overlay
  overlay.addEventListener('click', function(e) { if (e.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
}

// ── Fin AllSign ──────────────────────────────────────────────────────────────
