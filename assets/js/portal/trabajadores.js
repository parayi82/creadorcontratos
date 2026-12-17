//! Portal del cliente · tabla de trabajadores (exportar a Excel, ordenar, filtrar) y
//! flujo guiado de terminación laboral (baja).
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ── Exportar tabla de trabajadores a Excel (SpreadsheetML) ──
function exportarExcelTrabajadores() {
  var activos = window._repActivos || [];
  if (activos.length === 0) { alert('Sin trabajadores para exportar.'); return; }
  var empresa = (window._repEmpresa || window._repRFC || 'plantilla').replace(/[^a-zA-Z0-9_-]/g, '_');
  var hoy = new Date();
  var fechaStr = hoy.toISOString().split('T')[0];
  var esc = function(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); };
  var sCell = function(v, sid){ return '<Cell'+(sid?' ss:StyleID="'+sid+'"':'')+' ><Data ss:Type="String">'+esc(v)+'</Data></Cell>'; };
  var nCell = function(v){ return '<Cell><Data ss:Type="Number">'+Number(v)+'</Data></Cell>'; };
  var antigCalc = function(fi) {
    if(!fi) return '';
    var d = Math.floor((hoy - new Date(fi+'T12:00:00'))/86400000);
    if(d<30) return d+' días';
    if(d<365) return Math.floor(d/30)+' meses';
    return (d/365).toFixed(1)+' años';
  };
  var headers = ['Nombre','Puesto','Fecha de ingreso','Antigüedad','NSS','Salario diario','Salario mensual est.'];
  var rows = '<Row>' + headers.map(function(h){ return sCell(h,'hdr'); }).join('') + '</Row>\n';
  activos.forEach(function(t){
    var hasSal = t.salario_diario != null && t.salario_diario > 0;
    rows += '<Row>'
      + sCell(t.nombre||'') + sCell(t.puesto||'') + sCell(t.fecha_ingreso||'')
      + sCell(antigCalc(t.fecha_ingreso)) + sCell(t.nss||'')
      + (hasSal ? nCell(t.salario_diario) + nCell(Math.round(t.salario_diario*30.4)) : sCell('')+sCell(''))
      + '</Row>\n';
  });
  var xml = '<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n'
    +'<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n'
    +' <Styles>\n'
    +'  <Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0F2640" ss:Pattern="Solid"/></Style>\n'
    +' </Styles>\n'
    +' <Worksheet ss:Name="Trabajadores">\n'
    +'  <Table ss:DefaultColumnWidth="120">\n'
    +'   <Column ss:Width="200"/><Column ss:Width="160"/><Column ss:Width="110"/><Column ss:Width="100"/><Column ss:Width="130"/><Column ss:Width="110"/><Column ss:Width="140"/>\n'
    + rows
    +'  </Table>\n'
    +' </Worksheet>\n'
    +'</Workbook>';
  var blob = new Blob([xml], {type:'application/vnd.ms-excel;charset=utf-8'});
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = empresa+'_trabajadores_'+fechaStr+'.xls';
  document.body.appendChild(a); a.click();
  document.body.removeChild(a); URL.revokeObjectURL(url);
}

// ── Ordenamiento de columnas en tabla de trabajadores ──
var _trabSortCol = null, _trabSortDir = 1;
function ordenarTrabajadores(th) {
  var col = th.getAttribute('data-col');
  if (_trabSortCol === col) { _trabSortDir *= -1; } else { _trabSortCol = col; _trabSortDir = 1; }
  th.closest('thead').querySelectorAll('.sort-ind').forEach(function(s){ s.textContent = ''; });
  th.querySelector('.sort-ind').textContent = _trabSortDir === 1 ? ' ▲' : ' ▼';
  var tbody = th.closest('table').querySelector('tbody');
  if (!tbody) return;
  var rows = Array.from(tbody.querySelectorAll('tr.trab-row'));
  var isNum = col === 'antig';
  rows.sort(function(a, b) {
    var av = a.getAttribute('data-' + col) || '', bv = b.getAttribute('data-' + col) || '';
    if (isNum) return _trabSortDir * (Number(av) - Number(bv));
    return _trabSortDir * av.localeCompare(bv, 'es');
  });
  rows.forEach(function(r){ tbody.appendChild(r); });
}

