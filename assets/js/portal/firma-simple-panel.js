// ════════════════════════════════════════════
// FIRMA EN PANTALLA (dic 2026) — Documentos → «🖊️ Firma en pantalla»
// Firma electrónica simple, sin NOM-151 y sin créditos: se sube un PDF, se
// agregan los firmantes y cada uno recibe una liga personal (WhatsApp, correo
// o se abre aquí mismo para firmar en esta pantalla). Al firmar todos, se
// descarga el PDF con la hoja de constancia.
// Todo pasa por /api/firma-simple (las tablas no son accesibles con la llave
// pública). Reglas compartidas: assets/js/firma-simple.js (window.FirmaSimple).
// ════════════════════════════════════════════
let fsEstado = { rfc: null, docs: [], filtro: 'todos', roster: null, cargando: false };
const FS_LIGAS = {}; // firmante_id → token, solo en esta sesión (en la base solo está su huella)

function fsRfc() {
  return (clienteActual && clienteActual.rfc) ? String(clienteActual.rfc).toUpperCase() : '';
}

async function fsApi(accion, datos) {
  const { data } = await sbAuth.auth.getSession();
  const t = data && data.session && data.session.access_token;
  if (!t) throw new Error('Sesión expirada. Inicie sesión nuevamente.');
  const r = await fetch('/api/firma-simple', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
    body: JSON.stringify(Object.assign({ accion, rfc: fsRfc() }, datos || {})),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'No se pudo completar la operación.');
  return j;
}

function fsLiga(token) { return location.origin + '/firmar.html?t=' + encodeURIComponent(token); }

function fsFecha(iso) {
  if (!iso) return '—';
  try { return new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)); }
  catch (_) { return iso; }
}

function fsBadge(estado) {
  const c = { pendiente: 'badge-amber', completo: 'badge-green', firmado: 'badge-green', rechazado: 'badge-red', cancelado: 'badge-red' }[estado] || '';
  return `<span class="badge ${c}">${esc(FirmaSimple.ESTADOS[estado] || estado)}</span>`;
}

function fsMsg(id, txt, tipo) {
  const m = document.getElementById(id);
  if (!m) return;
  m.textContent = txt || '';
  m.style.display = txt ? 'block' : 'none';
  m.style.color = tipo === 'error' ? 'var(--red)' : tipo === 'ok' ? 'var(--green)' : 'var(--ink3)';
}

// ── Lista ───────────────────────────────────────────────────────────────
async function fsCargar(force) {
  const rfc = fsRfc();
  if (!rfc || !window.FirmaSimple || !document.getElementById('fs-lista')) return;
  if (fsEstado.cargando) return;
  if (!force && fsEstado.rfc === rfc && fsEstado.docs.length) { fsPintarLista(); return; }
  fsEstado.cargando = true;
  fsEstado.rfc = rfc;
  document.getElementById('fs-lista').innerHTML = '<div style="text-align:center;padding:40px;color:var(--ink3);">Cargando…</div>';
  try {
    const j = await fsApi('listar');
    fsEstado.docs = j.documentos || [];
    document.getElementById('fs-falta-migracion').style.display = j.falta_migracion ? 'block' : 'none';
    fsPintarLista();
  } catch (e) {
    document.getElementById('fs-lista').innerHTML = `<div class="card" style="color:var(--red);font-size:13px;">${esc(e.message)}</div>`;
  } finally {
    fsEstado.cargando = false;
  }
}

function fsFiltrar(f) {
  fsEstado.filtro = f;
  document.querySelectorAll('#fs-filtros button').forEach(b => b.classList.toggle('btn-primary', b.dataset.f === f));
  fsPintarLista();
}

