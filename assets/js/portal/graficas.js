//! Portal del cliente · gráficas de compliance en <canvas> (indicador, dona, barras,
//! radar y línea de tiempo), sin librerías.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ════════════════════════════════════════════════════════
// GRÁFICAS DE COMPLIANCE — Canvas nativo, sin dependencias
// ════════════════════════════════════════════════════════
function renderGraficasCompliance(c){
  const areas = Object.entries(c.compliance);
  const ok   = areas.filter(([,v])=>v.status==='ok').length;
  const warn = areas.filter(([,v])=>v.status==='warn').length;
  const bad  = areas.filter(([,v])=>v.status==='bad').length;
  const total = areas.length;

  const GREEN  = '#16a34a';
  const AMBER  = '#d97706';
  const RED    = '#dc2626';
  const NAVY   = '#0f2640';
  const NAVY2  = '#1a3a5c';
  const SKY    = '#e8f2fc';
  const GRAY   = '#d1d5db';
  const INK3   = '#888880';
  const WHITE  = '#ffffff';

  document.getElementById('comp-graficas').innerHTML = `
    <div class="three-col" style="margin-bottom:16px;">
      <div class="card" style="display:flex;flex-direction:column;align-items:center;padding:20px 12px;">
        <div style="font-size:12px;color:var(--ink3);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:12px;">Score general</div>
        <canvas id="gc-gauge" width="180" height="100"></canvas>
        <div style="margin-top:6px;font-size:12px;color:var(--ink3);text-align:center;">Índice de cumplimiento laboral</div>
      </div>
      <div class="card" style="display:flex;flex-direction:column;align-items:center;padding:20px 12px;">
        <div style="font-size:12px;color:var(--ink3);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:12px;">Distribución por estado</div>
        <canvas id="gc-donut" width="160" height="160"></canvas>
        <div id="gc-donut-legend" style="margin-top:10px;display:flex;gap:14px;flex-wrap:wrap;justify-content:center;font-size:12px;"></div>
      </div>
      <div class="card" style="display:flex;flex-direction:column;padding:20px 16px;">
        <div style="font-size:12px;color:var(--ink3);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:14px;">Resumen de áreas</div>
        <div style="display:flex;flex-direction:column;gap:8px;flex:1;justify-content:center;">
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="width:12px;height:12px;border-radius:50%;background:${GREEN};flex-shrink:0;"></div>
            <div style="flex:1;font-size:13px;">Al día</div>
            <div style="font-size:20px;font-weight:800;color:${GREEN};">${ok}</div>
            <div style="font-size:11px;color:var(--ink3);width:36px;text-align:right;">${total?Math.round(ok/total*100):0}%</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="width:12px;height:12px;border-radius:50%;background:${AMBER};flex-shrink:0;"></div>
            <div style="flex:1;font-size:13px;">Por atender</div>
            <div style="font-size:20px;font-weight:800;color:${AMBER};">${warn}</div>
            <div style="font-size:11px;color:var(--ink3);width:36px;text-align:right;">${total?Math.round(warn/total*100):0}%</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="width:12px;height:12px;border-radius:50%;background:${RED};flex-shrink:0;"></div>
            <div style="flex:1;font-size:13px;">Crítico</div>
            <div style="font-size:20px;font-weight:800;color:${RED};">${bad}</div>
            <div style="font-size:11px;color:var(--ink3);width:36px;text-align:right;">${total?Math.round(bad/total*100):0}%</div>
          </div>
          <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);display:flex;align-items:center;gap:10px;">
            <div style="flex:1;font-size:13px;font-weight:600;">Total áreas</div>
            <div style="font-size:20px;font-weight:800;color:var(--navy2);">${total}</div>
          </div>
        </div>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <div style="font-size:12px;color:var(--ink3);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:16px;">Estado por área de compliance</div>
      <canvas id="gc-barras" width="900" height="${Math.max(220, areas.length*36)}" style="width:100%;height:auto;display:block;"></canvas>
    </div>

    <div class="two-col">
      <div class="card">
        <div style="font-size:12px;color:var(--ink3);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:12px;">Radar de cumplimiento por área</div>
        <canvas id="gc-radar" width="300" height="300" style="width:100%;max-width:300px;display:block;margin:0 auto;"></canvas>
      </div>
      <div class="card">
        <div style="font-size:12px;color:var(--ink3);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:12px;">Próximas obligaciones</div>
        <canvas id="gc-timeline" width="400" height="180" style="width:100%;height:auto;display:block;"></canvas>
        <div id="gc-obl-lista" style="margin-top:10px;"></div>
      </div>
    </div>`;

  // Esperar al siguiente frame para que el DOM esté pintado
  requestAnimationFrame(()=>{
    dibujarGauge(c.score, GREEN, AMBER, RED, NAVY2, INK3);
    dibujarDonut([ok,warn,bad], [GREEN,AMBER,RED], ['Al día','Por atender','Crítico'], total);
    dibujarBarras(areas, GREEN, AMBER, RED, GRAY, NAVY, INK3, WHITE);
    dibujarRadar(areas, GREEN, AMBER, RED, NAVY2, SKY);
    dibujarTimeline(c.obligaciones||[], AMBER, RED, GREEN, INK3, NAVY);
  });
}

