# 🚀 Guía de deploy — TTR Bar Club

## Estructura del proyecto
```
ttr-bar-club/
├── public/
│   ├── index.html       ← solo la estructura HTML
│   ├── css/styles.css   ← estilos
│   ├── js/app.js        ← lógica de la app (módulo ES, Firebase)
│   ├── img/logo.jpg     ← logo
│   ├── manifest.json    ← PWA
│   ├── sw.js            ← service worker (PWA)
│   ├── offline.html     ← pantalla sin conexión
│   └── *.png            ← íconos de la PWA
├── vercel.json          ← routing y headers para Vercel
├── database.rules.json  ← reglas Firebase
└── printer/             ← script de impresión (corre en la PC de la impresora, ver PASO 8)
    ├── printer.js
    └── iniciar-impresora.example.bat
```

---

## PASO 1 — Crear proyecto Firebase

1. Ir a https://console.firebase.google.com
2. Click en **"Agregar proyecto"**
3. Nombre: `ttr-bar-club` → Continuar → Crear proyecto
4. En el panel izquierdo: **Compilación → Realtime Database**
5. Click **"Crear base de datos"**
   - Elegir ubicación: `us-central1`
   - Modo: **"Iniciar en modo de prueba"** → Habilitar
6. Ir a **Configuración del proyecto** (ícono ⚙️ arriba a la izquierda)
7. Bajar a **"Tus apps"** → click `</>` (Web)
8. Nombre de la app: `ttr-bar-club` → Registrar app
9. Copiar el objeto `firebaseConfig` que aparece, ejemplo:
```js
const firebaseConfig = {
  apiKey: "AIzaSy...",
  authDomain: "ttr-bar-club.firebaseapp.com",
  databaseURL: "https://ttr-bar-club-default-rtdb.firebaseio.com",
  projectId: "ttr-bar-club",
  storageBucket: "ttr-bar-club.appspot.com",
  messagingSenderId: "123456789",
  appId: "1:123456789:web:abc123"
};
```

---

## PASO 2 — Config de Firebase (js/config.js)

`public/js/config.js` tiene la config de producción (`PROD`) y la de pruebas (`TEST`); se elige sola según el dominio (`PROD_HOSTS`). Si usás dominio propio, agregalo a `PROD_HOSTS`. La sección a completar es:
```js
// ─── FIREBASE CONFIG ───────────────────────────────
// Reemplazá estos valores con los de tu proyecto Firebase
const firebaseConfig = {
  apiKey: "REEMPLAZAR",
  ...
};
```

Reemplazar **todo el objeto** con el que copiaste en el paso anterior.

---

## PASO 3 — Subir a GitHub

```bash
# En tu terminal, dentro de la carpeta ttr-bar-club:
git init
git add .
git commit -m "TTR Bar Club - deploy inicial"

# Crear repo en github.com con nombre: ttr-bar-club
# Luego:
git remote add origin https://github.com/TU_USUARIO/ttr-bar-club.git
git branch -M main
git push -u origin main
```

---

## PASO 4 — Deploy en Vercel

1. Ir a https://vercel.com → Login con GitHub
2. Click **"Add New Project"**
3. Importar el repo `ttr-bar-club`
4. Configuración:
   - **Framework Preset**: Other
   - **Root Directory**: `./`
   - **Output Directory**: `public`
5. Click **"Deploy"**
6. En 1 minuto la app estará en: `https://ttr-bar-club.vercel.app`

---

## PASO 5 — Generar QR por mesa

Una vez que la app esté online, para cada mesa el link es:
```
https://ttr-bar-club.vercel.app/mesa/ID_DE_MESA
```

El ID de la mesa se genera automáticamente en Firebase cuando la creás desde el admin. Para verlo:
1. Abrí la app en `/admin`
2. Creá las mesas
3. Cada mesa muestra el botón **"🔗 Copiar link QR"**
4. Pegá ese link en https://qr.io o https://www.qrcode-monkey.com para generar el QR imprimible

---

## PASO 6 — Acceso admin desde notebook

Simplemente abrí:
```
https://ttr-bar-club.vercel.app
```
La app abre por defecto en modo Administrador.

---

## PASO 7 — Seguridad de Firebase (importante, hacerlo en este orden)

La app ahora entra a Firebase con **sesión anónima** (comensales, cocina y mozas) y con **email + contraseña** (admin / encargado). Las mozas validan su PIN contra las reglas, y los PIN ya no se guardan en `/waiters` sino en `/waiterPins` (solo legible por el admin).

1. **Habilitar login anónimo:** Firebase → Authentication → Sign-in method → **Anónimo → Habilitar**.
2. **Subir la app nueva** (Vercel). Con las reglas viejas (abiertas) sigue funcionando todo.
3. **Entrar una vez como admin.** Al entrar se migran automáticamente los PIN de las mozas a `/waiterPins`. Verificar en Realtime Database que existe `/waiterPins` y que `/waiters/<id>` ya no tiene `pin`.
4. **Dejar lista la impresora (PASO 8):** crear su usuario en Firebase Auth y poner el `printer.js` nuevo a correr con ese usuario. **Si te salteás esto, al pegar las reglas se corta la impresión.**
5. **Pegar las reglas:** Firebase → Realtime Database → Reglas → pegar el contenido de `database.rules.json` → Publicar.
   (El archivo `database.rules.open.json.bak` son las reglas viejas, por si hay que volver atrás.)
