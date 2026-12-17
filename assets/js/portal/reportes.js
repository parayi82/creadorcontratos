//! Portal del cliente · reportes gerenciales, historial de movimientos de plantilla,
//! completitud de expedientes (DOCS_REQUERIDOS) y exportación a Excel y PDF.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ── Reportes gerenciales ────────────────────────────────────────────────────
function kpiCard(label, val, sub, color) {
  return '<div style="background:var(--white);border-radius:10px;padding:14px;border:1px solid var(--border);">'
    + '<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);margin-bottom:4px;">' + label + '</div>'
    + '<div style="font-size:22px;font-weight:800;color:' + color + ';">' + val + '</div>'
    + '<div style="font-size:11px;color:var(--ink3);">' + sub + '</div>'
    + '</div>';
}

async function renderReportes() {
  const el = document.getElementById('rep-contenido');
  if (!el) { console.error('rep-contenido no encontrado'); return; }

  const rfcUsar = _rfcReal || clienteActual?.rfc;
  console.log('[Rep] rfcUsar:', rfcUsar, '| _sbAuth:', !!_sbAuth, '| clienteActual:', !!clienteActual);

  if (!rfcUsar || !_sbAuth) {
    // Intentar con sbAuth global del portal
    const sbUsar = typeof sbAuth !== 'undefined' ? sbAuth : null;
    const rfcFallback = clienteActual?.rfc || null;
    console.log('[Rep] Fallback sbUsar:', !!sbUsar, 'rfcFallback:', rfcFallback);
    if (!sbUsar || !rfcFallback) {
      el.innerHTML = `<div style="padding:40px;text-align:center;color:#dc2626;">
        Sin datos: rfcUsar=${rfcUsar}, _sbAuth=${!!_sbAuth}, clienteActual=${!!clienteActual}<br>
        <button onclick="renderReportes()" style="margin-top:12px;padding:8px 16px;background:var(--navy2);color:#fff;border:none;border-radius:6px;cursor:pointer;">🔄 Reintentar</button>
      </div>`;
      return;
    }
    // Usar fallback
    _sbAuth = sbUsar;
    _rfcReal = rfcFallback;
  }

  el.innerHTML = '<div style="text-align:center;padding:60px;color:var(--ink3);">⏳ Cargando reportes…</div>';

  try {
    // Obtener token fresco y hacer fetch directo a REST API
    const { data: sesData } = await _sbAuth.auth.getSession();
    const tok = sesData?.session?.access_token;
    console.log('[Rep] token:', tok ? tok.substring(0,15)+'...' : 'VACÍO');

    if (!tok) {
      el.innerHTML = '<div style="padding:40px;text-align:center;color:#dc2626;">Sin token de sesión. <button onclick="location.reload()" style="padding:8px 16px;background:var(--navy2);color:#fff;border:none;border-radius:6px;cursor:pointer;margin-left:8px;">Recargar</button></div>';
      return;
    }

    const hdrs = {
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + tok,
      Accept: 'application/json',
    };
    const base = SUPABASE_URL + '/rest/v1/';
    const rfc = encodeURIComponent(rfcUsar);

    // El periodo se fija ANTES de leer: las asistencias se piden solo desde esa
    // fecha y completas (antes: las 2,000 más recientes, sin importar el periodo,
    // que en una plantilla grande eran apenas un par de días).
    const periodoSel = document.getElementById('rep-periodo')?.value || 'todo';
    const _hoyP = new Date();
    let desdeLectura = '2020-01-01';
    if (periodoSel === 'mes') desdeLectura = new Date(_hoyP.getFullYear(), _hoyP.getMonth(), 1).toISOString().split('T')[0];
    else if (periodoSel === 'trimestre') desdeLectura = new Date(_hoyP.getFullYear(), Math.floor(_hoyP.getMonth()/3)*3, 1).toISOString().split('T')[0];
    else if (periodoSel === 'anio') desdeLectura = new Date(_hoyP.getFullYear(), 0, 1).toISOString().split('T')[0];

    const [r1, r2, r3] = await Promise.all([
      restTodo(base + 'trabajadores?select=id,nombre,puesto,activo,fecha_ingreso,fecha_baja,motivo_baja,nss,salario_diario&cliente_rfc=eq.' + rfc + '&order=nombre.asc,id.asc', hdrs),
      restTodo(base + 'documentos_expediente?select=id,tipo,nombre,fecha,trabajador_id&cliente_rfc=eq.' + rfc + '&order=fecha.desc,id.asc', hdrs),
      // Tope de seguridad para "Todo el historial" de plantillas grandes
      restTodo(base + 'asistencias?select=trabajador_id,fecha,status,hora_entrada,hora_salida&cliente_rfc=eq.' + rfc + '&fecha=gte.' + desdeLectura + '&order=fecha.desc,trabajador_id.asc', hdrs, 120000),
    ]);
    console.log('[Rep] trabajadores:', r1.filas.length, '| docs:', r2.filas.length, '| asistencias:', r3.filas.length, r3.completo ? '' : '(parcial)');

    const trabs = r1.filas;
    const docs  = r2.filas;
    const asisAll = r3.filas;
    window._repAsisParcial = !r3.completo;
    const docsPorTrab = {};
    const docsPorTrabSet = {};
    docs.forEach(function(d){
      if(!d.trabajador_id) return;
      docsPorTrab[d.trabajador_id] = (docsPorTrab[d.trabajador_id]||0)+1;
      if(!docsPorTrabSet[d.trabajador_id]) docsPorTrabSet[d.trabajador_id] = new Set();
      var dk = (d.tipo||'') + ' ' + (d.nombre||'');
      DOCS_REQUERIDOS.forEach(function(req){ if(req.kw.test(dk)) docsPorTrabSet[d.trabajador_id].add(req.id); });
    });
    window._repRFC  = rfcUsar;
    window._repEmpresa = clienteActual?.empresa || rfcUsar;
    console.log('[Rep] Resultado — trabajadores:', trabs.length, '| docs:', docs.length);
    const activos = trabs.filter(t => t.activo !== false && !t.fecha_baja);
    window._repActivos = activos;
    const bajas   = trabs.filter(t => t.activo === false || t.fecha_baja);

    const periodo = document.getElementById('rep-periodo')?.value || 'todo';
    const hoy = new Date();
    let desdeStr = '2020-01-01';
    if (periodo === 'mes') desdeStr = new Date(hoy.getFullYear(), hoy.getMonth(), 1).toISOString().split('T')[0];
    else if (periodo === 'trimestre') desdeStr = new Date(hoy.getFullYear(), Math.floor(hoy.getMonth()/3)*3, 1).toISOString().split('T')[0];
    else if (periodo === 'anio') desdeStr = new Date(hoy.getFullYear(), 0, 1).toISOString().split('T')[0];

    const docsFiltrados = docs.filter(d => !d.fecha || d.fecha >= desdeStr);
    const altasPeriodo  = trabs.filter(t => (t.fecha_ingreso||'') >= desdeStr).length;
    const bajasPeriodo  = bajas.filter(t => (t.fecha_baja||'') >= desdeStr).length;
    const rotacion = activos.length > 0 ? Math.round(bajasPeriodo/activos.length*100) : 0;

    const puestos = {};
    activos.forEach(t => { const p=t.puesto||'Sin puesto'; puestos[p]=(puestos[p]||0)+1; });
    const puestosOrden = Object.entries(puestos).sort((a,b)=>b[1]-a[1]).slice(0,6);
    const maxP = puestosOrden[0]?.[1] || 1;

    const tiposDocs = {};
    docsFiltrados.forEach(d => { const t=d.tipo||'otro'; tiposDocs[t]=(tiposDocs[t]||0)+1; });
    const tiposOrden = Object.entries(tiposDocs).sort((a,b)=>b[1]-a[1]).slice(0,6);
    const maxT = tiposOrden[0]?.[1] || 1;

    // ── Costo de plantilla ──
    const mxn = n => '$' + Math.round(n).toLocaleString('es-MX');
    const conSalario = activos.filter(function(t){ return t.salario_diario != null && t.salario_diario > 0; });
    const costoMensualTotal = conSalario.reduce(function(s,t){ return s + t.salario_diario * 30.4; }, 0);
    const salPromedio = conSalario.length ? costoMensualTotal / conSalario.length : 0;
    const pctConSalario = activos.length ? Math.round(conSalario.length / activos.length * 100) : 0;
    const costoPuesto = {};
    conSalario.forEach(function(t){ var p=t.puesto||'Sin puesto'; costoPuesto[p]=(costoPuesto[p]||0)+t.salario_diario*30.4; });
    const costoPuestoOrden = Object.entries(costoPuesto).sort(function(a,b){ return b[1]-a[1]; }).slice(0,6);
    const maxCP = costoPuestoOrden[0]?.[1] || 1;
    const topSalarios = conSalario.slice().sort(function(a,b){ return b.salario_diario-a.salario_diario; }).slice(0,5);

    const fmt = d => d ? new Date(d+'T12:00:00').toLocaleDateString('es-MX',{day:'2-digit',month:'short',year:'numeric'}) : '—';
    const antig = fi => { if(!fi) return '—'; const d=Math.floor((new Date()-new Date(fi+'T12:00:00'))/86400000); if(d<30) return d+'d'; if(d<365) return Math.floor(d/30)+'m'; return (d/365).toFixed(1)+' años'; };
    const bar = (v,max,col='var(--navy2)') => `<div style="height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden;flex:1;"><div style="height:100%;width:${Math.round(v/max*100)}%;background:${col};border-radius:4px;"></div></div>`;

    // ── Alertas de aniversario ──
    const diasVacLFT = function(a){ if(a<=4) return 10+a*2; if(a<=5) return 20; if(a<=10) return 22; if(a<=15) return 24; if(a<=20) return 26; if(a<=25) return 28; if(a<=30) return 30; return 32; };
    const proximosAniv = activos.filter(function(t){return !!t.fecha_ingreso;}).map(function(t){
      var ing = new Date(t.fecha_ingreso+'T12:00:00');
      var aniosCump = Math.floor((hoy-ing)/(365.25*86400000));
      var nxt = new Date(ing); nxt.setFullYear(hoy.getFullYear());
      if(nxt <= hoy) nxt.setFullYear(hoy.getFullYear()+1);
      var df = Math.ceil((nxt-hoy)/86400000);
      var aniosSig = aniosCump+1;
      return {t:t, nextAniv:nxt, diasFalta:df, aniosSig:aniosSig, vacDias:diasVacLFT(aniosSig)};
    }).filter(function(x){return x.diasFalta<=30 && x.aniosSig>=1;}).sort(function(a,b){return a.diasFalta-b.diasFalta;});

    console.log('[Rep] Renderizando HTML con', activos.length, 'activos,', bajas.length, 'bajas');

    // Construcción del HTML por partes — sin template literals anidados
    let html = '';

    // KPIs
    html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin-bottom:18px;">';
    html += kpiCard('Trabajadores activos', activos.length, bajas.length + ' de baja', '#0f2640');
    html += kpiCard('Rotación', rotacion + '%', bajasPeriodo + ' baja(s)', rotacion > 15 ? '#dc2626' : rotacion > 5 ? '#d97706' : '#16a34a');
    html += kpiCard('Documentos', docsFiltrados.length, docsFiltrados.filter(function(d){return d.tipo&&/contrato/i.test(d.tipo);}).length + ' contratos', '#0f766e');
    html += kpiCard('Altas en período', altasPeriodo, 'nuevos ingresos', '#16a34a');
    if (conSalario.length > 0) html += kpiCard('Costo mensual est.', mxn(costoMensualTotal), pctConSalario + '% de plantilla capturado', '#7c3aed');
    if (proximosAniv.length > 0) html += kpiCard('Aniversarios próximos', proximosAniv.length, 'en los próximos 30 días', '#d97706');
    html += '</div>';

    // Alertas de aniversario
    if (proximosAniv.length > 0) {
      html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1.5px solid #fbbf24;margin-bottom:14px;">';
      html += '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">';
      html += '<span style="font-size:16px;">🎂</span>';
      html += '<span style="font-size:13px;font-weight:700;color:var(--navy);">Aniversarios próximos</span>';
      html += '<span style="font-size:11px;padding:2px 8px;background:#fef3c7;color:#92400e;border-radius:10px;font-weight:600;">' + proximosAniv.length + ' en 30 días</span>';
      html += '</div>';
      html += '<table style="width:100%;border-collapse:collapse;font-size:12px;">';
      html += '<thead><tr style="border-bottom:1px solid var(--border);">';
      html += '<th style="padding:4px 8px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Trabajador</th>';
      html += '<th style="padding:4px 8px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Puesto</th>';
      html += '<th style="padding:4px 8px;text-align:center;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Fecha</th>';
      html += '<th style="padding:4px 8px;text-align:center;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Año que cumple</th>';
      html += '<th style="padding:4px 8px;text-align:center;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Vacaciones nuevas</th>';
      html += '<th style="padding:4px 8px;text-align:right;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Faltan</th>';
      html += '</tr></thead><tbody>';
      proximosAniv.forEach(function(x) {
        var urgColor = x.diasFalta <= 3 ? '#dc2626' : x.diasFalta <= 7 ? '#b45309' : '#15803d';
        var urgBg    = x.diasFalta <= 3 ? '#fee2e2' : x.diasFalta <= 7 ? '#fef3c7' : '#dcfce7';
        var urgText  = x.diasFalta === 0 ? '¡Hoy!' : x.diasFalta + 'd';
        var fechaStr = x.nextAniv.toISOString().split('T')[0];
        html += '<tr style="border-bottom:1px solid var(--border);">';
        html += '<td style="padding:7px 8px;font-weight:600;">' + esc(x.t.nombre) + '</td>';
        html += '<td style="padding:7px 8px;color:var(--ink3);">' + esc(x.t.puesto||'—') + '</td>';
        html += '<td style="padding:7px 8px;text-align:center;">' + fmt(fechaStr) + '</td>';
        html += '<td style="padding:7px 8px;text-align:center;font-weight:700;">' + x.aniosSig + '</td>';
        html += '<td style="padding:7px 8px;text-align:center;color:#0f766e;font-weight:700;">' + x.vacDias + ' días (Art. 76 LFT)</td>';
        html += '<td style="padding:7px 8px;text-align:right;"><span style="display:inline-block;padding:2px 8px;background:' + urgBg + ';color:' + urgColor + ';border-radius:10px;font-weight:700;font-size:11px;">' + urgText + '</span></td>';
        html += '</tr>';
      });
      html += '</tbody></table>';
      html += '</div>';
    }

    // ── Completitud de expedientes ──
    if (activos.length > 0) {
      var completitudOrden = activos.map(function(t){
        var s = docsPorTrabSet[t.id] || new Set();
        var faltantes = DOCS_REQUERIDOS.filter(function(r){ return !s.has(r.id); });
        return { t:t, completados:s.size, pct:Math.round(s.size/DOCS_REQUERIDOS.length*100), faltantes:faltantes };
      }).sort(function(a,b){ return a.pct - b.pct; });
      var completosTotal = completitudOrden.filter(function(x){ return x.pct>=100; }).length;
      var pctPromedio = Math.round(completitudOrden.reduce(function(s,x){ return s+x.pct; }, 0) / completitudOrden.length);
      var pctCol = pctPromedio>=80 ? '#16a34a' : pctPromedio>=50 ? '#d97706' : '#dc2626';

      // Guardar para exportación
      window._completitudDatos = completitudOrden.map(function(x){
        return { nombre:x.t.nombre, puesto:x.t.puesto, completados:x.completados, pct:x.pct, faltantes:x.faltantes.map(function(r){ return r.label; }) };
      });

      html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1px solid var(--border);margin-bottom:14px;">';
      html += '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:8px;">';
      html += '<div style="display:flex;align-items:center;gap:8px;">';
      html += '<span style="font-size:16px;">📋</span>';
      html += '<div><div style="font-size:13px;font-weight:700;color:var(--navy);">Completitud de expedientes</div>';
      html += '<div style="font-size:11px;color:var(--ink3);">' + DOCS_REQUERIDOS.length + ' docs requeridos · ' + completosTotal + ' de ' + activos.length + ' trabajadores al 100%</div></div>';
      html += '</div>';
      html += '<button onclick="exportarCompletitudExcel()" style="padding:6px 12px;background:var(--navy);color:#fff;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;">⬇ Exportar pendientes</button>';
      html += '</div>';

      // Medidor general
      html += '<div style="display:flex;align-items:center;gap:14px;margin-bottom:14px;padding:10px 14px;background:var(--surface);border-radius:8px;">';
      html += '<div style="font-size:30px;font-weight:800;color:' + pctCol + ';min-width:56px;line-height:1;">' + pctPromedio + '%</div>';
      html += '<div style="flex:1;">';
      html += '<div style="height:10px;background:#e2e8f0;border-radius:5px;overflow:hidden;">';
      html += '<div style="height:100%;width:' + pctPromedio + '%;background:' + pctCol + ';border-radius:5px;transition:width .4s;"></div></div>';
      html += '<div style="font-size:11px;color:var(--ink3);margin-top:4px;">Promedio de completitud de la plantilla · ' + (activos.length - completosTotal) + ' trabajador(es) con documentos faltantes</div>';
      html += '</div></div>';

      // Tabla
      html += '<div style="overflow-x:auto;">';
      html += '<table style="width:100%;border-collapse:collapse;font-size:12px;">';
      html += '<thead><tr>';
      html += '<th style="text-align:left;padding:5px 8px;border-bottom:1.5px solid var(--border);font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Trabajador</th>';
      html += '<th style="text-align:left;padding:5px 8px;border-bottom:1.5px solid var(--border);font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Puesto</th>';
      html += '<th style="padding:5px 8px;border-bottom:1.5px solid var(--border);font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Progreso · documentos faltantes</th>';
      html += '<th style="text-align:right;padding:5px 8px;border-bottom:1.5px solid var(--border);font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);">Estado</th>';
      html += '</tr></thead><tbody>';

      completitudOrden.forEach(function(x){
        var col = x.pct>=80 ? '#16a34a' : x.pct>=50 ? '#d97706' : '#dc2626';
        var bg  = x.pct>=80 ? '#dcfce7'  : x.pct>=50 ? '#fef3c7'  : '#fee2e2';
        html += '<tr>';
        html += '<td style="padding:8px 8px 6px;font-weight:600;vertical-align:top;">' + esc(x.t.nombre) + '</td>';
        html += '<td style="padding:8px 8px 6px;color:var(--ink2);white-space:nowrap;vertical-align:top;">' + esc(x.t.puesto||'—') + '</td>';
        html += '<td style="padding:8px 8px 6px;vertical-align:top;">';
        html += '<div style="display:flex;align-items:center;gap:8px;margin-bottom:' + (x.faltantes.length ? '6' : '0') + 'px;">';
        html += '<div style="flex:1;height:8px;background:#e2e8f0;border-radius:4px;overflow:hidden;min-width:80px;">';
        html += '<div style="height:100%;width:' + x.pct + '%;background:' + col + ';border-radius:4px;"></div></div>';
        html += '<span style="font-size:11px;font-weight:700;color:var(--ink2);white-space:nowrap;">' + x.completados + '/' + DOCS_REQUERIDOS.length + '</span>';
        html += '</div>';
        if(x.faltantes.length){
          html += '<div style="display:flex;flex-wrap:wrap;gap:4px;">';
          x.faltantes.forEach(function(r){
            html += '<span style="display:inline-block;padding:1px 7px;font-size:10px;font-weight:600;background:#fee2e2;color:#b91c1c;border-radius:8px;">Falta: '+r.label+'</span>';
          });
          html += '</div>';
        }
        html += '</td>';
        html += '<td style="padding:8px 8px 6px;text-align:right;vertical-align:top;white-space:nowrap;">';
        html += '<span style="display:inline-block;padding:3px 10px;border-radius:10px;font-weight:700;font-size:11px;background:'+bg+';color:'+col+';">';
        html += x.pct===100 ? '✅ Completo' : x.pct+'%';
        html += '</span></td>';
        html += '</tr>';
      });

      html += '</tbody></table></div></div>';
    }

    // Distribución por puesto
    if (puestosOrden.length > 0) {
      html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1px solid var(--border);margin-bottom:14px;">';
      html += '<div style="font-size:13px;font-weight:700;color:var(--navy);margin-bottom:12px;">Distribución por puesto</div>';
      puestosOrden.forEach(function(entry) {
        var k = entry[0], v = entry[1];
        html += '<div style="display:grid;grid-template-columns:130px 1fr 30px;align-items:center;gap:8px;margin-bottom:6px;">';
        html += '<div style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + k + '</div>';
        html += '<div style="height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden;flex:1;"><div style="height:100%;width:' + Math.round(v/maxP*100) + '%;background:var(--navy2);border-radius:4px;"></div></div>';
        html += '<div style="font-size:12px;font-weight:700;text-align:right;">' + v + '</div>';
        html += '</div>';
      });
      html += '</div>';
    }

    // Costo de plantilla
    if (conSalario.length > 0) {
      html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1px solid var(--border);margin-bottom:14px;">';
      html += '<div style="font-size:13px;font-weight:700;color:var(--navy);margin-bottom:12px;">💰 Costo de plantilla</div>';

      // Mini KPIs
      html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:16px;">';
      html += '<div style="background:var(--surface);border-radius:8px;padding:10px 12px;">';
      html += '<div style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--ink3);margin-bottom:3px;">Total mensual</div>';
      html += '<div style="font-size:20px;font-weight:800;color:#7c3aed;">' + mxn(costoMensualTotal) + '</div>';
      html += '<div style="font-size:10px;color:var(--ink3);">salario × 30.4 días</div></div>';

      html += '<div style="background:var(--surface);border-radius:8px;padding:10px 12px;">';
      html += '<div style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--ink3);margin-bottom:3px;">Promedio por trabajador</div>';
      html += '<div style="font-size:20px;font-weight:800;color:var(--navy);">' + mxn(salPromedio) + '</div>';
      html += '<div style="font-size:10px;color:var(--ink3);">' + conSalario.length + ' de ' + activos.length + ' activos</div></div>';

      html += '<div style="background:var(--surface);border-radius:8px;padding:10px 12px;">';
      html += '<div style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--ink3);margin-bottom:3px;">Cobertura</div>';
      html += '<div style="font-size:20px;font-weight:800;color:' + (pctConSalario < 70 ? '#d97706' : '#16a34a') + ';">' + pctConSalario + '%</div>';
      html += '<div style="font-size:10px;color:var(--ink3);">' + (activos.length - conSalario.length) + ' sin salario registrado</div></div>';
      html += '</div>';

      // Barras por puesto
      if (costoPuestoOrden.length > 0) {
        html += '<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);margin-bottom:8px;">Costo mensual por puesto</div>';
        costoPuestoOrden.forEach(function(entry) {
          var k = entry[0], v = entry[1];
          html += '<div style="display:grid;grid-template-columns:140px 1fr 90px;align-items:center;gap:8px;margin-bottom:6px;">';
          html += '<div style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + k.replace(/"/g,'') + '">' + k + '</div>';
          html += '<div style="height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden;"><div style="height:100%;width:' + Math.round(v/maxCP*100) + '%;background:#7c3aed;border-radius:4px;"></div></div>';
          html += '<div style="font-size:12px;font-weight:700;text-align:right;color:#7c3aed;">' + mxn(v) + '</div>';
          html += '</div>';
        });
      }

      // Top 5 por salario
      if (topSalarios.length > 0) {
        html += '<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);margin-top:16px;margin-bottom:8px;">Mayores salarios individuales</div>';
        html += '<table style="width:100%;border-collapse:collapse;font-size:12px;">';
        topSalarios.forEach(function(t, i) {
          var bg = i % 2 === 0 ? '' : 'background:var(--surface);';
          html += '<tr style="' + bg + '">';
          html += '<td style="padding:5px 8px;font-weight:600;">' + esc(t.nombre) + '</td>';
          html += '<td style="padding:5px 8px;color:var(--ink3);">' + esc(t.puesto||'—') + '</td>';
          html += '<td style="padding:5px 8px;text-align:right;font-weight:700;color:#7c3aed;font-variant-numeric:tabular-nums;">' + mxn(t.salario_diario * 30.4) + '/mes</td>';
          html += '<td style="padding:5px 8px;text-align:right;color:var(--ink3);font-variant-numeric:tabular-nums;">' + mxn(t.salario_diario) + '/día</td>';
          html += '</tr>';
        });
        html += '</table>';
      }

      html += '</div>';
    }

    // Documentos por tipo
    if (tiposOrden.length > 0) {
      html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1px solid var(--border);margin-bottom:14px;">';
      html += '<div style="font-size:13px;font-weight:700;color:var(--navy);margin-bottom:12px;">Documentos por tipo</div>';
      tiposOrden.forEach(function(entry) {
        var k = entry[0], v = entry[1];
        html += '<div style="display:grid;grid-template-columns:150px 1fr 30px;align-items:center;gap:8px;margin-bottom:6px;">';
        html += '<div style="font-size:12px;">' + k.replace(/_/g,' ') + '</div>';
        html += '<div style="height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden;flex:1;"><div style="height:100%;width:' + Math.round(v/maxT*100) + '%;background:var(--teal,#0f766e);border-radius:4px;"></div></div>';
        html += '<div style="font-size:12px;font-weight:700;text-align:right;">' + v + '</div>';
        html += '</div>';
      });
      html += '</div>';
    }

    // Tabla trabajadores
    var thSt = 'text-align:left;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);';
    var trigSt = 'padding:5px 12px;font-size:12px;font-weight:600;cursor:pointer;border:1.5px solid var(--navy2);border-radius:6px;background:var(--white);color:var(--navy2);white-space:nowrap;';
    html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1px solid var(--border);overflow-x:auto;">';
    html += '<div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">';
    html += '<div style="font-size:13px;font-weight:700;color:var(--navy);flex-shrink:0;">Trabajadores activos (' + activos.length + ')</div>';
    html += '<input id="trab-search" type="search" placeholder="🔍 Buscar por nombre o puesto…" oninput="filtrarTrabajadores(this.value)" style="flex:1;min-width:0;">';
    html += '<button onclick="exportarExcelTrabajadores()" title="Exportar a Excel" style="padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;border:1.5px solid var(--teal,#0d9488);border-radius:6px;background:var(--white);color:var(--teal,#0d9488);white-space:nowrap;flex-shrink:0;">⬇ Excel</button>';
    html += '</div>';
    var thSrt = thSt + 'cursor:pointer;user-select:none;';
    html += '<table style="width:100%;border-collapse:collapse;font-size:12px;">';
    html += '<thead><tr>';
    html += '<th data-col="nombre" onclick="ordenarTrabajadores(this)" style="' + thSrt + '">Nombre <span class="sort-ind"></span></th>';
    html += '<th data-col="puesto" onclick="ordenarTrabajadores(this)" style="' + thSrt + '">Puesto <span class="sort-ind"></span></th>';
    html += '<th data-col="ingreso" onclick="ordenarTrabajadores(this)" style="' + thSrt + '">Ingreso <span class="sort-ind"></span></th>';
    html += '<th data-col="antig" onclick="ordenarTrabajadores(this)" style="' + thSrt + '">Antigüedad <span class="sort-ind"></span></th>';
    html += '<th data-col="nss" onclick="ordenarTrabajadores(this)" style="' + thSrt + '">NSS <span class="sort-ind"></span></th>';
    html += '<th style="' + thSt + '">Documentos</th>';
    html += '</tr></thead>';
    html += '<tbody>';
    if (activos.length === 0) {
      html += '<tr><td colspan="6" style="padding:20px;text-align:center;color:var(--ink3);">Sin trabajadores</td></tr>';
    } else {
      activos.forEach(function(t, idx) {
        var searchVal = ((t.nombre||'') + ' ' + (t.puesto||'')).replace(/"/g,'');
        var diasAntigSort = t.fecha_ingreso ? Math.floor((new Date()-new Date(t.fecha_ingreso+'T12:00:00'))/86400000) : -1;
        html += '<tr class="trab-row"'
          + ' data-search="' + searchVal.toLowerCase() + '"'
          + ' data-nombre="' + ((t.nombre||'').toLowerCase().replace(/"/g,'')) + '"'
          + ' data-puesto="' + ((t.puesto||'').toLowerCase().replace(/"/g,'')) + '"'
          + ' data-ingreso="' + (t.fecha_ingreso||'') + '"'
          + ' data-antig="' + diasAntigSort + '"'
          + ' data-nss="' + (t.nss||'') + '">';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);font-weight:600;">' + esc(t.nombre) + '</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">' + esc(t.puesto||'—') + '</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">' + fmt(t.fecha_ingreso) + '</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">' + antig(t.fecha_ingreso) + '</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">' + esc(t.nss||'—') + '</td>';
        var docCnt = docsPorTrab[t.id] || 0;
        var tSet = docsPorTrabSet[t.id] || new Set();
        var tPct = Math.round(tSet.size / DOCS_REQUERIDOS.length * 100);
        var tCol = tPct >= 80 ? '#0f766e' : tPct >= 50 ? '#92400e' : '#991b1b';
        var tBg  = tPct >= 80 ? '#ccfbf1' : tPct >= 50 ? '#fef3c7' : '#fee2e2';
        html += '<td style="padding:6px 10px;border-bottom:1px solid var(--border);">';
        html += '<div style="display:flex;align-items:center;gap:8px;">';
        html += '<span title="Expediente: ' + tSet.size + '/' + DOCS_REQUERIDOS.length + ' documentos requeridos" style="display:inline-block;padding:2px 8px;background:' + tBg + ';color:' + tCol + ';border-radius:10px;font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;cursor:default;">' + tSet.size + '/' + DOCS_REQUERIDOS.length + ' 📄</span>';
        html += '<button style="' + trigSt + '" onclick="toggleGenMenu(event,' + idx + ')">⚡ Generar ▾</button>';
        html += '</div>';
        html += '</td>';
        html += '</tr>';
      });
    }
    html += '</tbody></table></div>';

    // Tabla bajas
    if (bajas.length > 0) {
      html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1px solid var(--border);margin-top:14px;overflow-x:auto;">';
      html += '<div style="font-size:13px;font-weight:700;color:var(--navy);margin-bottom:12px;">Bajas (' + bajas.length + ')</div>';
      html += '<table style="width:100%;border-collapse:collapse;font-size:12px;">';
      html += '<thead><tr><th style="text-align:left;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">Nombre</th><th style="text-align:left;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">Puesto</th><th style="text-align:left;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">Fecha baja</th><th style="text-align:left;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">Motivo</th></tr></thead>';
      html += '<tbody>';
      bajas.forEach(function(t) {
        html += '<tr>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);font-weight:600;">' + esc(t.nombre) + '</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">' + esc(t.puesto||'—') + '</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">' + fmt(t.fecha_baja) + '</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">' + esc(t.motivo_baja||'—') + '</td>';
        html += '</tr>';
      });
      html += '</tbody></table></div>';
    }

    // ── Sección Asistencias ────────────────────────────────────────────────────
    // Calcula días laborales (lun-vie) en el período para cada trabajador.
    // Los registros de asistencia pueden tener gaps (pre-cierre-automático);
    // el porcentaje se calcula sobre días laborales desde el ingreso del trabajador.
    var hoyStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
    var hastaStr = hoyStr; // hasta hoy

    function contarDiasLaborales(desde, hasta) {
      var count = 0;
      var cur = new Date(desde + 'T12:00:00Z');
      var fin = new Date(hasta + 'T12:00:00Z');
      while (cur <= fin) {
        var dow = cur.getUTCDay();
        if (dow >= 1 && dow <= 5) count++;
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      return count;
    }

    var asisFiltrados = asisAll.filter(function(a){ return !desdeStr || (a.fecha||'') >= desdeStr; });
    var resumenAsis = {};
    activos.forEach(function(t){
      var inicioEfectivo = (t.fecha_ingreso && t.fecha_ingreso > desdeStr) ? t.fecha_ingreso : desdeStr;
      resumenAsis[t.id] = {
        nombre: t.nombre, puesto: t.puesto,
        presentes: 0, retrasos: 0, faltasInj: 0, faltasJus: 0,
        vacaciones: 0, permisos: 0, incapacidades: 0, sinRegistro: 0,
        diasLaborales: contarDiasLaborales(inicioEfectivo, hastaStr),
        registrados: 0,
      };
    });
    asisFiltrados.forEach(function(a){
      if (!resumenAsis[a.trabajador_id]) return;
      var r = resumenAsis[a.trabajador_id];
      r.registrados++;
      var s = a.status || '';
      if (s === 'presente') r.presentes++;
      else if (s === 'retraso') r.retrasos++;
      else if (s === 'falta_injustificada') r.faltasInj++;
      else if (s === 'falta_justificada') r.faltasJus++;
      else if (s === 'vacaciones') r.vacaciones++;
      else if (s === 'permiso') r.permisos++;
      else if (s === 'incapacidad') r.incapacidades++;
      else if (s === 'sin_registro') r.sinRegistro++;
    });

    var filasAsis = Object.values(resumenAsis).sort(function(a,b){ return a.nombre.localeCompare(b.nombre); });
    var totalPresentes = filasAsis.reduce(function(s,r){ return s+r.presentes+r.retrasos; }, 0);
    var totalLaborales = filasAsis.reduce(function(s,r){ return s+r.diasLaborales; }, 0);
    var pctGlobal = totalLaborales > 0 ? Math.round(totalPresentes/totalLaborales*100) : 0;
    var pctGlobalCol = pctGlobal>=90?'#16a34a':pctGlobal>=70?'#d97706':'#dc2626';

    html += '<div style="background:var(--white);border-radius:10px;padding:16px;border:1px solid var(--border);margin-top:14px;overflow-x:auto;">';
    html += '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:8px;">';
    html += '<div>';
    html += '<div style="font-size:13px;font-weight:700;color:var(--navy);">📅 Asistencias por trabajador</div>';
    html += '<div style="font-size:11px;color:var(--ink3);margin-top:2px;">% calculado sobre días laborales (lun-vie) desde ingreso del trabajador</div>';
    if (window._repAsisParcial) html += '<div style="font-size:11px;color:#92400e;background:#fef3c7;border-radius:6px;padding:4px 8px;margin-top:6px;">⚠️ El periodo tiene demasiados registros para calcularlo completo aquí; los porcentajes usan solo los más recientes. Elija «Año», «Trimestre» o «Mes».</div>';
    html += '</div>';
    html += '<div style="display:flex;gap:8px;align-items:center;">';
    html += '<div style="text-align:center;padding:6px 14px;border-radius:8px;background:var(--surface);"><div style="font-size:9px;font-weight:700;text-transform:uppercase;color:var(--ink3);">Asistencia global</div><div style="font-size:20px;font-weight:800;color:'+pctGlobalCol+';">'+pctGlobal+'%</div></div>';
    html += '<a href="asistencias-vacaciones.html" style="padding:6px 14px;background:var(--navy2);color:#fff;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;text-decoration:none;">📋 Control de asistencias</a>';
    html += '</div></div>';

    if (filasAsis.length === 0) {
      html += '<div style="text-align:center;padding:20px;color:var(--ink3);font-size:12px;">Sin trabajadores activos en el período.</div>';
    } else {
      html += '<table style="width:100%;border-collapse:collapse;font-size:12px;">';
      html += '<thead><tr style="background:var(--surface);">';
      html += '<th style="text-align:left;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">Nombre</th>';
      html += '<th style="text-align:left;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">Puesto</th>';
      html += '<th style="text-align:right;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">Días lab.</th>';
      html += '<th style="text-align:right;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:#16a34a;">Pres.</th>';
      html += '<th style="text-align:right;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:#d97706;">Ret.</th>';
      html += '<th style="text-align:right;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:#dc2626;">Faltas</th>';
      html += '<th style="text-align:right;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:#7c3aed;">Vac/Perm</th>';
      html += '<th style="text-align:right;padding:7px 10px;border-bottom:1.5px solid var(--border);font-size:10px;text-transform:uppercase;color:var(--ink3);">% Asist.</th>';
      html += '</tr></thead><tbody>';
      filasAsis.forEach(function(r) {
        var asistio = r.presentes + r.retrasos;
        var faltas  = r.faltasInj + r.faltasJus;
        var vacPerm = r.vacaciones + r.permisos + r.incapacidades;
        var pct = r.diasLaborales > 0 ? Math.round(asistio / r.diasLaborales * 100) : null;
        var col = pct === null ? 'var(--ink3)' : pct>=90?'#16a34a':pct>=70?'#d97706':'#dc2626';
        var bg  = pct === null ? '' : pct>=90?'#f0fdf4':pct>=70?'#fffbeb':'#fef2f2';
        html += '<tr style="background:'+bg+';">';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);font-weight:600;">'+esc(r.nombre)+'</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);color:var(--ink2);">'+esc(r.puesto||'—')+'</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;color:var(--ink3);">'+r.diasLaborales+'</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;color:#16a34a;font-weight:600;">'+r.presentes+'</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;color:#d97706;">'+r.retrasos+'</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;color:#dc2626;">'+(faltas>0?'<strong>'+faltas+'</strong>':'0')+'</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;color:#7c3aed;">'+vacPerm+'</td>';
        html += '<td style="padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;font-weight:700;color:'+col+';">'+(pct!==null?pct+'%':'—')+'</td>';
        html += '</tr>';
      });
      html += '</tbody></table>';
      html += '<div style="font-size:10px;color:var(--ink3);margin-top:8px;padding:6px 0;border-top:1px solid var(--border);">';
      html += 'Pres.=Presentes · Ret.=Retrasos · Faltas=injust.+just. · Vac/Perm=vacaciones+permisos+incapacidades · ';
      html += '% = (Pres.+Ret.) ÷ Días laborales · Art. 804 LFT.';
      html += '</div>';
    }
    html += '</div>';
    // ── fin Asistencias ───────────────────────────────────────────────────────

    el.innerHTML = html;
    console.log('[Rep] HTML renderizado OK (' + html.length + ' chars)');
  } catch(e) {
    console.error('renderReportes error:', e.message, e.stack);
    el.innerHTML = '<div style="padding:40px;color:#dc2626;font-size:13px;"><strong>Error:</strong> '+e.message+'<br><pre style="font-size:11px;margin-top:8px;white-space:pre-wrap;">'+e.stack+'</pre></div>';
  }
}


// ════════════════════════════════════════════
// HISTORIAL DE MOVIMIENTOS DE PLANTILLA
// ════════════════════════════════════════════
async function renderHistorial(){
  const el = document.getElementById('hist-contenido');
  if(!el) return;
  el.innerHTML = '<div style="text-align:center;padding:60px;color:var(--ink3);">⏳ Cargando movimientos…</div>';

  const rfcUsar = _rfcReal || clienteActual?.rfc;
  if(!rfcUsar || !_sbAuth){
    el.innerHTML = '<div style="text-align:center;padding:40px;color:var(--ink3);">Inicia sesión para ver el historial de plantilla.</div>';
    return;
  }

  try{
    const { data: sesData } = await _sbAuth.auth.getSession();
    const tok = sesData?.session?.access_token;
    if(!tok){ el.innerHTML='<div style="padding:40px;text-align:center;color:#dc2626;">Sin sesión activa. <button onclick="location.reload()" style="padding:6px 14px;background:var(--navy2);color:#fff;border:none;border-radius:6px;cursor:pointer;margin-left:6px;">Recargar</button></div>'; return; }

    const hdrs = { apikey:SUPABASE_ANON_KEY, Authorization:'Bearer '+tok, Accept:'application/json' };
    const base = SUPABASE_URL+'/rest/v1/';
    const rfc  = encodeURIComponent(rfcUsar);

    const hace90 = new Date();
    hace90.setDate(hace90.getDate()-90);
    const hace90str = hace90.toISOString().slice(0,10);

    const [altasJ, bajasJ] = await Promise.all([
      fetch(base+'trabajadores?select=id,nombre,puesto,fecha_ingreso&cliente_rfc=eq.'+rfc+'&fecha_ingreso=gte.'+hace90str+'&order=fecha_ingreso.desc&limit=100',{headers:hdrs}).then(r=>r.ok?r.json():[]),
      fetch(base+'trabajadores?select=id,nombre,puesto,fecha_baja,motivo_baja&cliente_rfc=eq.'+rfc+'&activo=eq.false&fecha_baja=gte.'+hace90str+'&order=fecha_baja.desc&limit=100',{headers:hdrs}).then(r=>r.ok?r.json():[]),
    ]);

    const altas = (Array.isArray(altasJ)?altasJ:[]).map(t=>({tipo:'alta',fecha:t.fecha_ingreso,nombre:t.nombre,puesto:t.puesto||'',extra:''}));
    const bajas = (Array.isArray(bajasJ)?bajasJ:[]).map(t=>({tipo:'baja',fecha:t.fecha_baja,nombre:t.nombre,puesto:t.puesto||'',extra:t.motivo_baja||''}));
    const eventos = [...altas,...bajas].sort((a,b)=>b.fecha.localeCompare(a.fecha));

    const nAltas = altas.length, nBajas = bajas.length;
    const rotacion = (nAltas+nBajas);

    let html = `<div style="display:flex;gap:12px;margin-bottom:18px;flex-wrap:wrap;">
      <div style="flex:1;min-width:120px;padding:12px 16px;background:var(--sky);border:1px solid var(--border2);border-radius:var(--r-sm);text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#0d9488;">${nAltas}</div>
        <div style="font-size:12px;color:var(--ink3);">Altas últimos 90 días</div>
      </div>
      <div style="flex:1;min-width:120px;padding:12px 16px;background:var(--sky);border:1px solid var(--border2);border-radius:var(--r-sm);text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#dc2626;">${nBajas}</div>
        <div style="font-size:12px;color:var(--ink3);">Bajas últimos 90 días</div>
      </div>
      <div style="flex:1;min-width:120px;padding:12px 16px;background:var(--sky);border:1px solid var(--border2);border-radius:var(--r-sm);text-align:center;">
        <div style="font-size:24px;font-weight:800;color:var(--navy2);">${rotacion}</div>
        <div style="font-size:12px;color:var(--ink3);">Total movimientos</div>
      </div>
    </div>`;

    if(!eventos.length){
      html += '<div class="hist-empty">📋 Sin movimientos de plantilla en los últimos 90 días.</div>';
    } else {
      let prevMes = '';
      html += '<div class="hist-timeline">';
      eventos.forEach(ev=>{
        const d = new Date(ev.fecha+'T12:00:00');
        const mesLabel = d.toLocaleDateString('es-MX',{month:'long',year:'numeric'});
        if(mesLabel!==prevMes){
          html += `<div style="font-size:11px;font-weight:700;color:var(--ink3);text-transform:uppercase;letter-spacing:.08em;padding:4px 0 8px;">${mesLabel}</div>`;
          prevMes=mesLabel;
        }
        const dia = d.toLocaleDateString('es-MX',{weekday:'short',day:'numeric'});
        html += `<div class="hist-event ${ev.tipo}">
          <div class="hist-card">
            <span class="hist-badge hist-badge-${ev.tipo}">${ev.tipo==='alta'?'▲ Alta':'▼ Baja'}</span>
            <div class="hist-nombre">${ev.nombre}</div>
            <div class="hist-meta">${ev.puesto||'Sin puesto'}${ev.extra?' · '+ev.extra:''} · ${dia}</div>
          </div>
        </div>`;
      });
      html += '</div>';
    }

    html += `<div style="margin-top:16px;font-size:11px;color:var(--ink3);text-align:center;">Mostrando movimientos de los últimos 90 días · ${new Date().toLocaleDateString('es-MX')}</div>`;
    el.innerHTML = html;

  } catch(e){
    el.innerHTML = `<div style="padding:40px;text-align:center;color:#dc2626;">Error al cargar el historial: ${e.message||e}</div>`;
  }
}

function exportarCompletitudExcel() {
  var datos = window._completitudDatos;
  if (!datos || !datos.length) { alert('Abra Reportes gerenciales para generar la tabla primero.'); return; }
  var esc = function(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); };
  var xml = '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>';
  xml += '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">';
  xml += '<Styles><Style ss:ID="h"><Font ss:Bold="1"/><Interior ss:Color="#0F2640" ss:Pattern="Solid"/><Font ss:Color="#FFFFFF" ss:Bold="1"/></Style>';
  xml += '<Style ss:ID="ok"><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/></Style>';
  xml += '<Style ss:ID="am"><Interior ss:Color="#FEF3C7" ss:Pattern="Solid"/></Style>';
  xml += '<Style ss:ID="ro"><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/></Style></Styles>';
  xml += '<Worksheet ss:Name="Expedientes"><Table>';
  xml += '<Row>';
  ['Trabajador','Puesto','Docs completos','Total requeridos','% Completitud','Documentos faltantes'].forEach(function(h){
    xml += '<Cell ss:StyleID="h"><Data ss:Type="String">'+esc(h)+'</Data></Cell>';
  });
  xml += '</Row>';
  datos.forEach(function(x){
    var sid = x.pct>=80 ? 'ok' : x.pct>=50 ? 'am' : 'ro';
    xml += '<Row>';
    xml += '<Cell ss:StyleID="'+sid+'"><Data ss:Type="String">'+esc(x.nombre)+'</Data></Cell>';
    xml += '<Cell ss:StyleID="'+sid+'"><Data ss:Type="String">'+esc(x.puesto)+'</Data></Cell>';
    xml += '<Cell ss:StyleID="'+sid+'"><Data ss:Type="Number">'+x.completados+'</Data></Cell>';
    xml += '<Cell ss:StyleID="'+sid+'"><Data ss:Type="Number">'+DOCS_REQUERIDOS.length+'</Data></Cell>';
    xml += '<Cell ss:StyleID="'+sid+'"><Data ss:Type="Number">'+x.pct+'</Data></Cell>';
    xml += '<Cell ss:StyleID="'+sid+'"><Data ss:Type="String">'+esc(x.faltantes.join(', ') || '—')+'</Data></Cell>';
    xml += '</Row>';
  });
  xml += '</Table></Worksheet></Workbook>';
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xml], {type:'application/vnd.ms-excel'}));
  a.download = 'completitud-expedientes.xls';
  a.click();
}