function dibujarGauge(score, GREEN, AMBER, RED, NAVY2, INK3){
  const cv = document.getElementById('gc-gauge'); if(!cv) return;
  const ctx = cv.getContext('2d');
  const W=cv.width, H=cv.height, cx=W/2, cy=H-10, r=H-18;
  ctx.clearRect(0,0,W,H);
  // Arco de fondo
  const segmentos=[{color:RED,from:Math.PI,to:Math.PI+Math.PI*0.33},{color:AMBER,from:Math.PI+Math.PI*0.33,to:Math.PI+Math.PI*0.66},{color:GREEN,from:Math.PI+Math.PI*0.66,to:2*Math.PI}];
  segmentos.forEach(s=>{
    ctx.beginPath(); ctx.arc(cx,cy,r,s.from,s.to); ctx.lineWidth=18; ctx.strokeStyle=s.color; ctx.stroke();
  });
  // Aguja
  const ang = Math.PI + (score/100)*Math.PI;
  const ax = cx + (r-9)*Math.cos(ang), ay = cy + (r-9)*Math.sin(ang);
  ctx.beginPath(); ctx.moveTo(cx,cy); ctx.lineTo(ax,ay);
  ctx.lineWidth=3; ctx.strokeStyle=NAVY2; ctx.lineCap='round'; ctx.stroke();
  ctx.beginPath(); ctx.arc(cx,cy,6,0,2*Math.PI); ctx.fillStyle=NAVY2; ctx.fill();
  // Score text
  ctx.fillStyle=score>=70?GREEN:score>=40?AMBER:RED;
  ctx.font=`bold 26px system-ui`; ctx.textAlign='center'; ctx.textBaseline='bottom';
  ctx.fillText(score, cx, cy-16);
  ctx.fillStyle=INK3; ctx.font=`11px system-ui`;
  ctx.fillText('/ 100', cx, cy-2);
}

function dibujarDonut([ok,warn,bad],[G,A,R],[lOk,lWarn,lBad],total){
  const cv = document.getElementById('gc-donut'); if(!cv) return;
  const ctx = cv.getContext('2d');
  const W=cv.width, H=cv.height, cx=W/2, cy=H/2, r=64, ri=36;
  ctx.clearRect(0,0,W,H);
  const vals=[{v:ok,c:G},{v:warn,c:A},{v:bad,c:R}].filter(x=>x.v>0);
  if(!total){ ctx.fillStyle='#e5e7eb'; ctx.beginPath(); ctx.arc(cx,cy,r,0,2*Math.PI); ctx.fill(); return; }
  let ang=-Math.PI/2;
  vals.forEach(({v,c})=>{
    const sweep=(v/total)*2*Math.PI;
    ctx.beginPath(); ctx.moveTo(cx,cy); ctx.arc(cx,cy,r,ang,ang+sweep);
    ctx.closePath(); ctx.fillStyle=c; ctx.fill();
    ang+=sweep;
  });
  // Hueco interior
  ctx.beginPath(); ctx.arc(cx,cy,ri,0,2*Math.PI); ctx.fillStyle=document.body.style.background||'#f5f4f0';
  ctx.fill();
  // Centro
  ctx.fillStyle='#888'; ctx.font='bold 18px system-ui'; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText(total, cx, cy-6);
  ctx.font='10px system-ui'; ctx.fillText('áreas', cx, cy+10);
  // Leyenda
  const leg=document.getElementById('gc-donut-legend'); if(leg){
    leg.innerHTML=[{c:G,l:lOk,v:ok},{c:A,l:lWarn,v:warn},{c:R,l:lBad,v:bad}].filter(x=>x.v>0)
      .map(x=>`<span style="display:flex;align-items:center;gap:4px;"><span style="width:10px;height:10px;border-radius:50%;background:${x.c};display:inline-block;"></span>${x.l}: ${x.v}</span>`).join('');
  }
}