6. **Probar** (con el modo incógnito): comensal (`/mesa/ID` hace un pedido y pide la cuenta), cocina (`/cocina`), moza (`/mozas` con PIN, tomar y cobrar un pedido), admin (todas las pestañas) y **que imprima** una comanda y un resumen de cuenta.

### Quién puede qué
| Rol | Cómo entra | Puede |
|---|---|---|
| Comensal / cocina | sesión anónima | leer menú y pedidos; crear pedidos y alertas; mover un pedido abierto a preparing/delivered/billed |
| Moza | anónima + PIN verificado | lo anterior + cobrar pedidos, clientes, deudores, stock, agregar movimientos de caja |
| Admin / encargado | email + contraseña | todo (el recorte del encargado es solo de pantalla) |

### Cosas a tener en cuenta
- **PIN de MOZADMIN (2409):** ya no se crea solo. Si existe en tu base, es el PIN viejo: cambialo desde Admin → Mozas.
- **Script de impresión (Node):** ya está adaptado (ver PASO 8). Con las reglas nuevas necesita iniciar sesión con un usuario dedicado de Firebase Auth.
- **/cocina** es de acceso libre (no tiene login): cualquiera con el link puede marcar pedidos como preparing/delivered.
- Los totales de los pedidos los calcula el navegador; para evitar manipulación de precios hace falta validar en servidor (Cloud Functions).
- Un PIN de 4 dígitos se puede probar por fuerza bruta; conviene usar PIN poco obvios.

---

## PASO 8 — Script de impresión (comandas y cuentas)

`printer/printer.js` corre en la PC que tiene la impresora. Escucha la base de Firebase y, cuando la app pide una reimpresión o un resumen de cuenta (`/reprints`), imprime el ticket. Usa `config/ultimaComanda` para numerar las comandas.

Con las reglas de seguridad nuevas, **debe iniciar sesión** con un usuario de Firebase Auth. Ese usuario cuenta como admin para las reglas (lee y borra `/reprints`, lee y escribe `/config`, lee `/orders` y `/tables`).

### 8.1 Crear el usuario de la impresora
1. Firebase → Authentication → **Users** → **Add user**.
2. Email, por ejemplo `impresora@tudominio.com`, y una contraseña propia. **No uses la del admin.**
3. Hacelo en el proyecto de pruebas y en el de producción (son proyectos distintos, cada uno con su usuario).

### 8.2 Instalar en la PC de la impresora
1. Requisitos: Node.js y la impresora instalada en Windows con el nombre `Generic / Text Only` (si se llama distinto, cambiar `PRINTER_NAME` en `printer.js`).
2. Copiar la carpeta `printer/` a la PC. Dentro de esa carpeta ejecutar una sola vez:
   ```
   npm install firebase
   ```
3. Copiar `iniciar-impresora.example.bat` como `iniciar-impresora.bat` y completar:
   ```
   set TTR_ENV=prod
   set TTR_EMAIL=impresora@tudominio.com
   set TTR_PASSWORD=la_contraseña
   ```
   (`iniciar-impresora.bat` no se sube a git porque tiene la contraseña.)
4. Ejecutar `iniciar-impresora.bat`. Debe mostrar:
   ```
   Entorno: PROD
   Sesión iniciada como impresora@...
   Esperando pedidos...
   ```

### 8.3 Probar antes de producción
1. En el `.bat` poner `set TTR_ENV=test` y agregar `set TTR_DRY_RUN=1` (muestra el ticket en pantalla y **no imprime**).
2. Con el usuario de la impresora creado en el proyecto de pruebas, desde la vista previa de `dev` tocar "reimprimir" en un pedido, o pedir el resumen de una cuenta.
3. Tiene que aparecer el ticket en la ventana del script. Sacar `TTR_DRY_RUN` para probar con papel.
4. Recién cuando funcione, pasar a `TTR_ENV=prod`.

### Si algo falla
| Mensaje | Qué pasa |
|---|---|
| `Falta TTR_ENV` / `Faltan TTR_EMAIL...` | Falta completar el `.bat` |
| `No se pudo iniciar sesión (auth/invalid-credential)` | Email o contraseña mal, o el usuario no existe **en ese proyecto** |
| `Sin acceso a /reprints` | El usuario no está iniciando sesión por email/contraseña, o las reglas no son las de este repositorio |
| Imprime pero la mesa sale como un código raro | La mesa fue borrada; el ticket usa el ID si no encuentra el nombre |

### Notas
- Esta versión muestra el **nombre de la mesa** en el ticket (la anterior mostraba el ID).
- Ya no existe la impresión automática de pedidos nuevos: ese bloque estaba comentado y se eliminó. La impresión es solo por reimpresión y resumen de cuenta, como funcionaba hasta ahora.
- Si la PC de la impresora se reinicia, hay que volver a abrir el `.bat` (se puede dejar un acceso directo en la carpeta de Inicio de Windows).

---

## Resumen de URLs

| Uso | URL |
|-----|-----|
| Admin (notebook) | `https://ttr-bar-club.vercel.app` |
| Comensal Mesa 1 | `https://ttr-bar-club.vercel.app/mesa/ID` |
| QR por mesa | Generado desde el panel admin |

---

## ¿Necesitás ayuda?

Cualquier duda con los pasos, compartí el error y lo resolvemos.
