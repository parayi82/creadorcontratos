//! Portal del cliente · inicio y cumplimiento: tablero de inicio, compliance, alertas,
//! NOM-035, NOM del sector transporte y guía de comisiones mixtas.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ════════════════════════════════════════════
// NOM-035 — DASHBOARD DE CUMPLIMIENTO
// ════════════════════════════════════════════
const NOM035_ELEMENTOS = [
  { id:'e1', num:'1', titulo:'Política de prevención de riesgos psicosociales', art:'Arts. 7, 8 y 9 NOM-035', items:[
    { id:'e1i1', texto:'Elaborar la política escrita de prevención de riesgos psicosociales', art:'Art. 8.1' },
    { id:'e1i2', texto:'Difundir la política entre todos los trabajadores (mínimo una vez al año)', art:'Art. 8.2' },
    { id:'e1i3', texto:'La política establece mecanismos de participación de los trabajadores', art:'Art. 8.3' },
    { id:'e1i4', texto:'Revisar y actualizar la política al menos una vez al año', art:'Art. 8.4' },
  ]},
  { id:'e2', num:'2', titulo:'Identificación y análisis de factores de riesgo psicosocial', art:'Arts. 7.2, 8.1 y Guías de referencia I y II', items:[
    { id:'e2i1', texto:'Aplicar la Guía de Referencia I (≤50 trabajadores) o evaluación con instrumento validado (>50)', art:'Art. 7.2' },
    { id:'e2i2', texto:'Evaluar las condiciones del entorno organizacional (Guía de Referencia II)', art:'Art. 7.3' },
    { id:'e2i3', texto:'Identificar trabajadores expuestos a violencia laboral', art:'Art. 7.4' },
    { id:'e2i4', texto:'Documentar y conservar los resultados de la evaluación (mínimo 2 años)', art:'Art. 7.5' },
  ]},
  { id:'e3', num:'3', titulo:'Medidas y acciones de control', art:'Art. 8.5 NOM-035', items:[
    { id:'e3i1', texto:'Establecer medidas de prevención y control para los factores de riesgo identificados', art:'Art. 8.5.1' },
    { id:'e3i2', texto:'Difundir las medidas entre los trabajadores afectados', art:'Art. 8.5.2' },
    { id:'e3i3', texto:'Implementar acciones de mejora en el entorno organizacional', art:'Art. 8.5.3' },
    { id:'e3i4', texto:'Elaborar un plan de acción con responsables y fechas de seguimiento', art:'Art. 8.5.4' },
  ]},
  { id:'e4', num:'4', titulo:'Práctica de exámenes médicos y psicológicos', art:'Art. 8.6 NOM-035 (aplica si hay trabajadores con riesgo identificado)', items:[
    { id:'e4i1', texto:'Ofrecer exámenes médicos a trabajadores identificados con exposición a factores de riesgo', art:'Art. 8.6.1' },
    { id:'e4i2', texto:'Garantizar la confidencialidad de los resultados médicos', art:'Art. 8.6.2' },
    { id:'e4i3', texto:'Documentar la oferta de exámenes aunque el trabajador decline realizarlos', art:'Art. 8.6.3' },
  ]},
  { id:'e5', num:'5', titulo:'Información y capacitación a trabajadores', art:'Art. 8.7 NOM-035', items:[
    { id:'e5i1', texto:'Proporcionar información a los trabajadores sobre los factores de riesgo psicosocial', art:'Art. 8.7.1' },
    { id:'e5i2', texto:'Capacitar a quienes participan en la identificación y análisis de factores de riesgo', art:'Art. 8.7.2' },
    { id:'e5i3', texto:'Capacitar a los jefes directos en prevención de violencia laboral y hostigamiento', art:'Art. 8.7.3' },
  ]},
];

function nom035Key(){
  return 'nom035_'+(_rfcReal||clienteActual?.rfc||'demo');
}

function nom035Toggle(itemId){
  const saved = JSON.parse(localStorage.getItem(nom035Key())||'{}');
  saved[itemId] = !saved[itemId];
  localStorage.setItem(nom035Key(), JSON.stringify(saved));
  renderNom035();
}

