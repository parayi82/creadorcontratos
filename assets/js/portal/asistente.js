//! Portal del cliente · consulta rápida de preguntas frecuentes y asistente legal
//! (respuestas fijas de faq-data.js, sin IA en vivo).
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
function abrirConsultasLegales(){
  const plan = clienteActual?.plan || 'Estándar';
  const rfc = clienteActual?.rfc || '';
  window.open(`consultas-legales.html?plan=${encodeURIComponent(plan)}&rfc=${encodeURIComponent(rfc)}`);
}


// ════════════════════════════════════════════
// CONSULTA RÁPIDA — busca en la base de preguntas frecuentes
// (sin IA en vivo; ver faq-data.js)
// ════════════════════════════════════════════
const FAQ_STOPWORDS = new Set(['cuando','como','que','cual','cuales','donde','quien','quienes','para','por','con','sin','sobre','este','esta','estos','estas','ese','esa','esos','esas','debo','debe','deben','puedo','puede','pueden','hay','estan','esto','son','las','los','una','unos','unas','del','les','muy','mas','todo','toda','todos','todas','tengo','tiene','tienen','dias','dia','anos','ano','sera','seria','tipo','tipos','sido','siendo','desde','hasta','entre','cada','otro','otra','algun','alguna','algunos','tener','hacer','haber','tambien','solo','si','no','mi','su','sus']);
const FAQ_CODIGOS_CORTOS = new Set(['nom','lft','imss','ptu','sdi','dc3','dc-3','repse','cfcrl','reps','infonavit','art']);

function normalizarTxt(txt){
  return txt.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
}
function tokenizarFAQ(txt){
  return normalizarTxt(txt).split(/[^a-z0-9]+/).filter(w=>{
    if(!w) return false;
    if(FAQ_STOPWORDS.has(w)) return false;
    if(w.length>3) return true;
    if(/^\d+$/.test(w)) return true;
    if(FAQ_CODIGOS_CORTOS.has(w)) return true;
    return false;
  });
}
let _faqDF=null, _faqN=0;
function construirIndiceFAQ(){
  if(_faqDF || typeof FAQ_DATA==='undefined') return;
  _faqDF={}; _faqN=FAQ_DATA.length;
  FAQ_DATA.forEach(item=>{
    new Set(tokenizarFAQ(item.q+' '+item.a)).forEach(w=>{ _faqDF[w]=(_faqDF[w]||0)+1; });
  });
}
function idfFAQ(w){ return Math.log((_faqN+1)/((_faqDF[w]||0)+1))+1; }

function buscarMejorRespuestaFAQ(pregunta){
  construirIndiceFAQ();
  if(!_faqDF) return null;
  const palabras = tokenizarFAQ(pregunta);
  if(!palabras.length) return null;
  let mejor=null, mejorScore=0;
  FAQ_DATA.forEach(item=>{
    const tokensPregunta = tokenizarFAQ(item.q);
    const tokensRespuesta = tokenizarFAQ(item.a);
    let score=0;
    palabras.forEach(p=>{
      const peso = idfFAQ(p);
      if(tokensPregunta.includes(p)) score += peso*2;
      else if(tokensRespuesta.includes(p)) score += peso*0.5;
    });
    if(score>mejorScore){ mejorScore=score; mejor=item; }
  });
  return mejorScore>=6 ? mejor : null;
}

