// TTR Bar Club - Script de impresión automática
// Ejecutar con:  node printer.js
//
// Variables de entorno (ver iniciar-impresora.bat):
//   TTR_ENV       prod | test      (obligatoria: evita imprimir contra la base equivocada)
//   TTR_EMAIL     usuario de Firebase Auth dedicado a la impresora
//   TTR_PASSWORD  su contraseña
//   TTR_DRY_RUN   1 = muestra el ticket en pantalla en vez de imprimirlo (para probar)
//
// Desde que las reglas de Firebase exigen sesión, el script inicia sesión con email y
// contraseña antes de escuchar. Ese usuario cuenta como admin: lee/borra /reprints y
// lee/escribe /config/ultimaComanda.

const { initializeApp } = require('firebase/app');
const { getDatabase, ref, onValue, remove, get, set } = require('firebase/database');
const { getAuth, signInWithEmailAndPassword } = require('firebase/auth');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CONFIGS = {
  prod: {
    apiKey: "AIzaSyBvZ-t5rFj6Eo2Eveze5f5eqqRxZ2xiodY",
    authDomain: "ttr-bar-club.firebaseapp.com",
    databaseURL: "https://ttr-bar-club-default-rtdb.firebaseio.com",
    projectId: "ttr-bar-club",
    messagingSenderId: "197986436291",
    appId: "1:197986436291:web:338ddcf70a35962aacce76"
  },
  test: {
    apiKey: "AIzaSyBdskPCYx2Nelq-IVeGshM-hv8rBz9WkjA",
    authDomain: "ttr-bar-club-dev.firebaseapp.com",
    databaseURL: "https://ttr-bar-club-dev-default-rtdb.firebaseio.com",
    projectId: "ttr-bar-club-dev",
    messagingSenderId: "635056829443",
    appId: "1:635056829443:web:0872e806ab97fcc9bcca36"
  }
};

const ENV = (process.env.TTR_ENV || '').toLowerCase();
const EMAIL = process.env.TTR_EMAIL;
const PASSWORD = process.env.TTR_PASSWORD;
const DRY_RUN = process.env.TTR_DRY_RUN === '1';

if (!CONFIGS[ENV]) { console.error('❌ Falta TTR_ENV (prod o test).'); process.exit(1); }
if (!EMAIL || !PASSWORD) { console.error('❌ Faltan TTR_EMAIL y/o TTR_PASSWORD (usuario de Firebase Auth de la impresora).'); process.exit(1); }

const PRINTER_NAME = "Generic / Text Only";
const WIDTH = 20;
// Líneas en blanco al final para que el papel avance y se vea el ticket completo
const FEED_LINES = 20;

const app = initializeApp(CONFIGS[ENV]);
const db = getDatabase(app);
const auth = getAuth(app);

// Obtener y incrementar número de comanda
async function getNextComandaNum() {
  try {
    const snap = await get(ref(db, 'config/ultimaComanda'));
    const current = snap.val() || 0;
    const next = current + 1;
    await set(ref(db, 'config/ultimaComanda'), next);
    return next;
  } catch(e) {
    console.error('Error obteniendo número de comanda:', e.message);
    return null;
  }
}

function wrap(txt, indent = '  ') {
  const words = txt.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if ((current + ' ' + word).length <= WIDTH) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = indent + word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [txt.slice(0, WIDTH)];
}

function center(txt) {
  const pad = Math.max(0, Math.floor((WIDTH - txt.length) / 2));
  return ' '.repeat(pad) + txt;
}
function row(left, right) {
  const esp = Math.max(1, WIDTH - left.length - right.length);
  return left + ' '.repeat(esp) + right;
}

function buildTicket(order, tableLabel, cocina = false, comandaNum = null) {
  const SEP  = '-'.repeat(WIDTH);
  const SEP2 = '='.repeat(WIDTH);
  const lines = [];

  lines.push(center('TTR BAR CLUB'));
  lines.push(cocina ? center('-- COCINA --') : SEP2);

  const hora = new Date(order.createdAt || Date.now())
    .toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });

  if (cocina && comandaNum) lines.push(center(`#${String(comandaNum).padStart(4,'0')}`));
  lines.push(`Mesa: ${tableLabel}`);
  if (order.personName) lines.push(`Persona: ${order.personName}`);
  lines.push(`Hora: ${hora}`);
  if (order.takenBy) lines.push(`Moza: ${order.takenBy}`);
  lines.push(SEP);

  (order.items || []).forEach(item => {
    const tipo = item.selectedType ? ` (${item.selectedType})` : '';
    const nombre = `${item.qty}x ${item.name}${tipo}`;
    if (cocina) {
      wrap(nombre).forEach(l => lines.push(l));
    } else {
      const precio = '$' + ((item.finalPrice || item.price) * item.qty).toLocaleString('es-AR');
      if (nombre.length + 1 + precio.length <= WIDTH) {
        lines.push(row(nombre, precio));
      } else {
        wrap(nombre).forEach(l => lines.push(l));
        lines.push(' '.repeat(Math.max(0, WIDTH - precio.length)) + precio);
      }
    }
    if (item.excluded && item.excluded.length > 0)
      lines.push(`  SIN: ${item.excluded.join(', ')}`);
  });

  lines.push(SEP);

  if (!cocina) {
    const total = (order.items || []).reduce((s, i) => s + (i.finalPrice || i.price) * i.qty, 0);
    if (order._esDeuda && order._deudaSaldo != null) {
      lines.push(row('Consumo total:', '$' + total.toLocaleString('es-AR')));
      if (order._deudaSaldo < total) {
        lines.push(row('Ya pagó:', '$' + (total - order._deudaSaldo).toLocaleString('es-AR')));
      }
      lines.push(SEP);
      lines.push(row('PENDIENTE:', '$' + order._deudaSaldo.toLocaleString('es-AR')));
    } else if (order.descuento) {
      const d = order.descuento;
      lines.push(row('Subtotal:', '$' + total.toLocaleString('es-AR')));
      if (order.pct === 0) {
        // Cuenta dividida sin descuento: la diferencia es solo el redondeo a $10
        lines.push(row('Redondeo:', (d > 0 ? '-$' : '+$') + Math.abs(d).toLocaleString('es-AR')));
      } else {
        lines.push(row(`Descuento ${order.pct||10}%:`, (d > 0 ? '-$' : '+$') + Math.abs(d).toLocaleString('es-AR')));
      }
      lines.push(SEP);
      const totalFinal = total - d;
      lines.push(row('TOTAL:', '$' + totalFinal.toLocaleString('es-AR')));
    } else {
      lines.push(row('TOTAL:', '$' + total.toLocaleString('es-AR')));
    }
    lines.push(SEP2);
  }

  // Líneas en blanco para avance de papel
  for (let i = 0; i < FEED_LINES; i++) lines.push('');

  return lines.join('\r\n');
}