function renderNom035(){
  const el = document.getElementById('nom035-contenido');
  if(!el) return;
  const saved = JSON.parse(localStorage.getItem(nom035Key())||'{}');

  const totalItems = NOM035_ELEMENTOS.reduce((s,e)=>s+e.items.length,0);
  const doneItems  = NOM035_ELEMENTOS.reduce((s,e)=>s+e.items.filter(i=>saved[i.id]).length,0);
  const pct = totalItems>0 ? Math.round(doneItems/totalItems*100) : 0;

  const ringColor = pct>=75?'#0d9488':pct>=40?'#d97706':'#dc2626';
  const ringText  = pct>=75?'✅ Cumplimiento alto':pct>=40?'⚠️ Cumplimiento parcial':'🔴 Cumplimiento bajo';
  const circum = 2*Math.PI*30;
  const dash   = (pct/100)*circum;

  let html = `<div style="margin-bottom:16px;">
    <div style="font-size:13px;color:var(--ink2);line-height:1.5;padding:10px 14px;background:var(--sky);border:1px solid var(--border2);border-radius:var(--r-sm);">
      <strong>NOM-035-STPS-2018</strong> · Factores de riesgo psicosocial en el trabajo. Marque los elementos que su empresa ya tiene implementados para visualizar su nivel de cumplimiento.
    </div>
  </div>
  <div class="nom-prog-wrap">
    <div class="nom-ring">
      <svg width="80" height="80" viewBox="0 0 80 80">
        <circle cx="40" cy="40" r="30" fill="none" stroke="var(--border2)" stroke-width="8"/>
        <circle cx="40" cy="40" r="30" fill="none" stroke="${ringColor}" stroke-width="8"
          stroke-dasharray="${dash.toFixed(1)} ${circum.toFixed(1)}" stroke-linecap="round"/>
      </svg>
      <div class="nom-ring-label">${pct}%<span class="nom-ring-sub">${doneItems}/${totalItems}</span></div>
    </div>
    <div style="flex:1;">
      <div style="font-size:15px;font-weight:700;color:var(--ink);margin-bottom:4px;">${ringText}</div>
      <div style="font-size:12px;color:var(--ink3);line-height:1.5;">${doneItems} de ${totalItems} requisitos cumplidos · El progreso se guarda en este navegador automáticamente.</div>
      <div style="margin-top:8px;">
        <div style="height:6px;border-radius:3px;background:var(--border2);overflow:hidden;">
          <div style="height:100%;width:${pct}%;background:${ringColor};border-radius:3px;transition:width .4s;"></div>
        </div>
      </div>
    </div>
  </div>`;

  NOM035_ELEMENTOS.forEach(elem=>{
    const elemDone = elem.items.filter(i=>saved[i.id]).length;
    const elemPct  = Math.round(elemDone/elem.items.length*100);
    const badgeBg  = elemDone===elem.items.length?'#ccfbf1':elemDone>0?'#fef3c7':'#fee2e2';
    const badgeCol = elemDone===elem.items.length?'#0f766e':elemDone>0?'#92400e':'#991b1b';
    html += `<div class="nom-seccion">
      <div class="nom-seccion-hdr">
        <div style="width:24px;height:24px;border-radius:50%;background:var(--navy);color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;">${elem.num}</div>
        <div class="nom-seccion-title">${elem.titulo}<br><span style="font-size:10px;color:var(--ink3);font-weight:400;">${elem.art}</span></div>
        <div class="nom-seccion-badge" style="background:${badgeBg};color:${badgeCol};">${elemDone}/${elem.items.length}</div>
      </div>`;
    elem.items.forEach(item=>{
      const checked = !!saved[item.id];
      html += `<div class="nom-item" onclick="nom035Toggle('${item.id}')">
        <input type="checkbox" ${checked?'checked':''} onclick="event.stopPropagation();nom035Toggle('${item.id}')">
        <div>
          <div class="nom-item-text" style="${checked?'text-decoration:line-through;opacity:.55;':''}">${item.texto}</div>
          <div class="nom-item-art">${item.art}</div>
        </div>
      </div>`;
    });
    html += `</div>`;
  });

  html += `<div style="margin-top:14px;padding:12px 14px;background:var(--sky);border:1px solid var(--border2);border-radius:var(--r-sm);font-size:12px;color:var(--ink2);line-height:1.6;">
    ⚠️ <strong>Nota legal:</strong> Esta herramienta es de autoevaluación orientativa. La NOM-035 obliga a empresas de todos los tamaños; las obligaciones difieren según número de trabajadores (1-15, 16-50, más de 50). Para auditorías formales de la STPS, consulte a su asesor.
    <div style="margin-top:8px;"><button class="btn btn-primary btn-sm" onclick="goPanel('solicitudes')">Consultar a mi asesor →</button></div>
  </div>`;

  el.innerHTML = html;
}

