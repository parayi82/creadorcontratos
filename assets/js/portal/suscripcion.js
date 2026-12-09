//! Portal del cliente · suscripción: planes, historial de pagos, portal de facturación
//! de Stripe y preferencias de notificación.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
const CATALOGO_PLANES = [
  { nombre:'Micro',    orden:1, cuota:899,   rango:'1 a 15 trabajadores' },
  { nombre:'PyME',     orden:2, cuota:1999,  rango:'16 a 50 trabajadores' },
  { nombre:'Mediana',  orden:3, cuota:4499,  rango:'51 a 150 trabajadores' },
  { nombre:'Empresa',  orden:4, cuota:9999,  rango:'151 a 500 trabajadores' },
  { nombre:'Básico',   orden:0, cuota:499,   rango:'plan anterior', legacy:true },
  { nombre:'Estándar', orden:0, cuota:799,   rango:'plan anterior', legacy:true },
  { nombre:'Pro',      orden:0, cuota:2399,  rango:'plan anterior', legacy:true },
];
// Compara nombres de plan ignorando acentos y mayúsculas ("Estandar" === "Estándar")
function _normPlan(t){ return String(t||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,''); }

function renderSuscripcion(){
  const c = clienteActual;
  const featuresComunes = ['Contratos sin límite (8+ modalidades) y por sector','Actas, finiquitos y formatos de RH sin límite','NOM-035, Reglamento Interior y comisiones mixtas','Expedientes digitales y control de asistencias','Pruebas psicométricas para selección de personal','Reportes gerenciales exportables a PDF','Asistente Legal IA + biblioteca de 46+ consultas','Checklist de contratación y políticas internas','Alertas multicanal + WhatsApp directo','Auditoría anual y asesoría reactiva'];
  document.getElementById('plan-card').innerHTML = `
    <div class="plan-name">Plan ${c.plan}</div>
    <div class="plan-precio">$${c.cuota.toLocaleString('es-MX')}<span>/mes, IVA incluido</span></div>
    <div class="plan-status" id="plan-status-linea">● Activo · Próximo pago: ${c.proximoPago}</div>
    <div class="plan-features">
      ${featuresComunes.map(f=>`<div class="plan-feature">${f}</div>`).join('')}
    </div>`;

  // Upgrade — solo se muestran planes de orden superior al actual
  const planActualInfo = CATALOGO_PLANES.find(p => _normPlan(p.nombre) === _normPlan(c.plan));
  const ordenActual = planActualInfo ? planActualInfo.orden : 1;
  const superiores = CATALOGO_PLANES.filter(p => p.orden > ordenActual && !p.legacy);

  const upgradeCont = document.getElementById('upgrade-opciones');
  if (!superiores.length) {
    // Ya está en el plan más alto: ofrecer plan a medida para +500 trabajadores
    document.getElementById('upgrade-card').style.display = 'block';
    upgradeCont.innerHTML = `
      <div style="padding:14px;border:1px solid var(--border);border-radius:var(--r-sm);font-size:12px;color:var(--ink2);line-height:1.6;">
        Usted ya cuenta con el plan más alto. ¿Su empresa superó los <strong>500 trabajadores</strong>?
        Contáctenos por WhatsApp o desde <strong>Solicitar asesoría</strong> para diseñar un plan a su medida.
      </div>`;
  } else {
    document.getElementById('upgrade-card').style.display = 'block';
    upgradeCont.innerHTML = superiores.map(p=>`
      <div style="padding:14px;border:1px solid var(--border);border-radius:var(--r-sm);display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <div>
          <div style="font-size:13px;font-weight:600;">Plan ${p.nombre}</div>
          <div style="font-size:18px;font-weight:800;color:var(--navy2);margin:2px 0;">$${p.cuota.toLocaleString('es-MX')}<span style="font-size:12px;font-weight:400;color:var(--ink3);">/mes</span></div>
          <div style="font-size:11px;color:var(--ink3);">${p.rango}</div>
        </div>
        <button class="btn btn-primary btn-sm" onclick="solicitarUpgrade('${p.nombre}')">Subir a ${p.nombre} →</button>
      </div>`).join('');
  }

  // Historial de pagos: cargar desde Stripe en segundo plano
  const histEl = document.getElementById('historial-pagos');
  histEl.innerHTML = '<div style="text-align:center;padding:16px;color:var(--ink3);font-size:12px;">Cargando historial de pagos…</div>';
  cargarHistorialPagos(c);

  // El botón de facturas solo tiene sentido si el cliente pagó por Stripe
  document.getElementById('btn-ver-facturas').style.display = c.stripeCustomerId ? 'block' : 'none';
}

