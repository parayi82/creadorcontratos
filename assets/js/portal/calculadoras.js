//! Portal del cliente · calculadora laboral: cálculo completo, finiquito, liquidación,
//! vacaciones y prima de antigüedad, con autocompletado desde la plantilla.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ════════════════════════════════════════════
// CALCULADORA COMPLETA (flujo unificado)
// ════════════════════════════════════════════
function calcCompleto(){
  const sal  = parseFloat(document.getElementById('cu-salario').value);
  const ing  = document.getElementById('cu-ingreso').value;
  const baj  = document.getElementById('cu-baja').value;
  const mot  = document.getElementById('cu-motivo').value;
  const salPendDias = parseFloat(document.getElementById('cu-sal-pend').value)||0;
  const agDias = parseFloat(document.getElementById('cu-agui-dias').value)||15;
  const salMin = parseFloat(document.getElementById('cu-salmin').value)||315.04;
  const res  = document.getElementById('cu-resultado');

  if(!sal||sal<=0||!ing||!baj||new Date(baj)<=new Date(ing)){
    res.innerHTML='<div style="text-align:center;padding:30px;opacity:.4;font-size:13px;">Complete los datos para calcular</div>';
    document.getElementById('cu-botones').style.display='none';
    return;
  }

  const anios = diffAnios(ing, baj);
  const diasTotal = diffDias(ing, baj);
  const fracAnio = (diasTotal - anios*365)/365;
  const aniosTot = anios + fracAnio;

  // Año calendario para aguinaldo
  const inicioAnio = new Date(new Date(baj).getFullYear(),0,1).toISOString().slice(0,10);
  const diasAnio   = diffDias(inicioAnio, baj);

  // Vacaciones proporcionales (periodo en curso)
  const ultimoAnivD = new Date(ing);
  ultimoAnivD.setFullYear(new Date(ing).getFullYear() + anios);
  const ultimoAniv = ultimoAnivD.toISOString().slice(0,10);
  const diasPeriodoActual = diffDias(ultimoAniv, baj);
  const diasVacSig = diasVacacionesPorAnios(anios+1);
  const diasVacProp = Math.round(diasPeriodoActual/365*diasVacSig*100)/100;

  // SDI auto-calculado (salario integrado para indemnización)
  // SDI = SD × (1 + agDias/365 + vacSig/365 + vacSig*0.25/365)
  const sdi = sal * (1 + agDias/365 + diasVacSig/365 + diasVacSig*0.25/365);

  const conIndemnizacion = (mot === 'despido');
  const primaAntiguedadAplica = conIndemnizacion || (anios >= 15);

  // ── Conceptos de finiquito (siempre aplican) ──
  const salPendImporte   = salPendDias * sal;
  const vacPropImporte   = diasVacProp * sal;
  const primVacPropImp   = vacPropImporte * 0.25;
  const aguinaldoProp    = (diasAnio/365) * agDias * sal;

  const subtotalFiniquito = salPendImporte + vacPropImporte + primVacPropImp + aguinaldoProp;

  // ── Conceptos de indemnización (solo despido injustificado) ──
  const tresMeses   = conIndemnizacion ? sdi * 90 : 0;
  const veinteDias  = conIndemnizacion ? sdi * 20 * Math.max(aniosTot, 1/12) : 0;

  // ── Prima de antigüedad (Art. 162) ──
  const salAnt = Math.min(sal, salMin*2);
  const primaAnt = primaAntiguedadAplica ? salAnt * 12 * Math.max(1, anios) : 0;

  const totalGeneral = subtotalFiniquito + tresMeses + veinteDias + primaAnt;

  const n = (v) => v.toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2});

  const motLabels = {
    renuncia:'Renuncia voluntaria',
    despido:'Despido injustificado',
    rescision47:'Rescisión justificada (Art. 47)',
    acuerdo:'Mutuo acuerdo',
  };
  const motClass = {renuncia:'cu-motivo-renuncia',despido:'cu-motivo-despido',rescision47:'cu-motivo-rescision',acuerdo:'cu-motivo-acuerdo'};

  let html = `<div class="cu-motivo-badge ${motClass[mot]}">${motLabels[mot]}</div>`;

  // Finiquito section
  html += '<div style="font-size:10px;font-weight:700;opacity:.5;text-transform:uppercase;letter-spacing:.08em;margin-bottom:6px;">Finiquito (siempre aplica)</div>';
  if(salPendDias>0) html += cuFila('Salarios pendientes',''+salPendDias+' días × $'+n(sal), salPendImporte);
  html += cuFila('Vacaciones proporcionales ('+diasVacProp+' días — Art. 79)',''+diasPeriodoActual+' días trans. / 365 × '+diasVacSig+' días', vacPropImporte);
  html += cuFila('Prima vacacional (25%)',''+diasVacProp+' días × $'+n(sal)+' × 25%', primVacPropImp);
  html += cuFila('Aguinaldo proporcional',''+Math.round(diasAnio)+' días del año / 365 × '+agDias+' días × $'+n(sal), aguinaldoProp);
  html += `<div class="cu-sep"></div>`;
  html += `<div class="cu-concepto"><span class="cu-concepto-label" style="font-weight:600;">Subtotal finiquito</span><span class="cu-concepto-val">$${n(subtotalFiniquito)}</span></div>`;

  // Indemnización (despido)
  if(conIndemnizacion){
    html += '<div style="font-size:10px;font-weight:700;opacity:.5;text-transform:uppercase;letter-spacing:.08em;margin:12px 0 6px;">Indemnización (Art. 48 LFT)</div>';
    html += `<div style="font-size:10px;opacity:.4;margin-bottom:8px;">SDI auto-calculado: $${n(sdi)}/día (SD + partes prop. mínimas)</div>`;
    html += cuFila('3 meses de salario','$'+n(sdi)+' × 90 días', tresMeses);
    html += cuFila('20 días × año ('+aniosTot.toFixed(1)+' años)','$'+n(sdi)+' × 20 × '+aniosTot.toFixed(1), veinteDias);
    html += `<div class="cu-sep"></div>`;
  }

  // Prima antigüedad
  if(primaAntiguedadAplica){
    const razPrimaAnt = conIndemnizacion ? 'por despido' : anios+'+ años';
    html += '<div style="font-size:10px;font-weight:700;opacity:.5;text-transform:uppercase;letter-spacing:.08em;margin:12px 0 6px;">Prima de antigüedad (Art. 162 LFT)</div>';
    html += cuFila('Prima de antigüedad ('+razPrimaAnt+')','12 días × '+Math.max(1,anios)+' años × $'+n(salAnt)+' (tope 2×SM)',primaAnt);
    html += `<div class="cu-sep"></div>`;
  }

  // Total
  html += `<div class="cu-total"><span>TOTAL A PAGAR</span><span>$${n(totalGeneral)}</span></div>`;
  if(anios>0){
    html += `<div style="font-size:11px;opacity:.45;margin-top:6px;">Antigüedad: ${anios} año${anios!==1?'s':''} ${Math.round(fracAnio*12)} mes${Math.round(fracAnio*12)!==1?'es':''}</div>`;
  }

  window._cuCalcData = { nombre: document.getElementById('cu-nombre').value, motivo: motLabels[mot], total: totalGeneral, resHtml: html };
  res.innerHTML = html;
  document.getElementById('cu-botones').style.display = 'flex';
}