// ── Filtro de búsqueda en tabla de trabajadores ──
function filtrarTrabajadores(q) {
  var term = q.toLowerCase().trim();
  document.querySelectorAll('.trab-row').forEach(function(tr) {
    var txt = (tr.getAttribute('data-search') || '').toLowerCase();
    tr.style.display = (!term || txt.indexOf(term) !== -1) ? '' : 'none';
  });
}

// ── Flujo guiado de terminación laboral ──
var _baja = { idx:-1, tipo:null, fecha:'', sal:0, paso:1 };

var BAJA_TIPOS = [
  {id:'renuncia',    icon:'✋', label:'Renuncia voluntaria',                        sub:'Art. 49 LFT — El trabajador decide retirarse',                          liq:false},
  {id:'rescision47', icon:'⚠️', label:'Rescisión sin responsabilidad del patrón',   sub:'Art. 47 LFT — Despido justificado por causa grave',                      liq:false},
  {id:'convenio',   icon:'🤝', label:'Convenio de terminación',                     sub:'Mutuo acuerdo entre patrón y trabajador',                                liq:false},
  {id:'termino',    icon:'📅', label:'Término de contrato',                         sub:'Vencimiento del plazo pactado',                                          liq:false},
  {id:'rescision51', icon:'🔴', label:'Rescisión sin responsabilidad del trabajador', sub:'Art. 51 LFT — El trabajador se va por falta del patrón → liquidación',  liq:true },
];

function _diasVacLFT(a){ if(a<=4) return 10+a*2; if(a<=5) return 20; if(a<=10) return 22; if(a<=15) return 24; if(a<=20) return 26; if(a<=25) return 28; if(a<=30) return 30; return 32; }

function abrirBajaWizard(idx) {
  var t = (window._repActivos || [])[idx];
  if (!t) return;
  _baja.idx   = idx;
  _baja.tipo  = null;
  _baja.paso  = 1;
  _baja.sal   = t.salario_diario || 0;
  _baja.fecha = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
  document.getElementById('baja-overlay').style.display = 'flex';
  document.body.style.overflow = 'hidden';
  bajaRender();
}

function cerrarBajaWizard() {
  document.getElementById('baja-overlay').style.display = 'none';
  document.body.style.overflow = '';
}

function bajaTrabajador() { return (window._repActivos || [])[_baja.idx] || {}; }

function bajaRender() {
  var t = bajaTrabajador();
  document.getElementById('baja-trab-nombre').textContent = t.nombre || '—';
  document.getElementById('baja-trab-puesto').textContent = t.puesto || '—';
  for (var i=1;i<=4;i++) {
    var el = document.getElementById('baja-step-'+i);
    el.className = 'baja-step'+(i===_baja.paso?' active':i<_baja.paso?' done':'');
  }
  var prevBtn = document.getElementById('baja-btn-prev');
  var nextBtn = document.getElementById('baja-btn-next');
  var finBtn  = document.getElementById('baja-btn-finish');
  prevBtn.style.display = _baja.paso > 1 ? '' : 'none';
  nextBtn.style.display = _baja.paso < 4 ? '' : 'none';
  finBtn.style.display  = _baja.paso === 4 ? '' : 'none';
  nextBtn.disabled      = _baja.paso === 1 && !_baja.tipo;
  nextBtn.style.opacity = nextBtn.disabled ? '.4' : '1';
  var steps = [null, bajaStep1, bajaStep2, bajaStep3, bajaStep4];
  document.getElementById('baja-content').innerHTML = steps[_baja.paso]();
}

