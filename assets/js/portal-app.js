//! Portal del cliente · sesión: carga de datos del cliente (cargarDatosCliente), login con
//! límite de intentos, initPortal, logout y restaurarSesion().
//! Se carga AL FINAL, después de assets/js/portal/*.js: restaurarSesion() corre al cargar la
//! página y llama a funciones de casi todos los demás archivos. Si agregas un archivo nuevo,
//! ponlo en portal-cliente.html antes de este y en el MANIFIESTO de tests/portal-split.test.js.
async function cargarDatosCliente(rfc){
  // Fuente de verdad: auth.users (user_metadata) + tablas reales de Supabase
  const { data: sessionData } = await sbAuth.auth.getSession();
  const user = sessionData?.session?.user;
  if (!user) throw new Error('Sesión no válida. Inicie sesión nuevamente.');

  const meta = user.user_metadata || {};
  const rfcReal = meta.rfc || rfc;
  const plan = (meta.plan || 'basico').toLowerCase();

  // Cargar datos reales en paralelo
  const hoy = new Date();
  // hace30, hace7, inicioMes: ya no necesarios

  // 'resuelta' llega con la migración del motor de asistencias (20260902000002).
  // Si aún no está aplicada, se reintenta sin ese filtro: de lo contrario el
  // portal mostraría cero alertas en silencio.
  const qAlertas = () => sbAuth.from('alertas_laborales')
    .select('tipo,trabajador_nombre,mensaje,urgencia,fecha_alerta')
    .eq('cliente_rfc', rfcReal)
    .eq('leida', false)
    .lte('fecha_alerta', new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()))
    .order('fecha_alerta', { ascending: false })
    .limit(10);

  const [trabRes, solRes, docsRes, asistRes, identRes, alertasRes] = await Promise.all([
    sbTodo(() => sbAuth.from('trabajadores')
      .select('id,nombre,puesto,activo,fecha_ingreso,fecha_baja,nss')
      .eq('cliente_rfc', rfcReal).order('nombre').order('id')),
    sbAuth.from('solicitudes')
      .select('*').eq('cliente_rfc', rfcReal)
      .order('created_at', { ascending: false }).limit(20),
    // Completo: la cobertura de contratos y el resto del compliance se calculan
    // sobre todo el expediente (antes solo los 100 más recientes)
    sbTodo(() => sbAuth.from('documentos_expediente')
      .select('id,nombre,tipo,fecha,generado_en,trabajador_id')
      .eq('cliente_rfc', rfcReal)
      .order('fecha', { ascending: false }).order('id')),
    Promise.resolve({ data: [] }), // asistencias retiradas del compliance
    sbTodo(() => sbAuth.from('documentos_identidad')
      .select('id,trabajador_id,tipo,nombre_archivo')
      .eq('cliente_rfc', rfcReal).order('id')),
    qAlertas().or('resuelta.is.null,resuelta.eq.false')
      .then(r => (r.error && /resuelta/i.test(r.error.message || '')) ? qAlertas() : r),
  ]);

  const trabajadores    = (trabRes.data || []);
  const trabActivos     = trabajadores.filter(t => t.activo !== false && !t.fecha_baja);
  const solicitudes     = solRes.data  || [];
  const documentos      = docsRes.data || [];
  // Guardar en globales para que renderReportes pueda acceder
  _gTrabajadores     = trabajadores;
  _gTrabajadoresBaja = trabajadores.filter(t => t.activo === false || t.fecha_baja);
  _gDocumentos       = documentos;
  _gSolicitudes      = solicitudes;
  const asistencias     = asistRes.data || [];
  const docsIdentidad   = identRes.data || [];
  const alertasLaborales = alertasRes?.data || [];

  // ─── Compliance por área ────────────────────────────────────────────────
  // 1. Contratos: % de trabajadores activos con contrato
  const trabConContrato = new Set(documentos.filter(d=>d.tipo&&/contrato/i.test(d.tipo)).map(d=>d.trabajador_id));
  const pctContratos = trabActivos.length ? Math.round(trabConContrato.size/trabActivos.length*100) : 0;
  const statusContratos = pctContratos===100?'ok': pctContratos>=50?'warn':'bad';

  // 2. Expediente: % de trabajadores con al menos un documento de identidad
  const trabConDocs = new Set(docsIdentidad.map(d=>d.trabajador_id));
  const pctExpediente = trabActivos.length ? Math.round(trabConDocs.size/trabActivos.length*100) : 0;
  const statusExpediente = pctExpediente===100?'ok': pctExpediente>=50?'warn':'bad';

  // Control de asistencias: retirado del compliance

  // 4. Reglamento interior
  const tieneReglamento = documentos.some(d=>d.tipo&&/reglamento/i.test(d.tipo));
  const statusReglamento = tieneReglamento?'ok':'warn';

  // 5. NOM-035 (comisiones mixtas)
  const tieneNom035 = documentos.some(d=>d.tipo&&/nom.?035|comision|psicosocial/i.test(d.tipo));
  const statusNom035 = tieneNom035?'ok':'warn';

  // 6. Actas administrativas al corriente
  const pendientesSolicitudes = solicitudes.filter(s=>s.status==='pendiente').length;
  const statusActas = pendientesSolicitudes===0?'ok': pendientesSolicitudes<=2?'warn':'bad';

  // 7. Trabajadores con NSS
  const trabConNSS = trabActivos.filter(t=>t.nss&&t.nss.trim()).length;
  const pctNSS = trabActivos.length ? Math.round(trabConNSS/trabActivos.length*100) : 0;
  const statusNSS = pctNSS===100?'ok': pctNSS>=70?'warn':'bad';

  // 8. Constancias firmadas (jornada)
  const tieneConstancias = docsIdentidad.some(d=>d.tipo&&/constancia|firma/i.test(d.tipo));
  const statusConstancias = trabActivos.length===0?'ok': tieneConstancias?'ok':'warn';

  const compliance = {
    'Contratos de trabajo':       { status:statusContratos,   label: trabActivos.length ? `${trabConContrato.size}/${trabActivos.length} trabajadores` : 'Sin trabajadores', icon:'📋', pct:pctContratos },
    'Expedientes completos':      { status:statusExpediente,  label: trabActivos.length ? `${trabConDocs.size}/${trabActivos.length} con documentos` : 'Sin trabajadores', icon:'🗂️', pct:pctExpediente },
    'Reglamento interior':        { status:statusReglamento,  label: tieneReglamento?'Generado':'Pendiente de generar', icon:'📖', pct:tieneReglamento?100:0 },
    'NOM-035 STPS':               { status:statusNom035,      label: tieneNom035?'Al día':'Pendiente', icon:'⚕️', pct:tieneNom035?100:0 },
    'Número de seguridad social': { status:statusNSS,         label: trabActivos.length ? `${trabConNSS}/${trabActivos.length} registrados` : 'Sin trabajadores', icon:'🏥', pct:pctNSS },
    'Solicitudes pendientes':     { status:statusActas,       label: pendientesSolicitudes ? `${pendientesSolicitudes} por atender` : 'Al día', icon:'📨', pct:pendientesSolicitudes===0?100:0 },
    'Constancias de jornada':     { status:statusConstancias, label: tieneConstancias?'Con constancias firmadas':'Sin constancias aún', icon:'✍️', pct:tieneConstancias?100:0 },
  };

  // Score ponderado real
  const pesos = [3,2,2,2,1,2,1]; // 7 áreas sin asistencias
  const areas = Object.values(compliance);
  const scoreReal = Math.round(
    areas.reduce((sum,a,i)=>sum + (a.status==='ok'?pesos[i]: a.status==='warn'?pesos[i]*0.5:0), 0) /
    pesos.reduce((s,p)=>s+p, 0) * 100
  );

  // Obligaciones próximas calculadas
  const obligaciones = [];
  const mesNombre = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  const ultimoDia = new Date(hoy.getFullYear(), hoy.getMonth()+1, 0);
  const diasAlFin = Math.ceil((ultimoDia - hoy) / 86400000);
  if(trabActivos.length > 0){
    obligaciones.push({ label:'Pago bimestral IMSS', fecha:`${ultimoDia.getDate()} ${mesNombre[ultimoDia.getMonth()]}`, dias:diasAlFin });
    if(!tieneNom035) obligaciones.push({ label:'Evaluación NOM-035 STPS', fecha:'Próximo mes', dias:30 });
    if(!tieneReglamento) obligaciones.push({ label:'Registrar Reglamento ante STPS', fecha:'Pendiente', dias:45 });
  }
  obligaciones.sort((a,b)=>a.dias-b.dias);

  // Historial de actividad reciente
  const historial = documentos.slice(0,8).map(d=>({
    icon:'📄', cl:'tl-ok',
    titulo: d.nombre || d.tipo || 'Documento generado',
    fecha: d.fecha ? new Date(d.fecha+'T12:00:00').toLocaleDateString('es-MX',{day:'2-digit',month:'short',year:'numeric'}) : '',
  }));

  const CUOTAS = { micro:899, pyme:1999, mediana:4499, empresa:9999, basico:499, estandar:799, pro:2399, trial:0, personalizado:0 };
  const cuota  = meta.cuota != null ? Number(meta.cuota) : (CUOTAS[plan] || 1999);

  // Guardar para reportes y para módulos en otras pestañas (asistencias-vacaciones.html)
  _sbAuth  = sbAuth;
  _rfcReal = rfcReal;
  try { localStorage.setItem('cl_rfc_auth', rfcReal); } catch(_) {}

  clienteActual = {
    rfc:             rfcReal,
    empresa:         _modoDespacho?.empresa || meta.empresa || rfcReal,
    contacto:        _modoDespacho?.empresa || meta.contacto_rrhh || meta.empresa || rfcReal,
    email:           meta.email_contacto || user.email || '',
    tel:             meta.tel         || '',
    plan:            capitalize((meta.plan || 'Básico').replace(/^plan\s+/i,'')),
    cuota,
    score:           scoreReal,
    semaforo:        scoreReal>=70?'verde': scoreReal>=40?'amarillo':'rojo',
    trabajadores:    trabActivos.length,
    _trabajadoresRaw: trabajadores, // todos incluyendo bajas para reportes
    trabajadoresTotal: trabajadores.length,
    stripeCustomerId: meta.stripe_customer_id || null,
    giro:            meta.giro        || '',
    ciudad:          meta.domicilio   || '',
    inicioServicio:  user.created_at  ? user.created_at.split('T')[0] : '',
    proximoPago:     '—',
    compliance,
    alertas: [
      ...(!tieneReglamento && trabActivos.length>0 ? [{ tipo:'warn', titulo:'Reglamento interior pendiente', desc:'Genere su reglamento interior de trabajo', dias:45, url:'reglamento-interior.html' }] : []),
      ...(!tieneNom035 && trabActivos.length>0 ? [{ tipo:'warn', titulo:'NOM-035 STPS pendiente', desc:'Realice la evaluación de factores de riesgo psicosocial', dias:30, url:'nom035-evaluacion.html' }] : []),
      ...(statusContratos!=='ok' && trabActivos.length>0 ? [{ tipo:'warn', titulo:`Contratos pendientes`, desc:`${trabActivos.length - trabConContrato.size} trabajador(es) sin contrato generado`, dias:7 }] : []),
      // asistencias: sin alerta en portal
      ...solicitudes.filter(s=>s.status==='pendiente').slice(0,3).map(s=>({ tipo:'warn', titulo:s.tipo||'Solicitud pendiente', desc:s.descripcion||'', dias:0 })),
      ...alertasLaborales.map(a=>({ tipo:a.urgencia==='alta'?'bad':'warn', titulo: a.tipo==='periodo_prueba'?'⏰ Período de prueba próximo a vencer':'📅 Prima vacacional próxima', desc:a.mensaje||'', dias:0 })),
    ].slice(0,6),
    docs: documentos.slice(0,20).map(d => ({
      icon:'📄', nombre: d.nombre || d.tipo, tipo: d.tipo,
      fecha: d.fecha || '', status: 'ok',
    })),
    historial,
    pagos: [],
    obligaciones,
  };

  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('portal-app').style.display = 'block';
  initPortal();
}