function fsPintarLista() {
  const cont = document.getElementById('fs-lista');
  const docs = fsEstado.docs.filter(d => fsEstado.filtro === 'todos' || d.estado === fsEstado.filtro);
  const cuenta = (e) => fsEstado.docs.filter(d => d.estado === e).length;
  document.getElementById('fs-resumen').textContent =
    `${fsEstado.docs.length} documento(s) · ${cuenta('pendiente')} pendiente(s) · ${cuenta('completo')} firmado(s)`;
  if (!docs.length) {
    cont.innerHTML = `<div class="card" style="text-align:center;padding:36px;color:var(--ink3);font-size:13px;">
      ${fsEstado.docs.length ? 'No hay documentos con ese filtro.' : 'Todavía no hay documentos. Use «➕ Nuevo documento para firma».'}</div>`;
    return;
  }
  cont.innerHTML = docs.map(d => {
    const firmados = d.firmantes.filter(f => f.estado === 'firmado').length;
    return `<div class="card fs-doc" style="margin-bottom:10px;">
      <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start;">
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:14px;color:var(--navy);overflow-wrap:anywhere;">${esc(d.titulo)}${d.nivel === 'identidad' ? ' <span class="fs-nivel" title="Con foto de identificación y selfie">🪪 Con identificación</span>' : ''}</div>
          <div style="font-size:11.5px;color:var(--ink3);margin-top:2px;">${fsFecha(d.creado_en)} · ${firmados} de ${d.firmantes.length} firmas${d.paginas ? ' · ' + d.paginas + ' pág.' : ''}</div>
        </div>
        <div>${fsBadge(d.estado)}</div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
        ${d.firmantes.map(f => `<span style="font-size:11.5px;background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:2px 9px;">${f.estado === 'firmado' ? '✅' : f.estado === 'rechazado' ? '❌' : '⏳'} ${esc(f.nombre)}${f.en_expediente ? ' <span title="Guardado en su expediente">📁</span>' : ''}</span>`).join('')}
      </div>
      ${d.motivo_cierre ? `<div style="font-size:12px;color:var(--ink3);margin-top:6px;">Motivo: ${esc(d.motivo_cierre)}</div>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;">
        <button class="btn btn-ghost btn-sm" onclick="fsDetalle('${d.id}')">${d.estado === 'pendiente' ? '📤 Ligas y avance' : '🔎 Ver detalle'}</button>
        <button class="btn btn-ghost btn-sm" onclick="fsDescargar('${d.id}','original',this)">⬇ Original</button>
        ${d.estado === 'completo' ? `<button class="btn btn-green btn-sm" onclick="fsDescargar('${d.id}','firmado',this)">⬇ Firmado con constancia</button>` : ''}
        ${d.estado === 'completo' ? `<button class="btn btn-ghost btn-sm" onclick="fsArchivarExpediente('${d.id}',this)" title="Copia el PDF firmado al expediente de cada trabajador que firmó">📁 Guardar en expedientes</button>` : ''}
        ${d.estado === 'pendiente' ? `<button class="btn btn-ghost btn-sm" style="color:var(--red);" onclick="fsCancelar('${d.id}')">Cancelar</button>` : ''}
      </div>
    </div>`;
  }).join('');
}

async function fsDescargar(id, cual, btn) {
  const txt = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Preparando…'; }
  try {
    const j = await fsApi('descargar', { id, cual });
    window.open(j.url, '_blank', 'noopener');
  } catch (e) { alert(e.message); }
  finally { if (btn) { btn.disabled = false; btn.textContent = txt; } }
}

async function fsCancelar(id) {
  const motivo = prompt('¿Por qué cancela este documento? Las ligas dejarán de funcionar.');
  if (motivo === null) return;
  try {
    await fsApi('cancelar', { id, motivo });
    await fsCargar(true);
  } catch (e) { alert(e.message); }
}

// ── Nuevo documento ─────────────────────────────────────────────────────
let fsNuevo = { firmantes: [], archivo: null, nivel: 'simple' };

async function fsCargarRoster() {
  if (fsEstado.roster) return fsEstado.roster;
  const rfc = fsRfc();
  let r = await sbTodo(() => sbAuth.from('trabajadores').select('id,nombre,puesto,telefono,email').eq('cliente_rfc', rfc).eq('activo', true).order('nombre').order('id'));
  if (r.error) r = await sbTodo(() => sbAuth.from('trabajadores').select('id,nombre,puesto').eq('cliente_rfc', rfc).eq('activo', true).order('nombre').order('id'));
  fsEstado.roster = r.data || [];
  return fsEstado.roster;
}

async function fsAbrirNuevo(nivel) {
  const conId = nivel === 'identidad';
  fsNuevo = { firmantes: [{ nombre: '', rol: '', telefono: '', email: '' }], archivo: null, nivel: conId ? 'identidad' : 'simple' };
  document.getElementById('fs-nuevo-encabezado').textContent = conId ? 'Nuevo documento con identificación y selfie' : 'Nuevo documento para firma';
  document.getElementById('fs-nuevo-nivel').style.display = conId ? 'block' : 'none';
  document.getElementById('fs-nuevo-titulo').value = '';
  document.getElementById('fs-nuevo-archivo').value = '';
  document.getElementById('fs-nuevo-archivo-nombre').textContent = 'Ningún archivo seleccionado';
  fsMsg('fs-nuevo-msg', '');
  fsPintarFirmantes();
  document.getElementById('fs-nuevo').style.display = 'block';
  document.getElementById('fs-resultado').style.display = 'none';
  document.getElementById('fs-nuevo').scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const roster = await fsCargarRoster();
    const sel = document.getElementById('fs-roster');
    sel.innerHTML = '<option value="">➕ Agregar un trabajador de la plantilla…</option>' +
      roster.map(t => `<option value="${esc(t.id)}">${esc(t.nombre)}${t.puesto ? ' — ' + esc(t.puesto) : ''}</option>`).join('');
    sel.style.display = roster.length ? '' : 'none';
  } catch (_) { /* sin plantilla: se escriben a mano */ }
}

function fsCerrarNuevo() { document.getElementById('fs-nuevo').style.display = 'none'; }

function fsAgregarDelRoster(sel) {
  const t = (fsEstado.roster || []).find(x => String(x.id) === sel.value);
  sel.value = '';
  if (!t) return;
  const vacio = fsNuevo.firmantes.findIndex(f => !f.nombre.trim());
  // trabajador_id: al quedar firmado, el PDF se guarda en su expediente
  const nuevo = { nombre: t.nombre || '', rol: 'Trabajador', telefono: t.telefono || '', email: t.email || '', trabajador_id: String(t.id), trabajador_nombre: t.nombre || '' };
  if (vacio >= 0) fsNuevo.firmantes[vacio] = nuevo; else fsNuevo.firmantes.push(nuevo);
  fsPintarFirmantes();
}

function fsAgregarFirmante() {
  if (fsNuevo.firmantes.length >= FirmaSimple.MAX_FIRMANTES) return;
  fsNuevo.firmantes.push({ nombre: '', rol: '', telefono: '', email: '' });
  fsPintarFirmantes();
}

function fsQuitarFirmante(i) { fsNuevo.firmantes.splice(i, 1); fsPintarFirmantes(); }

function fsCampoFirmante(i, campo, valor) {
  const f = fsNuevo.firmantes[i];
  f[campo] = valor;
  // Si se cambia el nombre por el de otra persona, ya no es el trabajador elegido de la plantilla
  if (campo === 'nombre' && f.trabajador_id && FirmaSimple.normalizarNombre(valor) !== FirmaSimple.normalizarNombre(f.trabajador_nombre)) {
    delete f.trabajador_id; delete f.trabajador_nombre;
  }
}

function fsPintarFirmantes() {
  document.getElementById('fs-firmantes').innerHTML = fsNuevo.firmantes.map((f, i) => `
    <div class="fs-firmante">
      <input class="form-input" placeholder="Nombre completo *" value="${esc(f.nombre)}" oninput="fsCampoFirmante(${i},'nombre',this.value)" maxlength="150">
      <input class="form-input" placeholder="Cargo (Trabajador, Representante…)" value="${esc(f.rol)}" oninput="fsCampoFirmante(${i},'rol',this.value)" maxlength="80">
      <input class="form-input" placeholder="Celular (10 dígitos)" inputmode="tel" value="${esc(f.telefono)}" oninput="fsCampoFirmante(${i},'telefono',this.value)" maxlength="20">
      <input class="form-input" placeholder="Correo" type="email" value="${esc(f.email)}" oninput="fsCampoFirmante(${i},'email',this.value)" maxlength="200">
      <button class="btn btn-ghost btn-sm" title="Quitar" onclick="fsQuitarFirmante(${i})" ${fsNuevo.firmantes.length < 2 ? 'disabled' : ''}>✕</button>
    </div>`).join('');
}

function fsArchivo(input) {
  const f = input.files && input.files[0];
  fsNuevo.archivo = null;
  if (!f) { document.getElementById('fs-nuevo-archivo-nombre').textContent = 'Ningún archivo seleccionado'; return; }
  if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) { fsMsg('fs-nuevo-msg', 'Seleccione un archivo PDF.', 'error'); input.value = ''; return; }
  if (f.size > FirmaSimple.MAX_PDF_BYTES) { fsMsg('fs-nuevo-msg', `El PDF pesa ${(f.size / 1048576).toFixed(1)} MB; el máximo es ${FirmaSimple.MAX_PDF_BYTES / 1048576} MB.`, 'error'); input.value = ''; return; }
  fsNuevo.archivo = f;
  fsMsg('fs-nuevo-msg', '');
  document.getElementById('fs-nuevo-archivo-nombre').textContent = `📄 ${f.name} (${(f.size / 1024).toFixed(0)} KB)`;
  const t = document.getElementById('fs-nuevo-titulo');
  if (!t.value.trim()) t.value = f.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').slice(0, 200);
}

function fsBase64(file) {
  return new Promise((ok, mal) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] || '');
    r.onerror = () => mal(new Error('No se pudo leer el archivo.'));
    r.readAsDataURL(file);
  });
}

async function fsCrear(btn) {
  const { titulo, error } = FirmaSimple.validarTitulo(document.getElementById('fs-nuevo-titulo').value);
  const firmantes = fsNuevo.firmantes.filter(f => f.nombre.trim() || f.telefono.trim() || f.email.trim());
  const v = FirmaSimple.validarFirmantes(firmantes);
  const errores = [error, ...v.errores, fsNuevo.archivo ? null : 'Seleccione el PDF que se va a firmar.'].filter(Boolean);
  if (errores.length) { fsMsg('fs-nuevo-msg', errores.join(' '), 'error'); return; }
  btn.disabled = true; const txt = btn.textContent; btn.textContent = 'Subiendo…';
  try {
    const conTrabajador = v.firmantes.map((f, i) => ({ ...f, trabajador_id: firmantes[i].trabajador_id || null }));
    const j = await fsApi('crear', { titulo, nivel: fsNuevo.nivel, firmantes: conTrabajador, pdf_base64: await fsBase64(fsNuevo.archivo) });
    j.firmantes.forEach(f => { FS_LIGAS[f.id] = f.token; });
    fsCerrarNuevo();
    fsMostrarResultado(j.documento, j.firmantes);
    fsCargar(true);
  } catch (e) {
    fsMsg('fs-nuevo-msg', e.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = txt;
  }
}

// ── Ligas para compartir ────────────────────────────────────────────────
function fsTarjetaLiga(doc, f) {
  const token = FS_LIGAS[f.id];
  const empresa = (clienteActual && clienteActual.empresa) || '';
  if (f.estado !== 'pendiente') {
    return `<div class="fs-liga"><div><strong>${esc(f.nombre)}</strong>${f.rol ? ' · ' + esc(f.rol) : ''}</div>
      <div>${fsBadge(f.estado)} <span style="font-size:11.5px;color:var(--ink3);">${f.firmado_en ? fsFecha(f.firmado_en) : ''}</span></div></div>`;
  }
  if (!token) {
    return `<div class="fs-liga"><div><strong>${esc(f.nombre)}</strong>${f.rol ? ' · ' + esc(f.rol) : ''}
        <div style="font-size:11.5px;color:var(--ink3);">Por seguridad la liga no se guarda. Genere una nueva para enviarla (la anterior deja de servir).</div></div>
      <div><button class="btn btn-ghost btn-sm" onclick="fsNuevaLiga('${doc.id}','${f.id}',this)">🔄 Generar liga</button></div></div>`;
  }
  const liga = fsLiga(token);
  const msj = FirmaSimple.mensajeLiga(doc.titulo, f.nombre, empresa, liga);
  const wa = f.telefono && FirmaSimple.telefonoWhatsApp(f.telefono) ? FirmaSimple.ligaWhatsApp(f.telefono, msj) : 'https://wa.me/?text=' + encodeURIComponent(msj);
  return `<div class="fs-liga">
      <div style="min-width:0;"><strong>${esc(f.nombre)}</strong>${f.rol ? ' · ' + esc(f.rol) : ''}
        <input class="form-input" readonly value="${esc(liga)}" onclick="this.select()" style="margin-top:6px;font-size:11px;"></div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        <a class="btn btn-green btn-sm" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>
        <a class="btn btn-ghost btn-sm" href="${esc(FirmaSimple.ligaCorreo(f.email, doc.titulo, msj))}">Correo</a>
        <button class="btn btn-ghost btn-sm" onclick="fsCopiar('${esc(liga)}',this)">Copiar liga</button>
        <a class="btn btn-primary btn-sm" href="${esc(liga)}" target="_blank" rel="noopener">✍️ Firmar en esta pantalla</a>
      </div></div>`;
}

function fsMostrarResultado(doc, firmantes) {
  const caja = document.getElementById('fs-resultado');
  caja.innerHTML = `<div class="card" style="border-left:4px solid var(--green);margin-bottom:14px;">
      <div class="card-title">✅ «${esc(doc.titulo)}» listo para firma</div>
      <div class="card-sub">Mande a cada persona su liga personal, o ábrala aquí para que firme en esta pantalla. Cada liga sirve ${FirmaSimple.DIAS_LIGA} días y solo para esa persona.</div>
      ${firmantes.map(f => fsTarjetaLiga(doc, f)).join('')}
      <div style="text-align:right;margin-top:8px;"><button class="btn btn-ghost btn-sm" onclick="document.getElementById('fs-resultado').style.display='none'">Cerrar</button></div>
    </div>`;
  caja.style.display = 'block';
  caja.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function fsCopiar(texto, btn) {
  try { await navigator.clipboard.writeText(texto); btn.textContent = '✔ Copiada'; setTimeout(() => { btn.textContent = 'Copiar liga'; }, 1800); }
  catch (_) { prompt('Copie la liga:', texto); }
}

async function fsNuevaLiga(docId, firmanteId, btn) {
  if (!confirm('Se generará una liga nueva y la anterior dejará de funcionar. ¿Continuar?')) return;
  btn.disabled = true;
  try {
    const j = await fsApi('nueva_liga', { id: docId, firmante_id: firmanteId });
    FS_LIGAS[firmanteId] = j.firmante.token;
    await fsDetalle(docId);
  } catch (e) { alert(e.message); btn.disabled = false; }
}

// ── Fotos de identidad (nivel «identidad») ──────────────────────────────
const FS_FOTO_NOMBRE = { identificacion_frente: 'Identificación (frente)', identificacion_reverso: 'Identificación (reverso)', selfie: 'Selfie' };

function fsIdentidadDe(doc, f, evidencias) {
  if (doc.nivel !== 'identidad') return '';
  const mias = evidencias.filter(e => e.firmante_id === f.id);
  if (!mias.length) {
    return `<div class="fs-identidad" style="color:var(--ink3);">🪪 ${f.estado === 'firmado' ? 'Sin fotos registradas.' : 'Tomará foto de su identificación y una selfie al firmar.'}</div>`;
  }
  const lista = mias.map(e => esc(FS_FOTO_NOMBRE[e.tipo] || e.tipo) + (e.tipo === 'selfie' ? (e.origen === 'camara' ? ' (cámara en vivo)' : ' (foto subida)') : '')).join(' · ');
  return `<div class="fs-identidad">🪪 ${lista}
      <button class="btn btn-ghost btn-sm" style="margin-left:6px;" onclick="fsVerIdentidad('${doc.id}','${f.id}',this)">👁 Ver fotos</button>
      <div id="fs-fotos-${f.id}" class="fs-fotos"></div></div>`;
}

async function fsVerIdentidad(id, firmanteId, btn) {
  const caja = document.getElementById('fs-fotos-' + firmanteId);
  if (!caja) return;
  if (caja.dataset.abierto === '1') { caja.innerHTML = ''; caja.dataset.abierto = ''; btn.textContent = '👁 Ver fotos'; return; }
  btn.disabled = true;
  try {
    const j = await fsApi('ver_identidad', { id, firmante_id: firmanteId });
    caja.innerHTML = j.fotos.map(ft => `<figure>
        <a href="${esc(ft.url)}" target="_blank" rel="noopener"><img src="${esc(ft.url)}" alt="${esc(FS_FOTO_NOMBRE[ft.tipo] || ft.tipo)}" loading="lazy"></a>
        <figcaption>${esc(FS_FOTO_NOMBRE[ft.tipo] || ft.tipo)}<br><span title="SHA-256">${esc(String(ft.sha256).slice(0, 16))}…</span></figcaption>
      </figure>`).join('') +
      '<div class="fs-fotos-nota">Compare usted la selfie con la identificación: el sistema no reconoce caras. Las ligas de las fotos duran 5 minutos y cada consulta queda en la bitácora.</div>';
    caja.dataset.abierto = '1';
    btn.textContent = 'Ocultar fotos';
  } catch (e) { alert(e.message); }
  finally { btn.disabled = false; }
}

// ── Copia en el expediente de cada trabajador ──────────────────────────
function fsTextoExpediente(ex) {
  if (!ex) return '';
  const partes = [];
  const listos = (ex.guardados || []).concat(ex.ya_estaban || []);
  if (listos.length) partes.push(`<div>📁 Guardado en el expediente de: <strong>${listos.map(esc).join(', ')}</strong> (Expedientes de trabajadores → Documentos).</div>`);
  if ((ex.sin_trabajador || []).length) partes.push(`<div style="color:var(--ink3);">Sin expediente (no se encontró en la plantilla con ese nombre, o hay dos iguales): ${ex.sin_trabajador.map(esc).join(', ')}.</div>`);
  if ((ex.errores || []).length) partes.push(`<div style="color:var(--red);">No se pudo guardar en el expediente de: ${ex.errores.map(esc).join(', ')}. Use «📁 Guardar en expedientes» para reintentar.</div>`);
  return partes.length ? `<div class="fs-expediente">${partes.join('')}</div>` : '';
}

async function fsArchivarExpediente(id, btn) {
  const txt = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando…'; }
  try {
    const j = await fsApi('archivar_expediente', { id });
    const ex = j.expediente || {};
    const listos = (ex.guardados || []).concat(ex.ya_estaban || []);
    let msg = listos.length ? '📁 Guardado en el expediente de: ' + listos.join(', ') + '.' : 'Ningún firmante se encontró en la plantilla de trabajadores.';
    if ((ex.sin_trabajador || []).length) msg += '\n\nSin expediente: ' + ex.sin_trabajador.join(', ') + ' (no está en la plantilla con ese nombre, o hay dos iguales).';
    if ((ex.errores || []).length) msg += '\n\nNo se pudo guardar para: ' + ex.errores.join(', ') + '. Intente de nuevo.';
    alert(msg);
    await fsCargar(true);
  } catch (e) { alert(e.message); }
  finally { if (btn) { btn.disabled = false; btn.textContent = txt; } }
}

// ── Detalle: firmantes, ligas y bitácora ───────────────────────────────
async function fsDetalle(id) {
  const caja = document.getElementById('fs-resultado');
  caja.innerHTML = '<div class="card" style="text-align:center;color:var(--ink3);">Cargando…</div>';
  caja.style.display = 'block';
  caja.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const j = await fsApi('detalle', { id });
    const d = j.documento;
    const nombreDe = (fid) => (j.firmantes.find(f => f.id === fid) || {}).nombre || '';
    caja.innerHTML = `<div class="card" style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div class="card-title" style="overflow-wrap:anywhere;">${esc(d.titulo)}</div><div>${fsBadge(d.estado)}</div></div>
      <div class="card-sub">Folio ${esc(d.id)}<br>Huella SHA-256 del original: <span style="font-family:monospace;font-size:10.5px;overflow-wrap:anywhere;">${esc(d.archivo_sha256)}</span></div>
      ${d.nivel === 'identidad' ? '<div class="fs-nivel" style="margin-top:8px;display:inline-block;">🪪 Con identificación y selfie</div>' : ''}
      ${j.firmantes.map(f => fsTarjetaLiga(d, f) + fsIdentidadDe(d, f, j.evidencias || [])).join('')}
      ${fsTextoExpediente(j.expediente)}
      <details style="margin-top:10px;"><summary style="cursor:pointer;font-size:12.5px;font-weight:600;">Bitácora (${j.eventos.length})</summary>
        <div style="font-size:12px;margin-top:6px;">
          ${j.eventos.map(e => `<div style="padding:5px 0;border-bottom:1px solid var(--border);">
            <strong>${esc(FirmaSimple.EVENTOS[e.tipo] || e.tipo)}</strong>${e.firmante_id ? ' · ' + esc(nombreDe(e.firmante_id)) : ''}
            <span style="color:var(--ink3);">· ${fsFecha(e.ts)}${e.ip ? ' · IP ' + esc(e.ip) : ''}</span>
            ${e.motivo ? `<div style="color:var(--ink3);">Motivo: ${esc(e.motivo)}</div>` : ''}</div>`).join('')}
        </div></details>
      <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;margin-top:10px;">
        ${d.estado === 'completo' ? `<button class="btn btn-green btn-sm" onclick="fsDescargar('${d.id}','firmado',this)">⬇ Firmado con constancia</button>` : ''}
        <button class="btn btn-ghost btn-sm" onclick="document.getElementById('fs-resultado').style.display='none'">Cerrar</button>
      </div></div>`;
  } catch (e) {
    caja.innerHTML = `<div class="card" style="color:var(--red);font-size:13px;">${esc(e.message)}</div>`;
  }
}