function dibujarBarras(areas, GREEN, AMBER, RED, GRAY, NAVY, INK3, WHITE){
  const cv = document.getElementById('gc-barras'); if(!cv) return;
  const ctx = cv.getContext('2d');
  const W=cv.width, H=cv.height;
  ctx.clearRect(0,0,W,H);
  const padL=200, padR=80, padT=14, padB=10;
  const barH=22, gap=14;
  const availW=W-padL-padR;

  areas.forEach(([label,v],i)=>{
    const y = padT + i*(barH+gap);
    const pct = v.status==='ok'?100:v.status==='warn'?50:15;
    const color = v.status==='ok'?GREEN:v.status==='warn'?AMBER:RED;
    const barW = Math.round((pct/100)*availW);

    // Fondo barra
    ctx.fillStyle=GRAY; ctx.beginPath();
    ctx.roundRect(padL, y, availW, barH, 4); ctx.fill();

    // Barra de valor
    ctx.fillStyle=color; ctx.beginPath();
    ctx.roundRect(padL, y, barW, barH, 4); ctx.fill();

    // Label izquierda
    ctx.fillStyle='#18233A'; ctx.font=`${window.devicePixelRatio>1?'12':'13'}px system-ui`;
    ctx.textAlign='right'; ctx.textBaseline='middle';
    const labelCorto = label.length>26 ? label.slice(0,24)+'…' : label;
    ctx.fillText(labelCorto, padL-10, y+barH/2);

    // Estado derecha
    ctx.fillStyle=color; ctx.font='bold 12px system-ui';
    ctx.textAlign='left'; ctx.textBaseline='middle';
    ctx.fillText(v.label, padL+availW+10, y+barH/2);

    // Icono en barra
    ctx.fillStyle=WHITE; ctx.font='12px system-ui';
    ctx.textAlign='left'; ctx.textBaseline='middle';
    if(barW>24) ctx.fillText(v.icon, padL+6, y+barH/2);
  });
}

function dibujarRadar(areas, GREEN, AMBER, RED, NAVY2, SKY){
  const cv = document.getElementById('gc-radar'); if(!cv) return;
  const ctx = cv.getContext('2d');
  const W=cv.width, H=cv.height, cx=W/2, cy=H/2, r=100;
  ctx.clearRect(0,0,W,H);
  const n=areas.length; if(n<3) return;
  const ang=i=>(-Math.PI/2)+(2*Math.PI/n)*i;

  // Rejilla de fondo (3 niveles)
  [1,0.66,0.33].forEach((frac,ri)=>{
    ctx.beginPath();
    areas.forEach((_,i)=>{ const a=ang(i); const px=cx+r*frac*Math.cos(a), py=cy+r*frac*Math.sin(a); i===0?ctx.moveTo(px,py):ctx.lineTo(px,py); });
    ctx.closePath(); ctx.strokeStyle=ri===0?'#c7ccd2':'#dde1e5'; ctx.lineWidth=1; ctx.stroke();
    if(ri===0){ ctx.fillStyle='rgba(232,242,252,.3)'; ctx.fill(); }
  });

  // Ejes
  areas.forEach((_,i)=>{ const a=ang(i); ctx.beginPath(); ctx.moveTo(cx,cy); ctx.lineTo(cx+r*Math.cos(a),cy+r*Math.sin(a)); ctx.strokeStyle='#dde1e5'; ctx.lineWidth=1; ctx.stroke(); });

  // Polígono de compliance
  const vals=areas.map(([,v])=>v.status==='ok'?1:v.status==='warn'?0.5:0.15);
  ctx.beginPath();
  vals.forEach((val,i)=>{ const a=ang(i), px=cx+r*val*Math.cos(a), py=cy+r*val*Math.sin(a); i===0?ctx.moveTo(px,py):ctx.lineTo(px,py); });
  ctx.closePath();
  ctx.fillStyle='rgba(26,58,92,.18)'; ctx.fill();
  ctx.strokeStyle=NAVY2; ctx.lineWidth=2; ctx.stroke();

  // Puntos
  vals.forEach((val,i)=>{
    const a=ang(i), px=cx+r*val*Math.cos(a), py=cy+r*val*Math.sin(a);
    const col=areas[i][1].status==='ok'?GREEN:areas[i][1].status==='warn'?AMBER:RED;
    ctx.beginPath(); ctx.arc(px,py,4,0,2*Math.PI); ctx.fillStyle=col; ctx.fill();
  });

  // Labels
  ctx.font='10px system-ui'; ctx.fillStyle='#444440'; ctx.textAlign='center'; ctx.textBaseline='middle';
  areas.forEach(([label],i)=>{
    const a=ang(i), dist=r+18;
    const px=cx+dist*Math.cos(a), py=cy+dist*Math.sin(a);
    const corto=label.length>14?label.slice(0,12)+'…':label;
    ctx.fillText(corto, px, py);
  });
}