// Rate limiting: bloqueo tras 5 intentos fallidos por 15 minutos
const _rlState = {
  intentos: parseInt(sessionStorage.getItem('_rl_int')||'0'),
  bloqueadoHasta: parseInt(sessionStorage.getItem('_rl_hasta')||'0'),
};
function _rlBloqueado(){
  if(_rlState.bloqueadoHasta > Date.now()) return true;
  if(_rlState.bloqueadoHasta && _rlState.bloqueadoHasta <= Date.now()){
    _rlState.intentos = 0; _rlState.bloqueadoHasta = 0;
    sessionStorage.removeItem('_rl_int'); sessionStorage.removeItem('_rl_hasta');
  }
  return false;
}
function _rlFallo(){
  _rlState.intentos++;
  sessionStorage.setItem('_rl_int', _rlState.intentos);
  if(_rlState.intentos >= 5){
    _rlState.bloqueadoHasta = Date.now() + 15*60*1000;
    sessionStorage.setItem('_rl_hasta', _rlState.bloqueadoHasta);
  }
}
function _rlExito(){ _rlState.intentos=0; _rlState.bloqueadoHasta=0; sessionStorage.removeItem('_rl_int'); sessionStorage.removeItem('_rl_hasta'); }
async function loginSubmit(){
  const rfc = document.getElementById('login-rfc').value.trim().toUpperCase();
  const pass = document.getElementById('login-pass').value;
  const err = document.getElementById('login-error');
  const btn = document.querySelector('.login-btn');
  err.style.display = 'none';

  if(!rfc || !pass){
    err.textContent = 'Ingrese su RFC y contraseña.';
    err.style.display = 'block';
    return;
  }

  const btnOriginal = btn.textContent;
  btn.textContent = 'Verificando...';
  btn.disabled = true;

  try {
    // El RFC se convierte internamente al formato de email que usa Supabase Auth
    const emailInterno = `${rfc.toLowerCase()}@clicklaboral.mx`;

    const { data: authData, error: authError } = await sbAuth.auth.signInWithPassword({
      email: emailInterno,
      password: pass,
    });

    if (authError) {
      err.textContent = 'RFC o contraseña incorrectos. Intente de nuevo.';
      err.style.display = 'block';
      document.getElementById('login-pass').value = '';
      btn.textContent = btnOriginal;
      btn.disabled = false;
      return;
    }

    await cargarDatosCliente(rfc);

  } catch (e) {
    console.error('Error de login:', e);
    err.textContent = 'Error de conexión. Intente de nuevo en unos segundos.';
    err.style.display = 'block';
    btn.textContent = btnOriginal;
    btn.disabled = false;
  }
}