function preguntarIA(){
  const pregunta = document.getElementById('ia-quick-input').value.trim();
  if(!pregunta) return;
  const resp = document.getElementById('ia-quick-response');
  resp.style.display = 'block';
  resp.innerHTML = '<div class="ia-loading">⟳ Buscando en la base de conocimiento legal...</div>';

  setTimeout(()=>{
    const match = buscarMejorRespuestaFAQ(pregunta);
    if(match){
      resp.innerHTML = `<div style="font-size:11px;color:rgba(255,255,255,.5);margin-bottom:8px;">📚 De nuestra base de preguntas frecuentes:</div>
        <div style="font-weight:600;margin-bottom:6px;">${match.q}</div>
        <div style="font-size:13px;line-height:1.6;">${match.a}</div>
        <a href="consultas-legales.html" target="_blank" style="display:inline-block;margin-top:10px;font-size:12px;color:#7dd3fc;">Ver más en Consultas legales →</a>`;
      return;
    }

    // Respaldo: glosario de artículos LFT por palabra clave
    const articulos = (typeof buscarEnGlosarioLFT === 'function') ? buscarEnGlosarioLFT(pregunta, 5) : [];
    if(articulos.length){
      resp.innerHTML = `<div style="font-size:11px;color:rgba(255,255,255,.5);margin-bottom:8px;">📖 No tenemos una respuesta exacta en nuestras preguntas frecuentes, pero estos artículos de la LFT están relacionados con su consulta:</div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${articulos.map(a=>`
            <div style="background:rgba(255,255,255,.06);border-radius:8px;padding:10px 12px;">
              <div style="font-weight:700;font-size:12.5px;color:#7dd3fc;">Art. ${a.art} LFT — ${a.tema}</div>
              <div style="font-size:12.5px;line-height:1.55;margin-top:4px;">${a.resumen}</div>
            </div>`).join('')}
        </div>
        <div style="font-size:11px;color:rgba(255,255,255,.45);margin-top:10px;">Esta es una referencia general, no sustituye asesoría legal específica para su caso.</div>
        <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
          <a href="consultas-legales.html" target="_blank" class="ia-btn" style="text-decoration:none;display:inline-block;">Buscar en Consultas legales</a>
          <button class="ia-btn" onclick="goPanel('solicitudes')" style="background:transparent;border:1px solid rgba(255,255,255,.3);">Preguntarle a su asesor</button>
        </div>`;
      return;
    }

    resp.innerHTML = `<div style="font-size:13px;">No encontramos esto en nuestra base de preguntas frecuentes ni en el glosario de la LFT.</div>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
        <a href="consultas-legales.html" target="_blank" class="ia-btn" style="text-decoration:none;display:inline-block;">Buscar en Consultas legales</a>
        <button class="ia-btn" onclick="goPanel('solicitudes')" style="background:transparent;border:1px solid rgba(255,255,255,.3);">Preguntarle a su asesor</button>
      </div>`;
  }, 400);
}

// ════════════════════════════════════════════
// ASISTENTE LEGAL IA — keyword routing + TF-IDF sobre FAQ_DATA
// ════════════════════════════════════════════
window._asistInited = false;

const ASIS_WA = '5213339263817';
function asistLinkWA(msg){ return `https://wa.me/${ASIS_WA}?text=${encodeURIComponent(msg)}`; }

const ASIS_CAT_LABELS = {
  contratos:'Contratos', rescision:'Rescisión y despido',
  liquidacion:'Liquidación y finiquito', jornada:'Jornada y descansos',
  salario:'Salario y prestaciones', imss:'IMSS y seguridad social',
  noms:'NOMs y seguridad', reglamento:'Reglamento interior',
  actas:'Actas administrativas', especiales:'Modalidades especiales',
  stps:'STPS e inspecciones'
};