// ════════════════════════════════════════════
// RENDERS
// ════════════════════════════════════════════
const scoreColor = s => s>=80?'var(--green)':s>=50?'var(--amber)':'var(--red)';

function renderInicio(){
  const c = clienteActual;

  // Stats
  document.getElementById('inicio-stats').innerHTML = `
    <div class="stat-card"><div class="stat-label">Trabajadores</div><div class="stat-value">${c.trabajadores}</div><div class="stat-sub">${c.giro}</div></div>
    <div class="stat-card"><div class="stat-label">Compliance</div><div class="stat-value" style="color:${scoreColor(c.score)}">${c.score}%</div><div class="stat-sub">Score actual</div></div>
    <div class="stat-card"><div class="stat-label">Alertas activas</div><div class="stat-value" style="color:var(--amber)">${c.alertas.length}</div><div class="stat-sub">requieren atención</div></div>
    <div class="stat-card"><div class="stat-label">Documentos</div><div class="stat-value">${c.docs.length}</div><div class="stat-sub">en su expediente</div></div>`;

  // Score
  document.getElementById('inicio-score').innerHTML = `<span style="color:${scoreColor(c.score)}">${c.score}</span>`;

  // Semáforo compacto
  const compItems = Object.entries(c.compliance).slice(0,4);
  document.getElementById('inicio-sem-grid').innerHTML = compItems.map(([k,v])=>`
    <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:var(--surface);border-radius:6px;">
      <span style="font-size:16px;">${v.icon}</span>
      <div style="flex:1;min-width:0;">
        <div style="font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${k}</div>
        <span class="${v.status==='ok'?'badge-green':v.status==='warn'?'badge-amber':'badge-red'} badge" style="margin-top:2px;">${v.label}</span>
      </div>
    </div>`).join('');

  // Alertas
  document.getElementById('inicio-alertas').innerHTML = c.alertas.length
    ? c.alertas.slice(0,3).map(alertHTML).join('')
    : '<div style="font-size:12px;color:var(--ink3);text-align:center;padding:16px;">✅ Sin alertas activas</div>';

  // Obligaciones
  document.getElementById('inicio-obligaciones').innerHTML = c.obligaciones.map(o=>`
    <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border);">
      <div style="font-size:11px;font-weight:600;color:${o.dias<=7?'var(--red)':o.dias<=30?'var(--amber)':'var(--ink3)'};min-width:70px;">${o.dias}d</div>
      <div style="font-size:12px;flex:1;">${o.label}</div>
      <div style="font-size:11px;color:var(--ink3);">${o.fecha}</div>
    </div>`).join('') || '<div style="font-size:12px;color:var(--ink3);padding:10px 0;">Sin obligaciones próximas</div>';
}

function renderCompliance(){
  const c = clienteActual;
  document.getElementById('comp-score-num').innerHTML = `<span style="color:${scoreColor(c.score)}">${c.score}</span>`;
  document.getElementById('comp-sem-grid').innerHTML = Object.entries(c.compliance).map(([k,v])=>`
    <div class="sem-item">
      <div class="sem-item-icon">${v.icon}</div>
      <div class="sem-item-label">${k}</div>
      <div class="sem-item-status ${v.status==='ok'?'status-ok':v.status==='warn'?'status-warn':'status-bad'}">${v.label}</div>
    </div>`).join('');

  // Historial
  document.getElementById('comp-detalle').innerHTML = `
    <div class="card" style="margin-top:16px;">
      <div class="card-title" style="margin-bottom:14px;">Historial de actividad</div>
      <div>${c.historial.map(h=>`
        <div class="tl-item">
          <div class="tl-dot ${h.cl}">${h.icon}</div>
          <div class="tl-body"><div class="tl-title">${h.titulo}</div><div class="tl-date">${h.fecha}</div></div>
        </div>`).join('')}</div>
    </div>`;

  // Gráficas
  renderGraficasCompliance(c);
}