async function cargarHistorialPagos(c){
  const histEl = document.getElementById('historial-pagos');
  try {
    const { data: _ses } = await sbAuth.auth.getSession();
    const _tok = _ses?.session?.access_token;
    if (!_tok) throw new Error('Sesión no válida. Inicie sesión nuevamente.');
    const resp = await fetch('/.netlify/functions/historial-pagos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + _tok },
      body: JSON.stringify({ rfc: c.rfc }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Error al consultar pagos');

    // Actualizar la línea de estado del plan con datos reales de Stripe
    const s = data.suscripcion;
    const statusLinea = document.getElementById('plan-status-linea');
    if (s && statusLinea) {
      const punto = s.status === 'active' || s.status === 'trialing' ? '●' : '⚠';
      statusLinea.textContent = `${punto} ${s.statusLabel}` +
        (s.proximoPago ? ` · Próximo pago: ${s.proximoPago}` : '') +
        (s.cancelaAlFinal ? ' · Se cancelará al final del periodo' : '');
    } else if (data.manual && statusLinea) {
      statusLinea.textContent = '● Activo · Suscripción administrada por su asesor';
    }

    const pagos = data.pagos || [];
    if (data.manual) {
      histEl.innerHTML = '<div style="text-align:center;padding:16px;color:var(--ink3);font-size:12px;">Su suscripción fue dada de alta directamente con su asesor, por lo que no hay cargos de Stripe que mostrar aquí.<br>Para dudas sobre sus pagos, contáctenos por WhatsApp.</div>';
      const sl = document.getElementById('plan-status-linea');
      if (sl) sl.textContent = '● Activo · Suscripción administrada por su asesor';
      return;
    }
    // Si la función auto-vinculó la cuenta con Stripe, habilitar el botón de facturas
    document.getElementById('btn-ver-facturas').style.display = 'block';
    if (!pagos.length) {
      histEl.innerHTML = '<div style="text-align:center;padding:16px;color:var(--ink3);font-size:12px;">Sin pagos registrados todavía.</div>';
      return;
    }
    histEl.innerHTML = pagos.map(p=>`
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--border);font-size:13px;">
        <div>
          <div style="font-weight:500;">${p.mes}</div>
          <div style="font-size:11px;color:var(--ink3);">${p.metodo}${p.fecha?` · ${p.fecha}`:''}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:600;">$${(p.monto||0).toLocaleString('es-MX',{minimumFractionDigits:2})}</div>
          <span class="badge ${p.status==='Pagado'?'badge-green':'badge-amber'}">${p.status}</span>
          ${p.recibo?`<div><a href="${p.recibo}" target="_blank" style="font-size:11px;color:var(--navy2);">Ver recibo →</a></div>`:''}
        </div>
      </div>`).join('');
  } catch(e) {
    histEl.innerHTML = `<div style="text-align:center;padding:16px;color:var(--ink3);font-size:12px;">No se pudo cargar el historial de pagos.<br><span style="font-size:11px;">${e.message||e}</span></div>`;
  }
}

function solicitarUpgrade(planDestino){
  if (!confirm(`¿Solicitar el cambio a Plan ${planDestino}? Su asesor confirmará el cambio y ajustará su cobro a partir del siguiente período.`)) return;
  goPanel('solicitudes');
  setTimeout(()=>{
    const desc = document.getElementById('sol-descripcion');
    const tipo = document.getElementById('sol-tipo');
    if (desc) desc.value = `Solicito cambiar mi suscripción del Plan ${clienteActual.plan} al Plan ${planDestino}.`;
    if (tipo) tipo.value = 'Otro';
  }, 50);
}

async function abrirPortalFacturacion(){
  const btn = document.getElementById('btn-ver-facturas');
  const textoOriginal = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Generando enlace seguro...';
  try {
    const { data: _ses } = await sbAuth.auth.getSession();
    const _tok = _ses?.session?.access_token;
    if (!_tok) throw new Error('Sesión no válida. Inicie sesión nuevamente.');
    const resp = await fetch('/.netlify/functions/portal-facturacion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + _tok },
      body: JSON.stringify({ rfc: clienteActual.rfc }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'No se pudo generar el enlace.');
    window.open(data.url, '_blank');
  } catch(e) {
    alert('No se pudo abrir el portal de facturación: ' + (e.message || e));
  }
  btn.disabled = false;
  btn.textContent = textoOriginal;
}

function renderNotifPrefs(){
  const prefs = [
    {label:'Alertas de vencimiento', desc:'7 días antes de cada obligación', id:'np-venc', default:true},
    {label:'Resumen semanal', desc:'Resumen de estado del compliance cada lunes', id:'np-resumen', default:true},
    {label:'Cambios en la LFT', desc:'Notificaciones ante reformas legislativas', id:'np-ley', default:true},
    {label:'Respuesta del asesor', desc:'Cuando su asesor responde una solicitud', id:'np-asesor', default:true},
    {label:'Nuevos documentos disponibles', desc:'Cuando se agreguen documentos a su expediente', id:'np-docs', default:false},
  ];
  document.getElementById('notif-prefs').innerHTML = prefs.map(p=>`
    <div class="notif-row">
      <div class="notif-info">
        <div class="notif-label">${p.label}</div>
        <div class="notif-desc">${p.desc}</div>
      </div>
      <label class="toggle">
        <input type="checkbox" ${p.default?'checked':''}>
        <div class="toggle-track"></div>
        <div class="toggle-thumb"></div>
      </label>
    </div>`).join('');
}