const ASIS_KMAP = [
  // Rescisión / despido
  {k:['despid','corrido','corrio','corrieron','echaron','corrieron','despedido','cesado','rescision47','art47'], cat:'rescision', hint:'despido o rescisión'},
  {k:['renuncia','renunci','resignacion'], cat:'rescision', hint:'renuncia voluntaria', prio:0},
  {k:['rescision51','art51','rescision trabajador'], cat:'rescision', hint:'rescisión por parte del trabajador', prio:1},
  {k:['convenio terminacion','convenio baja','mutuo acuerdo'], cat:'rescision', hint:'convenio de terminación', prio:2},
  {k:['carta','aviso','notificacion despido'], cat:'rescision', hint:'aviso o carta de despido', prio:3},
  // Liquidación / finiquito
  {k:['finiquito','partes proporcional'], cat:'liquidacion', hint:'finiquito', prio:0},
  {k:['liquidacion','indemnizacion','90 dias','tres meses','3 meses','20 dias','indemniz'], cat:'liquidacion', hint:'liquidación e indemnización', prio:1},
  {k:['prima antiguedad','antiguedad'], cat:'liquidacion', hint:'prima de antigüedad', prio:2},
  {k:['aguinaldo'], cat:'liquidacion', hint:'aguinaldo', prio:3},
  {k:['vacaciones','prima vacacional','dias vacacion'], cat:'liquidacion', hint:'vacaciones y prima vacacional', prio:4},
  {k:['utilidades','ptu','reparto'], cat:'salario', hint:'PTU / utilidades'},
  // Contratos
  {k:['contrato','contratar','tipo contrato','modalidad contrato'], cat:'contratos', hint:'contratos de trabajo'},
  {k:['periodo prueba','prueba','capacitacion'], cat:'contratos', hint:'periodo de prueba', prio:1},
  {k:['trabajador confianza','empleado confianza'], cat:'especiales', hint:'trabajadores de confianza'},
  {k:['teletrabajo','home office','trabajo distancia'], cat:'noms', hint:'teletrabajo'},
  // Jornada / horario
  {k:['jornada','horario','horas trabajo','tiempo trabajo'], cat:'jornada', hint:'jornada laboral', prio:0},
  {k:['horas extra','tiempo extra','extraordinar','sobretiempo'], cat:'jornada', hint:'horas extras', prio:1},
  {k:['descanso','dia descanso','dia libre','domingo'], cat:'jornada', hint:'días de descanso', prio:2},
  {k:['dias festivos','festivo','feriado'], cat:'jornada', hint:'días festivos', prio:3},
  {k:['turno nocturno','nocturno','mixto'], cat:'jornada', hint:'turno nocturno o mixto', prio:4},
  // Salario
  {k:['salario','sueldo','pago','remunera'], cat:'salario', hint:'salario y pagos', prio:0},
  {k:['salario minimo','smi','smg'], cat:'salario', hint:'salario mínimo', prio:1},
  {k:['descuento','deduccion','retencion'], cat:'salario', hint:'descuentos al salario', prio:2},
  // IMSS / seguridad social
  {k:['imss','seguro social','cotizar','cotizacion','afiliacion'], cat:'imss', hint:'IMSS y seguridad social', prio:0},
  {k:['infonavit','credito vivienda'], cat:'imss', hint:'INFONAVIT', prio:1},
  {k:['incapacidad','enfermedad','accidente trabajo'], cat:'imss', hint:'incapacidades', prio:2},
  // NOMs
  {k:['nom035','nom 035','psicosocial','riesgo psicosocial'], cat:'noms', hint:'NOM-035', prio:0},
  {k:['nom036','nom 036','factor ergonomico'], cat:'noms', hint:'NOM-036', prio:1},
  {k:['seguridad higiene','equipo proteccion','epi','epp'], cat:'noms', hint:'seguridad e higiene', prio:2},
  // Reglamento
  {k:['reglamento interior','reglamento empresa'], cat:'reglamento', hint:'Reglamento Interior de Trabajo'},
  // Actas
  {k:['acta administrativa','acta disciplinaria','apercibimiento','sancion'], cat:'actas', hint:'actas administrativas'},
  // STPS / inspecciones
  {k:['stps','inspector','inspeccion','visita inspector','autoridad trabajo'], cat:'stps', hint:'inspecciones STPS'},
];

const ASIS_SALUDOS = [
  '¡Hola! Soy Lex, su asistente legal laboral. Cuénteme su duda y la busco en nuestra base de conocimiento verificada.',
  '¡Buenos días! Soy Lex. Estoy aquí para ayudarle con sus consultas sobre la Ley Federal del Trabajo. ¿Cuál es su pregunta hoy?',
  '¡Hola! Puedo orientarle sobre contratos, despidos, finiquitos, jornadas y más. ¿Qué le preocupa?',
];
const ASIS_ENCONTRE = [
  'Encontré algo que puede ayudarle:',
  'En nuestra base de conocimiento tenemos esto:',
  'Esto es lo que dice la Ley al respecto:',
  'Aquí hay información verificada sobre su consulta:',
];
const ASIS_MULTIPLES = [
  'Encontré varias entradas relacionadas con {hint}:',
  'Sobre {hint} tenemos más de una pregunta frecuente:',
  'Hay varias respuestas que pueden ayudarle con {hint}:',
];
const ASIS_NOTFOUND = [
  'No encontré una respuesta exacta en la base de conocimiento para eso.',
  'Hmm, esa consulta específica no está en nuestras preguntas frecuentes.',
  'No tengo una respuesta verificada para eso en este momento.',
];
const ASIS_SEGUIMIENTO = [
  '¿Le quedó alguna duda adicional?',
  '¿Esto resuelve su pregunta, o necesita más detalle?',
  '¿Hay algo más en lo que pueda orientarle?',
];