function renderAlertas(){
  const c = clienteActual;
  document.getElementById('alertas-lista').innerHTML = c.alertas.length
    ? `<div class="card"><div class="card-title" style="margin-bottom:14px;">Alertas activas (${c.alertas.length})</div>${c.alertas.map(alertHTML).join('')}</div>`
    : `<div class="card" style="text-align:center;padding:48px;">
        <div style="font-size:40px;margin-bottom:12px;">✅</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:6px;">Sin alertas activas</div>
        <div style="font-size:13px;color:var(--ink3);">Su empresa está al día en todas las obligaciones</div>
      </div>`;
}

function alertHTML(a){
  const cls = a.tipo==='urgent'?'alert-urgent':a.tipo==='warn'?'alert-warn':'alert-info';
  const icon = a.tipo==='urgent'?'🚨':a.tipo==='warn'?'⚠️':'ℹ️';
  const dias = a.dias>0?`${a.dias} días`:a.tipo==='urgent'?'Vencido':'—';
  let clickable='';
  if(a.url){
    const c=clienteActual||{};
    const params=`?empresa=${encodeURIComponent(c.empresa||'')}&rfc=${encodeURIComponent(c.rfc||'')}`;
    clickable=` style="cursor:pointer;" title="Abrir generador" onclick="window.open('${a.url}${params}')"`;
  }
  return `<div class="alert-item ${cls}"${clickable}>
    <div class="alert-icon">${icon}</div>
    <div class="alert-body">
      <div class="alert-title">${a.titulo}</div>
      <div class="alert-desc">${a.desc}</div>
    </div>
    <div class="alert-days">${a.url?'Resolver →':dias}</div>
  </div>`;
}

// ════════════════════════════════════════════
// NOM — SECTOR TRANSPORTE (autotransporte de carga)
// ════════════════════════════════════════════
// Normas de la SCT (hoy SICT) para el autotransporte de carga. Lista y
// descripciones tomadas de transporte.mx ("Normas Oficiales Mexicanas NOMs que
// aplican para el autotransporte de carga en México", consultado el 3 dic 2026).
// Solo la NOM-012 trae enlace verificado al DOF en esa fuente; las demás se
// buscan en el DOF por su clave. El avance se guarda en este navegador, por RFC
// (igual que NOM-035).
const NOM_TRANSPORTE = [
  { id:'carga', titulo:'Autotransporte de carga', icon:'🚛', normas:[
    { id:'nom012', clave:'NOM-012-SCT-2-2017', texto:'Regula el peso y dimensiones máximas de los vehículos de autotransporte que transitan en vías generales de comunicación de jurisdicción federal.', dof:'https://www.dof.gob.mx/nota_detalle_popup.php?codigo=5508944' },
    { id:'nom068', clave:'NOM-068-SCT-2-2014', texto:'Establece las condiciones físico-mecánicas y de seguridad para la operación de vehículos de autotransporte federal de carga.' },
    { id:'nom015', clave:'NOM-015-SCT-2-2022', texto:'Define las condiciones de seguridad en la estiba y sujeción de la carga que deben cumplir los vehículos de autotransporte.' },
    { id:'nom014', clave:'NOM-014-SCT-2-2021', texto:'Especifica los requisitos técnicos y métodos de prueba de defensas traseras para vehículos con peso bruto vehicular superior a 4,536 kg.' },
    { id:'nom035sct', clave:'NOM-035-SCT-2-2022', texto:'Establece especificaciones de seguridad y métodos de prueba para remolques, semirremolques y convertidores.' },
    { id:'nom040', clave:'NOM-040-SCT-2-2012', texto:'Regula el transporte de objetos indivisibles de gran peso y/o volumen, así como las dimensiones de las combinaciones vehiculares y grúas industriales.' },
    { id:'nom087', clave:'NOM-087-SCT-2-2017', texto:'Establece los tiempos de conducción y pausas para conductores de los servicios de autotransporte federal.', laboral:true },
  ]},
  { id:'peligrosos', titulo:'Materiales y residuos peligrosos', icon:'⚠️', opcional:true, normas:[
    { id:'nom003', clave:'NOM-003-SCT-2008', texto:'Define las características de las etiquetas de envases y embalajes destinados al transporte de sustancias, materiales y residuos peligrosos.' },
    { id:'nom004', clave:'NOM-004-SCT-2008', texto:'Establece el sistema de identificación de unidades destinadas al transporte de sustancias, materiales y residuos peligrosos.' },
    { id:'nom005', clave:'NOM-005-SCT-2008', texto:'Proporciona información de emergencia para el transporte de sustancias, materiales y residuos peligrosos.' },
    { id:'nom006', clave:'NOM-006-SCT-2-2023', texto:'Establece aspectos básicos de seguridad para el transporte terrestre de materiales y residuos peligrosos.' },
    { id:'nom011', clave:'NOM-011-1-SCT-2-2022', texto:'Especifica las condiciones para el transporte de sustancias y materiales peligrosos envasados y/o embalados en cantidades limitadas.' },
    { id:'nom020', clave:'NOM-020-SCT-2-2022', texto:'Define las especificaciones generales para el diseño, construcción y pruebas de autotanques destinados al transporte de sustancias, materiales y residuos peligrosos.' },
    { id:'nom028', clave:'NOM-028-SCT2/2010', texto:'Establece disposiciones especiales y generales para el transporte de sustancias, materiales y residuos peligrosos de la clase 3 (líquidos inflamables).' },
  ]},
];
const NOMT_ESTADOS = { cumple:{ t:'Cumple', bg:'#ccfbf1', col:'#0f766e' }, pendiente:{ t:'Pendiente', bg:'#fef3c7', col:'#92400e' }, na:{ t:'No aplica', bg:'#f1f5f9', col:'#64748b' } };