function capitalize(s){
  if(!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}


async function logout(){
  if (_modoDespacho) {
    _modoDespacho = null;
    clienteActual = null;
    window.location.href = 'panel-despacho.html';
    return;
  }
  await sbAuth.auth.signOut();
  try { localStorage.removeItem('cl_rfc_auth'); } catch(_) {}
  clienteActual = null;
  document.getElementById('portal-app').style.display = 'none';
  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('login-rfc').value = '';
  document.getElementById('login-pass').value = '';
}

// ════════════════════════════════════════════
// PORTAL INIT
// ════════════════════════════════════════════
function initPortal(){
  const c = clienteActual;

  // Sidebar
  // En sucursales que comparten RFC, c.rfc es una clave interna 'RFC-S02': se muestra el RFC fiscal y el nombre de la sucursal
  document.getElementById('sb-empresa-name').textContent = c.empresa + (_modoDespacho?.sucursal ? ' · ' + _modoDespacho.sucursal : '');
  document.getElementById('sb-rfc-display').textContent = _modoDespacho?.rfc_fiscal || String(c.rfc || '').replace(/-S\d{2,3}$/, '');
  document.getElementById('sb-contacto-name').textContent = c.contacto;
  const planBadge = document.getElementById('sb-plan-badge');
  planBadge.textContent = 'Plan '+c.plan;
  const planSlug = {'Básico':'basico','Estándar':'estandar','Pro':'pro'}[c.plan] || 'estandar';
  planBadge.className = 'sb-logo-plan plan-'+planSlug;
  document.getElementById('sb-alert-badge').textContent = c.alertas.length;

  // Cargar saldo de créditos de firma en el sidebar
  cargarCreditosFirma();

  // Despacho mode
  if (_modoDespacho) {
    const banner = document.getElementById('sb-despacho-banner');
    document.getElementById('sb-despacho-nombre').textContent = _modoDespacho.despacho || '';
    banner.style.display = 'block';
    document.getElementById('sb-mi-cuenta-sec').style.display = 'none';
    document.getElementById('sb-logout-btn').textContent = (t => !!t && !['contador','abogado','rrhh'].includes(t))(_modoDespacho.tipo) ? '← Volver a la matriz' : '← Volver a mi cartera';
  }

  // Topbar fecha
  document.getElementById('topbar-fecha').textContent = new Date().toLocaleDateString('es-MX',{weekday:'long',day:'numeric',month:'long',year:'numeric'});

  // Config
  document.getElementById('cfg-contacto').value = c.contacto;
  document.getElementById('cfg-email').value = c.email;
  document.getElementById('cfg-tel').value = c.tel;

  renderInicio();
  renderCompliance();
  renderAlertas();
  renderDocs();
  renderGeneradores();
  renderSuscripcion();
  renderNotifPrefs();
  initScrollHintSidebar();
  cargarModulos();
  window.dispatchEvent(new Event('portalListo'));
}

// ════════════════════════════════════════════
// RESTAURAR SESIÓN EXISTENTE — evita pedir login de nuevo al volver
// de otra página del portal (ej. asistencias-vacaciones.html → "Volver")
// ════════════════════════════════════════════
// ════════════════════════════════════════════════════════

(async function restaurarSesion(){
  try {
    const { data } = await sbAuth.auth.getSession();
    const session = data?.session;
    if (!session) return;
    const meta = session.user?.user_metadata || {};
    // Despacho mode: viene desde panel-despacho.html con cl_gestion en sessionStorage
    if (meta.tipo === 'despacho') {
      const gestionRaw = sessionStorage.getItem('cl_gestion');
      if (gestionRaw) {
        try {
          const cl = JSON.parse(gestionRaw);
          if (cl?.rfc) {
            _modoDespacho = cl;
            await cargarDatosCliente(cl.rfc);
            return;
          }
        } catch(e) { /* JSON inválido — dejar en login */ }
      }
      return; // despacho sin cl_gestion — no autoentrar
    }
    // Cliente directo normal
    const rfc = meta.rfc;
    if (!rfc) return; // sin sesión activa — se queda en la pantalla de login normal
    await cargarDatosCliente(rfc);
  } catch (e) {
    console.error('No se pudo restaurar la sesión existente, se mostrará el login:', e.message || e);
  }
})();