// ════════════════════════════════════════════
// EXPEDIENTE — documentos requeridos por trabajador
// ════════════════════════════════════════════
const DOCS_REQUERIDOS = [
  { id:'contrato',  label:'Contrato de trabajo',      kw:/contrat/i },
  { id:'imss',      label:'Alta IMSS',                kw:/imss|inscripci/i },
  { id:'ine',       label:'Identificación oficial',   kw:/\bine\b|identif|pasaporte/i },
  { id:'curp',      label:'CURP',                     kw:/curp/i },
  { id:'rfc',       label:'RFC / Constancia fiscal',  kw:/\brfc\b|c[eé]dula.?fiscal|constancia.?fiscal/i },
  { id:'domicilio', label:'Comprobante de domicilio', kw:/domicilio|comprobante/i },
  { id:'solicitud', label:'Solicitud de empleo',      kw:/solicitud/i },
  { id:'dc3',       label:'DC-3 Capacitación',        kw:/dc.?3|capacitac|adiestr/i },
  { id:'nom035',    label:'NOM-035 Evaluación',       kw:/nom.?0?35|psicosocial/i },
];

// ── Exportar reporte gerencial a PDF ──
function exportarPDFReporte() {
  var contenido = document.getElementById('rep-contenido');
  if (!contenido || !contenido.innerHTML.trim()) { alert('El reporte aún no ha cargado.'); return; }
  var empresa = window._repEmpresa || window._repRFC || 'Empresa';
  var periodoEl = document.getElementById('rep-periodo');
  var periodoLabel = periodoEl ? periodoEl.options[periodoEl.selectedIndex].text : '';
  var hoy = new Date().toLocaleDateString('es-MX', {day:'2-digit', month:'long', year:'numeric'});

  var css = [
    ':root{--navy:#0f2640;--navy2:#1a3a5c;--white:#fff;--surface:#f5f4f0;',
    '      --ink:#1a1a18;--ink2:#4a4a46;--ink3:#888880;--border:rgba(0,0,0,.1);',
    '      --teal:#0d9488;--teal-bg:#ccfbf1;}',
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;',
    '     font-size:12px;color:#1a1a18;background:#fff;margin:0;padding:0;}',
    /* hide interactive elements */
    'button,input[type=search],.sort-ind{display:none!important;}',
    /* strip box-shadows for print */
    '*{box-shadow:none!important;}',
    /* tables */
    'table{border-collapse:collapse;width:100%;page-break-inside:auto;}',
    'tr{page-break-inside:avoid;}',
    'th,td{padding:5px 8px;}',
    /* card sections: keep border, remove white bg flash */
    'div[style*="border-radius:10px"]{border:1px solid #e2e8f0;break-inside:avoid;}',
    /* urgency chips keep color in print */
    '@media print{',
    '  @page{margin:15mm 12mm;size:A4;}',
    '  a[href]:after{content:none!important;}',
    '  .no-print{display:none;}',
    '}',
  ].join('');

  var header = '<div style="display:flex;justify-content:space-between;align-items:flex-start;'
    + 'margin-bottom:18px;padding-bottom:12px;border-bottom:2.5px solid #0f2640;">'
    + '<div>'
    + '<div style="font-size:18px;font-weight:800;color:#0f2640;">📊 Reporte Gerencial</div>'
    + '<div style="font-size:13px;font-weight:700;color:#1a3a5c;margin-top:2px;">' + empresa + '</div>'
    + '<div style="font-size:11px;color:#888880;margin-top:2px;">' + periodoLabel + ' · Generado el ' + hoy + '</div>'
    + '</div>'
    + '<img src="' + (document.querySelector('.logo-img, .logo, img[alt*="logo"]')?.src || '') + '" style="height:36px;opacity:.8;" onerror="this.style.display=\'none\'">'
    + '</div>';

  var html = '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">'
    + '<title>Reporte Gerencial — ' + empresa + '</title>'
    + '<style>' + css + '</style>'
    + '</head><body style="padding:16px;">'
    + header
    + contenido.innerHTML
    + '</body></html>';

  var w = window.open('', '_blank', 'width=960,height=750,menubar=yes');
  if (!w) { alert('Permite ventanas emergentes en tu navegador para exportar el PDF.'); return; }
  w.document.write(html);
  w.document.close();
  w.focus();
  w.onafterprint = function(){ w.close(); };
  setTimeout(function(){ w.print(); }, 600);
}