function asistRand(arr){ return arr[Math.floor(Math.random()*arr.length)]; }

function asistNorm(txt){
  return txt.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9\s]/g,' ');
}

function asistDetectar(txt){
  const n = asistNorm(txt);
  let mejor = null, mejorPrio = 999;
  for(const entry of ASIS_KMAP){
    for(const kw of entry.k){
      if(n.includes(kw)){
        const p = entry.prio !== undefined ? entry.prio : 99;
        if(!mejor || p < mejorPrio){ mejor = entry; mejorPrio = p; }
        break;
      }
    }
  }
  return mejor;
}

function asistBuscarEnCat(cat, query, maxN){
  construirIndiceFAQ();
  const items = typeof FAQ_DATA !== 'undefined' ? FAQ_DATA.filter(f=>f.cat===cat) : [];
  if(!items.length) return [];
  const palabras = tokenizarFAQ(query);
  const scored = items.map(item=>{
    const tq = tokenizarFAQ(item.q), ta = tokenizarFAQ(item.a);
    let s=0;
    palabras.forEach(p=>{ const idf=idfFAQ(p); if(tq.includes(p)) s+=idf*2.5; else if(ta.includes(p)) s+=idf*0.6; });
    return {item, s};
  }).sort((a,b)=>b.s-a.s);
  const top = scored.filter(x=>x.s>0).slice(0,maxN||2);
  if(!top.length) return items.slice(0,1).map(x=>({item:x,s:0}));
  return top;
}

function asistFmtA(a){
  // Strip HTML tags from faq answers since they contain <strong>, <br> etc.
  return a.replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]+>/g,'').trim();
}

function asistRenderFaqCard(f){
  return `<div class="asis-faq-card">
    <div class="asis-faq-cat">${ASIS_CAT_LABELS[f.cat]||f.cat}</div>
    <div class="asis-faq-q">${f.q}</div>
    <div class="asis-faq-a"><p>${asistFmtA(f.a).replace(/\n{2,}/g,'</p><p>').replace(/\n/g,' ')}</p></div>
  </div>`;
}

function asistMsgBot(html, cards, actions){
  const msgsEl = document.getElementById('asis-msgs');
  const div = document.createElement('div');
  div.className = 'asis-msg bot';
  let inner = `<div class="asis-sender">Lex</div><div class="asis-bubble">${html}</div>`;
  if(cards && cards.length){
    inner += cards.map(asistRenderFaqCard).join('');
  }
  if(actions && actions.length){
    inner += `<div class="asis-actions">${actions.map(a=>`<button class="asis-action-btn ${a.cls||''}" onclick="${a.fn}">${a.label}</button>`).join('')}</div>`;
  }
  div.innerHTML = inner;
  msgsEl.appendChild(div);
  msgsEl.scrollTop = msgsEl.scrollHeight;
}

function asistMsgUser(txt){
  const msgsEl = document.getElementById('asis-msgs');
  const div = document.createElement('div');
  div.className = 'asis-msg usr';
  div.innerHTML = `<div class="asis-sender">Usted</div><div class="asis-bubble">${txt.replace(/</g,'&lt;')}</div>`;
  msgsEl.appendChild(div);
  msgsEl.scrollTop = msgsEl.scrollHeight;
}

let _asistTypingEl = null;
function asistTyping(){
  const msgsEl = document.getElementById('asis-msgs');
  _asistTypingEl = document.createElement('div');
  _asistTypingEl.className = 'asis-msg bot';
  _asistTypingEl.innerHTML = '<div class="asis-sender">Lex</div><div class="asis-typing"><span></span><span></span><span></span></div>';
  msgsEl.appendChild(_asistTypingEl);
  msgsEl.scrollTop = msgsEl.scrollHeight;
}
function asistRemoveTyping(){
  if(_asistTypingEl){ _asistTypingEl.remove(); _asistTypingEl=null; }
}