function bajaStep1() {
  var html = '<div style="font-size:13px;font-weight:700;color:var(--navy);margin-bottom:14px;">¿Cómo termina la relación laboral?</div>';
  BAJA_TIPOS.forEach(function(tipo) {
    var sel = _baja.tipo === tipo.id;
    html += '<div class="baja-tipo-card'+(sel?' sel':'')+'" onclick="selBajaTipo(\''+tipo.id+'\')">';
    html += '<span style="font-size:22px;flex-shrink:0;">'+tipo.icon+'</span>';
    html += '<div style="flex:1;"><div style="font-size:13px;font-weight:700;color:var(--navy);">'+tipo.label+'</div>';
    html += '<div style="font-size:11px;color:var(--ink3);margin-top:2px;">'+tipo.sub+'</div></div>';
    if (sel) html += '<span style="color:var(--navy);font-size:18px;flex-shrink:0;">✓</span>';
    html += '</div>';
  });
  return html;
}

function selBajaTipo(id) { _baja.tipo=id; bajaRender(); }

function bajaStep2() {
  var t = bajaTrabajador();
  var tipo = BAJA_TIPOS.find(function(x){return x.id===_baja.tipo;});
  var html = '<div style="background:var(--surface);border-radius:8px;padding:10px 14px;margin-bottom:16px;font-size:12px;color:var(--navy2);">';
  html += tipo.icon+' <strong>'+tipo.label+'</strong></div>';
  html += '<label style="display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);margin-bottom:5px;">Fecha efectiva de baja</label>';
  html += '<input id="baja-fecha-in" type="date" value="'+_baja.fecha+'" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;margin-bottom:14px;">';
  html += '<label style="display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);margin-bottom:5px;">Salario diario (MXN)</label>';
  html += '<input id="baja-sal-in" type="number" min="0" step="0.01" value="'+(_baja.sal||'')+'" placeholder="0.00" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;">';
  html += t.salario_diario
    ? '<div style="font-size:10px;color:var(--ink3);margin-top:4px;">Registrado en expediente: $'+t.salario_diario+'/día</div>'
    : '<div style="font-size:10px;color:#d97706;margin-top:4px;">⚠️ Sin salario registrado — ingrésalo para calcular prestaciones</div>';
  if (t.fecha_ingreso) {
    var ing = new Date(t.fecha_ingreso+'T12:00:00');
    var anios = ((new Date(_baja.fecha+'T12:00:00')-ing)/86400000/365).toFixed(1);
    html += '<div style="background:#f0fdf4;border-radius:8px;padding:10px 14px;margin-top:16px;font-size:12px;color:#15803d;">';
    html += '📅 Ingreso: <strong>'+ing.toLocaleDateString('es-MX',{day:'2-digit',month:'long',year:'numeric'})+'</strong> &nbsp;·&nbsp; <strong>'+anios+' años</strong> de servicio</div>';
  }
  return html;
}

function bajaCalculo() {
  var t = bajaTrabajador();
  var sal = _baja.sal || 0;
  if (!t.fecha_ingreso || !sal) return null;
  var ing     = new Date(t.fecha_ingreso+'T12:00:00');
  var fechaBaja = new Date(_baja.fecha+'T12:00:00');
  var diasTotales  = Math.floor((fechaBaja-ing)/86400000);
  var aniosTotales = diasTotales/365;
  var aniosCump    = Math.floor(aniosTotales);
  var ultimoAniv   = new Date(ing); ultimoAniv.setFullYear(fechaBaja.getFullYear());
  if (ultimoAniv > fechaBaja) ultimoAniv.setFullYear(fechaBaja.getFullYear()-1);
  var diasPeriodo  = Math.floor((fechaBaja-ultimoAniv)/86400000);
  var diasAnio     = 365;
  var diasVacPer   = _diasVacLFT(aniosCump+1);
  var vacProp      = (diasPeriodo/diasAnio)*diasVacPer;
  var vacImporte   = vacProp*sal;
  var primaVac     = vacImporte*0.25;
  var diaAnioIni   = new Date(fechaBaja.getFullYear(),0,1);
  var diasCalend   = Math.floor((fechaBaja-diaAnioIni)/86400000)+1;
  var aguinaldo    = (diasCalend/365)*15*sal;
  var subtotal     = vacImporte+primaVac+aguinaldo;
  var liq = null;
  var tipoObj = BAJA_TIPOS.find(function(x){return x.id===_baja.tipo;});
  if (tipoObj && tipoObj.liq) {
    var tresMeses  = 90*sal;
    var veinteDias = 20*aniosTotales*sal;
    liq = {tresMeses:tresMeses, veinteDias:veinteDias, total:tresMeses+veinteDias};
  }
  return {sal:sal,diasTotales:diasTotales,aniosTotales:aniosTotales,aniosCump:aniosCump,diasPeriodo:diasPeriodo,diasVacPer:diasVacPer,vacProp:vacProp,vacImporte:vacImporte,primaVac:primaVac,aguinaldo:aguinaldo,subtotal:subtotal,liq:liq,total:subtotal+(liq?liq.total:0)};
}