function cuFila(label, formula, val){
  return `<div class="cu-concepto">
    <div><div class="cu-concepto-label">${label}</div><div class="cu-concepto-formula">${formula}</div></div>
    <div class="cu-concepto-val">$${val.toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
  </div>`;
}

function imprimirCalcCompleto(){
  const d = window._cuCalcData;
  if(!d) return;
  const empresa = clienteActual?.empresa||'';
  const w = window.open('','_blank','width=720,height=700');
  w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Cálculo de terminación laboral</title>
  <style>
    body{font-family:'Segoe UI',Arial,sans-serif;max-width:580px;margin:40px auto;color:#1a1a1a;}
    h1{font-size:20px;border-bottom:2px solid #0f2640;padding-bottom:8px;margin-bottom:4px;}
    .sub{font-size:13px;color:#888;margin-bottom:24px;}
    .row{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #eee;font-size:14px;}
    .row.total{font-weight:700;font-size:16px;border-top:2px solid #0f2640;border-bottom:none;padding-top:10px;}
    .section-hdr{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#888;padding:14px 0 4px;}
    .badge{display:inline-block;font-size:11px;padding:2px 10px;border-radius:10px;background:#dbeafe;color:#1e40af;margin-bottom:16px;}
    @media print{body{margin:20px;}}
  </style></head><body>
  <h1>Cálculo de terminación laboral</h1>
  <div class="sub">${empresa ? empresa+' · ' : ''}${d.nombre||''} · ${new Date().toLocaleDateString('es-MX')}</div>
  <div class="badge">${d.motivo}</div>
  ${d.resHtml.replace(/class="cu-concepto"/g,'class="row"').replace(/class="cu-total"/g,'class="row total"').replace(/<div class="cu-concepto-formula">[^<]*<\/div>/g,'').replace(/class="cu-concepto-label[^"]*"/g,'').replace(/class="cu-concepto-val"/g,'').replace(/class="cu-motivo-badge[^"]*">.*?<\/div>/,'').replace(/class="cu-sep"/g,'style="display:none"').replace(/<div style="font-size:10[^>]*>[^<]*<\/div>/g,s=>s.replace('font-size:10','class="section-hdr" style="display:block;font-size:10'))}
  <p style="margin-top:24px;font-size:11px;color:#888;">Cálculo orientativo basado en LFT vigente. Confirme los importes con su asesor legal antes de hacer el pago.</p>
  </body></html>`);
  w.document.close();
  setTimeout(()=>w.print(),400);
}

// Prima de Antigüedad (LFT vigente con reforma 2023)
// ════════════════════════════════════════════════════════

function calcSetTab(tab){
  ['completo','finiquito','liquidacion','vacaciones','antiguedad'].forEach(t=>{
    document.getElementById('calc-panel-'+t).style.display = t===tab ? '' : 'none';
    const btn = document.getElementById('calc-tab-'+t);
    if(btn){ btn.className = t===tab ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'; }
  });
}

// ── Calculadora — Autocompletado desde roster ──
let _calcRoster = [];

async function calcCargarRoster() {
  if (_calcRoster.length > 0) return;
  try {
    const rfc = clienteActual?.rfc;
    if (!rfc) return;
    const { data } = await sbTodo(() => sbAuth.from('trabajadores')
      .select('id,nombre,puesto,fecha_ingreso,activo')
      .eq('cliente_rfc', rfc).eq('activo', true).order('nombre').order('id'));
    _calcRoster = data || [];
    const sel = document.getElementById('calc-select-trabajador');
    if (!sel) return;
    sel.innerHTML = '<option value="">— Seleccionar del roster (opcional) —</option>';
    _calcRoster.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.dataset.nombre  = t.nombre;
      opt.dataset.puesto  = t.puesto || '';
      opt.dataset.ingreso = t.fecha_ingreso || '';
      opt.textContent = t.nombre + (t.puesto ? ' — ' + t.puesto : '');
      sel.appendChild(opt);
    });
  } catch(e) { console.error('calcCargarRoster:', e.message||e); }
}

function calcAutocompletarTrabajador() {
  const sel = document.getElementById('calc-select-trabajador');
  const opt = sel?.options[sel.selectedIndex];
  const infoEl = document.getElementById('calc-trab-info');
  if (!opt?.value) { if(infoEl) infoEl.textContent=''; return; }
  const nombre = opt.dataset.nombre||'', puesto = opt.dataset.puesto||'', ingreso = opt.dataset.ingreso||'';
  const setVal = (id, v) => { const el = document.getElementById(id); if(el) el.value = v; };
  const hoy = new Date().toISOString().split('T')[0];
  // Cálculo completo
  setVal('cu-nombre', nombre); setVal('cu-puesto', puesto);
  if (ingreso) setVal('cu-ingreso', ingreso);
  // Finiquito
  setVal('fq-nombre', nombre); setVal('fq-puesto', puesto);
  if (ingreso) setVal('fq-ingreso', ingreso);
  // Liquidación
  setVal('lq-nombre', nombre);
  if (ingreso) setVal('lq-ingreso', ingreso);
  // Vacaciones
  if (ingreso) { setVal('vac-ingreso', ingreso); setVal('vac-corte', hoy); }
  // Antigüedad
  if (ingreso) setVal('ant-ingreso', ingreso);
  if (infoEl) infoEl.textContent =
    nombre + (puesto?' · '+puesto:'') + (ingreso?' · Ingreso: '+new Date(ingreso+'T12:00:00').toLocaleDateString('es-MX'):'');
  calcCompleto(); calcFiniquito(); calcLiquidacion(); calcVacaciones(); calcAntiguedad();
}

function imprimirCalculadora(tipo) {
  const nombre  = document.getElementById('fq-nombre')?.value || '';
  const empresa = clienteActual?.empresa || '';
  const resId   = tipo==='finiquito' ? 'fq-resultado' : 'lq-resultado';
  const res     = document.getElementById(resId);
  if (!res) return;
  const titulo  = tipo==='finiquito' ? 'FINIQUITO' : 'LIQUIDACIÓN';
  const w = window.open('', '_blank', 'width=720,height=650');
  w.document.write(`<!DOCTYPE html><html><head>
    <meta charset="UTF-8"><title>${titulo}</title>
    <style>
      body{font-family:'Segoe UI',Arial,sans-serif;max-width:580px;margin:40px auto;color:#1a1a1a;}
      h1{font-size:22px;color:#1a3a5c;border-bottom:2px solid #1a3a5c;padding-bottom:8px;margin:0;}
      .sub{font-size:13px;color:#666;margin:4px 0 20px;}
      .row{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid #eee;font-size:14px;}
      .total{display:flex;justify-content:space-between;padding:14px 0;font-size:17px;font-weight:800;border-top:2px solid #1a3a5c;color:#1a3a5c;}
      .label{opacity:.7;} .value{font-family:monospace;font-weight:600;}
      .nota{margin-top:24px;font-size:10px;color:#999;line-height:1.6;border-top:1px solid #eee;padding-top:12px;}
      @media print{@page{margin:18mm;}}
    </style>
  </head><body>
    <h1>${titulo}</h1>
    <div class="sub">${empresa}${nombre?' · '+nombre:''} · ${new Date().toLocaleDateString('es-MX',{dateStyle:'long'})}</div>
    ${res.innerHTML
      .replace(/class="calc-row"/g,'class="row"')
      .replace(/class="calc-row-total"/g,'class="total"')
      .replace(/class="calc-label"/g,'class="label"')
      .replace(/class="calc-value"/g,'class="value"')}
    <div class="nota">⚠️ Cálculo orientativo basado en la LFT vigente. Los montos reales pueden variar. Consulte a su asesor ante cualquier caso específico.<br>Generado mediante ClickLaboral.mx · ${new Date().toLocaleString('es-MX')}</div>
    <script>window.print(); setTimeout(()=>window.close(),1200);<\/script>
  </body></html>`);
  w.document.close();
}

function abrirGenTrabajador(gen, idx) {
  const t = (window._repActivos || [])[idx];
  if (!t) return;
  const p = new URLSearchParams({
    empresa:  clienteActual?.empresa || '',
    rfc:      clienteActual?.rfc || '',
    trabajador: t.nombre || '',
    puesto:     t.puesto || '',
    ingreso:    t.fecha_ingreso || '',
    nss:        t.nss || '',
    salario:    t.salario_diario != null ? String(t.salario_diario) : ''
  });
  window.open(gen + '?' + p.toString(), '_blank');
}

function generarDocumentoDesdeCalc(tipo) {
  const get = id => document.getElementById(id)?.value || '';
  const resEl   = document.getElementById(tipo==='finiquito'?'fq-resultado':'lq-resultado');
  const totalEl = resEl?.querySelector('.calc-row-total .calc-value');

  const fq = window._fqCalcData || {};
  const lq = window._lqCalcData || {};

  const params = new URLSearchParams({
    empresa:       clienteActual?.empresa || '',
    rfc:           clienteActual?.rfc || '',
    tipo,
    trabajador:    get(tipo === 'liquidacion' ? 'lq-nombre' : 'fq-nombre'),
    puesto:        get('fq-puesto'),
    salario:       get(tipo==='finiquito'?'fq-salario':'lq-salario'),
    ingreso:       get(tipo==='finiquito'?'fq-ingreso':'lq-ingreso'),
    baja:          get(tipo==='finiquito'?'fq-baja':'lq-despido'),
    sal_pend_dias: tipo==='finiquito' ? (fq.salPendDias||0) : 0,
    vac_prev_dias: tipo==='finiquito' ? (fq.vacPrevDias||0) : 0,
    vac_prop_dias: tipo==='finiquito' ? (fq.vacPropDias||0) : (lq.vacPropDias||0),
    ag_dias:       get('fq-aguinaldo-dias'),
    total_calc:    totalEl?.textContent || '',
  });
  window.open('cartas-laborales.html?' + params.toString(), '_blank');
}

function mxn(n){ return '$'+n.toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2}); }

function diffDias(fechaInicio, fechaFin){
  const d1 = new Date(fechaInicio), d2 = new Date(fechaFin);
  return Math.max(0, Math.round((d2-d1)/(1000*60*60*24)));
}
function diffAnios(fechaInicio, fechaFin){
  const d1 = new Date(fechaInicio), d2 = new Date(fechaFin);
  let anios = d2.getFullYear() - d1.getFullYear();
  const m = d2.getMonth() - d1.getMonth();
  if(m < 0 || (m===0 && d2.getDate()<d1.getDate())) anios--;
  return Math.max(0, anios);
}

// Tabla de vacaciones Art. 76 LFT (reforma 2023 "vacaciones dignas")
function diasVacacionesPorAnios(anios){
  if(anios < 1) return 0;
  if(anios === 1) return 12;
  if(anios === 2) return 14;
  if(anios === 3) return 16;
  if(anios === 4) return 18;
  if(anios === 5) return 20;
  if(anios <= 10) return 22;
  if(anios <= 15) return 24;
  if(anios <= 20) return 26;
  // 21+ años: 26 + 2 días por cada 5 años adicionales (a partir de los 21)
  return 26 + (Math.floor((anios-20)/5)*2);
}

function renderFilas(filas){
  return filas.map(([label,val,bold])=>
    bold
      ? `<div class="calc-row-total"><span>${label}</span><span>${val}</span></div>`
      : `<div class="calc-row"><span class="calc-label">${label}</span><span class="calc-value">${val}</span></div>`
  ).join('');
}

function calcFiniquito(){
  const sal = parseFloat(document.getElementById('fq-salario').value);
  const ing = document.getElementById('fq-ingreso').value;
  const baj = document.getElementById('fq-baja').value;
  const vacPrevPend = parseFloat(document.getElementById('fq-vac-pend').value)||0;
  const agDias = parseFloat(document.getElementById('fq-aguinaldo-dias').value)||15;
  const res = document.getElementById('fq-resultado');

  if(!sal||sal<=0||!ing||!baj||new Date(baj)<=new Date(ing)){
    res.innerHTML='<div style="text-align:center;padding:20px;opacity:.4;font-size:13px;">Complete los datos correctamente</div>';
    return;
  }

  const anios = diffAnios(ing, baj);
  const salPendEl = parseFloat(document.getElementById('fq-sal-pend')?.value)||0;

  // Aguinaldo proporcional: días trabajados en el año calendario actual
  const inicioAnio = new Date(new Date(baj).getFullYear(), 0, 1).toISOString().split('T')[0];
  const diasAnio = diffDias(inicioAnio, baj);

  // Vacaciones proporcionales del período actual en curso (Art. 79 LFT)
  // Días trabajados desde el último aniversario hasta la baja
  const ultimoAnivDate = new Date(ing);
  ultimoAnivDate.setFullYear(new Date(ing).getFullYear() + anios);
  const ultimoAniv = ultimoAnivDate.toISOString().split('T')[0];
  const diasEnPeriodoActual = diffDias(ultimoAniv, baj);
  const diasVacSigPeriodo = diasVacacionesPorAnios(anios + 1);
  const diasVacProp = Math.round(diasEnPeriodoActual / 365 * diasVacSigPeriodo * 100) / 100;

  // Vacaciones períodos anteriores no gozadas (manual)
  const vacPrevImporte = vacPrevPend * sal;
  const primVacPrev = vacPrevImporte * 0.25;

  // Proporcionales período actual
  const vacPropImporte = diasVacProp * sal;
  const primVacProp = vacPropImporte * 0.25;

  const aguinaldo = (diasAnio / 365) * agDias * sal;
  const salPendientes = salPendEl * sal;

  const total = salPendientes + vacPrevImporte + primVacPrev + vacPropImporte + primVacProp + aguinaldo;

  const filasFq = [];
  if(salPendEl > 0) filasFq.push(['Salarios pendientes ('+salPendEl+' días)', mxn(salPendientes)]);
  if(vacPrevPend > 0){
    filasFq.push(['Vac. períodos ant. no gozadas ('+vacPrevPend+' días)', mxn(vacPrevImporte)]);
    filasFq.push(['Prima vacacional períodos ant. (25%)', mxn(primVacPrev)]);
  }
  filasFq.push(['Vac. proporcionales período actual ('+diasVacProp+' días — Art. 79)', mxn(vacPropImporte)]);
  filasFq.push(['Prima vacacional proporcional (25%)', mxn(primVacProp)]);
  filasFq.push(['Aguinaldo proporcional ('+Math.round(diasAnio)+' días del año)', mxn(aguinaldo)]);
  filasFq.push(['TOTAL FINIQUITO', mxn(total), true]);
  res.innerHTML = renderFilas(filasFq);
  // Guardar para generarDocumentoDesdeCalc
  window._fqCalcData = { salPendDias: salPendEl, vacPrevDias: vacPrevPend, vacPropDias: diasVacProp };
  const btnDiv = document.getElementById('fq-botones');
  if (btnDiv) btnDiv.style.display = 'flex';
}

function calcLiquidacion(){
  const sal = parseFloat(document.getElementById('lq-salario').value);
  const ing = document.getElementById('lq-ingreso').value;
  const des = document.getElementById('lq-despido').value;
  const tipo = document.getElementById('lq-tipo').value;
  const inclAnt = document.getElementById('lq-antiguedad').value === 'si';
  const salMin = parseFloat(document.getElementById('lq-salmin').value)||315.04;
  const res = document.getElementById('lq-resultado');

  if(!sal||sal<=0||!ing||!des||new Date(des)<=new Date(ing)){
    res.innerHTML='<div style="text-align:center;padding:20px;opacity:.4;font-size:13px;">Complete los datos correctamente</div>';
    return;
  }

  const anios = diffAnios(ing, des);
  const diasTotal = diffDias(ing, des);
  const inicioAnio = new Date(new Date(des).getFullYear(), 0, 1).toISOString().split('T')[0];
  const diasAnio = diffDias(inicioAnio, des);

  // Prestaciones de liquidación (Art. 48 LFT)
  const fraccionAnio = (diasTotal - anios * 365) / 365;
  const aniosTotales = anios + fraccionAnio;
  const tresMeses = sal * 90;
  const veinteDias = sal * 20 * Math.max(aniosTotales, 1/12);

  // Vacaciones proporcionales del período actual en curso (Art. 79 LFT)
  // Se calcula sobre los días del período de aniversario en curso, no sobre años completos
  const ultimoAnivDate = new Date(ing);
  ultimoAnivDate.setFullYear(new Date(ing).getFullYear() + anios);
  const ultimoAniv = ultimoAnivDate.toISOString().split('T')[0];
  const diasEnPeriodoActual = diffDias(ultimoAniv, des);
  const diasVacSigPeriodo = diasVacacionesPorAnios(anios + 1);
  const diasVacProp = Math.round(diasEnPeriodoActual / 365 * diasVacSigPeriodo * 100) / 100;
  const vacaciones = diasVacProp * sal;
  const primaVac = vacaciones * 0.25;

  const aguinaldo = (diasAnio / 365) * 15 * sal;

  // Prima de antigüedad Art. 162 LFT
  const salAntiguedad = Math.min(sal, salMin * 2);
  const primaAntiguedad = inclAnt ? (salAntiguedad * 12 * Math.max(1, anios)) : 0;

  const subtotalBase = tresMeses + veinteDias + vacaciones + primaVac + aguinaldo;
  const total = subtotalBase + primaAntiguedad;

  const filas = [
    ['3 meses de salario (Art. 48 LFT)', mxn(tresMeses)],
    ['20 días × año ('+aniosTotales.toFixed(1)+' años — Art. 48 LFT)', mxn(veinteDias)],
    ['Vac. proporcionales período actual ('+diasVacProp+' días — Art. 79)', mxn(vacaciones)],
    ['Prima vacacional proporcional (25%)', mxn(primaVac)],
    ['Aguinaldo proporcional ('+Math.round(diasAnio)+' días del año)', mxn(aguinaldo)],
  ];
  if(inclAnt) filas.push(['Prima de antigüedad (12 días × '+Math.max(1,anios)+' años — Art. 162)', mxn(primaAntiguedad)]);
  filas.push(['TOTAL LIQUIDACIÓN', mxn(total), true]);
  res.innerHTML = renderFilas(filas);
  res.innerHTML += '<div style="margin-top:10px;font-size:11px;color:var(--ink3);padding:8px 10px;background:rgba(0,0,0,.04);border-radius:6px;line-height:1.6;">Nota: Si el trabajador tiene vacaciones de períodos anteriores no gozadas, estas se suman al total. Ingrese esos días en la calculadora de Finiquito.</div>';
  // Guardar para generarDocumentoDesdeCalc
  window._lqCalcData = { vacPropDias: diasVacProp };
  const btnDiv = document.getElementById('lq-botones');
  if (btnDiv) btnDiv.style.display = 'flex';
}

function calcVacaciones(){
  const ing = document.getElementById('vac-ingreso').value;
  const cor = document.getElementById('vac-corte').value;
  const sal = parseFloat(document.getElementById('vac-salario').value)||0;
  const res = document.getElementById('vac-resultado');

  if(!ing || !cor || new Date(cor) <= new Date(ing)){
    res.innerHTML='<div style="text-align:center;padding:20px;opacity:.4;font-size:13px;">Ingrese las fechas de ingreso y de corte para calcular</div>';
    return;
  }

  const d1 = new Date(ing), d2 = new Date(cor);
  const anios = diffAnios(ing, cor);

  let totalMeses = (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
  if(d2.getDate() < d1.getDate()) totalMeses--;
  totalMeses = Math.max(0, totalMeses);
  const mesesResto = totalMeses % 12;

  // Días en el período de aniversario actual (para proporcionales Art. 79)
  const ultimoAnivDate = new Date(d1);
  ultimoAnivDate.setFullYear(d1.getFullYear() + anios);
  const ultimoAniv = ultimoAnivDate.toISOString().split('T')[0];
  const diasEnPeriodoActual = diffDias(ultimoAniv, cor);

  // Próximo aniversario
  const sigAnivDate = new Date(d1);
  sigAnivDate.setFullYear(d1.getFullYear() + anios + 1);
  const fmtSigAniv = sigAnivDate.toLocaleDateString('es-MX',{day:'2-digit',month:'long',year:'numeric'});

  // Días que corresponderán al completar el período actual
  const diasVacSigPeriodo = diasVacacionesPorAnios(anios + 1);
  // Días proporcionales del período actual (Art. 79)
  const diasProp = Math.round(diasEnPeriodoActual / 365 * diasVacSigPeriodo * 100) / 100;

  const headerStyle = 'font-size:12px;font-weight:700;color:var(--navy);padding-bottom:8px;border-bottom:1px solid var(--border);margin-bottom:10px;';
  const headerStyleInv = 'font-size:12px;font-weight:700;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,.2);margin-bottom:10px;';
  const noteStyle = 'font-size:11px;color:var(--ink3);margin-bottom:10px;line-height:1.6;padding:8px;background:rgba(0,0,0,.03);border-radius:6px;';
  const noteStyleInv = 'font-size:11px;opacity:.8;margin-bottom:10px;line-height:1.6;';

  let html = '';

  if(anios < 1){
    // — Sección 1: Vacaciones para descanso (en formación)
    html += `<div class="card" style="margin-bottom:12px;">
      <div style="${headerStyle}">Vacaciones para descanso (Art. 76 LFT)</div>
      <div style="${noteStyle}">En formación — el derecho a vacaciones nace al cumplir el <strong>primer aniversario laboral</strong>. Hasta entonces el trabajador no tiene días de vacaciones para tomar como descanso.</div>
      ${renderFilas([
        ['Tiempo trabajado', totalMeses + ' mes' + (totalMeses===1?'':'es')],
        ['Primer aniversario (nace el derecho)', fmtSigAniv],
        ['Días de vacaciones al cumplir 1 año', diasVacSigPeriodo + ' días'],
        sal ? ['Importe de vacaciones (al aniversario)', mxn(diasVacSigPeriodo * sal)] : null,
        sal ? ['Prima vacacional (25%)', mxn(diasVacSigPeriodo * sal * 0.25)] : null,
        sal ? ['Total estimado al aniversario', mxn(diasVacSigPeriodo * sal * 1.25), true] : null,
      ].filter(Boolean))}
    </div>`;
    // — Sección 2: Partes proporcionales (Art. 79)
    html += `<div class="card" style="background:var(--navy);color:#fff;">
      <div style="${headerStyleInv}">Partes proporcionales si termina hoy (Art. 79 LFT)</div>
      <div style="${noteStyleInv}">Si la relación laboral terminara hoy, el trabajador tiene derecho a una remuneración proporcional al tiempo trabajado, aunque no haya completado el año. Esto NO es para descanso, es un pago en efectivo.</div>
      ${renderFilas([
        ['Días trabajados en período actual', diasEnPeriodoActual + ' días'],
        ['Fórmula: ' + diasEnPeriodoActual + '/365 × ' + diasVacSigPeriodo + ' días', diasProp + ' días proporcionales'],
        sal ? ['Importe proporcional', mxn(diasProp * sal)] : null,
        sal ? ['Prima vacacional proporcional (25%)', mxn(diasProp * sal * 0.25)] : null,
        sal ? ['Total partes proporcionales', mxn(diasProp * sal * 1.25), true] : null,
      ].filter(Boolean))}
    </div>`;
  } else {
    const diasVacUltimoPeriodo = diasVacacionesPorAnios(anios);
    const antiguedadStr = anios + ' año' + (anios===1?'':'s') + (mesesResto > 0 ? ' y ' + mesesResto + ' mes' + (mesesResto===1?'':'es') : '');

    // — Sección 1: Vacaciones para descanso (período completado más reciente)
    html += `<div class="card" style="margin-bottom:12px;">
      <div style="${headerStyle}">Vacaciones para descanso (Art. 76 LFT)</div>
      <div style="${noteStyle}">Días que el trabajador tiene derecho a disfrutar como descanso. Se generan al completar cada año de servicio. Deben tomarse dentro del período siguiente al que los generó.</div>
      ${renderFilas([
        ['Antigüedad', antiguedadStr],
        ['Período completado más reciente (año ' + anios + ')', diasVacUltimoPeriodo + ' días para descanso'],
        ['Siguiente período (año ' + (anios+1) + ') se completa el', fmtSigAniv],
        ['Días que generará el año ' + (anios+1), diasVacSigPeriodo + ' días'],
        sal ? ['Importe vacaciones año ' + anios, mxn(diasVacUltimoPeriodo * sal)] : null,
        sal ? ['Prima vacacional (25%)', mxn(diasVacUltimoPeriodo * sal * 0.25)] : null,
        sal ? ['Total vacaciones + prima período ' + anios, mxn(diasVacUltimoPeriodo * sal * 1.25), true] : null,
      ].filter(Boolean))}
    </div>`;

    // — Sección 2: Partes proporcionales (Art. 79)
    html += `<div class="card" style="background:var(--navy);color:#fff;">
      <div style="${headerStyleInv}">Partes proporcionales si termina hoy (Art. 79 LFT)</div>
      <div style="${noteStyleInv}">Si la relación laboral terminara hoy, se pagan los días proporcionales del período en curso (año ${anios+1}). Esto es un PAGO en efectivo, no días de descanso. Si además hay vacaciones de períodos anteriores no gozadas, también se pagan.</div>
      ${renderFilas([
        ['Período actual (año ' + (anios+1) + ')', diasEnPeriodoActual + ' días trabajados'],
        ['Fórmula: ' + diasEnPeriodoActual + '/365 × ' + diasVacSigPeriodo + ' días', diasProp + ' días proporcionales'],
        sal ? ['Importe proporcional', mxn(diasProp * sal)] : null,
        sal ? ['Prima vacacional proporcional (25%)', mxn(diasProp * sal * 0.25)] : null,
        sal ? ['Total partes proporcionales', mxn(diasProp * sal * 1.25), true] : null,
      ].filter(Boolean))}
    </div>`;
  }

  res.innerHTML = html;
}

function calcAntiguedad(){
  const motivo = document.getElementById('ant-motivo').value;
  const sal = parseFloat(document.getElementById('ant-salario').value);
  const salMin = parseFloat(document.getElementById('ant-salmin').value)||248.93;
  const ing = document.getElementById('ant-ingreso').value;
  const baj = document.getElementById('ant-baja').value;
  const res = document.getElementById('ant-resultado');
  const avisoRenuncia = document.getElementById('ant-aviso-renuncia');

  // Mostrar aviso cuando es renuncia voluntaria
  avisoRenuncia.style.display = motivo === 'renuncia' ? 'block' : 'none';

  if(!motivo){
    res.innerHTML='<div style="text-align:center;padding:20px;opacity:.4;font-size:13px;">Seleccione el motivo de la terminación para calcular</div>';
    return;
  }

  if(!ing || !baj || new Date(baj) <= new Date(ing)){
    res.innerHTML='<div style="text-align:center;padding:20px;opacity:.4;font-size:13px;">Ingrese las fechas de ingreso y baja</div>';
    return;
  }

  const anios = Math.max(1, diffAnios(ing, baj));

  // Verificar condición de 15 años para renuncia voluntaria
  if(motivo === 'renuncia' && anios < 15){
    res.innerHTML=`
      <div style="background:rgba(220,38,38,.15);border:1px solid rgba(220,38,38,.3);border-radius:8px;padding:16px;text-align:center;">
        <div style="font-size:24px;margin-bottom:8px;">❌</div>
        <div style="font-weight:700;margin-bottom:6px;color:#fca5a5;">No aplica la prima de antigüedad</div>
        <div style="font-size:12px;opacity:.8;line-height:1.6;">El trabajador tiene <strong>${anios} año${anios===1?'':'s'}</strong> de servicio. Para que aplique la prima de antigüedad por renuncia voluntaria se requieren <strong>15 años o más</strong> (Art. 162, fracc. I, LFT).</div>
      </div>`;
    return;
  }

  if(!sal || sal <= 0){
    res.innerHTML='<div style="text-align:center;padding:20px;opacity:.4;font-size:13px;">Ingrese el salario diario para obtener el monto</div>';
    return;
  }

  const salAplicable = Math.min(sal, salMin * 2);
  const primaAntiguedad = salAplicable * 12 * anios;
  const motivoLabel = {
    despido_injust: 'Despido injustificado',
    art51: 'Rescisión imputable al patrón (Art. 51)',
    renuncia: 'Renuncia voluntaria (15+ años)',
    fallecimiento: 'Fallecimiento',
    incapacidad: 'Incapacidad permanente',
  }[motivo] || motivo;

  res.innerHTML = renderFilas([
    ['Motivo', motivoLabel],
    ['Años de antigüedad', anios+' año'+(anios===1?'':'s')],
    ['Salario diario del trabajador', mxn(sal)],
    ['Tope máximo (2 × '+mxn(salMin)+')', mxn(salMin*2)],
    ['Salario aplicable para el cálculo', mxn(salAplicable)+(sal>salMin*2?' (topado)':'')],
    ['Fórmula: 12 × '+anios+' años × '+mxn(salAplicable), ''],
    ['PRIMA DE ANTIGÜEDAD', mxn(primaAntiguedad), true],
  ]);
}

