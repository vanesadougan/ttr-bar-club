# Lista de pruebas (entorno DEV)

La rama `dev` en Vercel genera una URL de vista previa que usa el Firebase de **pruebas** (`ttr-bar-club-dev`).
Se nota porque abajo aparece el cartel naranja **MODO PRUEBAS** y el título empieza con `[PRUEBAS]`.

## Preparar el Firebase de pruebas (una vez)
1. Realtime Database creada.
2. Authentication → Sign-in method → **Anónimo: Habilitar** (y Email/contraseña habilitado).
3. Authentication → Users → crear un usuario admin (email + contraseña).
4. Realtime Database → Reglas → pegar `database.rules.json` → Publicar.
5. Datos: cargar algunos a mano desde el admin, o importar un JSON exportado de producción
   (Realtime Database → ⋮ → Importar JSON). Recomendado borrar `clientes` y `caja` de esa copia.
6. Si la base tiene mozas con PIN dentro de `/waiters`: entrar como admin una vez (migra los PIN a `/waiterPins`).
   Mirar la consola del navegador: debe decir "PIN de mozas migrados a /waiterPins".

## Qué probar (en este orden)
Marcar cada punto. Abrir la consola del navegador (F12) y fijarse que no haya errores rojos.
`permission_denied` en un camino que debería funcionar = problema de reglas: anotar la ruta exacta.

### 1. Admin (`/`)
- [ ] Login con el usuario admin. Aparece el panel con las 12 pestañas.
- [ ] Mesas: crear una. Menú: crear un plato con categoría. Cafetería: crear un ítem.
- [ ] Mozas: crear una moza con PIN y otra marcada como líder. Aparece "PIN: ••••".
- [ ] Cerrar sesión y volver a entrar.
- [ ] Entrar con un usuario que esté en `config/encargadoEmails`: solo ve Menú, Pedidos, Deudores, Caja.

### 2. Comensal (`/mesa/ID` en ventana de incógnito)
- [ ] La carta carga (platos, categorías, cafetería, kiosko).
- [ ] Hacer un pedido. Aparece en el admin (pestaña Pedidos) con notificación.
- [ ] "Llamar al mozo". Aparece la alerta en el admin.
- [ ] Pedir la cuenta eligiendo medio de pago. El pedido pasa a "billed".
- [ ] Calificar. Se guarda.
- [ ] `/menu` (carta sin mesa) carga.

### 3. Cocina (`/cocina`, incógnito)
- [ ] Ve el pedido nuevo. Pasa a "preparando" y a "entregado".

### 4. Moza (`/mozas`, incógnito)
- [ ] PIN correcto entra; PIN incorrecto muestra "PIN incorrecto".
- [ ] Tomar un pedido para una mesa.
- [ ] Cobrar el pedido (efectivo). Queda "cobrado" y aparece el movimiento en Caja del admin.
- [ ] Mandar un pedido a deudores y verlo en la pestaña Deudores del admin.
- [ ] "Gestionar roles" con el PIN de la líder: cambia el rol de una moza.

### 4b. Dividir cuenta (moza, `/mozas`)
Con la caja abierta y una mesa con pedidos ya entregados, tocar **✂️ Dividir cuenta**.
- [ ] **Por ítem:** crear a "Pepito", sumarle ¼ de una pizza y ½ de una bebida (botones +¼ +½ +⅓ +1). El total de Pepito aparece abajo.
- [ ] Elegir medio de pago (Efectivo) y tildar **Descuento 10%**: el monto se redondea a $10. Cobrar.
- [ ] En **Caja** (admin) aparece un movimiento "Mesa · Pepito (Efectivo) -10% · pago dividido" con ese monto.
- [ ] La mesa sigue abierta y muestra lo que falta. "Sin asignar" baja.
- [ ] **+ Persona con el resto** → pagar con Débito sin descuento. La mesa se cierra y la suma de lo cobrado + descuento/redondeo = total de la cuenta.
- [ ] **Partes iguales entre N:** en otra mesa, dividir entre 3. Los 3 cobros suman la cuenta (el último paga lo que falta).
- [ ] Botón **🖨️ Imprimir ticket de Pepito**: sale su ticket con sus fracciones ("¼ Pizza…") y la línea de descuento o redondeo.
- [ ] Cerrar el modal a mitad y volver a abrirlo: muestra lo ya cobrado y lo que queda.
- [ ] Con la caja cerrada, o con pedidos "pendientes/en preparación", avisa y no deja dividir.
- [ ] El stock se descontó una sola vez (Stock → ingrediente/plato).
- [ ] En el admin: Historial y Estadísticas muestran la mesa con medio de pago "Mixto" cuando se pagó con más de un medio.

### 5. Caja y stock (admin)
- [ ] Abrir caja, cobrar algo, registrar un gasto, cerrar caja. Aparece en el historial.
- [ ] Stock: un plato con receta descuenta ingredientes al cobrar.
- [ ] Compras / Proveedores: cargar una boleta y registrar el pago.

### 6. PWA (desde el celular, con la URL de vista previa)
- [ ] Se puede instalar (Chrome: "Instalar app"; iPhone: Compartir → Añadir a inicio).
- [ ] El ícono es el logo; abre en pantalla completa.
- [ ] Modo avión → muestra "Sin conexión".

### 7. Seguridad (consola del navegador en una ventana de incógnito, sin login)
Pegar en la consola de `/mesa/ID` y verificar que **falle**:
```js
// Todas deberían dar permission_denied
fetch('https://ttr-bar-club-dev-default-rtdb.firebaseio.com/caja.json').then(r=>r.status)  // 401 esperado
fetch('https://ttr-bar-club-dev-default-rtdb.firebaseio.com/clientes.json').then(r=>r.status) // 401 esperado
fetch('https://ttr-bar-club-dev-default-rtdb.firebaseio.com/waiterPins.json').then(r=>r.status) // 401 esperado
```
(sin sesión, las lecturas REST no llevan token, así que todo debe devolver 401).

## Si todo está OK
Fusionar `dev` → `main` y seguir el Paso 7 de `DEPLOY.md` en el Firebase **real** (habilitar Anónimo, entrar como admin para migrar PIN, recién ahí pegar las reglas).