function bajaStep3() {
  var mxn = function(n){ return '$'+Math.round(n).toLocaleString('es-MX'); };
  var t    = bajaTrabajador();
  var tipo = BAJA_TIPOS.find(function(x){return x.id===_baja.tipo;});
  var calc = bajaCalculo();
  if (!t.fecha_ingreso) return '<div style="background:#fef3c7;border-radius:8px;padding:14px;color:#92400e;">⚠️ Este trabajador no tiene fecha de ingreso registrada. El cálculo no es posible.</div>';
  if (!calc) return '<div style="background:#fef3c7;border-radius:8px;padding:14px;color:#92400e;">⚠️ Ingresa el salario diario en el paso anterior para calcular las prestaciones.</div>';
  var row = function(lbl,val,bold){
    return '<tr style="border-bottom:1px solid var(--border);"><td style="padding:7px 10px;font-size:12px;'+(bold?'font-weight:700;':'')+'">'+lbl+'</td><td style="padding:7px 10px;font-size:12px;text-align:right;font-weight:700;font-variant-numeric:tabular-nums;'+(bold?'color:var(--navy);':'color:var(--ink2);')+'">'+val+'</td></tr>';
  };
  var html = '<div style="background:var(--surface);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:11px;color:var(--ink3);">';
  html += tipo.icon+' <strong style="color:var(--navy);">'+tipo.label+'</strong>';
  html += ' &nbsp;·&nbsp; '+calc.aniosTotales.toFixed(1)+' años ('+calc.diasTotales+' días) &nbsp;·&nbsp; $'+calc.sal+'/día</div>';
  html += '<table style="width:100%;border-collapse:collapse;">';
  html += '<thead><tr><th style="text-align:left;padding:5px 10px;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Concepto</th><th style="text-align:right;padding:5px 10px;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Importe</th></tr></thead><tbody>';
  html += row('Vacaciones proporcionales ('+calc.vacProp.toFixed(1)+' días — Art. 76 LFT)', mxn(calc.vacImporte));
  html += row('Prima vacacional proporcional (25%)', mxn(calc.primaVac));
  html += row('Aguinaldo proporcional (Art. 87 LFT)', mxn(calc.aguinaldo));
  if (calc.liq) {
    html += row('3 meses de salario (Art. 50 LFT)', mxn(calc.liq.tresMeses));
    html += row('20 días × '+calc.aniosTotales.toFixed(1)+' años (Art. 50 LFT)', mxn(calc.liq.veinteDias));
  }
  html += row('TOTAL ESTIMADO', mxn(calc.total), true);
  html += '</tbody></table>';
  html += '<div style="font-size:10px;color:var(--ink3);margin-top:10px;line-height:1.5;">* Estimación. No incluye salarios pendientes, días de vacaciones anteriores no gozados, ni retenciones fiscales.</div>';
  return html;
}