function nomTransporteKey(){ return 'nomtransporte_'+(_rfcReal||clienteActual?.rfc||'demo'); }
function nomTransporteLeer(){ try { return JSON.parse(localStorage.getItem(nomTransporteKey())||'{}') || {}; } catch(e){ return {}; } }
function nomTransporteGuardar(d){ try { localStorage.setItem(nomTransporteKey(), JSON.stringify(d)); } catch(e){} }
function nomTransporteEstado(id, estado){
  const d = nomTransporteLeer();
  d[id] = d[id] === estado ? undefined : estado;   // segundo clic en el mismo estado lo limpia
  nomTransporteGuardar(d); renderNomTransporte();
}
function nomTransportePeligrosos(v){
  const d = nomTransporteLeer(); d._peligrosos = !!v; nomTransporteGuardar(d); renderNomTransporte();
}

function renderNomTransporte(){
  const el = document.getElementById('nomtransporte-contenido');
  if(!el) return;
  const d = nomTransporteLeer();
  const grupos = NOM_TRANSPORTE.filter(g => !g.opcional || d._peligrosos);
  const normas = grupos.flatMap(g => g.normas);
  const aplicables = normas.filter(n => d[n.id] !== 'na');
  const cumple = aplicables.filter(n => d[n.id] === 'cumple').length;
  const pct = aplicables.length ? Math.round(cumple/aplicables.length*100) : 0;
  const ringColor = pct>=75?'#0d9488':pct>=40?'#d97706':'#dc2626';
  const ringText  = pct>=75?'✅ Cumplimiento alto':pct>=40?'⚠️ Cumplimiento parcial':'🔴 Cumplimiento bajo';
  const circum = 2*Math.PI*30, dash = (pct/100)*circum;

  let html = `<div style="margin-bottom:16px;">
    <div style="font-size:13px;color:var(--ink2);line-height:1.5;padding:10px 14px;background:var(--sky);border:1px solid var(--border2);border-radius:var(--r-sm);">
      <strong>Normas Oficiales Mexicanas para el autotransporte de carga</strong> · Emitidas por la SCT (hoy SICT). Marque el estado de cada norma en su empresa para ver su nivel de cumplimiento.
    </div>
  </div>
  <div class="nom-prog-wrap">
    <div class="nom-ring">
      <svg width="80" height="80" viewBox="0 0 80 80">
        <circle cx="40" cy="40" r="30" fill="none" stroke="var(--border2)" stroke-width="8"/>
        <circle cx="40" cy="40" r="30" fill="none" stroke="${ringColor}" stroke-width="8"
          stroke-dasharray="${dash.toFixed(1)} ${circum.toFixed(1)}" stroke-linecap="round"/>
      </svg>
      <div class="nom-ring-label">${pct}%<span class="nom-ring-sub">${cumple}/${aplicables.length}</span></div>
    </div>
    <div style="flex:1;">
      <div style="font-size:15px;font-weight:700;color:var(--ink);margin-bottom:4px;">${ringText}</div>
      <div style="font-size:12px;color:var(--ink3);line-height:1.5;">${cumple} de ${aplicables.length} normas aplicables en cumplimiento · Las marcadas "No aplica" no cuentan · El avance se guarda en este navegador.</div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12px;color:var(--ink2);cursor:pointer;">
        <input type="checkbox" ${d._peligrosos?'checked':''} onchange="nomTransportePeligrosos(this.checked)" style="accent-color:var(--teal);width:16px;height:16px;">
        Mi empresa transporta sustancias, materiales o residuos peligrosos
      </label>
    </div>
  </div>`;

  grupos.forEach(g => {
    const apl = g.normas.filter(n => d[n.id] !== 'na');
    const ok  = apl.filter(n => d[n.id] === 'cumple').length;
    const badgeBg  = apl.length && ok===apl.length ? '#ccfbf1' : ok>0 ? '#fef3c7' : '#fee2e2';
    const badgeCol = apl.length && ok===apl.length ? '#0f766e' : ok>0 ? '#92400e' : '#991b1b';
    html += `<div class="nom-seccion">
      <div class="nom-seccion-hdr">
        <div style="font-size:20px;flex-shrink:0;">${g.icon}</div>
        <div class="nom-seccion-title">${g.titulo}<br><span style="font-size:10px;color:var(--ink3);font-weight:400;">${g.normas.length} normas</span></div>
        <div class="nom-seccion-badge" style="background:${badgeBg};color:${badgeCol};">${ok}/${apl.length}</div>
      </div>`;
    g.normas.forEach(n => {
      const est = d[n.id];
      const botones = Object.entries(NOMT_ESTADOS).map(([k, e]) =>
        `<button type="button" onclick="nomTransporteEstado('${n.id}','${k}')" style="font-size:11px;font-weight:600;padding:3px 9px;border-radius:12px;cursor:pointer;border:1px solid ${est===k?e.col:'var(--border2)'};background:${est===k?e.bg:'var(--white)'};color:${est===k?e.col:'var(--ink3)'};">${e.t}</button>`).join('');
      const enlace = n.dof
        ? `<a href="${n.dof}" target="_blank" rel="noopener" style="font-size:11px;">📄 Consultar en el DOF</a>`
        : `<a href="https://www.dof.gob.mx/" target="_blank" rel="noopener" style="font-size:11px;">🔎 Buscar ${n.clave} en el DOF</a>`;
      html += `<div class="nom-item" style="cursor:default;flex-wrap:wrap;">
        <div style="flex:1;min-width:220px;">
          <div class="nom-item-text" style="${est==='na'?'opacity:.55;':''}"><strong>${n.clave}</strong>${n.laboral?' <span style="font-size:10px;font-weight:700;background:#ede9fe;color:#5b21b6;padding:2px 7px;border-radius:10px;">Relación laboral</span>':''}<br>${n.texto}</div>
          <div class="nom-item-art">${enlace}${n.laboral?' · Registre la jornada de sus operadores en <a href="#" onclick="window.location.href=\'asistencias-vacaciones.html\';return false;">Expedientes y asistencias</a> o con el checador.':''}</div>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">${botones}</div>
      </div>`;
    });
    html += `</div>`;
  });

  html += `<div style="margin-top:14px;padding:12px 14px;background:var(--sky);border:1px solid var(--border2);border-radius:var(--r-sm);font-size:12px;color:var(--ink2);line-height:1.6;">
    ⚠️ <strong>Nota:</strong> Herramienta de autoevaluación orientativa. Estas son normas técnicas y de operación de la SCT (hoy SICT); además de ellas, su empresa debe cumplir las NOM de seguridad y salud de la STPS, como la NOM-035. Verifique la versión vigente de cada norma en el DOF. Fuente de la lista: transporte.mx.
    <div style="margin-top:8px;"><button class="btn btn-primary btn-sm" onclick="goPanel('solicitudes')">Consultar a mi asesor →</button></div>
  </div>`;

  el.innerHTML = html;
}
// ════════════════════════════════════════════════════════
// COMISIONES MIXTAS — Guía con checklist para el cliente
// ════════════════════════════════════════════════════════
function renderComisiones(){
  if(document.getElementById('com-checklist-wrap').children.length) return; // ya renderizado

  const COMISIONES = [
    {
      id:'sh', icon:'🦺', nombre:'Comisión Mixta de Seguridad e Higiene',
      base:'Art. 509 LFT + NOM-019-STPS-2011', colorBadge:'badge-red',
      desc:'Obligatoria para <strong>todas las empresas</strong> sin importar tamaño. Identifica y previene riesgos de trabajo. Requiere reuniones mensuales y recorridos trimestrales.',
      pasos:[
        'Designar al menos 1 representante patronal y 1 trabajador (propietario + suplente cada uno)',
        'Elaborar y firmar el Acta de Integración con nombres, puestos y RFC de integrantes',
        'Registrar la comisión ante la STPS en el SIRCE (Sistema de Registro de Comisiones)',
        'Elaborar el Programa Anual de Seguridad e Higiene con fechas de recorridos',
        'Realizar recorridos de verificación mínimo cada 3 meses y levantar acta',
        'Celebrar reuniones mensuales y documentarlas en Acta de Sesión',
        'Publicar en tablero de avisos los resultados y medidas correctivas',
        'Conservar documentación: 1 año (recorridos), 3 años (actas de sesión)',
      ]
    },
    {
      id:'cap', icon:'🎓', nombre:'Comisión Mixta de Capacitación y Adiestramiento',
      base:'Art. 153-E LFT', colorBadge:'badge-blue',
      desc:'Obligatoria con <strong>20 o más trabajadores</strong>. Planifica y vigila el programa anual de capacitación. El incumplimiento puede derivar en multas del IMSS e INFONAVIT.',
      pasos:[
        'Integrar al menos 1 representante patronal y 1 trabajador',
        'Elaborar el Acta de Integración y registrar ante la STPS (SRFT)',
        'Detectar necesidades de capacitación (DNC) con cada trabajador',
        'Elaborar el Plan y Programa Anual de Capacitación (formulario DC-2)',
        'Contratar o designar al instructor / organismo capacitador (OEC)',
        'Ejecutar los cursos y recabar firmas de asistencia',
        'Emitir Constancias de Habilidades Laborales (DC-3) a cada trabajador capacitado',
        'Reunión trimestral para revisar avances del programa',
        'Archivar DC-3, listas y planes de capacitación (mínimo 5 años)',
      ]
    },
    {
      id:'ptu', icon:'💰', nombre:'Comisión Mixta para la Determinación de PTU',
      base:'Art. 125 LFT', colorBadge:'badge-green',
      desc:'Obligatoria en empresas que generen utilidades. Verifica y dictamina el cálculo correcto de la Participación de los Trabajadores en las Utilidades.',
      pasos:[
        'Integrar la comisión en febrero de cada año',
        'Solicitar al patrón copia de la declaración anual del ISR presentada al SAT',
        'Verificar la renta gravable base del cálculo',
        'Elaborar el Dictamen de PTU firmado por la comisión',
        'Publicar el dictamen en el tablero de avisos de la empresa',
        'Pagar la PTU: mayo (PM) o junio (PF) — máximo 60 días después de declaración',
        'Recabar firma de cada trabajador al momento de cobrar',
        'Conservar la documentación mínimo 5 años',
      ]
    },
    {
      id:'esc', icon:'📈', nombre:'Comisión Mixta de Escalafón',
      base:'Arts. 158-159 LFT', colorBadge:'badge-amber',
      desc:'Obligatoria con <strong>más de 20 trabajadores</strong>. Define las reglas objetivas de ascenso y promoción, evitando conflictos y demandas por discriminación.',
      pasos:[
        'Integrar la comisión e incluirla en el Reglamento Interior de Trabajo',
        'Definir los criterios de escalafón: antigüedad, aptitud, conocimientos y disciplina',
        'Elaborar el reglamento interno de la comisión',
        'Sesionar cada vez que exista una vacante definitiva o puesto de nueva creación',
        'Documentar cada resolución de ascenso en acta firmada por ambas partes',
        'Publicar los criterios vigentes en tablero de avisos',
      ]
    },
    {
      id:'rit', icon:'📖', nombre:'Comisión Mixta de Revisión del Reglamento Interior',
      base:'Art. 424 LFT', colorBadge:'badge-gray',
      desc:'Revisa el Reglamento Interior de Trabajo cada <strong>dos años</strong> o cuando haya cambios legislativos relevantes. El RIT debe estar depositado en el CFCRL.',
      pasos:[
        'Integrar la comisión (pueden ser los mismos representantes de otra comisión)',
        'Revisar el RIT vigente frente a cambios de la LFT y condiciones de la empresa',
        'Redactar las modificaciones o ratificar el texto vigente mediante acuerdo firmado',
        'Firmar el Acuerdo de Revisión entre trabajadores y patrón',
        'Depositar el RIT actualizado ante la CFCRL (Centro Federal de Conciliación)',
        'Publicar el RIT en tablero de avisos y entregar copia a cada trabajador',
      ]
    },
  ];

  document.getElementById('com-checklist-wrap').innerHTML = COMISIONES.map(com=>{
    const n = com.pasos.length;
    return `
    <div class="card" style="margin-bottom:14px;">
      <div style="display:flex;align-items:flex-start;gap:12px;margin-bottom:14px;">
        <div style="font-size:28px;line-height:1;">${com.icon}</div>
        <div style="flex:1;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
            <div style="font-size:14px;font-weight:700;color:var(--navy2);">${com.nombre}</div>
            <span class="badge ${com.colorBadge}" style="font-size:10px;">${com.base}</span>
          </div>
          <div style="font-size:12px;color:var(--ink2);line-height:1.6;">${com.desc}</div>
        </div>
        <div id="com-prog-${com.id}" style="text-align:center;min-width:52px;flex-shrink:0;">
          <div style="font-size:18px;font-weight:800;color:var(--ink3);">0/${n}</div>
          <div style="font-size:10px;color:var(--ink3);">pasos</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${com.pasos.map((paso,i)=>`
          <label id="com-row-${com.id}-${i}" style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;padding:8px 10px;border-radius:var(--r-sm);border:1px solid var(--border);font-size:12px;color:var(--ink2);line-height:1.5;transition:background .1s;">
            <input type="checkbox" id="com-chk-${com.id}-${i}" style="margin-top:2px;accent-color:var(--navy2);flex-shrink:0;" onchange="actualizarProgresoComPortal('${com.id}',${n})">
            <span><strong style="color:var(--ink3);font-size:10px;">Paso ${i+1}.</strong> ${paso}</span>
          </label>`).join('')}
      </div>
      <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-ghost btn-sm" onclick="window.open('comisiones-mixtas.html?empresa='+encodeURIComponent(clienteActual.empresa)+'&rfc='+encodeURIComponent(clienteActual.rfc))">📄 Generar documentos de esta comisión</button>
        <button class="btn btn-ghost btn-sm" onclick="goPanel('solicitudes')">📨 Consultar a mi asesor</button>
      </div>
    </div>`;
  }).join('');
}

function actualizarProgresoComPortal(id, total){
  const checks = document.querySelectorAll(`[id^="com-chk-${id}-"]`);
  const completados = Array.from(checks).filter(c=>c.checked).length;
  const el = document.getElementById(`com-prog-${id}`);
  if(!el) return;
  const pct = Math.round(completados/total*100);
  const color = pct===100?'var(--green)':pct>=50?'#d97706':'var(--ink3)';
  el.innerHTML = `<div style="font-size:18px;font-weight:800;color:${color};">${completados}/${total}</div><div style="font-size:10px;color:${color};">${pct===100?'✅ Listo':'pasos'}</div>`;
  // Marcar visualmente las filas completadas
  checks.forEach((c,i)=>{
    const row = document.getElementById(`com-row-${id}-${i}`);
    if(row) row.style.background = c.checked ? '#f0fdf4' : '';
  });
}
