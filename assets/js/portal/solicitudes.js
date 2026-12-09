//! Portal del cliente · solicitudes de asesoría y configuración de la cuenta.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ════════════════════════════════════════════
// ACCIONES
// ════════════════════════════════════════════
// ⚠️ Número de WhatsApp del abogado — reemplazar con el real.
// (Es el mismo placeholder que falta llenar en faq-app.js)
const WHATSAPP_NUMERO_ASESOR = '5213339263817';

async function enviarSolicitud(){
  const tipo = document.getElementById('sol-tipo').value;
  const prioridad = document.getElementById('sol-prioridad').value;
  const desc = document.getElementById('sol-descripcion').value.trim();
  const trabajador = document.getElementById('sol-trabajador').value.trim();
  const antiguedad = document.getElementById('sol-antiguedad').value.trim();
  const salario = document.getElementById('sol-salario').value;
  if(!desc){ alert('Por favor describa su consulta'); return; }

  const btn = event.target;
  const textoOriginal = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Enviando...';

  try {
    const { error } = await sbAuth.from('solicitudes').insert({
      cliente_rfc: clienteActual.rfc,
      empresa: clienteActual.empresa,
      tipo, prioridad, descripcion: desc,
      trabajador: trabajador || null,
      antiguedad: antiguedad || null,
      salario: salario ? parseFloat(salario) : null,
      status: 'pendiente',
    });
    if (error) throw error;

    btn.textContent = '✓ Solicitud enviada';
    btn.style.background = 'var(--green)';

    // Urgente o crítica: además de guardar, abrimos WhatsApp con el mensaje listo para enviar al abogado
    if (prioridad === 'urgente' || prioridad === 'critica') {
      const msg = `🚨 Solicitud ${prioridad.toUpperCase()} — ${clienteActual.empresa}\nTipo: ${tipo}\n${desc}`;
      window.open(`https://wa.me/${WHATSAPP_NUMERO_ASESOR}?text=${encodeURIComponent(msg)}`, '_blank');
    }

    document.getElementById('sol-descripcion').value = '';
    document.getElementById('sol-trabajador').value = '';
    document.getElementById('sol-antiguedad').value = '';
    document.getElementById('sol-salario').value = '';
    await cargarSolicitudesRecientes();
  } catch(e) {
    alert('No se pudo enviar la solicitud. Verifique que la migración SQL ya se haya ejecutado en Supabase.\n\n'+(e.message||e));
    btn.textContent = textoOriginal;
  } finally {
    btn.disabled = false;
    setTimeout(()=>{ btn.textContent = textoOriginal; btn.style.background=''; }, 3000);
  }
}

async function cargarSolicitudesRecientes(){
  const cont = document.getElementById('solicitudes-recientes');
  try {
    const { data, error } = await sbAuth.from('solicitudes').select('*')
      .eq('cliente_rfc', clienteActual.rfc)
      .order('created_at', { ascending:false }).limit(8);
    if (error) throw error;
    if (!data || !data.length) {
      cont.innerHTML = '<div style="font-size:13px;color:var(--ink3);text-align:center;padding:20px 0;">Sin solicitudes previas</div>';
      return;
    }
    const estadoColor = { pendiente:'var(--amber-bg)', en_proceso:'var(--sky)', resuelta:'var(--green-bg)' };
    const estadoTexto = { pendiente:'⏳ Pendiente', en_proceso:'🔧 En proceso', resuelta:'✓ Resuelta' };
    cont.innerHTML = data.map(s=>`
      <div style="padding:10px;background:${estadoColor[s.status]||'var(--surface)'};border-radius:8px;margin-bottom:8px;">
        <div style="font-size:12px;font-weight:600;">${estadoTexto[s.status]||s.status}</div>
        <div style="font-size:11px;color:var(--ink2);margin-top:4px;">${s.tipo||''}</div>
        <div style="font-size:11px;color:var(--ink3);">${new Date(s.created_at).toLocaleString('es-MX')}</div>
        ${s.respuesta?`<div style="font-size:11px;color:var(--ink2);margin-top:6px;padding-top:6px;border-top:1px solid rgba(0,0,0,.08);"><strong>Respuesta:</strong> ${s.respuesta}</div>`:''}
      </div>`).join('');
  } catch(e) {
    cont.innerHTML = '<div style="font-size:12px;color:var(--ink3);text-align:center;padding:20px 0;">No se pudieron cargar las solicitudes.</div>';
    console.error(e.message||e);
  }
}

async function guardarConfig(){
  const contacto = document.getElementById('cfg-contacto').value.trim();
  const email    = document.getElementById('cfg-email').value.trim();
  const tel      = document.getElementById('cfg-tel').value.trim();

  if(!contacto){ alert('⚠️ El nombre del contacto no puede quedar vacío.'); return; }
  if(email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){ alert('⚠️ El email no tiene un formato válido.'); return; }

  const btn = document.querySelector('#panel-configuracion .btn-primary');
  const btnTxt = btn ? btn.textContent : '';
  if(btn){ btn.disabled = true; btn.textContent = 'Guardando…'; }

  try {
    // Escritura vía función serverless (misma arquitectura que mutar-datos-cliente):
    // valida el token y solo permite campos de contacto — nunca plan/rfc/role.
    const { data: sesData } = await sbAuth.auth.getSession();
    const accessToken = sesData?.session?.access_token;
    if(!accessToken) throw new Error('Sesión expirada. Inicie sesión nuevamente.');

    const resp = await fetch('/api/actualizar-config-cliente', {
      method: 'POST',
      headers: { 'Content-Type':'application/json', 'Authorization':'Bearer '+accessToken },
      body: JSON.stringify({ contacto_rrhh: contacto, email_contacto: email, tel: tel })
    });
    const resultado = await resp.json().catch(()=>({}));
    if(!resp.ok) throw new Error(resultado.error || 'Error del servidor ('+resp.status+')');

    // Refrescar la sesión local para que user_metadata traiga los nuevos valores
    await sbAuth.auth.refreshSession().catch(()=>{});

    // Actualizar estado en memoria
    if(clienteActual){
      clienteActual.contacto = contacto;
      clienteActual.email    = email;
      clienteActual.tel      = tel;
    }

    // Reflejar de inmediato en el menú lateral
    const sbName = document.getElementById('sb-contacto-name');
    if(sbName) sbName.textContent = contacto;

    alert('✅ Configuración guardada correctamente.');
  } catch(e){
    console.error('guardarConfig:', e.message||e);
    alert('❌ No se pudo guardar la configuración: ' + (e.message||'error de conexión') + '\nIntente de nuevo.');
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = btnTxt; }
  }
}