function bajaStep4() {
  var t      = bajaTrabajador();
  var tipo   = BAJA_TIPOS.find(function(x){return x.id===_baja.tipo;});
  var calc   = bajaCalculo();
  var mxn    = function(n){ return '$'+Math.round(n).toLocaleString('es-MX'); };
  var params = new URLSearchParams({
    empresa:    clienteActual?.empresa||'', rfc: clienteActual?.rfc||'',
    trabajador: t.nombre||'', puesto: t.puesto||'',
    ingreso:    t.fecha_ingreso||'', nss: t.nss||'',
    salario:    String(_baja.sal||t.salario_diario||''),
    fecha_baja: _baja.fecha
  }).toString();
  var btnPri = 'display:block;width:100%;padding:11px 16px;margin-bottom:10px;background:var(--navy);color:#fff;border:none;border-radius:9px;font-size:13px;font-weight:700;cursor:pointer;text-align:left;';
  var btnSec = 'display:block;width:100%;padding:11px 16px;margin-bottom:10px;background:var(--white);color:var(--navy2);border:1.5px solid var(--border);border-radius:9px;font-size:13px;font-weight:600;cursor:pointer;text-align:left;';
  var GEN_MAP = {
    renuncia:    [{lbl:'📤 Carta de renuncia', gen:'cartas-laborales.html', pri:true},{lbl:'💵 Finiquito', gen:'finiquito.html', pri:true},{lbl:'🧰 Resguardo de activos', gen:'asignacion-recursos.html', pri:false}],
    rescision47: [{lbl:'📝 Acta administrativa', gen:'acta-administrativa.html', pri:false},{lbl:'⚠️ Aviso de rescisión', gen:'aviso-rescision.html', pri:true},{lbl:'💵 Finiquito', gen:'finiquito.html', pri:true},{lbl:'🧰 Resguardo de activos', gen:'asignacion-recursos.html', pri:false}],
    convenio:    [{lbl:'🤝 Convenio económico', gen:'convenios-economicos.html', pri:true},{lbl:'💵 Finiquito', gen:'finiquito.html', pri:true}],
    termino:     [{lbl:'💵 Finiquito', gen:'finiquito.html', pri:true}],
    rescision51: [{lbl:'⚠️ Aviso de rescisión', gen:'aviso-rescision.html', pri:true},{lbl:'💵 Finiquito + Liquidación', gen:'aviso-rescision.html', pri:true}],
  };
  var gens = GEN_MAP[_baja.tipo] || [];
  var html = '<div style="font-size:13px;font-weight:700;color:var(--navy);margin-bottom:5px;">Documentos a generar</div>';
  html += '<div style="font-size:11px;color:var(--ink3);margin-bottom:14px;">Los generadores se abrirán con los datos del trabajador prellenados.</div>';
  gens.forEach(function(g){
    html += '<button style="'+(g.pri?btnPri:btnSec)+'" onclick="window.open(\''+g.gen+'?'+params+'\',\'_blank\')">'+g.lbl+'</button>';
  });
  if (calc) {
    html += '<div style="background:var(--surface);border-radius:8px;padding:12px 14px;margin-top:6px;display:flex;justify-content:space-between;align-items:center;">';
    html += '<div style="font-size:12px;color:var(--ink3);">Total estimado de prestaciones</div>';
    html += '<div style="font-size:16px;font-weight:800;color:var(--navy);">'+mxn(calc.total)+'</div></div>';
  }
  return html;
}

function bajaWizardNext() {
  if (_baja.paso === 1 && !_baja.tipo) return;
  if (_baja.paso === 2) {
    var fi = document.getElementById('baja-fecha-in');
    var si = document.getElementById('baja-sal-in');
    if (fi) _baja.fecha = fi.value || _baja.fecha;
    if (si) _baja.sal   = parseFloat(si.value) || _baja.sal;
  }
  _baja.paso++;
  bajaRender();
}

function bajaWizardPrev() {
  if (_baja.paso > 1) { _baja.paso--; bajaRender(); }
}