function imprimirTicket(texto) {
  if (DRY_RUN) {
    console.log('--- [DRY RUN] ticket ---\n' + texto.replace(/(\r\n)+$/, '') + '\n--- fin ---');
    return;
  }
  const tmpFile = path.join(__dirname, 'ticket_temp.txt');
  try {
    fs.writeFileSync(tmpFile, texto, 'utf8');
    const ps = `powershell -NoProfile -Command "Get-Content -Path '${tmpFile}' -Encoding UTF8 | Out-Printer -Name '${PRINTER_NAME}'"`;
    execSync(ps, { timeout: 15000 });
    console.log('✅ Impreso correctamente');
  } catch (e) {
    console.error('❌ Error:', e.message);
  } finally {
    setTimeout(() => { try { fs.unlinkSync(tmpFile); } catch(e){} }, 5000);
  }
}

const processedReprints = new Set();
let tablesDB = {};
let ordersDB = {};

function logErr(nombre) {
  return err => console.error(`❌ Sin acceso a /${nombre}: ${err.message}`);
}

async function main() {
  console.log('🖨️  TTR Bar Club - Impresora iniciada');
  console.log(`   Entorno: ${ENV.toUpperCase()}${DRY_RUN ? ' (DRY RUN: no imprime)' : ''}`);
  console.log(`   Impresora: ${PRINTER_NAME}`);

  try {
    await signInWithEmailAndPassword(auth, EMAIL, PASSWORD);
    console.log(`   Sesión iniciada como ${EMAIL}`);
  } catch (e) {
    console.error(`❌ No se pudo iniciar sesión (${e.code || e.message}). Revisá TTR_EMAIL / TTR_PASSWORD.`);
    process.exit(1);
  }
  console.log('   Esperando pedidos...\n');

  // Limpiar reprints colgados al arrancar
  try {
    const snap = await get(ref(db, 'reprints'));
    const old = snap.val();
    if (old) {
      const keys = Object.keys(old);
      console.log(`🧹 Limpiando ${keys.length} reprint(s) colgado(s)...`);
      keys.forEach(k => { processedReprints.add(k); remove(ref(db, `reprints/${k}`)); });
    }
  } catch (e) {
    console.error('❌ No se pudo leer /reprints:', e.message);
  }

  // Para mostrar el nombre de la mesa en el ticket (antes esta suscripción estaba comentada
  // y se imprimía el ID de la mesa)
  onValue(ref(db, 'tables'), snap => { tablesDB = snap.val() || {}; }, logErr('tables'));
  onValue(ref(db, 'orders'), snap => { ordersDB = snap.val() || {}; }, logErr('orders'));

  // ── Listener de reimpresiones ──
  onValue(ref(db, 'reprints'), snap => {
    const reprints = snap.val();
    if (!reprints) return;
    Object.entries(reprints).forEach(async ([key, val]) => {
      if (processedReprints.has(key)) return;
      processedReprints.add(key);

      // Borrar PRIMERO para evitar loops si hay error
      try { await remove(ref(db, `reprints/${key}`)); } catch(e) { console.error('Error borrando reprint:', e.message); }

      const orderKey = val.orderKey || key;

      // Orden sintética (resumen de cuenta o deuda)
      if (orderKey === '__summary__' && val.order) {
        const order = val.order;
        const tLabel = val.tableLabel || 'Mesa';
        const hora = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
        console.log(`🖨️  Imprimiendo ${order._esDeuda ? 'deuda' : 'resumen'}: ${tLabel} - ${hora}`);
        imprimirTicket(buildTicket(order, tLabel, false));
        return;
      }

      const order = ordersDB[orderKey];
      if (!order) {
        console.log(`⚠️  Reimpresión: pedido ${orderKey} no encontrado`);
        return;
      }
      const table = tablesDB[order.tableId];
      const tableLabel = table ? table.label : (order.tableId || 'Mesa');
      const hora = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
      const comandaNum = await getNextComandaNum();
      console.log(`🔁 Reimprimiendo: ${tableLabel} #${String(comandaNum||0).padStart(4,'0')} - ${hora}`);
      imprimirTicket(buildTicket(order, tableLabel, true, comandaNum));
    });
  }, logErr('reprints'));
}

main();