function asistResponder(query){
  asistTyping();
  const delay = 600 + Math.random()*600;
  setTimeout(()=>{
    asistRemoveTyping();

    // 1. Try keyword detection → category → TF-IDF within category
    const detected = asistDetectar(query);
    if(detected){
      const resultados = asistBuscarEnCat(detected.cat, query, 3);
      const tieneScore = resultados.some(r=>r.s>0);

      if(resultados.length===1 || !tieneScore){
        const res = asistFmtA(resultados[0].item.a);
        const intro = asistRand(ASIS_ENCONTRE);
        asistMsgBot(`<p>${intro}</p>`, [resultados[0].item], [
          {label:'📚 Ver biblioteca completa', fn:`window.open('consultas-legales.html','_blank')`, cls:''},
          {label:'💬 Hablar con abogado', fn:`window.open('${asistLinkWA('Hola, tengo una duda sobre: '+detected.hint)}','_blank')`, cls:'wa'},
        ]);
      } else {
        const intro = asistRand(ASIS_MULTIPLES).replace('{hint}', detected.hint);
        asistMsgBot(`<p>${intro}</p>`, resultados.map(r=>r.item), [
          {label:'📚 Ver biblioteca completa', fn:`window.open('consultas-legales.html','_blank')`, cls:''},
          {label:'💬 Hablar con abogado', fn:`window.open('${asistLinkWA('Hola, tengo una duda sobre: '+detected.hint)}','_blank')`, cls:'wa'},
        ]);
      }

      // Follow-up after slight delay
      setTimeout(()=>{
        asistMsgBot(`<p>${asistRand(ASIS_SEGUIMIENTO)}</p>`);
      }, 1800);
      return;
    }

    // 2. Fallback: global TF-IDF across all FAQ
    const global = buscarMejorRespuestaFAQ(query);
    if(global){
      asistMsgBot(`<p>${asistRand(ASIS_ENCONTRE)}</p>`, [global], [
        {label:'📚 Ver biblioteca completa', fn:`window.open('consultas-legales.html','_blank')`, cls:''},
        {label:'💬 Hablar con abogado', fn:`window.open('${asistLinkWA('Hola, busqué sobre "'+query+'" y necesito ayuda')}','_blank')`, cls:'wa'},
      ]);
      setTimeout(()=>{ asistMsgBot(`<p>${asistRand(ASIS_SEGUIMIENTO)}</p>`); }, 1800);
      return;
    }

    // 3. No match
    asistMsgBot(
      `<p>${asistRand(ASIS_NOTFOUND)}</p><p>Para esta consulta le recomiendo hablar directamente con un abogado del equipo — le atenderán por WhatsApp en horario hábil.</p>`,
      null,
      [
        {label:'📚 Buscar en biblioteca', fn:`window.open('consultas-legales.html','_blank')`, cls:''},
        {label:'💬 Contactar abogado', fn:`window.open('${asistLinkWA('Hola, tengo una consulta laboral que no está en la base de preguntas frecuentes: '+query)}','_blank')`, cls:'wa'},
      ]
    );
  }, delay);
}

function asistInit(){
  window._asistInited = true;
  document.getElementById('asis-msgs').innerHTML = '';
  setTimeout(()=>{
    asistMsgBot(`<p>${asistRand(ASIS_SALUDOS)}</p><p>Puede escribir su pregunta o elegir un tema de los accesos rápidos de abajo.</p>`);
  }, 300);
}

function asistEnviar(){
  const inp = document.getElementById('asis-input');
  const txt = inp.value.trim();
  if(!txt) return;
  inp.value = '';
  asistAutoResize(inp);
  // Hide chips after first interaction
  document.getElementById('asis-chips').style.display = 'none';
  asistMsgUser(txt);
  asistResponder(txt);
}

function asistChip(texto){
  document.getElementById('asis-chips').style.display = 'none';
  asistMsgUser(texto);
  asistResponder(texto);
}

function asistKeydown(e){
  if(e.key==='Enter' && !e.shiftKey){ e.preventDefault(); asistEnviar(); }
}

function asistAutoResize(el){
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 100) + 'px';
}

