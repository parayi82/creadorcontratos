// netlify/functions/_notificar-admin.js — correos de aviso (Resend).
//
// ADMIN_NOTIF_EMAIL (variable de Netlify) cambia a quién le llegan los avisos
// internos; sin ella se usa el mismo buzón que ya usaba stripe-webhook.js.
// Sin RESEND_API_KEY no se manda nada y no se rompe el flujo que llama.

'use strict';

const ADMIN_EMAIL = process.env.ADMIN_NOTIF_EMAIL || 'serjuemsa@gmail.com';
const REMITENTE = 'ClickLaboral.mx <hola@clicklaboral.mx>';

const esc = (s) => String(s === null || s === undefined ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

async function enviarCorreo({ para, asunto, html }) {
  if (!process.env.RESEND_API_KEY || !para) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: REMITENTE, to: [para], subject: asunto, html }),
    });
    return r.ok;
  } catch (e) {
    console.error('Correo no enviado:', (e && e.message) || e);
    return false;
  }
}

const notificarAdmin = (asunto, html) => enviarCorreo({ para: ADMIN_EMAIL, asunto, html });

module.exports = { ADMIN_EMAIL, enviarCorreo, notificarAdmin, esc };