function dibujarTimeline(obligaciones, AMBER, RED, GREEN, INK3, NAVY){
  const cv = document.getElementById('gc-timeline'); if(!cv) return;
  const lista = document.getElementById('gc-obl-lista'); if(!lista) return;

  if(!obligaciones || !obligaciones.length){
    cv.style.display='none';
    lista.innerHTML='<div style="text-align:center;padding:24px;color:var(--ink3);font-size:13px;">✅ Sin obligaciones pendientes próximas</div>';
    return;
  }

  const ctx=cv.getContext('2d');
  const W=cv.width, H=cv.height;
  ctx.clearRect(0,0,W,H);

  const padL=16, padR=16, padT=28, padB=28;
  const maxDias=Math.max(...obligaciones.map(o=>o.dias||0), 60);
  const availW=W-padL-padR;

  // Línea base
  const baseY=H-padB;
  ctx.beginPath(); ctx.moveTo(padL,baseY); ctx.lineTo(W-padR,baseY);
  ctx.strokeStyle='#d1d5db'; ctx.lineWidth=2; ctx.stroke();

  // Punto "hoy"
  ctx.fillStyle=NAVY; ctx.font='bold 11px system-ui'; ctx.textAlign='center'; ctx.textBaseline='bottom';
  ctx.fillText('HOY', padL, baseY-4);
  ctx.beginPath(); ctx.arc(padL,baseY,5,0,2*Math.PI); ctx.fillStyle=NAVY; ctx.fill();

  obligaciones.slice(0,5).forEach((o,i)=>{
    const x = padL + ((o.dias||0)/maxDias)*availW;
    const col = (o.dias||0)<=14?RED:(o.dias||0)<=30?AMBER:GREEN;
    // Línea vertical
    ctx.beginPath(); ctx.moveTo(x,baseY); ctx.lineTo(x,padT);
    ctx.strokeStyle=col; ctx.lineWidth=1.5; ctx.setLineDash([3,3]); ctx.stroke(); ctx.setLineDash([]);
    // Punto
    ctx.beginPath(); ctx.arc(x,baseY,5,0,2*Math.PI); ctx.fillStyle=col; ctx.fill();
    // Etiqueta de días
    ctx.fillStyle=col; ctx.font='bold 11px system-ui'; ctx.textAlign='center'; ctx.textBaseline='bottom';
    ctx.fillText((o.dias||0)+'d', x, baseY-8);
    // Label arriba alternado
    ctx.fillStyle='#18233A'; ctx.font='10px system-ui';
    ctx.textBaseline='bottom';
    ctx.fillText((i%2===0?'':' '), x, padT+(i%2)*12);
  });

  // Lista debajo del canvas
  lista.innerHTML = obligaciones.slice(0,5).map(o=>{
    const col=(o.dias||0)<=14?'color:#dc2626':(o.dias||0)<=30?'color:#d97706':'color:#16a34a';
    return `<div style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--border);font-size:12px;">
      <div style="font-weight:700;min-width:36px;${col}">${o.dias||0}d</div>
      <div style="flex:1;">${o.label}</div>
      <div style="font-size:11px;color:var(--ink3);">${o.fecha}</div>
    </div>`;
  }).join('');
}

