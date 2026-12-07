// Configuración de Firebase por entorno.
// La app usa PRODUCCIÓN solo si se abre desde uno de los dominios de PROD_HOSTS.
// Cualquier otro dominio (vista previa de Vercel de la rama dev, localhost, etc.)
// usa el Firebase de PRUEBAS. Así un error de dominio nunca toca los datos reales.

const PROD_HOSTS = [
  'ttr-bar-club.vercel.app',
  // 'www.tudominio.com',   // ← agregar acá si usás un dominio propio
];

const PROD = {
  apiKey: "AIzaSyBvZ-t5rFj6Eo2Eveze5f5eqqRxZ2xiodY",
  authDomain: "ttr-bar-club.firebaseapp.com",
  databaseURL: "https://ttr-bar-club-default-rtdb.firebaseio.com",
  projectId: "ttr-bar-club",
  storageBucket: "ttr-bar-club.firebasestorage.app",
  messagingSenderId: "197986436291",
  appId: "1:197986436291:web:338ddcf70a35962aacce76",
  measurementId: "G-4QYLLN280Q"
};

const TEST = {
  apiKey: "AIzaSyBdskPCYx2Nelq-IVeGshM-hv8rBz9WkjA",
  authDomain: "ttr-bar-club-dev.firebaseapp.com",
  databaseURL: "https://ttr-bar-club-dev-default-rtdb.firebaseio.com",
  projectId: "ttr-bar-club-dev",
  storageBucket: "ttr-bar-club-dev.firebasestorage.app",
  messagingSenderId: "635056829443",
  appId: "1:635056829443:web:0872e806ab97fcc9bcca36"
};

export const IS_TEST = !PROD_HOSTS.includes(window.location.hostname);
export const firebaseConfig = IS_TEST ? TEST : PROD;

// Cartel visible para no confundir el entorno de pruebas con el real
if (IS_TEST) {
  document.title = '[PRUEBAS] ' + document.title;
  const show = () => {
    const b = document.createElement('div');
    b.textContent = 'MODO PRUEBAS — datos de prueba';
    b.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#f59e0b;color:#1a1a2e;font:600 11px system-ui,sans-serif;text-align:center;padding:3px 0;pointer-events:none;letter-spacing:.04em';
    document.body.appendChild(b);
  };
  if (document.body) show(); else window.addEventListener('DOMContentLoaded', show);
}
