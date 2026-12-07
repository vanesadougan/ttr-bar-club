import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, set, push, onValue as fbOnValue, update, remove, get, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { getAuth, signInWithEmailAndPassword, signInAnonymously, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

// ─── FIREBASE CONFIG ───────────────────────────────
// La configuración (producción / pruebas según el dominio) vive en js/config.js
import { firebaseConfig } from "/js/config.js";

const app = initializeApp(firebaseConfig);
const db  = getDatabase(app);
const auth = getAuth(app);

// ─── HELPERS ──────────────────────────────────────
// CATS is now dynamic — loaded from Firebase DB.categories
// Default seed categories (only used to init Firebase if empty)
const DEFAULT_CATS=[
  {id:'promo',label:'Promo del día',icon:'🔥',isPromo:true},
  {id:'entrada',label:'Entradas',icon:'🥗'},
  {id:'principal',label:'Principales',icon:'🍽️'},
  {id:'postre',label:'Postres',icon:'🍰'},
  {id:'bebida',label:'Bebidas',icon:'🥤'},
];
function getCats(){
  const cats=Object.entries(DB.categories||{}).map(([k,v])=>({...v,_key:k}));
  // sort by order field, promos always first
  cats.sort((a,b)=>{
    if(a.isPromo&&!b.isPromo)return -1;
    if(!a.isPromo&&b.isPromo)return 1;
    return (a.order||0)-(b.order||0);
  });
  return cats;
}
const catOpen={};

// Local reactive state (synced from Firebase)
let DB = { dishes:{}, tables:{}, orders:{}, ratings:{}, categories:{}, alerts:{}, cancellations:{}, cafeteriaItems:{}, cafeteriaCategories:{}, ingredients:{}, waiters:{}, caja:{}, deudores:{}, kioskItems:{}, clientes:{}, proveedores:{}, compras:{} };

// Customer flow state (local only)
let C = {
  mode:'admin', adminTab:'orders', waiterStep:'select', waiterId:null, waiterName:'', waiterTableId:null, waiterOrderMode:null, waiterPersonName:'', waiterCart:{}, waiterCustDishId:null, waiterCafCustId:null, waiterMenuSection:'platos', waiterCat:null, waiterCafCat:null, waiterSearch:'', waiterPayMesa:null, waiterPayMethod:null,
  cajaModal:null, cajaGastoTipo:'proveedor', cajaGastoPm:'efectivo', cajaMonto:'', cajaDesc:'', cajaInicial:'',
  customerStep:'mesa', customerTableId:null,
  orderMode:null, customerName:'', customerNameInput:'',
  customerCat:'todos', customerMenuSection:'platos', cart:{}, custDishId:null,
  historyFilter:'hoy', survey:{items:[],ratings:{}},
  adminEditOrderKey:null,
  manualOrder:null, // {tableId, orderMode, personName, items:[]}
  kioskoOrder:null, // {personName, items:[]}
  kioskoSearch:'',
  _adjMode:{}, // stock adjustment mode per key: 'add' | 'set'
  newIng:{name:'',unit:'u',stock:'',alertAt:''}, editingIng:null,
  manualOrderSearch:'',
  editingDish:null, editingTable:null,
  newDish:{name:'',desc:'',price:'',cat:'entrada',emoji:'🍽️',customizable:false,ingredients:[],promoDiscount:0,is2x1:false,isMitadMitad:false,mitadMitadCat:'',recipe:[]},
  newCafItem:{name:'',desc:'',price:'',cat:'',emoji:'☕',customizable:false,ingredients:[],stock:null,recipe:[],promoDiscount:0,is2x1:false},
  newIngInput:'', newTypeInput:'', typePickerDishId:null, showPaymentPicker:false, newTable:{label:'',capacity:''},
  newCat:{label:'',icon:'🍽️',isPromo:false,noRating:false}, editingCat:null,
  dishSections:{promo:true,tipos:false,ings:false,receta:false,stock:false},
  // Cafetería state
  cafCat:'todos',
  editingCafItem:null, editingCafCat:null, editingKioskItem:null, editingKioskCat:null, newKioskItem:{name:'',desc:'',price:'',stock:'0',alertAt:''},
  newKioskCat:{label:'',icon:'🛍'},
  showIngForm:false,
  newCafCat:{label:'',icon:'☕',isPromo:false,noRating:false},
  newCafIngInput:'', newCafTypeInput:'',
};

function nowStr(){const n=new Date();return n.getHours().toString().padStart(2,'0')+':'+n.getMinutes().toString().padStart(2,'0');}
function typeObj(d,typeName){
  // Returns type object whether stored as string or object
  if(!typeName||!d.types)return null;
  const t=d.types.find(t=>typeof t==='string'?t===typeName:t.name===typeName);
  return t&&typeof t==='object'?t:null;
}
function typeFinalPrice(d,typeName,basePrice){
  const t=typeObj(d,typeName);
  if(!t)return basePrice;
  if(t.priceMode==='total')return Number(t.priceVal||basePrice);
  if(t.priceMode==='extra')return basePrice+Number(t.priceExtra||0);
  return basePrice;
}
function dishFinalPrice(d,qty,selectedType){
  const cat=DB.categories&&Object.entries(DB.categories).find(([k])=>k===d.cat);
  const isPromoCat=cat&&cat[1].isPromo;
  let base=d.price;
  if(selectedType) base=typeFinalPrice(d,selectedType,base);
  if(!isPromoCat)return base;
  if(d.is2x1&&qty>=2){
    const pairs=Math.floor(qty/2);
    const singles=qty%2;
    return Math.round((pairs*base+singles*base)/qty);
  }
  return d.promoDiscount>0?Math.round(base*(1-d.promoDiscount/100)):base;
}
function tableLabel(tid){const t=DB.tables[tid];return t?t.label:`Mesa ${tid}`;}
function tableOccupied(tid){return Object.values(DB.orders).some(o=>o.tableId===tid&&o.status!=='cobrado'&&o.status!=='deudor');}
function pendingCount(){return Object.values(DB.orders).filter(o=>o.status==='pending'||o.status==='preparing'||o.status==='billed').length;}
function starsHtml(avg,size){let h='';for(let i=1;i<=5;i++)h+=`<span class="${i<=Math.round(avg)?'star-lit':'star-empty'}" style="font-size:${size||14}px">${i<=Math.round(avg)?'★':'☆'}</span>`;return h;}

function updateClock(){} // clock removed from topbar

// ─── FIREBASE LISTENERS ───────────────────────────
let firstLoad = true;
let tablesLoaded = false;
let _loadedCount = 0;
const _ESSENTIAL = 10; // dishes, categories, alerts, tables, ratings, cancellations, cafeteriaItems, cafeteriaCategories, waiters, kioskItems
function _markLoaded(){
  _loadedCount++;
  if(_loadedCount >= _ESSENTIAL && firstLoad){
    firstLoad=false;
    // Re-render solo si ya pasó la bienvenida (para que la carta cargue al instante)
    if(isMenuRoute && !menuShowWelcome) render();
    else if(!isMenuRoute) render();
  }
}

// ── Listeners por nivel de acceso ──
// public: cualquier sesión (anónima incluida) · staff: admin o moza con PIN verificado · admin: solo Firebase Auth con email
// Los listeners se registran acá y se conectan recién cuando hay sesión (las reglas exigen auth).
const _GROUP_OF={_cajaEstado:'staff',alerts:'staff',clientes:'staff',deudores:'staff',ingredients:'staff',
  caja:'admin',proveedores:'admin',compras:'admin',estadisticasMensuales:'admin',cajaHistorial:'admin',config:'admin',waiterPins:'admin'};
const _lis={public:[],staff:[],admin:[]};
const _unsub={public:[],staff:[],admin:[]};
const _started={public:false,staff:false,admin:false};
const _ESSENTIAL_PATHS=new Set(['dishes','categories','tables','ratings','cancellations','cafeteriaItems','cafeteriaCategories','waiters','kioskItems','kioskCategories']);
function onValue(r,cb,opt){
  if(opt) return fbOnValue(r,cb,opt); // lecturas puntuales (onlyOnce)
  const g=_GROUP_OF[r.key]||'public';
  const l={r,cb};
  _lis[g].push(l);
  if(_started[g]) _attach(g,l);
}
function _attach(g,l){
  _unsub[g].push(fbOnValue(l.r,l.cb,err=>{
    console.warn('Sin acceso a /'+l.r.key,err&&err.code);
    if(g==='public'&&_ESSENTIAL_PATHS.has(l.r.key)) _markLoaded(); // no trabar la carga inicial
  }));
}
function startGroup(g){ if(_started[g])return; _started[g]=true; _lis[g].forEach(l=>_attach(g,l)); }
function stopGroup(g){
  _unsub[g].forEach(u=>{try{u();}catch(e){}}); _unsub[g]=[]; _started[g]=false;
  // No dejar datos sensibles en memoria al cerrar sesión
  if(g==='staff'){DB.alerts={};DB.clientes={};DB.deudores={};DB.deudoresDB={};DB.ingredients={};}
  if(g==='admin'){DB.caja={};DB.proveedores={};DB.compras={};DB.estadisticasMensuales={};DB.cajaHistorial={};DB.config=undefined;DB.waiterPins=undefined;}
}

onValue(ref(db,'dishes'),  snap=>{ DB.dishes  = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'categories'), snap=>{ DB.categories = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'alerts'), snap=>{
  const prevAlertKeys=new Set(Object.keys(DB.alerts||{}));
  const wasEmpty=prevAlertKeys.size===0;
  DB.alerts = snap.val()||{};
  if(!firstLoad && C.mode==='admin' && !wasEmpty){
    const newAlerts=Object.entries(DB.alerts).filter(([k,a])=>!prevAlertKeys.has(k)&&a.status==='pending');
    newAlerts.forEach(([,a])=>{ showNotif('alert','¡Llaman al mozo!',a.tableLabel||'Mesa'); });
    if(C.adminTab==='orders') render();
  }
});
onValue(ref(db,'tables'), snap=>{
  DB.tables = snap.val()||{};
  tablesLoaded = true;
  resolveTableRoute();
  _markLoaded();
  if(!firstLoad) render();
});
onValue(ref(db,'ratings'), snap=>{ DB.ratings = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'cancellations'), snap=>{ DB.cancellations = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'cafeteriaItems'), snap=>{ DB.cafeteriaItems = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'cafeteriaCategories'), snap=>{ DB.cafeteriaCategories = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'waiters'), snap=>{
  DB.waiters = snap.val()||{};
  _markLoaded();
  if(!firstLoad) render();
  migrateWaiterPins();
});
onValue(ref(db,'waiterPins'), snap=>{ DB.waiterPins = snap.val()||{}; migrateWaiterPins(); if(!firstLoad) render(); });
// Solo el ESTADO de la caja (abierta/cerrada): lo necesitan las mozas para cobrar. El admin recibe la caja completa por 'caja'.
onValue(ref(db,'caja/_cajaEstado'), snap=>{ if(!DB.caja)DB.caja={}; DB.caja._cajaEstado=snap.val(); if(!firstLoad) render(); });
onValue(ref(db,'caja'), snap=>{ DB.caja = snap.val()||{}; if(!firstLoad) render(); });
onValue(ref(db,'deudores'), snap=>{ DB.deudores = snap.val()||{}; DB.deudoresDB = DB.deudores; if(!firstLoad) render(); });
onValue(ref(db,'kioskItems'), snap=>{ DB.kioskItems = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'clientes'), snap=>{ DB.clientes = snap.val()||{}; if(!firstLoad) render(); });
onValue(ref(db,'proveedores'), snap=>{ DB.proveedores = snap.val()||{}; if(!firstLoad) render(); });
onValue(ref(db,'compras'), snap=>{ DB.compras = snap.val()||{}; if(!firstLoad) render(); });
onValue(ref(db,'estadisticasMensuales'), snap=>{ DB.estadisticasMensuales = snap.val()||{}; if(!firstLoad) render(); });
onValue(ref(db,'cajaHistorial'), snap=>{ DB.cajaHistorial = snap.val()||{}; if(!firstLoad) render(); });
onValue(ref(db,'config'), snap=>{ DB.config = snap.val()||{}; computeRole(); if(!firstLoad) render(); });
onValue(ref(db,'kioskCategories'), snap=>{ DB.kioskCategories = snap.val()||{}; _markLoaded(); if(!firstLoad) render(); });
onValue(ref(db,'ingredients'), snap=>{
  DB.ingredients = snap.val()||{};
  if(!firstLoad&&isAdminUser) checkIngredientStock();
  if(!firstLoad) render();
});
onValue(ref(db,'orders'), snap=>{
  const isFirstCall=Object.keys(DB.orders).length===0&&!snap.val();
  const prevKeys=new Set(Object.keys(DB.orders));
  const prevBilled=new Set(Object.entries(DB.orders).filter(([,o])=>o.status==='billed').map(([k])=>k));
  const wasEmpty=prevKeys.size===0;
  DB.orders = snap.val()||{};
  // Solo notificar si: somos admin logueado, NO es la primera carga, y había pedidos previos cargados
  if(!firstLoad && C.mode==='admin' && !wasEmpty){
    // detect new orders (excluir kiosko y deudores)
    const newOrders=Object.entries(DB.orders).filter(([k,o])=>!prevKeys.has(k)&&!o.isKiosko&&o.status!=='deudor');
    newOrders.forEach(([,o])=>{
      const label=DB.tables[o.tableId]?DB.tables[o.tableId].label:`Mesa`;
      showNotif('order','Nuevo pedido',`${label}${o.personName?' · '+o.personName:''}`);
    });
    // detect new bill requests (status changed to billed)
    Object.entries(DB.orders).forEach(([k,o])=>{
      if(o.status==='billed'&&!prevBilled.has(k)&&prevKeys.has(k)){
        const label=DB.tables[o.tableId]?DB.tables[o.tableId].label:`Mesa`;
        const pm={efectivo:'Efectivo',credito:'Créd.',debito:'Déb.',transferencia:'Transfer.',mercadopago:'Mercado Pago'};
        showNotif('bill','Piden la cuenta',`${label}${o.paymentMethod?' · '+pm[o.paymentMethod]:''}${o.personName?' · '+o.personName:''}`);
      }
    });
  }
  if(firstLoad) { /* ya lo maneja _markLoaded */ }
  if(C.mode==='admin'&&isAdminUser){
    if(!window._lastArchivar||Date.now()-window._lastArchivar>30000){
      window._lastArchivar=Date.now();
      archivarPedidosViejos();
    }
  }
  if(C.mode==='admin'&&isAdminUser) limpiarAlertsViejas();
  if(isCocinaRoute){ render(); return; }
  if(C.mode==='admin' && C.adminTab==='orders' && !wasEmpty && Object.keys(DB.orders).length > prevKeys.size){
    render(); highlightNewOrder();
  } else {
    render();
  }
});

function highlightNewOrder(){
  setTimeout(()=>{
    const cards=document.querySelectorAll('.order-card');
    if(cards.length>0) cards[0].classList.add('new-order-pulse');
  },100);
}

// ─── NOTIFICATION SYSTEM ──────────────────────────
function playSound(type){
  try{
    const ctx=new (window.AudioContext||window.webkitAudioContext)();
    const o=ctx.createOscillator();
    const g=ctx.createGain();
    o.connect(g);g.connect(ctx.destination);
    if(type==='order'){
      // Two rising tones — new order
      o.frequency.setValueAtTime(520,ctx.currentTime);
      o.frequency.setValueAtTime(780,ctx.currentTime+0.12);
      g.gain.setValueAtTime(0.4,ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.4);
      o.start(ctx.currentTime);o.stop(ctx.currentTime+0.4);
    } else if(type==='bill'){
      // Three descending tones — bill request
      o.frequency.setValueAtTime(880,ctx.currentTime);
      o.frequency.setValueAtTime(660,ctx.currentTime+0.15);
      o.frequency.setValueAtTime(440,ctx.currentTime+0.30);
      g.gain.setValueAtTime(0.35,ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.55);
      o.start(ctx.currentTime);o.stop(ctx.currentTime+0.55);
    } else if(type==='alert'){
      // Urgent repeated beep — llamar al mozo
      [0,0.18,0.36].forEach(t=>{
        const o2=ctx.createOscillator();
        const g2=ctx.createGain();
        o2.connect(g2);g2.connect(ctx.destination);
        o2.frequency.value=960;
        g2.gain.setValueAtTime(0.35,ctx.currentTime+t);
        g2.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+t+0.12);
        o2.start(ctx.currentTime+t);o2.stop(ctx.currentTime+t+0.14);
      });
    }
  }catch(e){}
}

function showNotif(type, title, sub){
  if(C.mode!=='admin') return; // only for admin
  const container=document.getElementById('notif-container');
  if(!container) return;
  const el=document.createElement('div');
  const icons={order:'🍽️',bill:'💳',alert:'🛎'};
  el.className=`notif notif-${type}`;
  el.innerHTML=`<div class="notif-icon">${icons[type]||'🔔'}</div><div class="notif-body"><div class="notif-title">${title}</div>${sub?`<div class="notif-sub">${sub}</div>`:''}</div><div style="font-size:16px;opacity:0.5;margin-left:4px">×</div>`;
  el.onclick=()=>dismissNotif(el);
  container.appendChild(el);
  playSound(type);
  setTimeout(()=>dismissNotif(el), 6000);
}

function dismissNotif(el){
  if(!el.parentNode) return;
  el.classList.add('hiding');
  setTimeout(()=>el.parentNode&&el.parentNode.removeChild(el),400);
}

// ─── ROUTING: detect /mesa/:id in URL ─────────────
let isCustomerRoute = false;
let pendingTableId = null; // store URL param until tables are loaded

let isWaiterRoute = false;
let isMenuRoute = false;
let isCocinaRoute = false;
let menuShowWelcome = true;
function initRoute(){
  const path = window.location.pathname;
  if(path==='/mozas'||path==='/mozas/'){
    isWaiterRoute = true;
    C.mode='waiter';
    document.getElementById('modetabs').style.display='none';
    render();
    return;
  }
  if(path==='/cocina'||path==='/cocina/'){
    isCocinaRoute = true;
    C.mode='cocina';
    document.getElementById('modetabs').style.display='none';
    render();
    return;
  }
  if(path==='/menu'||path==='/menu/'){
    isMenuRoute = true;
    C.mode='customer';
    C.customerStep='menu';
    C.orderMode='general';
    C.customerTableId=null;
    document.getElementById('modetabs').style.display='none';
    render();
    return;
  }
  const m = path.match(/\/mesa\/(.+)/);
  if(m){
    isCustomerRoute = true;
    C.mode='customer';
    pendingTableId = m[1];
    document.getElementById('modetabs').style.display='none';
    resolveTableRoute();
  }
}

function resolveTableRoute(){
  if(!pendingTableId) return;
  if(Object.keys(DB.tables).length === 0) return; // wait for tables to load
  const found = Object.entries(DB.tables).find(([k,v])=>k===pendingTableId||v.label===pendingTableId);
  if(found){
    C.customerTableId=found[0];
    C.orderMode='individual';
    C.customerNameInput='';
    initCustomerCat();
    C.customerStep='nameInput';
    pendingTableId=null; // resolved
  }
}

// ─── AUTH STATE ───────────────────────────────────
// Todos entran con sesión anónima (comensales, cocina, mozas). Solo el admin/encargado
// entra con email+contraseña; currentUser/isAdminUser representan SOLO a ese caso.
// Las mozas pasan a "staff" al verificar su PIN contra las reglas (ver verifyWaiterPin).
let currentUser = null;
let isAdminUser = false;
let isStaffUser = false;

// Sin config cargada → rol restrictivo (encargado) hasta saber si el email figura como encargado.
function computeRole(){
  if(!currentUser){ C.role=null; return; }
  if(DB.config===undefined){ C.role='encargado'; return; }
  const encargadoEmails=(DB.config.encargadoEmails||[]);
  C.role=encargadoEmails.includes(currentUser.email?.toLowerCase())?'encargado':'admin';
}

onAuthStateChanged(auth, user => {
  if(!user){
    // Sesión cerrada: soltar accesos privilegiados y volver a entrar como anónimo
    currentUser=null; isAdminUser=false; isStaffUser=false;
    stopGroup('staff'); stopGroup('admin');
    computeRole();
    signInAnonymously(auth).catch(e=>{
      console.error('No se pudo iniciar sesión anónima. ¿Está habilitado "Anónimo" en Firebase Authentication?',e);
      startGroup('public'); // con reglas abiertas la app sigue funcionando
      render();
    });
    return;
  }
  startGroup('public');
  if(!user.isAnonymous){
    currentUser=user; isAdminUser=true; isStaffUser=true;
    startGroup('staff'); startGroup('admin');
    computeRole();
    seedCategoriesIfEmpty();
  } else {
    currentUser=null;
    if(isAdminUser){ isAdminUser=false; isStaffUser=false; stopGroup('staff'); stopGroup('admin'); }
    computeRole();
  }
  render();
});

// Moza: la contraseña es el PIN. Se escribe staff/<uid> y las reglas solo lo aceptan si
// waiterPins/<pin> apunta a esa moza. Se prueba con cada moza hasta que una coincida.
async function verifyWaiterPin(pin){
  const uid=auth.currentUser?.uid;
  if(!uid) return null;
  for(const [k,w] of Object.entries(DB.waiters||{})){
    if(w.pin!==undefined&&String(w.pin)!==pin) continue; // datos aún sin migrar: descartar localmente
    try{
      await set(ref(db,'staff/'+uid),{pin,waiterKey:k});
      isStaffUser=true; startGroup('staff');
      return {...w,_key:k};
    }catch(e){ /* PIN no corresponde a esta moza */ }
  }
  return null;
}

// Verificación local de PIN de moza líder (solo panel admin, que puede leer /waiterPins).
function leaderByPin(pin){
  const k=DB.waiterPins&&DB.waiterPins[pin];
  const w=k&&DB.waiters&&DB.waiters[k];
  if(w&&w.isLeader) return {...w,_key:k};
  // datos aún sin migrar (PIN dentro de /waiters)
  const legacy=Object.entries(DB.waiters||{}).find(([,x])=>x.isLeader&&x.pin!==undefined&&String(x.pin)===String(pin));
  return legacy?{...legacy[1],_key:legacy[0]}:null;
}
function waiterPinOf(key){
  const e=Object.entries(DB.waiterPins||{}).find(([,k])=>k===key);
  return e?e[0]:null;
}

// Migración única (la ejecuta el admin al entrar): los PIN salen de /waiters (legible por todos)
// y pasan a /waiterPins/<pin> = <waiterKey> (ilegible salvo para el admin).
let _migratingPins=false;
async function migrateWaiterPins(){
  if(!isAdminUser||_migratingPins||DB.waiterPins===undefined) return;
  const pend=Object.entries(DB.waiters||{}).filter(([,w])=>w&&w.pin!==undefined);
  if(!pend.length) return;
  _migratingPins=true;
  try{
    for(const [k,w] of pend){
      const pin=String(w.pin);
      if(!/^\d{4}$/.test(pin)) continue;                       // PIN inválido: se deja para revisarlo a mano
      if(!DB.waiterPins[pin]) await set(ref(db,'waiterPins/'+pin),k);
      else if(DB.waiterPins[pin]!==k){ console.warn('PIN duplicado, no se migra:',w.name); continue; }
      await update(ref(db,'waiters/'+k),{pin:null});
    }
    console.log('PIN de mozas migrados a /waiterPins');
  }catch(e){ console.warn('Migración de PIN falló',e); }
  _migratingPins=false;
}

// ─── RENDER ───────────────────────────────────────
function render(){
  // Save cat-tabs scroll position before re-render
  const _catScroll=C._catScrollReset?0:(document.querySelector('.cat-tabs')?.scrollLeft||0);
  C._catScrollReset=false;
  updateClock();
  updateTopbarCart();
  // If customer route, skip auth entirely
  if(isMenuRoute){ if(menuShowWelcome){ renderMenuWelcome(document.getElementById('main-content')); } else { renderMenuOnly(document.getElementById('main-content')); } return; }
  if(isCocinaRoute){ renderCocina(document.getElementById('main-content')); return; }
  if(isCustomerRoute){
    const _prevStep=C._prevCustomerStep;
    renderCustomer();
    if(C.customerStep!==_prevStep) window.scrollTo(0,0);
    else scrollActiveCat();
    C._prevCustomerStep=C.customerStep;
    return;
  }
  // Admin requires login
  if(C.mode==='admin' && !currentUser){ renderLogin(); return; }
  const tabAdmin=document.getElementById('tab-admin');
  const tabCust=document.getElementById('tab-customer');
  if(tabAdmin) tabAdmin.classList.toggle('active',C.mode==='admin');
  if(tabCust)  tabCust.classList.toggle('active',C.mode==='customer');
  if(C.mode==='admin')renderAdmin();
  else if(C.mode==='waiter')renderWaiterMode();
  else renderCustomer();
  // Restore cat-tabs scroll position
  if(_catScroll>0){const el=document.querySelector('.cat-tabs');if(el)el.scrollLeft=_catScroll;}
}

function setMode(m){
  C.mode=m;
  if(m==='customer'){ C.customerStep='mesa';C.cart={};C.survey={items:[],ratings:{}}; }
  render();
}

// ─── LOGIN SCREEN ─────────────────────────────────
function renderLogin(){
  const mc=document.getElementById('main-content');
  // hide modetabs while not logged in
  document.getElementById('modetabs').style.display='none';
  mc.innerHTML=`
    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:calc(100vh - 56px);padding:2rem">
      <div style="background:#fff;border:0.5px solid #e5e7eb;border-radius:16px;padding:2rem 2rem;width:100%;max-width:360px">
        <div style="text-align:center;margin-bottom:1.5rem">
          <div style="font-family:'Playfair Display',serif;font-size:22px;color:#1a1a2e">Panel <span style="color:#e94560">Administrador</span></div>
          <div style="font-size:13px;color:#6b7280;margin-top:4px">Ingresá con tu cuenta para continuar</div>
        </div>
        <div id="login-error" style="display:none;background:#fef2f2;border:0.5px solid #fca5a5;border-radius:8px;padding:8px 12px;font-size:13px;color:#b91c1c;margin-bottom:12px;text-align:center"></div>
        <div style="margin-bottom:10px">
          <label style="font-size:13px;color:#6b7280;display:block;margin-bottom:4px">Email</label>
          <input id="login-email" type="email" placeholder="tu@email.com" style="width:100%;padding:10px 12px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:14px;font-family:inherit;outline:none;background:#f8f7f4;color:#1a1a2e" onkeydown="if(event.key==='Enter')doLogin()">
        </div>
        <div style="margin-bottom:1.25rem">
          <label style="font-size:13px;color:#6b7280;display:block;margin-bottom:4px">Contraseña</label>
          <input id="login-pass" type="password" placeholder="••••••••" style="width:100%;padding:10px 12px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:14px;font-family:inherit;outline:none;background:#f8f7f4;color:#1a1a2e" onkeydown="if(event.key==='Enter')doLogin()">
        </div>
        <button onclick="doLogin()" id="login-btn" style="width:100%;padding:11px;background:#e94560;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:500;cursor:pointer;font-family:inherit">Entrar</button>
      </div>
      <div style="margin-top:1.5rem;font-size:12px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div>
    </div>`;
  setTimeout(()=>{ const el=document.getElementById('login-email'); if(el) el.focus(); },50);
}

window.doLogin=async()=>{
  const email=document.getElementById('login-email').value.trim();
  const pass=document.getElementById('login-pass').value;
  const btn=document.getElementById('login-btn');
  const err=document.getElementById('login-error');
  if(!email||!pass){ err.style.display='block'; err.textContent='Completá email y contraseña'; return; }
  btn.textContent='Entrando...'; btn.disabled=true;
  try{
    await signInWithEmailAndPassword(auth, email, pass);
    // El rol (admin/encargado) lo resuelve computeRole() desde onAuthStateChanged
    document.getElementById('modetabs').style.display='flex';
  } catch(e){
    btn.textContent='Entrar'; btn.disabled=false;
    err.style.display='block';
    err.textContent=e.code==='auth/wrong-password'||e.code==='auth/invalid-credential'?'Email o contraseña incorrectos':'Error al iniciar sesión. Intentá de nuevo.';
  }
};

// ══════════════════════════════════════════════════
// ADMIN
// ══════════════════════════════════════════════════
function renderAdmin(){
  showLogoutBtn(true);
  const mc=document.getElementById('main-content');
  const pc=pendingCount();
  const isEncargado=C.role==='encargado';

  // ── Nivel 1: pestañas principales ──
  const allMainTabs=['tables','mozas','menu','orders','history','deudores','caja','stock','clientes','proveedores','compras','estadisticas'];
  const encargadoTabs=['menu','orders','deudores','caja'];
  const mainTabs=isEncargado?encargadoTabs:allMainTabs;
  const mainLabels={
    tables:'🪑 Mesas',
    mozas:'👩 Mozas',
    menu:'🍽 Menú',
    orders:`📋 Pedidos${pc>0?` <span class="badge">${pc}</span>`:''}`,
    history:'📜 Historial',
    deudores:`💳 Deudores${(()=>{const names=new Set(Object.values(DB.orders).filter(o=>o.status==='deudor').map(o=>(o.deudorNombre||o.personName||'?').trim()));return names.size>0?` <span class="badge">${names.size}</span>`:''})()}`,
    caja:'💰 Caja',
    stock:'📦 Stock',
    ratings:'⭐ Calificaciones',
    clientes:'👥 Clientes',
    proveedores:'🏭 Proveedores',
    compras:`🛒 Compras${(()=>{const n=new Set(Object.values(DB.compras||{}).filter(c=>c.estado==='pendiente'||(c.estado!=='pagado'&&(c.saldoPendiente==null||c.saldoPendiente>0))).map(c=>c.proveedorKey||c.proveedorNombre||'?')).size;return n>0?` <span class="badge">${n}</span>`:''})()}`,
    estadisticas:'📊 Estadísticas'
  };
  // Determinar tab activo de nivel 1
  const dishTabs=['dishes','cafeteria','kiosko'];
  const activeMainRaw=dishTabs.includes(C.adminTab)?'menu':C.adminTab==='mozas'?'mozas':C.adminTab==='caja'?'caja':C.adminTab==='deudores'?'deudores':
    C.adminTab==='stock_tab'?'stock':C.adminTab;
  // Si encargado está en tab no permitida, redirigir a orders
  const activeMain=(isEncargado&&!encargadoTabs.includes(activeMainRaw))?'orders':activeMainRaw;
  if(activeMain!==activeMainRaw)C.adminTab='orders';

  let h=`<div class="content">`;

  // ── Mobile topbar + drawer ──
  const drawerItems=mainTabs.map(t=>{
    const a=activeMain===t;
    return `<button onclick="adminMainTab('${t}');closeAdminDrawer()" style="display:flex;align-items:center;gap:12px;padding:14px 20px;border:none;background:${a?'#fff5f7':'transparent'};color:${a?'var(--accent)':'var(--text)'};font-size:15px;font-weight:${a?'600':'400'};cursor:pointer;font-family:inherit;text-align:left;border-left:3px solid ${a?'var(--accent)':'transparent'}">${mainLabels[t]}</button>`;
  }).join('');

  h+=`<div class="admin-drawer-overlay" id="admin-drawer-overlay" onclick="closeAdminDrawer()"></div>
  <div class="admin-drawer" id="admin-drawer">
    <div style="padding:18px 20px;border-bottom:0.5px solid var(--border);display:flex;align-items:center;justify-content:space-between">
      <span style="font-size:17px;font-weight:700;color:var(--text)">TTR Bar Club</span>
      <button onclick="closeAdminDrawer()" style="border:none;background:none;font-size:22px;cursor:pointer;color:var(--muted);padding:0">✕</button>
    </div>
    <div style="display:flex;flex-direction:column;padding:8px 0;flex:1">${drawerItems}</div>
    <div style="padding:16px 20px;border-top:0.5px solid var(--border)">
      <button onclick="doLogout()" style="width:100%;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:transparent;color:var(--muted);font-size:14px;cursor:pointer;font-family:inherit">🚪 Cerrar sesión</button>
    </div>
  </div>
  <div class="admin-mobile-bar">
    <button onclick="openAdminDrawer()" style="border:none;background:none;font-size:24px;cursor:pointer;color:var(--text);padding:0;line-height:1;width:36px;height:36px;display:flex;align-items:center;justify-content:center">☰</button>
    <span class="admin-mobile-title">${(mainLabels[activeMain]||activeMain).replace(/<[^>]+>/g,'')}</span>
    ${pc>0&&activeMain==='orders'?`<span style="background:var(--accent);color:#fff;border-radius:12px;padding:2px 8px;font-size:12px;font-weight:700">${pc}</span>`:'<span style="width:36px"></span>'}
  </div>`;

  // Barra nivel 1 (desktop)
  h+=`<div class="admin-tabs-bar" style="display:flex;gap:4px;margin-bottom:0;border-bottom:0.5px solid var(--border);padding-bottom:0;flex-wrap:wrap">`;
  mainTabs.forEach(t=>{
    const a=activeMain===t;
    h+=`<button onclick="adminMainTab('${t}')" style="padding:8px 16px;border-radius:0;border:none;border-bottom:2px solid ${a?'var(--accent)':'transparent'};cursor:pointer;font-family:inherit;font-size:14px;font-weight:${a?'600':'400'};background:transparent;color:${a?'var(--text)':'var(--muted)'};margin-bottom:-1px">${mainLabels[t]}</button>`;
  });
  h+=`</div>`;

  // ── Nivel 2: sub-nav de Menú ──
  if(activeMain==='menu'){
    const menuSub=C.adminTab==='cafeteria'?'cafeteria':C.adminTab==='kiosko'?'kiosko':'dishes';
    h+=`<div style="display:flex;gap:4px;padding:8px 0 0;margin-bottom:1rem;border-bottom:0.5px solid var(--border)">`;
    h+=`<button onclick="adminTab('dishes')" style="padding:6px 14px;border-radius:0;border:none;border-bottom:2px solid ${menuSub==='dishes'?'var(--brand)':'transparent'};cursor:pointer;font-family:inherit;font-size:13px;font-weight:${menuSub==='dishes'?'600':'400'};background:transparent;color:${menuSub==='dishes'?'var(--brand)':'var(--muted)'};margin-bottom:-1px">🍽 Platos</button>`;
    h+=`<button onclick="adminTab('cafeteria')" style="padding:6px 14px;border-radius:0;border:none;border-bottom:2px solid ${menuSub==='cafeteria'?'var(--brand)':'transparent'};cursor:pointer;font-family:inherit;font-size:13px;font-weight:${menuSub==='cafeteria'?'600':'400'};background:transparent;color:${menuSub==='cafeteria'?'var(--brand)':'var(--muted)'};margin-bottom:-1px">☕ Cafetería</button>`;
    h+=`<button onclick="adminTab('kiosko')" style="padding:6px 14px;border-radius:0;border:none;border-bottom:2px solid ${menuSub==='kiosko'?'var(--brand)':'transparent'};cursor:pointer;font-family:inherit;font-size:13px;font-weight:${menuSub==='kiosko'?'600':'400'};background:transparent;color:${menuSub==='kiosko'?'var(--brand)':'var(--muted)'};margin-bottom:-1px">🏪 Kiosko</button>`;
    h+=`<button onclick="downloadCartaExcel()" title="Descargar los platos y la cafetería en Excel" style="margin-left:auto;padding:6px 12px;border-radius:8px;border:0.5px solid #059669;background:#ecfdf5;color:#065f46;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;margin-bottom:4px">📥 Descargar carta (Excel)</button>`;
    h+=`</div>`;
  } else {
    h+=`<div style="margin-bottom:1.25rem"></div>`;
  }

  // ── Contenido ──
  h+=`<div id="admin-content" style="padding-top:0">`;
  if(activeMain==='tables') h+=renderTablesTab();
  else if(activeMain==='menu') h+=(C.adminTab==='cafeteria'?renderCafeteriaTab():C.adminTab==='kiosko'?renderKioskoTab():renderDishesTab());
  else if(activeMain==='stock') h+=renderStockTab();
  else if(activeMain==='orders') h+=renderOrdersTab();
  else if(activeMain==='history') h+=renderHistoryTab();
  else if(activeMain==='ratings') h+=renderRatingsTab();
  else if(activeMain==='mozas') h+=renderWaitersAdminTab();
  else if(activeMain==='caja') h+=renderCajaTab();
  else if(activeMain==='deudores') h+=renderDeudoresTab();
  else if(activeMain==='clientes') h+=renderClientesTab();
  else if(activeMain==='proveedores') h+=renderProveedoresTab();
  else if(activeMain==='compras') h+=renderComprasTab();
  else if(activeMain==='estadisticas') h+=renderEstadisticasTab();

  h+=`</div></div>`;
  mc.innerHTML=h;
  // Aplicar padding-top en mobile para la barra fija
  if(window.innerWidth<=480){
    const ac=document.getElementById('admin-content');
    if(ac)ac.style.paddingTop='60px';
  }
  const inp=document.getElementById('ing-input');
  if(inp)inp.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addIngredient();}});
  if(C.manualOrder)updateManualSearch();
  if(C.kioskoOrder)updateKioskoSearch();
  if(C.adminEditOrderKey)updateEditOrderSearch();
}
window.openAdminDrawer=()=>{
  document.getElementById('admin-drawer')?.classList.add('open');
  document.getElementById('admin-drawer-overlay')?.classList.add('open');
  document.body.style.overflow='hidden';
};
window.closeAdminDrawer=()=>{
  document.getElementById('admin-drawer')?.classList.remove('open');
  document.getElementById('admin-drawer-overlay')?.classList.remove('open');
  document.body.style.overflow='';
};
window.doLogout=async()=>{
  await signOut(auth); // onAuthStateChanged limpia permisos y abre sesión anónima
  C.role=null;
  render();
};
window.adminMainTab=t=>{
  if(t==='menu'){C.adminTab=['cafeteria','kiosko'].includes(C.adminTab)?C.adminTab:'dishes';}
  else if(t==='stock'){C.adminTab='stock_tab';}
  else if(t==='mozas'){C.adminTab='mozas';}
  else if(t==='caja'){C.adminTab='caja';}
  else if(t==='deudores'){C.adminTab='deudores';}
  else{C.adminTab=t;}
  render();
};
window.adminTab=t=>{C.adminTab=t;render();};

// ── CARTA EN EXCEL ────────────────────────────────
// Genera un .xlsx con los platos y la cafetería (precios finales, variantes, promos) para pasárselo
// a quien diseña la carta. No incluye datos internos (stock, recetas, costos).
// <carta-pure>
const CARTA_COLS=['Categoría','Nombre','Descripción','Precio','Variantes','Ingredientes','Promo','Precio promo','Visible en la app','Disponible hoy'];
function cartaBuildSheets(dishes,dishCats,cafItems,cafCats){
  const fmt=n=>'$'+String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g,'.');
  const build=(itemsObj,cats)=>{
    const order={}; cats.forEach((c,i)=>{order[c._key]=i;});
    const catOf=k=>cats.find(c=>c._key===k);
    const list=Object.entries(itemsObj||{}).map(([k,d])=>({...d,_key:k})).filter(d=>d&&d.name);
    list.sort((a,b)=>{
      const oa=order[a.cat]!=null?order[a.cat]:9999, ob=order[b.cat]!=null?order[b.cat]:9999;
      return oa-ob||String(a.name).localeCompare(String(b.name),'es');
    });
    return list.map(d=>{
      const cat=catOf(d.cat); const base=Number(d.price)||0; const isPromoCat=!!(cat&&cat.isPromo);
      // Variantes: nombre y, si cambia el precio, el precio final de esa variante
      const variantes=(d.types||[]).map(t=>typeof t==='string'?{name:t}:t).filter(t=>t&&t.name).map(t=>{
        const p=typeFinalPrice(d,t.name,base);
        return p!==base?`${t.name} (${fmt(p)})`:t.name;
      }).join(' · ');
      // Promo
      let promo='', precioPromo='';
      if(isPromoCat||d.is2x1||d.promoDiscount>0||d.isMitadMitad||d.isPromoSlots){
        if(d.is2x1) promo='2x1';
        else if(d.promoDiscount>0){promo=d.promoDiscount+'% OFF'; precioPromo=Math.round(base*(1-d.promoDiscount/100));}
        else if(d.isMitadMitad){const mc=catOf(d.mitadMitadCat); promo='Mitad y mitad'+(mc?' ('+mc.label+')':'');}
        else if(d.isPromoSlots&&(d.promoSlots||[]).length){
          promo='Combo: '+d.promoSlots.map(s=>{const sc=catOf(s.cat);return (s.qty||1)+'× '+(sc?sc.label:'ítem');}).join(' + ');
        }
        else if(isPromoCat) promo='Promo del día';
      }
      return [
        cat?cat.label:'Sin categoría',
        String(d.name).trim(),
        String(d.desc||'').trim(),
        base,
        variantes,
        (d.ingredients||[]).join(', '),
        promo,
        precioPromo,
        d.oculto?'No':'Sí',
        d.unavailable?'Sin stock':'Sí'
      ];
    });
  };
  return {platos:build(dishes,dishCats),cafeteria:build(cafItems,cafCats)};
}
// </carta-pure>

window.downloadCartaExcel=()=>{
  if(typeof XLSX==='undefined'){alert('No se pudo cargar la librería de Excel. Revisá la conexión y recargá la página.');return;}
  const {platos,cafeteria}=cartaBuildSheets(DB.dishes,getCats(),DB.cafeteriaItems,getCafCats());
  if(!platos.length&&!cafeteria.length){alert('Todavía no hay platos ni ítems de cafetería cargados.');return;}
  const wb=XLSX.utils.book_new();
  const addSheet=(name,rows)=>{
    const ws=XLSX.utils.aoa_to_sheet([CARTA_COLS,...rows]);
    ws['!cols']=[{wch:20},{wch:34},{wch:56},{wch:12},{wch:34},{wch:40},{wch:30},{wch:13},{wch:16},{wch:14}];
    // Precios como número con formato $ (así se pueden ordenar y sumar en Excel)
    for(let r=1;r<=rows.length;r++){
      for(const c of [3,7]){
        const cell=ws[XLSX.utils.encode_cell({r,c})];
        if(cell&&cell.t==='n')cell.z='"$"#,##0';
      }
    }
    ws['!autofilter']={ref:XLSX.utils.encode_range({s:{r:0,c:0},e:{r:rows.length,c:CARTA_COLS.length-1}})};
    XLSX.utils.book_append_sheet(wb,ws,name);
  };
  addSheet('Platos',platos);
  addSheet('Cafetería',cafeteria);
  const hoy=new Date().toISOString().slice(0,10);
  XLSX.writeFile(wb,`Carta_TTR_Bar_Club_${hoy}.xlsx`);
};

// ── ADMIN: GESTIÓN DE MOZAS ───────────────────────
function renderWaitersAdminTab(){
  const isEncargado=C.role==='encargado';
  const waiters=Object.entries(DB.waiters||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.name||'').localeCompare(b.name||''));
  const fw=C.editingWaiter||C.newWaiter||{name:'',pin:''};
  let formH='<div class="card"><div class="card-title">'+(C.editingWaiter?'✏️ Editar moza/mozo':'+ Agregar moza/mozo')+'</div>';
  formH+='<div class="form-group"><label>Nombre</label><input placeholder="Ej: María, Juan..." value="'+(fw.name||'')+'" oninput="uWaiter(\'name\',this.value)"></div>';
  formH+='<div class="form-group"><label>PIN <span style="font-size:11px;font-weight:400;color:var(--muted)">(4 dígitos)</span></label><input type="password" maxlength="4" placeholder="'+(C.editingWaiter&&(fw.pin!==undefined||waiterPinOf(C.editingWaiter._key))?'Dejá vacío para no cambiar':'Ej: 1234')+'" value="" oninput="uWaiter(\'pin\',this.value.replace(/\\D/g,\'\').slice(0,4))"><div style="font-size:11px;color:var(--muted);margin-top:3px">'+(C.editingWaiter&&(fw.pin!==undefined||waiterPinOf(C.editingWaiter._key))?'El PIN actual está guardado. Solo completá si querés cambiarlo.':'')+'</div></div>';
  formH+=`<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg);border-radius:8px;border:0.5px solid var(--border);margin-bottom:12px;cursor:pointer" onclick="toggleWaiterLeader()"><label class="toggle-switch" style="pointer-events:none"><input type="checkbox" ${fw.isLeader?'checked':''} style="pointer-events:none"><span class="toggle-slider"></span></label><div><div style="font-size:13px;font-weight:600">⭐ Moza líder</div><div style="font-size:11px;color:var(--muted)">Puede eliminar deudas y cambiar roles</div></div></div>`;
  formH+='<div style="display:flex;gap:8px"><button class="btn btn-primary" onclick="'+(C.editingWaiter?'saveEditWaiter()':'addWaiter()') +'">'+(C.editingWaiter?'Guardar':'Agregar')+'</button>'+(C.editingWaiter?'<button class="btn btn-ghost" onclick="cancelEditWaiter()">Cancelar</button>':'')+'</div></div>';
  let listH='<div class="card"><div class="card-title">Mozas/Mozos ('+waiters.length+')</div><div style="display:flex;flex-direction:column;gap:8px">';
  if(waiters.length===0){listH+='<div class="empty-state">No hay mozas/mozos cargados</div>';}
  waiters.forEach(w=>{
    const leaderBadge=w.isLeader?`<span style="font-size:10px;background:#fef9c3;color:#854d0e;padding:1px 6px;border-radius:4px;font-weight:600">⭐ Líder</span>`:'';
    listH+=`<div style="display:flex;align-items:center;gap:10px;padding:10px;background:var(--bg);border-radius:8px;border:0.5px solid ${w.isLeader?'#fcd34d':'var(--border)'}"><div style="width:36px;height:36px;border-radius:50%;background:${w.isLeader?'#d97706':'var(--brand)'};color:#fff;display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:600;flex-shrink:0">${(w.name||'?')[0].toUpperCase()}</div><div style="flex:1"><div style="display:flex;align-items:center;gap:6px;font-size:14px;font-weight:500">${w.name}${leaderBadge}</div><div style="font-size:11px;color:var(--muted)">PIN: ${(w.pin||waiterPinOf(w._key))?'••••':'sin PIN'}</div></div><div class="row-btns"><button class="btn btn-ghost btn-sm" onclick="editWaiter('${w._key}')">✏️</button><button class="btn btn-danger btn-sm" onclick="deleteWaiter('${w._key}')">✕</button></div></div>`;
  });
  listH+='</div></div>';

  // Sección encargados (solo admin full)
  if(!isEncargado){
    const encargadoEmails=DB.config?.encargadoEmails||[];
    listH+=`<div class="card" style="margin-top:1rem">
      <div class="card-title">🔑 Encargados</div>
      <div style="font-size:12px;color:var(--muted);margin-bottom:10px">Los encargados acceden con usuario y contraseña (Firebase Auth) y solo ven: Menú, Pedidos, Deudores, Caja.</div>
      ${encargadoEmails.length===0?'<div style="font-size:13px;color:var(--muted);padding:8px 0">Sin encargados configurados</div>':''}
      ${encargadoEmails.map((email,i)=>`<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:var(--bg);border-radius:8px;border:0.5px solid var(--border);margin-bottom:6px">
        <span style="font-size:13px">🔑 ${email}</span>
        <button onclick="removeEncargado(${i})" style="padding:3px 8px;border-radius:5px;border:none;background:#fee2e2;color:#b91c1c;font-size:11px;cursor:pointer;font-family:inherit">✕ Quitar</button>
      </div>`).join('')}
      <div style="display:flex;gap:8px;margin-top:10px">
        <input id="encargado-email" type="email" placeholder="email@encargado.com" style="flex:1;padding:8px 10px;border:0.5px solid var(--border);border-radius:8px;font-size:13px;font-family:inherit">
        <button onclick="addEncargado()" style="padding:8px 14px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">Agregar</button>
      </div>
      <div style="font-size:11px;color:var(--muted);margin-top:6px">⚠️ El encargado debe tener cuenta creada en Firebase Authentication con ese email.</div>
    </div>`;
  }

  return`<div class="admin-grid">${formH}${listH}</div>`;
}
window.toggleWaiterLeader=()=>{const o=C.editingWaiter||(C.newWaiter=C.newWaiter||{name:'',pin:''});o.isLeader=!o.isLeader;render();};
window.uWaiter=(field,val)=>{const o=C.editingWaiter||(C.newWaiter=C.newWaiter||{name:'',pin:''});o[field]=val;};
window.addPromoSlot=()=>{const f=C.editingDish||C.newDish;if(!f)return;if(!f.promoSlots)f.promoSlots=[];f.promoSlots.push({qty:1,cat:'',items:[]});renderOrModal();};
window.removePromoSlot=(i)=>{const f=C.editingDish||C.newDish;if(!f||!f.promoSlots)return;f.promoSlots.splice(i,1);renderOrModal();};
window.updatePromoSlot=(i,field,val)=>{const f=C.editingDish||C.newDish;if(!f||!f.promoSlots)return;f.promoSlots[i][field]=val;renderOrModal();};
window.togglePromoSlotItem=(si,dishKey)=>{
  const f=C.editingDish||C.newDish;if(!f||!f.promoSlots)return;
  const slot=f.promoSlots[si];if(!slot)return;
  if(!slot.items)slot.items=[];
  const idx=slot.items.indexOf(dishKey);
  if(idx>=0)slot.items.splice(idx,1);else slot.items.push(dishKey);
  renderOrModal();
};
window.addWaiter=async()=>{
  const d=C.newWaiter||{};
  if(!d.name||!d.name.trim()){alert('Ingresá el nombre');return;}
  if(!d.pin||String(d.pin).length!==4){alert('Ingresá un PIN de 4 dígitos');return;}
  const pin=String(d.pin);
  if(DB.waiterPins&&DB.waiterPins[pin]){alert('Ese PIN ya lo usa otra moza/mozo. Elegí otro.');return;}
  const r=push(ref(db,'waiters'),{name:d.name.trim(),isLeader:!!d.isLeader});
  await set(ref(db,'waiterPins/'+pin),r.key); // el PIN vive aparte, no legible por comensales/mozas
  C.newWaiter={name:'',pin:''};render();
};
window.editWaiter=key=>{C.editingWaiter={...DB.waiters[key],_key:key};render();};
window.saveEditWaiter=async()=>{
  const {_key,pin:typedPin,...data}=C.editingWaiter; // el PIN nunca se guarda dentro de /waiters
  const oldPin=waiterPinOf(_key);
  const newPin=typedPin?String(typedPin):'';
  if(newPin&&newPin.length!==4){alert('El PIN debe tener exactamente 4 dígitos');return;}
  if(!newPin&&!oldPin&&DB.waiters[_key]?.pin===undefined){alert('Ingresá un PIN de 4 dígitos');return;}
  if(newPin&&DB.waiterPins&&DB.waiterPins[newPin]&&DB.waiterPins[newPin]!==_key){alert('Ese PIN ya lo usa otra moza/mozo. Elegí otro.');return;}
  if(newPin&&newPin!==oldPin) await set(ref(db,'waiterPins/'+newPin),_key);
  await set(ref(db,`waiters/${_key}`),{...data,isLeader:!!data.isLeader});
  if(newPin&&oldPin&&oldPin!==newPin) await remove(ref(db,'waiterPins/'+oldPin));
  C.editingWaiter=null;render();
};
window.cancelEditWaiter=()=>{C.editingWaiter=null;render();};
window.deleteWaiter=async key=>{
  if(!confirm('¿Eliminar esta moza/mozo?'))return;
  const pin=waiterPinOf(key);
  await remove(ref(db,`waiters/${key}`));
  if(pin) await remove(ref(db,'waiterPins/'+pin));
};
window.addEncargado=async()=>{
  const inp=document.getElementById('encargado-email');
  const email=(inp?.value||'').trim().toLowerCase();
  if(!email||!email.includes('@')){alert('Ingresá un email válido');return;}
  const emails=[...(DB.config?.encargadoEmails||[])];
  if(emails.includes(email)){alert('Ese email ya está como encargado');return;}
  emails.push(email);
  await set(ref(db,'config/encargadoEmails'),emails);
  if(inp)inp.value='';
};
window.removeEncargado=async(idx)=>{
  const emails=[...(DB.config?.encargadoEmails||[])];
  emails.splice(idx,1);
  await set(ref(db,'config/encargadoEmails'),emails);
};

// ── CAJA DIARIA ───────────────────────────────────
function getCajaHoy(){
  return Object.entries(DB.caja||{})
    .filter(([k])=>k!=='_cajaEstado'&&k!=='__estado')
    .map(([k,v])=>({...v,_key:k}))
    .sort((a,b)=>a.ts-b.ts);
}
function getCajaAbierta(){
  // La caja está abierta si el flag global indica abierta:true
  if(DB.caja&&DB.caja._cajaEstado)return DB.caja._cajaEstado.abierta===true;
  // Fallback por si hay datos con clave vieja
  if(DB.caja&&DB.caja.__estado)return DB.caja.__estado.abierta===true;
  return false;
}
function renderCajaHistorialTab(){
  const pmLabels={efectivo:'💵 Efectivo',debito:'💳 Débito',credito:'💳 Crédito',transferencia:'📱 Transferencia',mercadopago:'📱 Mercado Pago'};
  const historial=DB.cajaHistorial||{};
  const cierres=Object.entries(historial).sort((a,b)=>b[0].localeCompare(a[0]));
  const fmtFechaH=f=>{if(!f)return'';const[y,m,d]=f.split('-');return`${d}/${m}/${y}`;};
  const fmtHora=ts=>ts?new Date(ts).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',hour12:false}):'';

  let h=`<div style="max-width:720px">`;
  h+=`<div style="display:flex;gap:6px;margin-bottom:1.25rem">`;
  h+=`<button onclick="setCajaSubTab('hoy')" style="padding:6px 14px;border-radius:16px;font-size:13px;border:0.5px solid var(--border);cursor:pointer;font-family:inherit;background:var(--card);color:var(--muted)">💰 Hoy</button>`;
  h+=`<button onclick="setCajaSubTab('historial')" style="padding:6px 14px;border-radius:16px;font-size:13px;border:0.5px solid var(--border);cursor:pointer;font-family:inherit;background:var(--brand);color:#fff">📋 Historial 30 días</button>`;
  h+=`</div>`;

  if(cierres.length===0){
    h+=`<div style="text-align:center;padding:3rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px">
      <div style="font-size:40px;margin-bottom:12px">📋</div>
      <div style="font-size:16px;font-weight:500">Sin historial aún</div>
      <div style="font-size:13px;margin-top:4px">El historial se genera al cerrar la caja</div>
    </div>`;
    return h+`</div>`;
  }

  cierres.forEach(([key,dia])=>{
    const movs=dia.movimientos?Object.values(dia.movimientos):[];
    const isExpanded=C._cajaHistExpanded?.[key]===true;
    const ventas=dia.totalVentas||0;const gastos=dia.totalGastos||0;
    const horaCierre=fmtHora(dia.cierreTs);
    h+=`<div class="card" style="margin-bottom:1rem;padding:0;overflow:hidden">`;
    h+=`<div onclick="toggleCajaHist('${key}')" style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;cursor:pointer;${isExpanded?'border-bottom:0.5px solid var(--border)':''}">`;
    h+=`<div><div style="font-size:15px;font-weight:700">📅 ${fmtFechaH(dia.fecha||key.slice(0,10))} ${horaCierre?`<span style="font-size:12px;font-weight:400;color:var(--muted)">· Cierre ${horaCierre}</span>`:''}</div>`;
    h+=`<div style="font-size:12px;color:var(--muted);margin-top:2px">${dia.totalMovimientos||0} movimientos</div></div>`;
    h+=`<div style="text-align:right;display:flex;align-items:center;gap:12px">`;
    h+=`<div style="text-align:right"><div style="font-size:11px;color:#059669">Ventas</div><div style="font-size:14px;font-weight:700;color:#059669">$${ventas.toLocaleString()}</div></div>`;
    h+=`<div style="text-align:right"><div style="font-size:11px;color:#dc2626">Gastos</div><div style="font-size:14px;font-weight:700;color:#dc2626">$${gastos.toLocaleString()}</div></div>`;
    h+=`<span style="font-size:14px;color:var(--muted)">${isExpanded?'▲':'▼'}</span>`;
    h+=`</div></div>`;

    if(isExpanded){
      h+=`<div style="max-height:400px;overflow-y:auto">`;
      movs.sort((a,b)=>(a.ts||0)-(b.ts||0)).forEach(m=>{
        const hora=m.ts?new Date(m.ts).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',hour12:false}):'';
        const esGasto=m.tipo==='gasto'||m.monto<0;
        h+=`<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 16px;border-bottom:0.5px solid var(--border)">`;
        h+=`<div style="flex:1;min-width:0"><div style="font-size:12px;font-weight:500;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${m.concepto||m.tipo||'—'}</div>`;
        h+=`<div style="font-size:11px;color:var(--muted)">${hora}${m.paymentMethod?' · '+(pmLabels[m.paymentMethod]||m.paymentMethod):''}</div></div>`;
        h+=`<span style="font-size:13px;font-weight:700;color:${esGasto?'#dc2626':'#059669'};flex-shrink:0;margin-left:8px">${esGasto?'-':''}$${Math.abs(m.monto||0).toLocaleString()}</span>`;
        h+=`</div>`;
      });
      h+=`</div>`;
    }
    h+=`</div>`;
  });
  return h+`</div>`;
}

window.setCajaSubTab=(tab)=>{C._cajaSubTab=tab;render();};
window.toggleCajaHist=(fecha)=>{
  if(!C._cajaHistExpanded)C._cajaHistExpanded={};
  C._cajaHistExpanded[fecha]=!C._cajaHistExpanded[fecha];
  render();
};

function renderCajaTab(){
  const cajaSubTab=C._cajaSubTab||'hoy';
  if(cajaSubTab==='historial') return renderCajaHistorialTab();

  const movs=getCajaHoy();
  const abierta=getCajaAbierta();
  const hoy=new Date().toLocaleDateString('es-AR',{weekday:'long',year:'numeric',month:'long',day:'numeric'});
  const pmLabels={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};

  // Calcular saldo
  const saldo=movs.reduce((s,m)=>s+(m.monto||0),0);
  const ingresos=movs.filter(m=>m.tipo==='venta'||(m.tipo!=='gasto'&&m.tipo!=='apertura'&&m.tipo!=='credito_cliente'&&m.monto>0)).reduce((s,m)=>s+m.monto,0);
  const egresos=movs.filter(m=>m.tipo==='gasto'||m.monto<0).reduce((s,m)=>s+Math.abs(m.monto),0);
  const balance=ingresos-egresos;

  let h='<div style="max-width:720px">';

  // Sub-tabs
  h+=`<div style="display:flex;gap:6px;margin-bottom:1.25rem">`;
  h+=`<button onclick="setCajaSubTab('hoy')" style="padding:6px 14px;border-radius:16px;font-size:13px;border:0.5px solid var(--border);cursor:pointer;font-family:inherit;background:var(--brand);color:#fff">💰 Hoy</button>`;
  h+=`<button onclick="setCajaSubTab('historial')" style="padding:6px 14px;border-radius:16px;font-size:13px;border:0.5px solid var(--border);cursor:pointer;font-family:inherit;background:var(--card);color:var(--muted)">📋 Historial 30 días</button>`;
  h+=`</div>`;
  h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1.25rem;flex-wrap:wrap;gap:10px">`;
  h+=`<div><div style="font-size:18px;font-weight:600">💰 Caja del día</div><div style="font-size:13px;color:var(--muted);margin-top:2px">${hoy}</div></div>`;
  h+=`<div style="display:flex;gap:8px;flex-wrap:wrap">`;
  if(!abierta){
    h+=`<button class="btn btn-primary" onclick="cajaApertura()">Apertura de caja</button>`;
  } else {
    h+=`<button class="btn btn-outline btn-sm" onclick="cajaGasto()">+ Cargar gasto</button>`;
    h+=`<button class="btn btn-outline btn-sm" onclick="cajaSaldo()" style="border-color:#059669;color:#059669">+ Cargar saldo</button>`;
    h+=`<button class="btn btn-ghost btn-sm" onclick="cajaDescargar()" style="border-color:var(--border)">↓ Descargar estado</button>`;
    h+=`<button onclick="cajaCierre()" style="padding:6px 14px;border-radius:8px;border:0.5px solid #b91c1c;background:#fee2e2;color:#b91c1c;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">🔒 Cierre de caja</button>`;
  }
  h+=`</div></div>`;

  if(!abierta){
    if(C.cajaModal==='apertura'){
      h+=`<div class="card" style="border-color:var(--accent)">`;
      h+=`<div class="card-title">Apertura de caja</div>`;
      h+=`<div class="form-group" style="margin-bottom:14px"><label>Saldo inicial ($) <span style="font-size:11px;color:var(--muted)">(opcional — si arrancás con efectivo en caja)</span></label><input type="number" min="0" placeholder="0" id="caja-inicial" style="font-size:18px;padding:10px 14px"></div>`;
      h+=`<div style="display:flex;gap:8px"><button class="btn btn-primary" onclick="cajaConfirmarApertura()">Confirmar apertura</button><button class="btn btn-ghost" onclick="cajaCancelarModal()">Cancelar</button></div>`;
      h+=`</div>`;
    } else {
      h+=`<div style="text-align:center;padding:4rem 1rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px">`;
      h+=`<div style="font-size:40px;margin-bottom:12px">🔒</div>`;
      h+=`<div style="font-size:16px;font-weight:500;margin-bottom:6px">Caja cerrada</div>`;
      h+=`<div style="font-size:13px">Realizá la apertura para registrar movimientos del día</div>`;
      h+=`</div>`;
    }
  } else {
    // Métricas resumen
    h+=`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;margin-bottom:1.25rem">`;
    h+=`<div class="card" style="text-align:center;padding:10px 4px"><div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Ingresos</div><div style="font-size:16px;font-weight:700;color:#065f46;word-break:break-all">$${ingresos.toLocaleString('es-AR')}</div></div>`;
    h+=`<div class="card" style="text-align:center;padding:10px 4px"><div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Egresos</div><div style="font-size:16px;font-weight:700;color:#b91c1c;word-break:break-all">$${egresos.toLocaleString('es-AR')}</div></div>`;
    h+=`<div class="card" style="text-align:center;padding:10px 4px;border-color:${balance>=0?'#10b981':'#ef4444'}"><div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Saldo</div><div style="font-size:16px;font-weight:700;color:${balance>=0?'var(--accent)':'#b91c1c'};word-break:break-all">$${balance.toLocaleString('es-AR')}</div></div>`;
    h+=`</div>`;

    // Formulario modal si está abierto
    if(C.cajaModal==='gasto'){
      h+=`<div class="card" style="margin-bottom:1.25rem;border-color:var(--accent)">`;
      h+=`<div class="card-title">Cargar gasto</div>`;
      h+=`<div class="two-col" style="margin-bottom:10px">`;
      const cats=[{v:'proveedor',l:'🏪 Gasto proveedor'},{v:'personal',l:'👥 Pago personal'}];
      cats.forEach(c=>{const sel=(C.cajaGastoTipo||'')==c.v;h+=`<button onclick="setCajaGastoTipo('${c.v}')" style="padding:10px;border-radius:8px;border:0.5px solid ${sel?'var(--accent)':'var(--border)'};background:${sel?'#fff5f7':'var(--card)'};color:${sel?'var(--accent)':'var(--text)'};font-size:13px;font-weight:${sel?'600':'400'};cursor:pointer;font-family:inherit">${c.l}</button>`;});
      h+=`</div>`;
      h+=`<div style="margin-bottom:10px"><label style="font-size:12px;font-weight:600;color:var(--muted);display:block;margin-bottom:6px">Medio de pago</label><div style="display:flex;gap:8px">`;
      [{v:'efectivo',l:'💵 Efectivo'},{v:'mercadopago',l:'📱 Mercado Pago'},{v:'transferencia',l:'🏦 Transferencia'}].forEach(p=>{const sel=(C.cajaGastoPm||'efectivo')===p.v;h+=`<button onclick="setCajaGastoPm('${p.v}')" style="flex:1;padding:8px;border-radius:8px;border:0.5px solid ${sel?'var(--brand)':'var(--border)'};background:${sel?'var(--brand)':'var(--card)'};color:${sel?'#fff':'var(--text)'};font-size:12px;font-weight:${sel?'600':'400'};cursor:pointer;font-family:inherit">${p.l}</button>`;});
      h+=`</div></div>`;
      if((C.cajaGastoTipo||'proveedor')==='proveedor'){
        const provs=Object.entries(DB.proveedores||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.nombre||'').localeCompare(b.nombre||'','es'));
        if(provs.length>0){
          h+=`<div class="form-group" style="margin-bottom:10px"><label>Proveedor <span style="font-size:11px;color:var(--muted)">(opcional — guarda en compras)</span></label><select id="caja-proveedor"><option value="">Sin proveedor específico</option>`;
          provs.forEach(p=>{h+=`<option value="${p._key}">${p.nombre||''}</option>`;});
          h+=`</select></div>`;
        }
      }
      h+=`<div class="two-col"><div class="form-group" style="margin-bottom:10px"><label>Monto ($)</label><input type="number" min="0" placeholder="0" id="caja-monto"></div>`;
      h+=`<div class="form-group" style="margin-bottom:10px"><label>Descripción <span style="font-size:11px;color:var(--muted)">(opcional)</span></label><input placeholder="Ej: Verdulería, Sueldo..." id="caja-desc"></div></div>`;
      h+=`<div style="display:flex;gap:8px"><button class="btn btn-primary" onclick="cajaGuardarGasto()">Guardar gasto</button><button class="btn btn-ghost" onclick="cajaCancelarModal()">Cancelar</button></div>`;
      h+=`</div>`;
    }

    if(C.cajaModal==='saldo'){
      h+=`<div class="card" style="margin-bottom:1.25rem;border-color:#059669">`;
      h+=`<div class="card-title" style="color:#059669">💰 Cargar saldo</div>`;
      h+=`<div style="margin-bottom:10px"><label style="font-size:12px;font-weight:600;color:var(--muted);display:block;margin-bottom:6px">Medio de pago</label><div style="display:flex;gap:8px">`;
      [{v:'efectivo',l:'💵 Efectivo'},{v:'mercadopago',l:'📱 Mercado Pago'},{v:'transferencia',l:'🏦 Transferencia'}].forEach(p=>{const sel=(C.cajaGastoPm||'efectivo')===p.v;h+=`<button onclick="setCajaGastoPm('${p.v}')" style="flex:1;padding:8px;border-radius:8px;border:0.5px solid ${sel?'#059669':'var(--border)'};background:${sel?'#059669':'var(--card)'};color:${sel?'#fff':'var(--text)'};font-size:12px;font-weight:${sel?'600':'400'};cursor:pointer;font-family:inherit">${p.l}</button>`;});
      h+=`</div></div>`;
      h+=`<div class="two-col"><div class="form-group" style="margin-bottom:10px"><label>Monto ($)</label><input type="number" min="0" placeholder="0" id="caja-monto"></div>`;
      h+=`<div class="form-group" style="margin-bottom:10px"><label>Descripción <span style="font-size:11px;color:var(--muted)">(opcional)</span></label><input placeholder="Ej: Depósito, Cobro extra..." id="caja-desc"></div></div>`;
      h+=`<div style="display:flex;gap:8px"><button class="btn btn-primary" style="background:#059669;border-color:#059669" onclick="cajaGuardarSaldo()">Guardar saldo</button><button class="btn btn-ghost" onclick="cajaCancelarModal()">Cancelar</button></div>`;
      h+=`</div>`;
    }

    // Tabla de movimientos
    h+=`<div class="card" style="padding:0;overflow:hidden">`;
    // Header — oculto en mobile, visible en desktop
    h+=`<div style="display:grid;grid-template-columns:70px 1fr 100px 100px;background:#f8f7f4;padding:10px 16px;border-bottom:1.5px solid var(--border)" class="caja-header-desktop">`;
    h+=`<span style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em">Hora</span>`;
    h+=`<span style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em">Concepto</span>`;
    h+=`<span style="font-size:11px;font-weight:700;color:#b91c1c;text-transform:uppercase;letter-spacing:.06em;text-align:right">Debe (−)</span>`;
    h+=`<span style="font-size:11px;font-weight:700;color:#065f46;text-transform:uppercase;letter-spacing:.06em;text-align:right">Haber (+)</span>`;
    h+=`</div>`;
    if(movs.length===0){
      h+=`<div style="padding:2.5rem;text-align:center;color:var(--muted);font-size:13px">Sin movimientos aún</div>`;
    }
    movs.forEach((m,i)=>{
      const hora=new Date(m.ts).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'});
      const esIngreso=m.monto>=0;
      const rowBg=i%2===0?'background:#fff':'background:#fafaf9';
      const pmAbrev={efectivo:'E',debito:'TD',credito:'TC',transferencia:'TR',mercadopago:'MP'};
      const pmBadge=m.paymentMethod?`<span style="font-size:10px;font-weight:700;padding:1px 5px;border-radius:4px;background:#dbeafe;color:#1e40af;margin-left:4px">${pmAbrev[m.paymentMethod]||m.paymentMethod}</span>`:'';
      // Desktop row
      h+=`<div class="caja-row-desktop" style="display:grid;grid-template-columns:70px 1fr 100px 100px;padding:10px 16px;border-bottom:0.5px solid var(--border);align-items:center;${rowBg}">`;
      h+=`<span style="font-size:12px;color:var(--muted)">${hora}</span>`;
      h+=`<span style="font-size:13px;font-weight:500">${m.concepto}${pmBadge}${m.desc?`<span style="font-size:11px;color:var(--muted);font-weight:400"> · ${m.desc}</span>`:''}</span>`;
      h+=`<div style="text-align:right">${!esIngreso?`<span style="font-size:13px;font-weight:600;color:#b91c1c;background:#fef2f2;padding:2px 8px;border-radius:6px">$${Math.abs(m.monto).toLocaleString('es-AR')}</span>`:''}</div>`;
      h+=`<div style="text-align:right">${esIngreso?`<span style="font-size:13px;font-weight:600;color:#065f46;background:#f0fdf4;padding:2px 8px;border-radius:6px">$${m.monto.toLocaleString('es-AR')}</span>`:''}</div>`;
      h+=`</div>`;
      // Mobile row
      h+=`<div class="caja-row-mobile" style="display:none;padding:10px 14px;border-bottom:0.5px solid var(--border);${rowBg}">`;
      h+=`<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">`;
      h+=`<div style="flex:1;min-width:0">`;
      h+=`<div style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${m.concepto}${pmBadge}</div>`;
      h+=`<div style="font-size:11px;color:var(--muted);margin-top:2px">${hora}${m.desc?` · ${m.desc}`:''}</div>`;
      h+=`</div>`;
      h+=`<span style="font-size:14px;font-weight:700;color:${esIngreso?'#065f46':'#b91c1c'};flex-shrink:0;padding:3px 10px;border-radius:6px;background:${esIngreso?'#f0fdf4':'#fef2f2'}">${esIngreso?'+':'-'}$${Math.abs(m.monto).toLocaleString('es-AR')}</span>`;
      h+=`</div></div>`;
    });
    // Fila totales - desktop
    h+=`<div class="caja-row-desktop" style="display:grid;grid-template-columns:70px 1fr 100px 100px;padding:12px 16px;background:#1a1a2e;align-items:center;border-top:2px solid var(--border)">`;
    h+=`<span></span>`;
    h+=`<span style="font-size:13px;font-weight:700;color:#fff;text-transform:uppercase;letter-spacing:.05em">Saldo del día</span>`;
    h+=`<div style="text-align:right">${egresos>0?`<span style="font-size:14px;font-weight:700;color:#fca5a5">-$${egresos.toLocaleString('es-AR')}</span>`:''}</div>`;
    h+=`<div style="text-align:right"><span style="font-size:15px;font-weight:700;color:${balance>=0?'#86efac':'#fca5a5'}">$${balance.toLocaleString('es-AR')}</span></div>`;
    h+=`</div>`;
    // Fila totales - mobile
    h+=`<div class="caja-row-mobile" style="display:none;padding:12px 14px;background:#1a1a2e;border-top:2px solid var(--border)">`;
    h+=`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">`;
    h+=`<span style="font-size:13px;font-weight:700;color:#fff;text-transform:uppercase;letter-spacing:.05em">Saldo del día</span>`;
    h+=`<span style="font-size:16px;font-weight:700;color:${balance>=0?'#86efac':'#fca5a5'}">$${balance.toLocaleString('es-AR')}</span>`;
    h+=`</div></div>`;
    h+=`</div>`;
  }
  h+=`</div>`;
  return h;
}

// Apertura
window.cajaApertura=()=>{C.cajaModal='apertura';C.cajaInicial='';render();};
window.cajaConfirmarApertura=async()=>{
  const inp=document.getElementById('caja-inicial');
  const monto=Number(inp?inp.value:0)||0;
  const hoy=new Date().toISOString().slice(0,10);
  // Marcar caja como abierta con flag persistente
  await set(ref(db,'caja/_cajaEstado'),{abierta:true,fechaApertura:hoy,ts:Date.now()});
  await push(ref(db,'caja'),{
    tipo:'apertura',
    concepto:monto>0?'Saldo inicial':'Apertura de caja',
    monto:monto>0?monto:0,
    fecha:hoy,ts:Date.now(),desc:'',paymentMethod:'efectivo'
  });
  C.cajaModal=null;render();
};
// Gasto
window.cajaGasto=()=>{C.cajaModal='gasto';C.cajaGastoTipo='proveedor';C.cajaGastoPm='efectivo';C.cajaMonto='';C.cajaDesc='';render();};
window.setCajaGastoTipo=t=>{C.cajaGastoTipo=t;render();};
window.setCajaGastoPm=t=>{C.cajaGastoPm=t;render();};
window.cajaGuardarGasto=async()=>{
  const montoInp=document.getElementById('caja-monto');
  const descInp=document.getElementById('caja-desc');
  const provInp=document.getElementById('caja-proveedor');
  const monto=Number(montoInp?montoInp.value:0);
  const desc=(descInp?descInp.value:'').trim();
  const provKey=provInp?provInp.value:'';
  if(!monto||monto<=0){alert('Ingresá un monto mayor a 0');return;}
  const tipo=C.cajaGastoTipo||'proveedor';
  const pm=C.cajaGastoPm||'efectivo';
  const hoy=new Date().toISOString().slice(0,10);
  let concepto=tipo==='personal'?'Pago personal':'Gasto proveedor';

  if(tipo==='proveedor'){
    const provNombre=provKey&&DB.proveedores?.[provKey]?DB.proveedores[provKey].nombre:'Sin proveedor específico';
    if(provKey&&DB.proveedores?.[provKey])concepto=`Gasto proveedor: ${provNombre}`;
    // Siempre guardar en compras historial
    const compraRef=await push(ref(db,'compras'),{
      proveedorKey:provKey||null,
      proveedorNombre:provNombre,
      fecha:hoy,
      descripcion:desc||'Gasto cargado desde caja',
      totalBoleta:monto,
      saldoPendiente:0,
      estado:'pagado',
      creadoAt:Date.now()
    });
    await push(ref(db,`compras/${compraRef.key}/_historialPagos`),{monto,pm,fecha:hoy,ts:Date.now()});
  }
  await push(ref(db,'caja'),{tipo:'gasto',concepto,monto:-monto,fecha:hoy,ts:Date.now(),desc,paymentMethod:pm,proveedorKey:provKey||null});
  C.cajaModal=null;C.cajaMonto='';C.cajaDesc='';C.cajaGastoPm='efectivo';render();
};
window.cajaCancelarModal=()=>{C.cajaModal=null;render();};

// Cierre — genera Excel con SheetJS via CDN
window.cajaSaldo=()=>{C.cajaModal='saldo';C.cajaGastoPm='efectivo';C.cajaMonto='';C.cajaDesc='';render();};
window.cajaGuardarSaldo=async()=>{
  const monto=Number(document.getElementById('caja-monto')?.value)||0;
  const desc=(document.getElementById('caja-desc')?.value||'').trim();
  if(!monto||monto<=0){alert('Ingresá un monto mayor a 0');return;}
  const pm=C.cajaGastoPm||'efectivo';
  const pmL={efectivo:'Efectivo',mercadopago:'Mercado Pago',transferencia:'Transferencia'};
  const hoy=new Date().toISOString().slice(0,10);
  await push(ref(db,'caja'),{tipo:'saldo',concepto:`Saldo (${pmL[pm]||pm})`,monto,fecha:hoy,ts:Date.now(),desc,paymentMethod:pm});
  C.cajaModal=null;C.cajaMonto='';C.cajaDesc='';render();
};
function cajaGenerarCSV(movs, hoy){
  // Hoja 1: movimientos con fecha+hora
  const rows=[['Fecha y Hora','Concepto','Descripción','Medio de Pago','Debe (-)','Haber (+)','Saldo acumulado']];
  let saldoAcum=0;
  movs.forEach(m=>{
    const dt=new Date(m.ts);
    const fechaHora=dt.toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit',year:'numeric'})+' '+dt.toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'});
    const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago',mixto:'Mixto'};
    const pm=pmL[m.paymentMethod||'']||m.paymentMethod||'';
    saldoAcum+=m.monto;
    rows.push([fechaHora, m.concepto, m.desc||'', pm,
      m.monto<0?Math.abs(m.monto):'',
      m.monto>=0?m.monto:'',
      saldoAcum]);
  });
  const ingresos=movs.filter(m=>m.monto>0).reduce((s,m)=>s+m.monto,0);
  const egresos=movs.filter(m=>m.monto<0).reduce((s,m)=>s+m.monto,0);
  rows.push([]);
  rows.push(['','TOTALES','','',Math.abs(egresos),ingresos,saldoAcum]);
  rows.push(['','Fecha cierre',hoy,'','','','']);

  // Hoja 2: asientos por medio de pago
  const pmOrder=['efectivo','debito','credito','transferencia','mercadopago','mixto'];
  const pmL={efectivo:'💵 Efectivo',debito:'💳 Débito',credito:'💳 Crédito',transferencia:'🏦 Transferencia',mercadopago:'📱 Mercado Pago',mixto:'🔀 Mixto'};
  const byPm={};
  movs.forEach(m=>{
    const pm=m.paymentMethod||'efectivo';
    if(!byPm[pm])byPm[pm]={ingresos:0,egresos:0,movs:[]};
    if(m.monto>0)byPm[pm].ingresos+=m.monto;
    else byPm[pm].egresos+=Math.abs(m.monto);
    byPm[pm].movs.push(m);
  });
  const rows2=[['Medio de Pago','Ingresos (+)','Egresos (-)','Neto']];
  pmOrder.forEach(pm=>{
    if(!byPm[pm])return;
    const {ingresos,egresos}=byPm[pm];
    rows2.push([pmL[pm]||pm, ingresos, egresos, ingresos-egresos]);
  });
  rows2.push([]);
  rows2.push(['TOTAL',ingresos,Math.abs(egresos),saldoAcum]);

  // Combinar en un CSV con separador de hoja (línea vacía + header)
  const csv1=rows.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
  const csv2=rows2.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
  return csv1+'\n\n\n"--- RESUMEN POR MEDIO DE PAGO ---"\n'+csv2;
}
function cajaDescargarArchivo(movs){
  const hoy=new Date().toLocaleDateString('es-AR');
  const csv=cajaGenerarCSV(movs, hoy);
  const blob=new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=`caja_${hoy.replace(/\//g,'-')}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
window.cajaDescargar=()=>{
  const movs=getCajaHoy();
  const hoy=new Date().toLocaleDateString('es-AR');
  const csv=cajaGenerarCSV(movs,hoy);
  const blob=new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=`caja_${hoy.replace(/\//g,'-')}_parcial.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
};
window.descargarPdfDeudor=function(dIdx){
  const jsPDF=window.jspdf?.jsPDF;
  if(!jsPDF){alert('Error: librería PDF no disponible. Recargá la página.');return;}
  const keys=window._deudorKeys[dIdx];
  const saldo=window._deudorSaldos[dIdx];
  if(!keys||!keys.length)return;

  // Obtener todos los orders del deudor
  const orders=keys.map(k=>DB.orders[k]||DB.deudoresDB?.[k]).filter(Boolean).map((o,i)=>({...o,_key:keys[i]}));
  if(!orders.length)return;
  const nombre=orders[0].deudorNombre||orders[0].personName||'Deudor';

  // Calcular pagado desde historial
  const pagadoParcial=(()=>{
    let suma=0;const seen=new Set();
    orders.forEach(o=>{
      const hp=o._historialPagos;if(!hp)return;
      (Array.isArray(hp)?hp:Object.values(hp)).forEach(p=>{
        const k=String(p.ts||Math.random());if(seen.has(k))return;seen.add(k);suma+=Number(p.monto||0);
      });
    });
    return suma;
  })();

  // Estados de cada pedido
  const estadosMap={};
  const _lblE={pagado:'Pagado',parcial:'Parcial',pendiente:'Pendiente'};
  orders.forEach(o=>{estadosMap[o._key]=_lblE[estadoOrderDeudor(o).estado];});

  const doc=new jsPDF({unit:'mm',format:'a4'});
  const W=210,margin=14;
  let y=margin;

  // Header
  doc.setFillColor(220,38,38);
  doc.rect(0,0,W,26,'F');
  // Logo a la derecha
  try{
    const logoEl=document.querySelector('.logo img');
    if(logoEl&&logoEl.src){
      doc.addImage(logoEl.src,'JPEG',W-26,3,20,20);
    }
  }catch(e){}
  doc.setTextColor(255,255,255);
  doc.setFontSize(16);doc.setFont(undefined,'bold');
  doc.text('TTR Bar Club',margin,11);
  doc.setFontSize(10);doc.setFont(undefined,'normal');
  doc.text('Estado de cuenta',margin,18);
  doc.text(new Date().toLocaleString('es-AR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}),W-30,18,{align:'right'});
  y=34;

  // Info de pago arriba
  doc.setFillColor(255,248,240);
  doc.rect(margin,y-3,W-margin*2,20,'F');
  doc.setDrawColor(220,38,38);
  doc.rect(margin,y-3,W-margin*2,20,'S');
  doc.setFontSize(9);doc.setFont(undefined,'normal');doc.setTextColor(60,60,60);
  doc.text('Si querés realizar el pago por transferencia te dejamos las 2 cuentas vigentes:',margin+3,y+2);
  doc.setFont(undefined,'bold');doc.setTextColor(30,30,30);
  doc.text('Emiliano1943',margin+3,y+8);
  doc.setFont(undefined,'normal');doc.setTextColor(100,100,100);
  doc.text('(Naranja X)',margin+25,y+8);
  doc.setFont(undefined,'bold');doc.setTextColor(30,30,30);
  doc.text('Emiliano1941',margin+68,y+8);
  doc.setFont(undefined,'normal');doc.setTextColor(100,100,100);
  doc.text('(Mercado Pago)',margin+90,y+8);
  doc.setFont(undefined,'bold');doc.setTextColor(220,38,38);
  doc.text('No te olvides de enviarnos el comprobante por WhatsApp.',margin+3,y+14);
  y+=24;

  // Nombre y saldo
  doc.setTextColor(30,30,30);
  doc.setFontSize(14);doc.setFont(undefined,'bold');
  doc.text(`Deudor: ${nombre}`,margin,y);y+=7;
  doc.setFontSize(11);doc.setFont(undefined,'normal');
  doc.setTextColor(220,38,38);
  doc.text(`Saldo pendiente: $${saldo.toLocaleString('es-AR')}`,margin,y);
  doc.setTextColor(5,150,105);
  doc.text(`Ya pagó: $${pagadoParcial.toLocaleString('es-AR')}`,W-margin,y,{align:'right'});
  y+=4;
  doc.setDrawColor(200,200,200);doc.line(margin,y,W-margin,y);y+=6;

  // Pedidos
  doc.setFontSize(9);
  const colFecha=margin,colMesa=44,colItems=66,colTotal=162,colEstado=182;
  doc.setFillColor(245,245,245);
  doc.rect(margin,y-4,W-margin*2,6,'F');
  doc.setFont(undefined,'bold');doc.setTextColor(80,80,80);
  doc.text('Fecha',colFecha,y);
  doc.text('Mesa',colMesa,y);
  doc.text('Items',colItems,y);
  doc.text('Total',colTotal,y,{align:'right'});
  doc.text('Estado',colEstado,y);
  y+=5;doc.line(margin,y,W-margin,y);y+=4;
  doc.setFont(undefined,'normal');

  orders.sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)).forEach(o=>{
    if(y>270){doc.addPage();y=margin;}
    const fecha=o.createdAt?new Date(o.createdAt).toLocaleDateString('es-AR'):(o.time||'—');
    const oTable=DB.tables?.[o.tableId];
    const mesa=oTable?oTable.label:(o.tableId==='sinmesa'?'Sin Mesa':(o.tableId||'—'));
    const items=(o.items||[]).map(i=>`${i.qty}x ${i.name}`).join(', ');
    const total=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0)-(o.descuento||0);
    const estado=estadosMap[o._key]||'Pendiente';
    const isPagado=estado==='Pagado';

    if(isPagado)doc.setTextColor(160,160,160);
    else if(estado==='Pendiente')doc.setTextColor(220,38,38);
    else doc.setTextColor(217,119,6);

    const itemsText=doc.splitTextToSize(items,88);
    doc.text(fecha,colFecha,y);
    doc.text(mesa,colMesa,y);
    doc.text(itemsText,colItems,y);
    doc.text(`$${total.toLocaleString('es-AR')}`,colTotal,y,{align:'right'});
    doc.text(estado,colEstado,y);
    const lineH=itemsText.length>1?itemsText.length*4+2:6;
    if(isPagado){
      doc.setDrawColor(160,160,160);
      doc.line(colFecha,y-1,colTotal+10,y-1);
    }
    y+=lineH;
    if(o.descuento>0){
      doc.setTextColor(5,150,105);doc.setFontSize(8);
      doc.text(`Descuento ${o.pct||0}% -$${o.descuento.toLocaleString('es-AR')}`,colItems,y);
      doc.setFontSize(9);
      y+=4;
    }
    doc.setTextColor(30,30,30);
  });

  // Pagos registrados
  const allPagos=orders.flatMap(o=>{const hp=o._historialPagos;if(!hp)return[];return Array.isArray(hp)?hp:Object.values(hp);});
  if(allPagos.length>0){
    y+=4;
    if(y>250){doc.addPage();y=margin;}
    doc.setFillColor(240,249,255);doc.rect(margin,y-4,W-margin*2,8,'F');
    doc.setFont(undefined,'bold');doc.setTextColor(3,105,161);doc.setFontSize(9);
    doc.text('Pagos registrados',margin,y);y+=6;
    doc.setFont(undefined,'normal');doc.setTextColor(30,30,30);
    const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
    const seen=new Set();
    allPagos.filter(p=>{const k=String(p.ts||Math.random());if(seen.has(k))return false;seen.add(k);return true;})
    .sort((a,b)=>(a.ts||0)-(b.ts||0)).forEach(p=>{
      if(y>275){doc.addPage();y=margin;}
      doc.text(`${p.fecha||''} · ${pmL[p.pm]||p.pm||''}`,margin,y);
      doc.text(`$${Number(p.monto||0).toLocaleString('es-AR')}`,W-margin,y,{align:'right'});
      y+=5;
    });
  }

  doc.save(`deuda_${nombre.replace(/\s+/g,'_')}_${new Date().toISOString().slice(0,10)}.pdf`);
};

window.descargarVentasCSV=function(){
  const foods=window._lastCountsFoods||{};
  const drinks=window._lastCountsDrinks||{};
  if(!Object.keys(foods).length&&!Object.keys(drinks).length){alert('Sin datos de ventas');return;}

  const rows=['\uFEFFProducto,Tipo,Cantidad vendida (30 días)'];
  Object.entries(foods).sort((a,b)=>b[1]-a[1]).forEach(([n,q])=>rows.push(`"${n}","Plato",${q}`));
  Object.entries(drinks).sort((a,b)=>b[1]-a[1]).forEach(([n,q])=>rows.push(`"${n}","Bebida",${q}`));

  const blob=new Blob([rows.join('\n')],{type:'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;a.download=`ventas_30dias_${new Date().toISOString().slice(0,10)}.csv`;
  document.body.appendChild(a);a.click();document.body.removeChild(a);URL.revokeObjectURL(url);
};

window.descargarDeudoresExcel=function(){
  // Usar los saldos ya calculados por renderDeudoresTab (fuente de verdad)
  const saldoMap=window._deudorSaldoByNombre||{};
  const fromOrders=Object.entries(DB.orders||{}).map(([k,v])=>({...v,_key:k})).filter(o=>o.status==='deudor');
  const fromDeudoresDB=Object.entries(DB.deudoresDB||{}).map(([k,v])=>({...v,_key:k})).filter(o=>o.status==='deudor'&&!DB.orders[o._key]);
  const todos=[...fromOrders,...fromDeudoresDB];
  const grupos={};
  todos.forEach(o=>{
    const nombre=(o.deudorNombre||o.personName||'Sin nombre').trim();
    if(!grupos[nombre])grupos[nombre]={nombre,orders:[]};
    grupos[nombre].orders.push(o);
  });

  const resumen=Object.values(grupos).sort((a,b)=>a.nombre.localeCompare(b.nombre,'es')).map(g=>{
    const nom=g.nombre.toLowerCase().trim();
    // Usar saldo de la pantalla si está disponible
    const saldo=saldoDeudorGrupo(g.orders);
    const totalBruto=g.orders.reduce((s,o)=>s+Math.max(0,(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,0)-(o.descuento||0)),0);
    const pagadoParcial=(()=>{let suma=0;const seen=new Set();g.orders.forEach(o=>{const hp=o._historialPagos;if(!hp)return;(Array.isArray(hp)?hp:Object.values(hp)).forEach(p=>{const k=String(p.ts||Math.random());if(seen.has(k))return;seen.add(k);suma+=Number(p.monto||0);});});return suma;})();
    return{nombre:g.nombre,totalDeuda:totalBruto,pagado:pagadoParcial,saldo,orders:g.orders};
  }).filter(r=>r.saldo>0);

  if(resumen.length===0){alert('No hay deudores con saldo pendiente');return;}
  const rows=['\uFEFFNombre,Deuda Total,Ya Pagó,Saldo Pendiente'];
  resumen.forEach(r=>rows.push(`"${r.nombre}",${r.totalDeuda},${r.pagado},${r.saldo}`));
  rows.push('',`TOTAL,,,${resumen.reduce((s,r)=>s+r.saldo,0)}`,'','--- DETALLE POR DEUDOR ---','Nombre,Saldo Pendiente');
  resumen.forEach(r=>{
    rows.push('',`"${r.nombre}",${r.saldo}`,'Fecha,Mesa,Items,Total,Estado');
    const nom=r.nombre.toLowerCase().trim();
    // Calcular estados usando la misma lógica que la pantalla - sobre TODOS los orders del grupo
    const estadosMap={};
    const _lblE={pagado:'Pagado',parcial:'Parcial',pendiente:'Pendiente'};
    r.orders.forEach(o=>{estadosMap[o._key]=_lblE[estadoOrderDeudor(o).estado];});
    r.orders.sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)).forEach(o=>{
      const fecha=o.createdAt?new Date(o.createdAt).toLocaleDateString('es-AR'):(o.time||'—');
      const oTable=DB.tables?.[o.tableId];
      const mesa=oTable?oTable.label:(o.tableId==='sinmesa'?'Sin Mesa':(o.tableId||'—'));
      const items=(o.items||[]).map(i=>`${i.qty}x ${i.name}`).join(' / ');
      const total=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0)-(o.descuento||0);
      const estado=estadosMap[o._key]||'Pendiente';
      rows.push(`"${fecha}","${mesa}","${items}",${total},"${estado}"`);
    });
  });
  const blob=new Blob([rows.join('\n')],{type:'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;a.download=`deudores_${new Date().toISOString().slice(0,10)}.csv`;
  document.body.appendChild(a);a.click();document.body.removeChild(a);URL.revokeObjectURL(url);
};


window.cajaCierre=async()=>{
  // 1. Verificar pedidos sin cobrar (los deudores no bloquean el cierre)
  const hoy=new Date().toISOString().slice(0,10);
  const sinCobrar=Object.values(DB.orders).filter(o=>{
    if(o.status==='cobrado'||o.status==='deudor')return false;
    const fecha=o.createdAt?new Date(o.createdAt).toISOString().slice(0,10):null;
    return fecha===hoy;
  });
  if(sinCobrar.length>0){
    alert(`⚠️ No se puede cerrar la caja.\n\nHay ${sinCobrar.length} pedido${sinCobrar.length>1?'s':''} sin cobrar del día de hoy.\n\nCobralos primero desde el panel de Pedidos o Cobrados.`);
    return;
  }
  // 2. Confirmar cierre
  const movs=getCajaHoy();
  const saldo=movs.reduce((s,m)=>s+(m.monto||0),0);
  const ok=confirm(`¿Cerrar la caja del día?\n\nSaldo final: $${saldo.toLocaleString('es-AR')}\n\nSe descargará el resumen y se eliminarán los movimientos de la base de datos. Esta acción no se puede deshacer.`);
  if(!ok)return;
  // 3. Descargar CSV de caja
  cajaDescargarArchivo(movs);
  // 3b. Descargar Excel de deudores (con pequeño delay para que XLSX esté disponible)
  setTimeout(()=>descargarDeudoresExcel(),500);
  // 4. Guardar movimientos completos en historial (30 días)
  if(movs.length>0){
    const cierreTs=Date.now();
    const cierreKey=`${hoy}_${cierreTs}`;
    await set(ref(db,`cajaHistorial/${cierreKey}`),{
      fecha:hoy,
      cierreTs,
      movimientos:movs.reduce((obj,m,i)=>{obj[i]=m;return obj;},{}),
      totalVentas:movs.filter(m=>m.tipo==='venta').reduce((s,m)=>s+Math.abs(m.monto||0),0),
      totalGastos:movs.filter(m=>m.tipo==='gasto'||m.monto<0).reduce((s,m)=>s+Math.abs(m.monto||0),0),
      totalMovimientos:movs.length
    });
    // Limpiar registros de más de 30 días
    const snapH=await get(ref(db,'cajaHistorial'));
    const historial=snapH.val()||{};
    const limite=new Date();limite.setDate(limite.getDate()-31);
    const limStr=limite.toISOString().slice(0,10);
    for(const key of Object.keys(historial)){
      const fechaKey=key.slice(0,10); // primeros 10 chars = YYYY-MM-DD
      if(fechaKey<limStr)await remove(ref(db,`cajaHistorial/${key}`));
    }
  }
  // 5. Acumular en resumen mensual para estadísticas
  // Resetear contador de comandas
  await set(ref(db,'config/ultimaComanda'),0);
  const mes=hoy.slice(0,7); // YYYY-MM
  const ventasDia=movs.filter(m=>m.tipo==='venta').reduce((s,m)=>s+Math.abs(m.monto||0),0);
  const gastosDia=movs.filter(m=>m.tipo==='gasto'||m.monto<0).reduce((s,m)=>s+Math.abs(m.monto||0),0);
  if(ventasDia>0||gastosDia>0){
    const mesRef=ref(db,`estadisticasMensuales/${mes}`);
    const snap=await get(mesRef);
    const prev=snap.val()||{ventas:0,gastos:0};
    await set(mesRef,{
      ventas:(prev.ventas||0)+ventasDia,
      gastos:(prev.gastos||0)+gastosDia,
      mes,
      ultimoUpdate:hoy
    });
  }
  // 5. Eliminar todos los movimientos: borrar todo /caja y recrear solo el estado
  const hoy2=new Date().toISOString().slice(0,10);
  await remove(ref(db,'caja'));
  // 6. Escribir solo el flag de cierre
  await set(ref(db,'caja/_cajaEstado'),{abierta:false,fechaCierre:hoy2,ts:Date.now()});
  render();
};

// ── MODO MOZO/A ───────────────────────────────────
function renderWaiterMode(){
  showLogoutBtn(false);
  document.getElementById('modetabs').style.display='none';
  const mc=document.getElementById('main-content');
  const step=C.waiterStep||'select';
  if(step==='select')renderWaiterSelectScreen(mc);
  else if(step==='mesas')renderWaiterMesasScreen(mc);
  else if(step==='mesa')renderWaiterMesaScreen(mc);
  else if(step==='modeChoice')renderWaiterModeChoice(mc);
  else if(step==='nameInput')renderWaiterNameInput(mc);
  else if(step==='quickOrder')renderWaiterQuickOrder(mc);
  else renderWaiterMenu(mc);
}
function renderWaiterQuickOrder(mc){
  // Volver a mesas y mostrar el modal encima
  C.waiterStep='mesas';
  render();
  // Abrir modal de pedido rápido encima de la pantalla de mesas
  openWaiterQuickOrderModal(C.waiterTableId);
}
window.openWaiterQuickOrderModal=(tableId,personName,orderMode)=>{
  document.getElementById('waiter-quick-modal')?.remove();
  const tables=Object.entries(DB.tables).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.label||'').localeCompare(b.label||'','es',{numeric:true}));
  const clientesList=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
  let mo={tableId:tableId||'',orderMode:orderMode||'general',personName:personName||'',items:[]};
  let search='';
  let picker=null; // {d, typeName selected}

  const overlay=document.createElement('div');
  overlay.id='waiter-quick-modal';
  overlay.style.cssText='position:fixed;inset:0;background:var(--card);z-index:2000;display:flex;flex-direction:column;overflow:hidden';

  const renderModal=()=>{
    const moTotal=mo.items.reduce((s,i)=>s+i.price*i.qty,0);
    const hasItems=mo.items.length>0;
    const canConfirm=hasItems&&!(mo.orderMode==='individual'&&!mo.personName?.trim());

    overlay.innerHTML=`
    <!-- Header -->
    <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:0.5px solid var(--border);flex-shrink:0;background:var(--card)">
      <div>
        <div style="font-size:16px;font-weight:700">⚡ Pedido rápido</div>
        <div style="font-size:12px;color:var(--muted)">${DB.tables[mo.tableId]?DB.tables[mo.tableId].label:'Sin mesa'}</div>
      </div>
      <button id="wqm-close" style="border:none;background:var(--bg);border-radius:50%;width:34px;height:34px;font-size:18px;cursor:pointer;color:var(--muted);display:flex;align-items:center;justify-content:center">✕</button>
    </div>

    <!-- Config: mesa + modo -->
    <div style="display:flex;gap:10px;padding:12px 18px;border-bottom:0.5px solid var(--border);flex-shrink:0;background:var(--bg)">
      <div style="flex:1">
        <label style="font-size:10px;font-weight:700;color:var(--muted);display:block;margin-bottom:3px;text-transform:uppercase">Mesa</label>
        <select id="wqm-table" style="width:100%;padding:7px 10px;border:0.5px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;background:var(--card)">
          <option value="">— Sin mesa —</option>
          ${tables.map(t=>`<option value="${t._key}"${mo.tableId===t._key?' selected':''}>${t.label}</option>`).join('')}
        </select>
      </div>
      <div style="flex:1">
        <label style="font-size:10px;font-weight:700;color:var(--muted);display:block;margin-bottom:3px;text-transform:uppercase">Modo</label>
        <select id="wqm-mode" style="width:100%;padding:7px 10px;border:0.5px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;background:var(--card)">
          <option value="general"${mo.orderMode==='general'?' selected':''}>👥 General</option>
          <option value="individual"${mo.orderMode==='individual'?' selected':''}>👤 Individual</option>
        </select>
      </div>
    </div>

    ${mo.orderMode==='individual'?`
    <div style="padding:10px 18px;border-bottom:0.5px solid var(--border);flex-shrink:0;background:var(--card);position:relative">
      <input id="wqm-nombre" placeholder="Nombre del comensal *" value="${mo.personName||''}" autocomplete="off"
        style="width:100%;padding:9px 12px;border:1.5px solid ${!mo.personName?.trim()&&hasItems?'#dc2626':'var(--border)'};border-radius:8px;font-size:16px;font-family:inherit;box-sizing:border-box;background:var(--bg)">
      <div id="wqm-nombre-dd" style="display:none;position:absolute;left:18px;right:18px;top:calc(100% - 2px);background:var(--card);border:0.5px solid var(--border);border-radius:0 0 8px 8px;z-index:10;max-height:160px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,.15)">
        ${clientesList.map(n=>`<div class="wqm-cliente" data-nombre="${n.replace(/"/g,'&quot;')}" style="padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid #f3f4f6">${n}</div>`).join('')}
      </div>
    </div>`:''}

    <!-- Buscador -->
    <div style="padding:10px 18px;border-bottom:0.5px solid var(--border);flex-shrink:0;background:var(--card);position:relative">
      <input id="wqm-search" placeholder="🔍 Buscá o escaneá un producto..." value="${search}" autocomplete="off"
        style="width:100%;padding:10px 14px;border:1.5px solid var(--brand);border-radius:10px;font-size:16px;font-family:inherit;box-sizing:border-box;background:var(--bg)">
      <div id="wqm-results" style="display:none;position:absolute;left:18px;right:18px;top:calc(100% - 2px);background:var(--card);border:0.5px solid var(--border);border-radius:0 0 10px 10px;z-index:10;max-height:220px;overflow-y:auto;box-shadow:0 8px 24px rgba(0,0,0,.15)"></div>
    </div>

    <!-- Picker de variantes -->
    ${picker?`<div style="padding:12px 18px;background:#f8f7f4;border-bottom:0.5px solid var(--border);flex-shrink:0">
      <div style="font-size:13px;font-weight:600;margin-bottom:8px">Elegí la variante de <strong>${picker.d.name}</strong></div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
        ${(picker.d.types||[]).filter(t=>t&&t.name).map(t=>`<button class="wqm-type-btn" data-type="${t.name.replace(/"/g,'&quot;')}" data-price="${Number(t.price)||Number(picker.d.price)||0}"
          style="padding:9px 14px;border-radius:8px;border:1.5px solid ${picker.selectedType===t.name?'var(--brand)':'var(--border)'};background:${picker.selectedType===t.name?'#f0f7ff':'var(--card)'};font-size:13px;font-weight:${picker.selectedType===t.name?700:400};cursor:pointer;font-family:inherit">
          ${t.name} · $${(Number(t.price)||Number(picker.d.price)||0).toLocaleString()}
        </button>`).join('')}
      </div>
      <div style="display:flex;gap:8px">
        <button id="wqm-picker-confirm" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Agregar</button>
        <button id="wqm-picker-cancel" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
      </div>
    </div>`:''}

    <!-- Items scrollable -->
    <div style="flex:1;overflow-y:auto;padding:0 18px">
      ${hasItems?mo.items.map((item,idx)=>`
        <div style="display:flex;align-items:center;gap:8px;padding:10px 0;border-bottom:0.5px solid #f3f4f6">
          <div style="flex:1;font-size:14px">
            <strong>${item.name}</strong>${item.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:4px">${item.selectedType}</span>`:''}
            ${item.excluded&&item.excluded.length?`<div style="font-size:11px;color:#dc2626">SIN: ${item.excluded.join(', ')}</div>`:''}
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <button data-rm-one="${idx}" style="width:26px;height:26px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:15px;cursor:pointer;line-height:1">−</button>
            <span style="font-size:14px;font-weight:600;min-width:20px;text-align:center">${item.qty}</span>
            <button data-add-one="${idx}" style="width:26px;height:26px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:15px;cursor:pointer;line-height:1">+</button>
          </div>
          <span style="font-size:14px;font-weight:600;color:var(--accent);min-width:70px;text-align:right">$${(item.price*item.qty).toLocaleString()}</span>
          <button data-rm="${idx}" style="width:26px;height:26px;border-radius:50%;border:1px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:13px;cursor:pointer;line-height:1">✕</button>
        </div>`).join('')
      :`<div style="text-align:center;padding:32px 0;color:var(--muted)"><div style="font-size:36px;margin-bottom:8px">🛒</div><div style="font-size:14px">Buscá productos para agregar</div></div>`}
    </div>

    <!-- Footer -->
    <div style="padding:14px 18px;border-top:0.5px solid var(--border);flex-shrink:0;background:var(--card)">
      ${hasItems?`<div style="display:flex;justify-content:space-between;margin-bottom:10px"><span style="font-size:14px;color:var(--muted)">Total</span><span style="font-size:18px;font-weight:700;color:var(--accent)">$${moTotal.toLocaleString()}</span></div>`:''}
      <button id="wqm-confirm" ${!canConfirm?'disabled':''} style="width:100%;padding:13px;border-radius:10px;border:none;background:${canConfirm?'var(--brand)':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${canConfirm?'pointer':'not-allowed'};font-family:inherit;opacity:${canConfirm?1:.6}">
        📋 Confirmar pedido${hasItems?' · '+mo.items.reduce((s,i)=>s+i.qty,0)+' ítems':''}
      </button>
    </div>`;

    bindEvents();
  };

  const addItem=(d,typeName,excluded=[])=>{
    const typeObj=(d.types||[]).find(t=>t.name===typeName);
    const price=typeName?(Number(typeObj?.price)||Number(d.price)||0):Number(d.price)||0;
    const existing=mo.items.find(i=>i.name===d.name&&(i.selectedType||null)===(typeName||null)&&!(i.excluded&&i.excluded.length));
    if(existing&&!excluded.length){existing.qty++;}
    else{mo.items.push({name:d.name,qty:1,price,finalPrice:price,selectedType:typeName||null,excluded,isCafeteria:d._src==='cafeteria',isKiosko:d._src==='kiosko'});}
  };

  const tryAddItem=(d)=>{
    // Promo con slots
    if(d.isPromoSlots&&(d.promoSlots||[]).length>0){
      openPromoSlotsModal(d,(name,price,promoKey)=>{
        const existing=mo.items.find(i=>i._promoKey===promoKey);
        if(existing){existing.qty++;}
        else{mo.items.push({name,qty:1,price,finalPrice:price,selectedType:null,excluded:[],_promoKey:promoKey,emoji:'🎁'});}
        search='';renderModal();
      });
      return;
    }
    // Mitad y mitad
    if(d.isMitadMitad&&d.mitadMitadCat){
      openMitadModal(d,(name,price,mitadKey)=>{
        const existing=mo.items.find(i=>i._mitadKey===mitadKey);
        if(existing){existing.qty++;}
        else{mo.items.push({name,qty:1,price,finalPrice:price,selectedType:null,excluded:[],_mitadKey:mitadKey,emoji:'🍕'});}
        search='';renderModal();
      });
      return;
    }
    // types puede ser array de strings ['Carne','Pollo'] o de objetos [{name,price}]
    const rawTypes=d.types||[];
    const validTypes=rawTypes.map(t=>typeof t==='string'?{name:t,price:d.price}:t).filter(t=>t&&t.name);
    const hasTypes=validTypes.length>0;
    const isCustom=d.customizable&&(d.ingredients||[]).length>0;
    if(hasTypes){picker={d:({...d,types:validTypes}),selectedType:null};search='';renderModal();return;}
    if(isCustom){openWqmCustomizer(d);return;}
    addItem(d,null,[]);
    search='';
    renderModal();
  };

  const openWqmCustomizer=(d)=>{
    // ingredients puede ser array de strings o de objetos {name:...}
    const ings=(d.ingredients||[]).map(i=>typeof i==='string'?i:(i.name||String(i))).filter(Boolean);
    let excluded=new Set();
    const custOverlay=document.createElement('div');
    custOverlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:3000;display:flex;align-items:flex-end;justify-content:center';
    const renderCust=()=>{
      custOverlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;padding:20px;padding-bottom:calc(20px + env(safe-area-inset-bottom))">
        <div style="font-size:15px;font-weight:700;margin-bottom:4px">Personalizar ${d.name}</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:14px">Desactivá lo que no querés</div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px">
          ${ings.map(ing=>{const ex=excluded.has(ing);return `<button class="cust-ing" data-ing="${ing.replace(/"/g,'&quot;')}" style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-radius:8px;border:1.5px solid ${ex?'#dc2626':'var(--border)'};background:${ex?'#fef2f2':'var(--card)'};cursor:pointer;font-size:14px;font-family:inherit">
            <span style="color:${ex?'#dc2626':'var(--text)'}">${ex?'✗ SIN ':''} ${ing}</span>
            <span style="font-size:18px">${ex?'❌':'✓'}</span>
          </button>`;}).join('')}
        </div>
        <div style="display:flex;gap:8px">
          <button id="cust-confirm" style="flex:1;padding:12px;border-radius:10px;border:none;background:var(--brand);color:#fff;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit">Agregar</button>
          <button id="cust-cancel" style="padding:12px 16px;border-radius:10px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
        </div>
      </div>`;
      custOverlay.querySelectorAll('.cust-ing').forEach(btn=>{
        btn.onclick=()=>{const ing=btn.dataset.ing;if(excluded.has(ing))excluded.delete(ing);else excluded.add(ing);renderCust();};
      });
      custOverlay.querySelector('#cust-confirm').onclick=()=>{
        addItem(d,null,[...excluded]);search='';custOverlay.remove();renderModal();
      };
      custOverlay.querySelector('#cust-cancel').onclick=()=>custOverlay.remove();
    };
    document.body.appendChild(custOverlay);
    custOverlay.addEventListener('click',e=>{if(e.target===custOverlay)custOverlay.remove();});
    renderCust();
  };

  const doSearch=(s)=>{
    const resultsDiv=overlay.querySelector('#wqm-results');
    if(!resultsDiv)return;
    if(!s){resultsDiv.style.display='none';return;}
    const results=[];
    [...Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k,_src:'dishes'})),
     ...Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k,_src:'cafeteria'})),
     ...Object.entries(DB.kioskItems||{}).map(([k,v])=>({...v,_key:k,_src:'kiosko',emoji:'🏪'})),
    ].forEach(d=>{
      if(d.unavailable)return;
      if(d.name.toLowerCase().includes(s)){results.push({d,matchType:null});return;}
      if(d.barcode&&String(d.barcode).includes(s)){results.push({d,matchType:null});return;}
      if(d.barcodes&&d.barcodes.some(b=>String(b).includes(s))){results.push({d,matchType:null});return;}
      if(d.types?.length){
        const normalTypes=d.types.map(t=>typeof t==='string'?{name:t,price:d.price}:t).filter(t=>t&&t.name);
        const byName=normalTypes.filter(t=>t.name.toLowerCase().includes(s));
        if(byName.length===1){results.push({d,matchType:byName[0]});return;}
        if(byName.length>1){results.push({d,matchType:null});return;}
        const byBarcode=normalTypes.find(t=>t.barcodes&&t.barcodes.some(b=>String(b).includes(s)));
        if(byBarcode){results.push({d,matchType:byBarcode});return;}
      }
    });
    // Barcode exact → add directly
    const looksLikeBarcode=/^\d{4,}$/.test(s);
    if(looksLikeBarcode&&results.length===1){
      const {d,matchType}=results[0];
      if(matchType){addItem(d,matchType.name,[]);search='';resultsDiv.style.display='none';renderModal();return;}
      if(!d.hasTypes||!d.types?.length){addItem(d,null,[]);search='';resultsDiv.style.display='none';renderModal();return;}
    }
    if(!results.length){resultsDiv.innerHTML=`<div style="padding:10px 14px;font-size:13px;color:var(--muted)">Sin resultados</div>`;resultsDiv.style.display='block';return;}
    const seen=new Set();
    const unique=results.filter(r=>{const k=r.d._key+'|'+(r.matchType?.name||'');if(seen.has(k))return false;seen.add(k);return true;});
    resultsDiv.innerHTML=unique.map(({d,matchType})=>`<div class="wqm-res" data-key="${d._key}" data-src="${d._src}" data-type="${matchType?matchType.name.replace(/"/g,'&quot;'):''}" style="display:flex;align-items:center;gap:10px;padding:11px 14px;cursor:pointer;border-bottom:0.5px solid var(--border)" onmouseover="this.style.background=\'var(--bg)\'" onmouseout="this.style.background=\'\'" >
      <div style="flex:1"><div style="font-size:14px;font-weight:500">${d.name}${matchType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:4px">${matchType.name}</span>`:''}</div><div style="font-size:11px;color:var(--muted)">${!matchType&&d.hasTypes&&d.types?.length?'· variantes':''}${d.customizable&&d.ingredients?.length?'· personalizable':''}</div></div>
      <span style="font-size:14px;font-weight:600;color:var(--accent)">$${(matchType?Number(matchType.price)||Number(d.price):Number(d.price)).toLocaleString()}</span>
    </div>`).join('');
    resultsDiv.style.display='block';
    resultsDiv.querySelectorAll('.wqm-res').forEach(el=>{
      el.onclick=()=>{
        const src=el.dataset.src;
        const d=(src==='cafeteria'?DB.cafeteriaItems:src==='kiosko'?DB.kioskItems:DB.dishes)[el.dataset.key];
        if(!d)return;
        d._src=src;
        resultsDiv.style.display='none';
        const tn=el.dataset.type||null;
        if(tn){addItem(d,tn,[]);search='';renderModal();}
        else{tryAddItem(d);}
      };
    });
  };

  const bindEvents=()=>{
    overlay.querySelector('#wqm-close').onclick=()=>overlay.remove();
    overlay.querySelector('#wqm-table').onchange=e=>{mo.tableId=e.target.value;renderModal();};
    overlay.querySelector('#wqm-mode').onchange=e=>{mo.orderMode=e.target.value;mo.personName='';renderModal();};

    // Nombre
    const nombreInp=overlay.querySelector('#wqm-nombre');
    const nombreDd=overlay.querySelector('#wqm-nombre-dd');
    const bindClienteClicks=()=>{
      overlay.querySelectorAll('.wqm-cliente').forEach(el=>{
        el.onclick=()=>{
          mo.personName=el.dataset.nombre;
          if(nombreInp)nombreInp.value=el.dataset.nombre;
          if(nombreDd)nombreDd.style.display='none';
          const btn=overlay.querySelector('#wqm-confirm');
          if(btn&&mo.items.length>0){btn.disabled=false;btn.style.opacity=1;btn.style.background='var(--brand)';}
        };
      });
    };
    if(nombreInp){
      nombreInp.addEventListener('input',e=>{
        mo.personName=e.target.value;
        const q=e.target.value.toLowerCase().trim();
        const filtered=q?clientesList.filter(n=>n.toLowerCase().includes(q)):clientesList;
        if(nombreDd){
          nombreDd.innerHTML=filtered.map(n=>`<div class="wqm-cliente" data-nombre="${n.replace(/"/g,'&quot;')}" style="padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid #f3f4f6">${n}</div>`).join('');
          nombreDd.style.display=filtered.length?'block':'none';
          bindClienteClicks();
        }
        const btn=overlay.querySelector('#wqm-confirm');
        if(btn){const ok=mo.items.length>0&&e.target.value.trim().length>0;btn.disabled=!ok;btn.style.opacity=ok?1:.6;btn.style.background=ok?'var(--brand)':'#d1d5db';}
      });
      nombreInp.addEventListener('focus',()=>{
        if(nombreDd){nombreDd.style.display=clientesList.length?'block':'none';}
      });
      document.addEventListener('click',e=>{if(nombreDd&&!nombreInp.contains(e.target)&&!nombreDd.contains(e.target))nombreDd.style.display='none';},{once:false});
      bindClienteClicks();
    }

    // Search
    const searchInp=overlay.querySelector('#wqm-search');
    if(searchInp){
      searchInp.addEventListener('input',e=>{search=e.target.value.toLowerCase().trim();doSearch(search);});
      searchInp.addEventListener('focus',()=>{if(search)doSearch(search);});
    }

    // Picker type buttons
    overlay.querySelectorAll('.wqm-type-btn').forEach(btn=>{
      btn.onclick=()=>{
        if(picker)picker.selectedType=btn.dataset.type;
        overlay.querySelectorAll('.wqm-type-btn').forEach(b=>{
          b.style.border=`1.5px solid ${b===btn?'var(--brand)':'var(--border)'}`;
          b.style.background=b===btn?'#f0f7ff':'var(--card)';
          b.style.fontWeight=b===btn?'700':'400';
        });
      };
    });
    overlay.querySelector('#wqm-picker-confirm')?.addEventListener('click',()=>{
      if(!picker?.selectedType){alert('Elegí una variante');return;}
      const typeObj=(picker.d.types||[]).find(t=>t.name===picker.selectedType);
      const price=Number(typeObj?.price)||Number(picker.d.price)||0;
      addItem(picker.d,picker.selectedType,[]);
      picker=null;search='';renderModal();
    });
    overlay.querySelector('#wqm-picker-cancel')?.addEventListener('click',()=>{picker=null;renderModal();});

    // Qty / remove
    overlay.querySelectorAll('[data-rm-one]').forEach(btn=>{
      btn.onclick=()=>{const idx=+btn.dataset.rmOne;if(mo.items[idx].qty>1)mo.items[idx].qty--;else mo.items.splice(idx,1);renderModal();};
    });
    overlay.querySelectorAll('[data-add-one]').forEach(btn=>{
      btn.onclick=()=>{mo.items[+btn.dataset.addOne].qty++;renderModal();};
    });
    overlay.querySelectorAll('[data-rm]').forEach(btn=>{
      btn.onclick=()=>{mo.items.splice(+btn.dataset.rm,1);renderModal();};
    });

    // Confirm
    overlay.querySelector('#wqm-confirm')?.addEventListener('click',async()=>{
      if(!mo.items.length)return;
      if(mo.orderMode==='individual'&&!mo.personName?.trim()){alert('Ingresá el nombre');return;}
      const items=mo.items.map(i=>({name:i.name,qty:i.qty,price:i.price,finalPrice:i.price,excluded:i.excluded||[],selectedType:i.selectedType||null,isCafeteria:i.isCafeteria||false,manualEntry:true}));
      const personName=mo.orderMode==='individual'?mo.personName.trim():null;
      await push(ref(db,'orders'),{tableId:mo.tableId||'sinmesa',items,status:'pending',orderMode:mo.orderMode,personName,createdAt:Date.now(),time:nowStr(),takenBy:C.waiterName||null});
      overlay.remove();
      C.waiterStep='mesas';
      render();
      showNotif('order','✅ Pedido enviado','');
    });
  };

  document.body.appendChild(overlay);
  renderModal();
};
window.waiterCancelQuickOrder=()=>{
  C.manualOrder=null;C.manualOrderSearch='';C.manualOrderPicker=null;
  C.mode='waiter';C.waiterStep='mesas';render();
};
function renderWaiterSelectScreen(mc){
  const waiters=Object.entries(DB.waiters||{}).map(([k,v])=>({...v,_key:k}));
  if(waiters.length===0){
    if(firstLoad){
      mc.innerHTML=`<div class="content"><div class="mode-screen"><div class="spinner"></div><div style="font-size:14px;color:var(--muted);margin-top:12px">Cargando...</div></div></div>`;
    } else {
      mc.innerHTML=`<div class="content"><div class="mode-screen"><div style="font-size:48px">👩‍🍳</div><div style="font-size:18px;font-weight:500;margin-top:12px">No hay mozas/mozos cargados</div><div style="font-size:14px;color:var(--muted);margin-top:4px">El admin debe agregar el personal primero</div></div></div>`;
    }
    return;
  }
  const pin=C._waiterPinInput||'';
  const error=C._waiterPinError||'';
  const dots='●'.repeat(pin.length)+'○'.repeat(4-pin.length);
  mc.innerHTML=`<div class="content"><div class="mode-screen">
    <div style="text-align:center;margin-bottom:2rem">
      <div style="font-size:40px;margin-bottom:8px">🔐</div>
      <div style="font-size:22px;font-weight:700;margin-bottom:4px">TTR Bar Club</div>
      <div style="font-size:14px;color:var(--muted)">Ingresá tu PIN para continuar</div>
    </div>
    <div style="font-size:32px;letter-spacing:16px;text-align:center;margin-bottom:12px;color:var(--brand)">${dots}</div>
    ${error?`<div style="font-size:13px;color:#b91c1c;text-align:center;margin-bottom:12px;background:#fee2e2;padding:8px 16px;border-radius:8px">${error}</div>`:'<div style="height:37px;margin-bottom:12px"></div>'}
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;width:100%;max-width:280px">
      ${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(k=>
        k===''?'<div></div>':`<button onclick="waiterPinKey('${k}')" style="padding:18px;border-radius:12px;border:0.5px solid var(--border);background:var(--card);font-size:22px;font-weight:600;cursor:pointer;font-family:inherit;transition:all .1s">${k}</button>`
      ).join('')}
    </div>
    <div style="margin-top:2rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div>
    <button onclick="waiterManageRoles()" style="margin-top:12px;padding:6px 14px;border-radius:8px;border:0.5px solid #e5e7eb;background:transparent;font-size:12px;color:#9ca3af;cursor:pointer;font-family:inherit">⭐ Gestionar roles</button>
  </div></div>`;
}
window.waiterManageRoles=()=>{
  const waiters=Object.entries(DB.waiters||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.name||'').localeCompare(b.name||''));
  const leaders=waiters.filter(w=>w.isLeader);
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  let step='pin'; // 'pin' → 'manage'
  let leaderWaiter=null;
  let pinInput='';

  const renderOverlay=()=>{
    if(step==='pin'){
      const dots='●'.repeat(pinInput.length)+'○'.repeat(4-pinInput.length);
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:280px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center">
        <div style="font-size:32px;margin-bottom:8px">⭐</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:4px">Gestionar roles</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:16px">Ingresá el PIN de una moza líder</div>
        <div style="font-size:28px;letter-spacing:14px;color:var(--brand);margin-bottom:16px">${dots}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px">
          ${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(k=>k===''?'<div></div>':`<button data-key="${k}" style="padding:14px;border-radius:10px;border:0.5px solid var(--border);background:var(--bg);font-size:20px;font-weight:600;cursor:pointer;font-family:inherit">${k}</button>`).join('')}
        </div>
        <button id="mr-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      overlay.querySelector('#mr-cancel').onclick=()=>overlay.remove();
      overlay.querySelectorAll('[data-key]').forEach(btn=>{
        btn.addEventListener('click',()=>{
          const k=btn.dataset.key;
          if(k==='⌫'){pinInput=pinInput.slice(0,-1);renderOverlay();return;}
          if(pinInput.length>=4)return;
          pinInput+=k;
          if(pinInput.length===4){
            const typed=pinInput;
            // Verifica contra las reglas, probando solo con mozas líderes
            // (ojo: al validar, esta sesión pasa a identificarse como esa líder en Firebase)
            (async()=>{
              let found=null;
              for(const w of leaders){
                if(w.pin!==undefined&&String(w.pin)!==typed) continue;
                try{
                  await set(ref(db,'staff/'+auth.currentUser.uid),{pin:typed,waiterKey:w._key});
                  isStaffUser=true; startGroup('staff'); found=w; break;
                }catch(e){}
              }
              if(!found){
                pinInput='';
                const msg=overlay.querySelector('div[style*="letter-spacing"]');
                if(msg)msg.style.color='#dc2626';
                setTimeout(()=>renderOverlay(),800);
              } else {
                leaderWaiter=found;step='manage';renderOverlay();
              }
            })();
          } else {renderOverlay();}
        });
      });
    } else {
      // Manage step
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:15px;font-weight:600;margin-bottom:4px">⭐ Roles — ${leaderWaiter.name}</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:14px">Tocá para cambiar el rol de cada moza</div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
          ${waiters.map(w=>`<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg);border-radius:8px;border:0.5px solid ${w.isLeader?'#fcd34d':'var(--border)'}">
            <div style="flex:1"><div style="font-size:14px;font-weight:500">${w.name}</div><div style="font-size:11px;color:${w.isLeader?'#d97706':'var(--muted)'}">${w.isLeader?'⭐ Líder':'Moza común'}</div></div>
            <button data-waiter="${w._key}" data-leader="${w.isLeader?'1':'0'}" style="padding:6px 12px;border-radius:6px;border:0.5px solid ${w.isLeader?'#d97706':'var(--border)'};background:${w.isLeader?'#fef3c7':'var(--card)'};color:${w.isLeader?'#92400e':'var(--muted)'};font-size:12px;font-weight:600;cursor:pointer;font-family:inherit">${w.isLeader?'Quitar líder':'Hacer líder'}</button>
          </div>`).join('')}
        </div>
        <button id="mr-close" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cerrar</button>
      </div>`;
      overlay.querySelector('#mr-close').onclick=()=>overlay.remove();
      overlay.querySelectorAll('[data-waiter]').forEach(btn=>{
        btn.addEventListener('click',async()=>{
          const wKey=btn.dataset.waiter;
          const isLeader=btn.dataset.leader==='1';
          const w=DB.waiters[wKey];if(!w)return;
          await update(ref(db,`waiters/${wKey}`),{isLeader:!isLeader});
          // Refrescar
          renderOverlay();
        });
      });
    }
  };
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  if(leaders.length===0){
    overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:280px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center">
      <div style="font-size:32px;margin-bottom:8px">⚠️</div>
      <div style="font-size:14px;font-weight:600;margin-bottom:8px">No hay mozas líderes</div>
      <div style="font-size:13px;color:var(--muted);margin-bottom:14px">El administrador debe asignar al menos una moza líder desde el panel admin.</div>
      <button onclick="this.closest('[style*=fixed]').remove()" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;cursor:pointer;font-family:inherit">Cerrar</button>
    </div>`;
  } else {
    renderOverlay();
  }
};
window.waiterPinKey=async key=>{
  if(!C._waiterPinInput) C._waiterPinInput='';
  if(key==='⌫'){
    C._waiterPinInput=C._waiterPinInput.slice(0,-1);
    C._waiterPinError='';
    renderWaiterSelectScreen(document.getElementById('main-content'));
    return;
  }
  if(C._waiterPinInput.length>=4) return;
  C._waiterPinInput+=String(key);
  if(C._waiterPinInput.length===4){
    // Verificar PIN contra las reglas de Firebase (el PIN ya no es legible desde el cliente)
    const typedPin=C._waiterPinInput;
    renderWaiterSelectScreen(document.getElementById('main-content'));
    const found=await verifyWaiterPin(typedPin);
    if(found){
      C._waiterPinInput='';
      C._waiterPinError='';
      C.waiterId=found._key;
      C.waiterName=found.name;
      C.waiterStep='mesas';
      render();
    } else {
      C._waiterPinError='PIN incorrecto. Intentá de nuevo.';
      setTimeout(()=>{C._waiterPinInput='';C._waiterPinError='';renderWaiterSelectScreen(document.getElementById('main-content'));},1000);
      renderWaiterSelectScreen(document.getElementById('main-content'));
    }
    return;
  }
  renderWaiterSelectScreen(document.getElementById('main-content'));
};
window.selectWaiter=(id,name)=>{C.waiterId=id;C.waiterName=name;C.waiterStep='mesas';render();};

function renderWaiterMesasScreen(mc){
  if(!window._pgKeys)window._pgKeys=[];window._wqKeys=[];
  const myOrders=Object.entries(DB.orders)
    .map(([k,v])=>({...v,_key:k}))
    .filter(o=>o.status!=='cobrado'&&o.status!=='deudor')
    .sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));

  const byTable={};
  myOrders.forEach(o=>{
    if(!byTable[o.tableId])byTable[o.tableId]=[];
    byTable[o.tableId].push(o);
  });

  // Separar mesas propias de las de otras mozas
  const myTables=[];const otherTables=[];
  Object.entries(byTable).forEach(([tableId,orders])=>{
    const ismine=orders.some(o=>o.takenBy===C.waiterName);
    if(ismine)myTables.push(tableId);else otherTables.push(tableId);
  });
  const sortByLabel=(a,b)=>(DB.tables[a]?.label||a).localeCompare(DB.tables[b]?.label||b,'es',{numeric:true});
  myTables.sort(sortByLabel);otherTables.sort(sortByLabel);
  const orderedTables=[...myTables,...otherTables];

  const nMesas=Object.keys(byTable).length;
  const initial=`<div style="width:40px;height:40px;border-radius:50%;background:var(--brand);color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;flex-shrink:0">${C.waiterName[0].toUpperCase()}</div>`;

  let h=`<div class="content" style="max-width:600px">`;

  // ── Header ──
  h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1.25rem;padding-bottom:1rem;border-bottom:0.5px solid var(--border)">`;
  h+=`<div style="display:flex;align-items:center;gap:10px">${initial}<div><div style="font-size:18px;font-weight:600">${C.waiterName}</div><div style="font-size:12px;color:var(--muted)">${nMesas===0?'Sin mesas activas':myTables.length+' propia'+(myTables.length!==1?'s':'')+' · '+otherTables.length+' otra'+(otherTables.length!==1?'s':'')}</div></div></div>`;
  h+=`<div style="display:flex;gap:8px"><button class="btn btn-primary" onclick="setWaiterStep('mesa')">+ Nueva mesa</button><button class="btn btn-ghost btn-sm" onclick="setWaiterStep('select')" style="font-size:12px">Salir</button></div>`;
  h+=`</div>`;

  if(nMesas===0){
    h+=`<div style="text-align:center;padding:3rem 1rem;color:var(--muted)"><div style="font-size:40px;margin-bottom:12px">🍽️</div><div style="font-size:16px;font-weight:500;margin-bottom:6px">Sin mesas en curso</div><div style="font-size:14px">Tocá "+ Nueva mesa" para tomar el primer pedido</div></div>`;
  } else {
    // Separador visual si hay mesas propias y ajenas
    let shownDivider=false;
    orderedTables.forEach(tableId=>{
      const orders=byTable[tableId];
      const isOther=otherTables.includes(tableId);
      // Mostrar separador antes de mesas de otras mozas
      if(isOther&&!shownDivider&&myTables.length>0){
        shownDivider=true;
        h+=`<div style="font-size:11px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin:12px 0 8px">Otras mesas</div>`;
      }
      const table=DB.tables[tableId];
      const tLabel=table?table.label:tableId;
      const totalMesa=orders.reduce((s,o)=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
      const pendingCt=orders.filter(o=>o.status==='pending').length;
      const preparingCt=orders.filter(o=>o.status==='preparing').length;
      const delivCt=orders.filter(o=>o.status==='delivered').length;
      const isIndiv=orders.some(o=>o.orderMode==='individual');
      h+=`<div class="card" style="margin-bottom:.875rem">`;

      // ── Mesa title row ──
      h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:.75rem">`;
      h+=`<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">`;
      h+=`<div style="display:inline-flex;align-items:center;padding:4px 10px;border-radius:8px;background:var(--brand);color:#fff;font-size:13px;font-weight:700;flex-shrink:0;white-space:nowrap">${tLabel}</div>`;
      h+=`<div style="display:flex;gap:5px;flex-wrap:wrap">`;
      if(pendingCt>0)h+=`<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:#fef3c7;color:#92400e">⏳ ${pendingCt} pend.</span>`;
      if(preparingCt>0)h+=`<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:#fff7ed;color:#c2410c">🔥 ${preparingCt} en prep.</span>`;
      const readyCt=orders.filter(o=>o.status==='delivered'&&o.readyAt).length;
      const delivNormalCt=orders.filter(o=>o.status==='delivered'&&!o.readyAt).length;
      if(readyCt>0)h+=`<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:#d1fae5;color:#065f46">✅ ${readyCt} listo${readyCt!==1?'s':''}</span>`;
      if(delivNormalCt>0)h+=`<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:#d1fae5;color:#065f46">✓ ${delivNormalCt} entregado${delivNormalCt!==1?'s':''}</span>`;
      h+=`</div></div>`;
      h+=`<button class="btn btn-primary btn-sm" onclick="waiterAddQuick('${tableId}')">+ Agregar</button>`;
      h+=`</div>`;

      // ── Items + cobro unificado por grupo ──
      const personGroups={};
      orders.forEach(o=>{
        const pKey=o.orderMode==='individual'?(o.personName||'General'):'General';
        if(!personGroups[pKey])personGroups[pKey]=[];
        personGroups[pKey].push(o);
      });
      const groupKeys=Object.keys(personGroups);
      const multiGrupo=groupKeys.length>1;

      // Entregar si hay listos
      const hasReady=orders.some(o=>o.status==='delivered'&&o.readyAt);
      if(hasReady){
        const readyOrderKeys=orders.filter(o=>o.status==='delivered'&&o.readyAt).map(o=>o._key);
        h+=`<button onclick="waiterConfirmEntrega(${JSON.stringify(readyOrderKeys)})" style="margin-top:10px;width:100%;padding:10px;border-radius:8px;border:none;background:#10b981;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">🛎 Confirmar entrega</button>`;
      }

      groupKeys.forEach(pKey=>{
        const pgOrders=personGroups[pKey];
        const allKeys=pgOrders.map(o=>o._key);
        const pgTotal=pgOrders.reduce((s,o)=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
        const hasPendingOrPrep=pgOrders.some(o=>o.status==='pending'||o.status==='preparing');
        const isBilled=pgOrders.every(o=>o.status==='billed');
        const canCobrar=!hasPendingOrPrep&&!isBilled;
        const grupoDisc=pgOrders.find(o=>o._grupoDescuento!=null);
        const grupoDesc=grupoDisc?grupoDisc._grupoDescuento:0;
        const grupoPct=grupoDisc?grupoDisc._grupoPct:0;
        const pgTotalConDesc=pgTotal-grupoDesc;
        const isShowingPicker=C.waiterPayMesa===tableId+'|'+pKey;
        const _wIdx=window._pgKeys.push(allKeys)-1;
        const pgIdx=window._wqKeys.push([tableId,pKey==='General'?'':pKey,pKey==='General'?'general':'individual'])-1;
        const pmLabels={efectivo:'💵 Ef.',credito:'💳 Créd.',debito:'💳 Déb.',transferencia:'📱 Trans.',mercadopago:'📱 MP',mixto:'🔀 Mixto'};

        const yaPagadoW=pgOrders.reduce((s,o)=>Math.max(s,o._yaPago||o._pagosParciales||0),0);
        const pgTotalFinalW=grupoDesc>0?pgTotalConDesc:pgTotal;
        const saldoRestanteW=Math.max(0,pgTotalFinalW-yaPagadoW);
        const pagoParcialChipW=yaPagadoW>0?`<span style="font-size:10px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:6px;font-weight:600">💳$${yaPagadoW.toLocaleString()}</span>`:'';
        const totalDisplay=grupoDesc>0
          ?`<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">${pagoParcialChipW}<span style="font-size:11px;text-decoration:line-through;color:var(--muted)">$${pgTotal.toLocaleString()}</span><span style="font-size:13px;font-weight:700;color:#059669">$${saldoRestanteW.toLocaleString()}</span><span style="font-size:10px;background:#d1fae5;color:#065f46;padding:1px 4px;border-radius:4px">-${grupoPct}%</span></div>`
          :`<div style="display:flex;align-items:center;gap:4px">${pagoParcialChipW}<span style="font-size:12px;font-weight:600;color:#1e40af">$${saldoRestanteW.toLocaleString()}</span>${yaPagadoW>0?`<span style="font-size:10px;color:var(--muted)">de $${pgTotal.toLocaleString()}</span>`:''}</div>`;

        // Header del grupo — siempre mostrar
        h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;padding:4px 6px;background:#f0f4ff;border-radius:6px">`;
        h+=`<span style="font-size:12px;font-weight:600;color:#1e40af">👤 ${pKey}</span>`;
        h+=`<div style="display:flex;align-items:center;gap:6px">${totalDisplay}<button onclick="waiterAddForPerson(${pgIdx})" style="padding:2px 8px;border-radius:6px;border:none;background:#3b82f6;color:#fff;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit">+</button></div>`;
        h+=`</div>`;

        // Items del grupo
        const iMap={};
        pgOrders.forEach(o=>(o.items||[]).forEach(item=>{
          const k=item.name+(item.selectedType?'|'+item.selectedType:'');
          if(!iMap[k])iMap[k]={name:item.name,type:item.selectedType||null,qty:0,statuses:{},excl:item.excluded||[]};
          iMap[k].qty+=item.qty;iMap[k].statuses[o.status]=(iMap[k].statuses[o.status]||0)+item.qty;
        }));
        Object.values(iMap).forEach(item=>{
          const pd=item.statuses['pending']||0,dd=item.statuses['delivered']||0;
          h+=`<div style="display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:6px">`;
          h+=`<span style="flex:1;font-size:13px">${item.qty}× ${item.name}${item.type?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${item.type}</span>`:''}</span>`;
          h+=`<div style="display:flex;gap:3px;align-items:center">`;
          if(item.excl&&item.excl.length>0)h+=`<button onclick="alert('Sin: ${item.excl.join(', ')}')" style="font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;background:#ede9fe;color:#5b21b6;border:none;cursor:pointer">P</button>`;
          if(pd>0)h+=`<span style="font-size:10px;font-weight:600;padding:1px 5px;border-radius:4px;background:#fef3c7;color:#92400e">⏳${pd}</span>`;
          if(dd>0)h+=`<span style="font-size:10px;font-weight:600;padding:1px 5px;border-radius:4px;background:#d1fae5;color:#065f46">✓${dd}</span>`;
          h+=`</div></div>`;
        });

        // Cobro del grupo
        if(!multiGrupo){
          h+=`<div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;padding-top:8px;border-top:0.5px solid var(--border)"><span style="font-size:13px;color:var(--muted)">Total</span>${totalDisplay}</div>`;
        }

        if(isShowingPicker){
          const selPm=C.waiterPayMethod||null;
          h+=`<div style="margin-top:8px;padding:10px;background:#f8f7f4;border-radius:10px;border:0.5px solid var(--border)">`;
          h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px"><span style="font-size:12px;font-weight:600">Medio de pago</span><button onclick="setGrupoDescuento(window._pgKeys[${_wIdx}])" style="padding:3px 8px;border-radius:6px;border:0.5px solid ${grupoDesc>0?'#059669':'var(--border)'};background:${grupoDesc>0?'#d1fae5':'var(--card)'};color:${grupoDesc>0?'#065f46':'var(--muted)'};font-size:11px;font-weight:600;cursor:pointer;font-family:inherit">% ${grupoDesc>0?`-${grupoPct}%`:'Desc.'}</button></div>`;
          if(grupoDesc>0) h+=`<div style="display:flex;justify-content:space-between;padding:6px 10px;background:#f0fdf4;border-radius:8px;margin-bottom:8px"><span style="font-size:11px;color:#6b7280">Con ${grupoPct}%:</span><span style="font-size:14px;font-weight:700;color:#059669">$${pgTotalConDesc.toLocaleString()}</span></div>`;
          h+=`<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px">`;
          ['efectivo','debito','credito','transferencia','mercadopago','mixto'].forEach(pm=>{
            const sel=selPm===pm;
            const lbl={efectivo:'💵 Efectivo',credito:'💳 Crédito',debito:'💳 Débito',transferencia:'📱 Transferencia',mercadopago:'📱 Mercado Pago',mixto:'🔀 Mixto'}[pm];
            h+=`<button onclick="waiterSelectPayMethod('${pm}')" style="padding:7px 8px;border-radius:8px;border:0.5px solid ${sel?'var(--accent)':'var(--border)'};background:${sel?'#fff5f7':'var(--card)'};color:${sel?'var(--accent)':'var(--text)'};font-size:11px;font-weight:${sel?600:400};cursor:pointer;font-family:inherit;text-align:left">${lbl}</button>`;
          });
          h+=`</div><div style="display:flex;gap:6px">`;
          h+=`<button class="btn btn-primary btn-sm" onclick="waiterRequestBillGroup(window._pgKeys[${_wIdx}],'${tableId}','${pKey.replace(/'/g,"\'")}')" ${selPm?'':'disabled style="opacity:.4"'}>Pedir cuenta ✓</button>`;
          h+=`<button onclick="waiterPrintCuentaGroup(window._pgKeys[${_wIdx}],'${tableId}')" style="padding:5px 10px;border-radius:8px;border:0.5px solid var(--border);background:var(--card);color:var(--muted);font-size:13px;cursor:pointer;font-family:inherit">🖨️</button>`;
          h+=`<button class="btn btn-ghost btn-sm" onclick="waiterCancelPayPicker()">✕</button>`;
          h+=`</div></div>`;
        } else if(isBilled){
          const pm=pgOrders.find(o=>o.paymentMethod)?.paymentMethod;
          h+=`<div style="margin-top:6px;display:flex;gap:6px">`;
          h+=`<button onclick="waiterMarkCobradoGroup(window._pgKeys[${_wIdx}])" style="flex:1;padding:6px 10px;border-radius:8px;border:0.5px solid #065f46;background:#d1fae5;color:#065f46;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit">Cobrar ✓${pm?' · '+(pmLabels[pm]||pm):''}</button>`;
          h+=`<button onclick="waiterPrintCuentaGroup(window._pgKeys[${_wIdx}],'${tableId}')" style="padding:6px 10px;border-radius:8px;border:0.5px solid var(--border);background:var(--card);color:var(--muted);font-size:13px;cursor:pointer;font-family:inherit">🖨️</button>`;
          h+=`<button onclick="waiterSplitBill(window._pgKeys[${_wIdx}],'${tableId}')" style="padding:6px 10px;border-radius:8px;border:0.5px solid #059669;background:#d1fae5;color:#065f46;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit">✂️ Dividir</button>`;
          h+=`</div>`;
        } else if(canCobrar){
          h+=`<div style="margin-top:6px">`;
          h+=`<button onclick="waiterOpenPayPickerGroup('${tableId}','${pKey.replace(/'/g,"\\'")}')\" style="width:100%;padding:7px;border-radius:8px;border:0.5px solid #5b21b6;background:#ede9fe;color:#5b21b6;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit">💜 Pedir cuenta</button>`;
          h+=`<button onclick="waiterSplitBill(window._pgKeys[${_wIdx}],'${tableId}')" style="width:100%;margin-top:6px;padding:9px;border-radius:8px;border:0.5px solid #059669;background:#d1fae5;color:#065f46;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">✂️ Dividir cuenta</button>`;
          h+=`</div>`;
        } else if(hasPendingOrPrep){
          h+=`<div style="margin-top:6px;padding:5px 8px;border-radius:8px;background:#fef3c7;border:0.5px solid #fcd34d;font-size:11px;color:#92400e;text-align:center">⏳ Pendiente</div>`;
        }
      });

      h+=`</div>`;
    });
  }

  h+=`</div>`;
  mc.innerHTML=h;
}
window.waiterAddToMesa=tableId=>{
  C.waiterTableId=tableId;C.waiterCart={};C.waiterStep='modeChoice';render();
};
function renderWaiterMesaScreen(mc){
  const tables=Object.entries(DB.tables).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.label||'').localeCompare(b.label||'','es',{numeric:true}));
  let h=`<div class="content"><div class="mesa-screen"><div style="width:100%;max-width:480px">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1.5rem">
      <div style="display:flex;align-items:center;gap:10px"><div style="width:40px;height:40px;border-radius:50%;background:var(--brand);color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700">${C.waiterName[0].toUpperCase()}</div><div><div style="font-size:16px;font-weight:600">${C.waiterName}</div><div style="font-size:12px;color:var(--muted)">Seleccioná una mesa</div></div></div>
      <button class="btn btn-ghost btn-sm" onclick="setWaiterStep('mesas')" style="font-size:12px">← Mis mesas</button>
    </div>
    <div class="mesa-grid">`;
  tables.forEach(t=>{
    const occ=tableOccupied(t._key);
    const orders=occ?Object.values(DB.orders).filter(o=>o.tableId===t._key&&o.status!=='cobrado'&&o.status!=='deudor'):[];
    const hasBilled=orders.some(o=>o.status==='billed');
    const total=orders.reduce((s,o)=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
    if(occ){
      const bg=hasBilled?'#7c3aed':'#dc2626';
      const bgLight=hasBilled?'#ede9fe':'#fee2e2';
      const emoji=hasBilled?'💜':'🔴';
      h+=`<button class="mesa-btn" onclick="waiterSelectMesa('${t._key}')" style="background:${bgLight};border:2px solid ${bg};position:relative;padding:16px 8px">
        <div style="font-size:15px;font-weight:700;color:${bg}">${t.label}</div>
        <div style="font-size:10px;font-weight:600;color:${bg};margin-top:3px">${emoji} ${hasBilled?'Pide cuenta':'En uso'}</div>
        ${total>0?`<div style="font-size:11px;color:${bg};opacity:.8;margin-top:2px">$${total.toLocaleString()}</div>`:''}
      </button>`;
    } else {
      h+=`<button class="mesa-btn" onclick="waiterSelectMesa('${t._key}')" style="background:var(--card);border:1.5px dashed #d1d5db;opacity:.75">
        <div style="font-size:15px;font-weight:600;color:var(--muted)">${t.label}</div>
        <div style="font-size:10px;color:#9ca3af;margin-top:3px">✓ Libre</div>
        ${t.capacity?`<div class="mesa-btn-label">${t.capacity} pers.</div>`:''}
      </button>`;
    }
  });
  h+=`</div></div></div></div>`;
  mc.innerHTML=h;
}
window.waiterSelectMesa=id=>{C.waiterTableId=id;C.waiterCart={};C.waiterCat=null;C.waiterCafCat=null;C.waiterSearch='';C.waiterMenuSection='platos';C.waiterStep='modeChoice';render();};
function renderWaiterModeChoice(mc){
  const table=DB.tables[C.waiterTableId];
  mc.innerHTML=`<div class="content"><div class="mode-screen"><div style="display:flex;align-items:center;gap:8px;margin-bottom:.5rem"><div style="width:32px;height:32px;border-radius:50%;background:var(--brand);color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700">${C.waiterName[0].toUpperCase()}</div><span style="font-size:14px;color:var(--muted)">${C.waiterName} · ${table?table.label:''}</span></div><div class="mesa-title" style="font-size:22px;margin-bottom:1.5rem">¿Cómo tomamos el pedido?</div><div class="mode-cards"><button class="mode-card" onclick="waiterChooseMode('general')"><div class="mode-card-icon">👥</div><div style="font-weight:600;margin-bottom:4px">General</div><div style="font-size:12px;color:var(--muted)">Un pedido para toda la mesa</div></button><button class="mode-card" onclick="waiterChooseMode('individual')"><div class="mode-card-icon">👤</div><div style="font-weight:600;margin-bottom:4px">Individual</div><div style="font-size:12px;color:var(--muted)">Pedido por persona</div></button><button class="mode-card" onclick="waiterQuickOrder()"><div class="mode-card-icon">⚡</div><div style="font-weight:600;margin-bottom:4px">Pedido rápido</div><div style="font-size:12px;color:var(--muted)">Con buscador y escáner</div></button></div><button class="back-btn" onclick="setWaiterStep('mesa')" style="margin-top:1rem">← Cambiar mesa</button></div></div>`;
}
window.waiterChooseMode=mode=>{C.waiterOrderMode=mode;if(mode==='individual')C.waiterStep='nameInput';else{C.waiterPersonName='';C.waiterStep='menu';}render();};
window.waiterAddForPerson=(pgIdx)=>{
  const info=window._wqKeys[pgIdx];
  if(!info)return;
  const [tableId,personName,orderMode]=info;
  openWaiterQuickOrderModal(tableId,personName||'',orderMode||'general');
};
window.waiterQuickOrder=()=>{
  openWaiterQuickOrderModal(C.waiterTableId);
};
window.waiterAddQuick=(tableId)=>{
  openWaiterQuickOrderModal(tableId);
};
function renderWaiterNameInput(mc){
  const clientes=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
  mc.innerHTML=`<div class="content"><div class="mode-screen">
    <div class="mesa-title" style="font-size:22px;margin-bottom:.5rem">Nombre del comensal</div>
    <div style="font-size:14px;color:var(--muted);margin-bottom:1.5rem">¿Para quién es este pedido?</div>
    <div style="position:relative;width:100%;max-width:320px;margin:0 auto">
      <input id="waiter-name-inp" style="width:100%;padding:12px 16px;border:0.5px solid var(--border);border-radius:10px;font-size:16px;font-family:inherit;text-align:center;background:var(--card);color:var(--text);box-sizing:border-box"
        placeholder="Nombre del comensal" value="${C.waiterPersonName||''}"
        oninput="waiterNombreInput(this.value)">
      <div id="waiter-clientes-dd" style="display:none;position:absolute;left:0;right:0;top:100%;background:var(--card);border:0.5px solid var(--border);border-radius:8px;z-index:100;max-height:200px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,.12);margin-top:4px;text-align:left">
        ${clientes.map(n=>`<div onclick="waiterSelectCliente('${n.replace(/'/g,"\\'")}') " style="padding:12px 16px;cursor:pointer;font-size:14px;border-bottom:0.5px solid var(--border)" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">${n}</div>`).join('')}
      </div>
    </div>
    <div style="display:flex;gap:10px;margin-top:1rem">
      <button class="btn btn-primary" onclick="waiterConfirmName()">Continuar →</button>
      <button class="back-btn" onclick="setWaiterStep('modeChoice')">← Volver</button>
    </div>
  </div></div>`;
  setTimeout(()=>{const el=document.getElementById('waiter-name-inp');if(el)el.focus();},50);
}
window.waiterNombreInput=val=>{
  C.waiterPersonName=val;
  const dd=document.getElementById('waiter-clientes-dd');if(!dd)return;
  const q=val.toLowerCase().trim();
  const clientes=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
  const filtered=q?clientes.filter(n=>n.toLowerCase().includes(q)):clientes;
  if(!filtered.length){dd.style.display='none';return;}
  dd.innerHTML=filtered.map(n=>`<div onclick="waiterSelectCliente('${n.replace(/'/g,"\\'")}') " style="padding:12px 16px;cursor:pointer;font-size:14px;border-bottom:0.5px solid var(--border)" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">${n}</div>`).join('');
  dd.style.display='block';
};
window.waiterSelectCliente=nombre=>{
  C.waiterPersonName=nombre;
  const inp=document.getElementById('waiter-name-inp');if(inp)inp.value=nombre;
  const dd=document.getElementById('waiter-clientes-dd');if(dd)dd.style.display='none';
};
window.waiterConfirmName=()=>{const inp=document.getElementById('waiter-name-inp');const name=(inp?inp.value:'').trim();if(!name){alert('Ingresá el nombre');return;}C.waiterPersonName=name;C.waiterStep='menu';render();};
function waiterCartCount(){return Object.values(C.waiterCart).reduce((s,v)=>s+v.qty,0);}
function waiterCartTotal(){return Object.entries(C.waiterCart).reduce((s,[key,v])=>{
  if(key.startsWith('mitad|'))return s+(v._mitadPrice||0)*v.qty;
  if(key.startsWith('promo|'))return s+(v._promoPrice||0)*v.qty;
  const id=key.includes('|')?key.split('|')[0]:key;const d=DB.dishes[id]||DB.cafeteriaItems[id];if(!d)return s;return s+(DB.cafeteriaItems[id]?Number(d.price):dishFinalPrice(d,v.qty,v.selectedType||null))*v.qty;},0);}
function buildWaiterMenuH(){
  const section=C.waiterMenuSection||'platos';
  const table=DB.tables[C.waiterTableId];
  const hasCaf=Object.keys(DB.cafeteriaCategories||{}).length>0||Object.values(DB.cafeteriaItems||{}).filter(d=>!d.unavailable).length>0;
  let menuH='<div style="display:flex;align-items:center;gap:8px;margin-bottom:.75rem;flex-wrap:wrap">'+
    '<button class="back-btn" onclick="setWaiterStep(\'mesas\')">← Mis mesas</button>'+
    '<div style="font-size:13px;color:var(--muted)"><strong style="color:var(--text)">'+(table?table.label:'')+'</strong>'+
    '<span class="'+(C.waiterOrderMode==='individual'?'order-type-chip ot-individual':'order-type-chip ot-general')+'" style="margin-left:6px">'+(C.waiterOrderMode==='individual'?'👤 '+C.waiterPersonName:'👥 General')+'</span>'+
    '<span style="margin-left:6px;font-size:11px;background:#dbeafe;color:#1e40af;padding:2px 8px;border-radius:6px">👩 '+C.waiterName+'</span></div></div>';
  if(hasCaf){menuH+='<div style="display:flex;background:#f3f4f6;border-radius:10px;padding:3px;gap:2px;margin-bottom:.75rem;width:fit-content">'+
    '<button onclick="setWaiterSection(\'platos\')" style="padding:6px 16px;border-radius:8px;border:none;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;background:'+(section==='platos'?'#fff':'transparent')+';color:'+(section==='platos'?'var(--text)':'var(--muted)')+'">🍽 Restaurant</button>'+
    '<button onclick="setWaiterSection(\'cafeteria\')" style="padding:6px 16px;border-radius:8px;border:none;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;background:'+(section==='cafeteria'?'#fff':'transparent')+';color:'+(section==='cafeteria'?'var(--text)':'var(--muted)')+'">☕ Cafetería</button></div>';}
  if(section==='cafeteria'){
    const allItems=Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k})).filter(d=>!d.unavailable);
    const cats=getCafCats().filter(c=>allItems.some(d=>d.cat===c._key));
    menuH+='<div class="cat-tabs">';cats.forEach(c=>{menuH+='<button class="cat-tab'+(C.waiterCafCat===c._key?' active':'')+'" onclick="setWaiterCafCat(\''+c._key+'\')">'+'<span class="cat-emoji">'+c.icon+'</span>'+c.label+'</button>';});menuH+='</div>';
    menuH+='<div class="menu-grid">';
    const filtered=C.waiterCafCat&&C.waiterCafCat!=='todos'?allItems.filter(d=>d.cat===C.waiterCafCat):allItems;
    filtered.forEach(d=>{const ci=C.waiterCart[d._key];const q=ci?ci.qty:0;const excl=ci&&ci.excluded&&ci.excluded.length?'<div class="excl-note">sin: '+ci.excluded.join(', ')+'</div>':'';menuH+='<div class="menu-card"><div class="menu-card-name">'+(d.emoji||'☕')+' '+d.name+'</div><div class="menu-card-desc">'+(d.desc||'')+'</div>'+excl+'<div class="menu-card-footer"><span class="menu-card-price">$'+Number(d.price).toLocaleString()+'</span>'+(q===0?'<button class="add-btn" onclick="waiterAddDish(\''+d._key+'\',\'caf\')">+</button>':'<div class="qty-ctrl"><button class="qty-btn" onclick="waiterRemove(\''+d._key+'\')">−</button><span class="qty-val">'+q+'</span><button class="qty-btn" onclick="waiterQuickAdd(\''+d._key+'\',\'caf\')">+</button></div>')+'</div></div>';});
    menuH+='</div>';
  } else {
    const allDishes=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(d=>!d.unavailable);
    const cats=getCats();const catIds=cats.map(c=>c._key).filter(id=>allDishes.some(d=>d.cat===id));
    const wsq=(C.waiterSearch||'').toLowerCase().trim();
    // Buscador
    menuH+=`<div style="margin-bottom:.75rem;position:relative">
      <input id="waiter-search" placeholder="🔍 Buscar plato..." value="${(C.waiterSearch||'').replace(/"/g,'&quot;')}"
        oninput="waiterSearchInput(this.value)"
        style="width:100%;padding:9px 36px 9px 12px;border:1.5px solid ${wsq?'var(--brand)':'var(--border)'};border-radius:10px;font-size:16px;font-family:inherit;background:var(--bg);box-sizing:border-box;outline:none">
      ${wsq?`<button onclick="waiterSearchClear()" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);border:none;background:none;cursor:pointer;font-size:16px;color:var(--muted);line-height:1">✕</button>`:''}
    </div>`;
    // Sin búsqueda: mostrar cat-tabs + filtro por cat
    if(!wsq){
      menuH+='<div class="cat-tabs" id="waiter-cat-tabs">';catIds.forEach(cid=>{const cat=cats.find(c=>c._key===cid);menuH+='<button class="cat-tab'+(C.waiterCat===cid?' active':'')+(cat&&cat.isPromo?' promo-tab':'')+'" onclick="setWaiterCat(\''+cid+'\')">'+(cat?'<span class="cat-emoji">'+cat.icon+'</span>'+cat.label:'<span class="cat-emoji">🍽</span>'+cid)+'</button>';});menuH+='</div>';
    }
    menuH+='<div class="menu-grid" id="waiter-dish-grid">';
    const filtered=(wsq
      ? allDishes.filter(d=>d.name.toLowerCase().includes(wsq)||(d.desc||'').toLowerCase().includes(wsq))
      : (C.waiterCat&&C.waiterCat!=='todos'?allDishes.filter(d=>d.cat===C.waiterCat):allDishes)
    ).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
    if(filtered.length===0)menuH+=`<div style="grid-column:1/-1;text-align:center;padding:2rem;color:var(--muted);font-size:14px">Sin resultados para "${C.waiterSearch}"</div>`;
    filtered.forEach(d=>{
      const hasTypes=d.hasTypes&&availableTypes(d).length>0;const hasCustom=d.customizable&&(d.ingredients||[]).length>0;
      const dishCat=cats.find(c=>c._key===d.cat);const isP=dishCat&&dishCat.isPromo&&(d.promoDiscount>0||d.is2x1);
      const fp=d.isMitadMitad?null:dishFinalPrice(d,1);const myEntries=Object.entries(C.waiterCart).filter(([k])=>k===d._key||k.startsWith(d._key+'|')||k.startsWith('mitad|'+d._key+'|'));
      const totalQty=myEntries.reduce((s,[,v])=>s+v.qty,0);
      const pickerOpen=C.waiterCustDishId===d._key;
      menuH+='<div class="menu-card'+(isP?' promo-card':'')+'"><div class="menu-card-name">'+d.name+'</div><div class="menu-card-desc">'+(d.desc||'')+'</div>';
      // Mostrar variantes disponibles como chips
      if(d.hasTypes&&!d.isMitadMitad){
        const avT=availableTypes(d);
        if(avT.length>0){menuH+='<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px">';avT.forEach(t=>{const tn=typeof t==='string'?t:t.name;menuH+=`<span style="font-size:11px;padding:2px 8px;border-radius:12px;background:#f3f4f6;color:#374151;border:0.5px solid #e5e7eb">${tn}</span>`;});menuH+='</div>';}
      }
      // Inline picker para el plato activo
      if(pickerOpen){
        const _d=d;const _isCaf=false;const _src='dish';
        const _hasTypes=hasTypes;const _hasCustom=hasCustom;
        const _selType=C.waiterPickType||null;const _selExcl=new Set(C.waiterPickExcl||[]);
        menuH+=`<div style="margin-top:8px;padding:10px;background:var(--bg);border-radius:10px;border:0.5px solid var(--border)">`;
        menuH+=`<div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px">${_hasTypes&&!_selType?'Elegí una variante':'Destildá lo que no querés'}</div>`;
        if(_hasTypes){
          const _avTypes=availableTypes(_d);
          menuH+=`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">`;
          _avTypes.forEach(_t=>{const _tn=typeof _t==='string'?_t:_t.name;const _tp=typeof _t==='object'&&_t.priceMode!=='base'?(_t.priceMode==='extra'?'+$'+(_t.priceExtra||0).toLocaleString():'$'+(_t.priceVal||0).toLocaleString()):null;const _ts=typeof _t==='object'&&_t.stock!=null?_t.stock:null;const _s=_selType===_tn;menuH+=`<button onclick="waiterPickType('${_tn.replace(/'/g,"\\'")}') " style="padding:8px 14px;border-radius:20px;border:0.5px solid ${_s?'var(--accent)':'var(--border)'};background:${_s?'var(--accent)':'var(--card)'};color:${_s?'#fff':'var(--text)'};font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">${_tn}${_tp?'<span style="font-size:11px;opacity:.75;margin-left:4px">'+_tp+'</span>':''}${_ts!=null?'<span style="font-size:10px;color:var(--muted);margin-left:4px">📦'+_ts+'</span>':''}</button>`;});
          menuH+=`</div>`;
        }
        if(_hasCustom&&(!_hasTypes||_selType)){
          menuH+=`<button onclick="waiterOpenCustModal('${d._key}','${(_selType||'').replace(/'/g,"\\'")}','dish')" style="width:100%;margin-top:6px;padding:8px;border-radius:8px;border:1.5px dashed var(--border);background:var(--bg);font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">🧩 Personalizar ingredientes</button>`;
        }
        const _canConfirm=(!_hasTypes||_selType)&&!_hasCustom;
        if(!_hasCustom){
          menuH+=`<div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn-primary" style="flex:1" ${_canConfirm?'':'disabled'} onclick="waiterConfirmDish('${d._key}','dish')">Agregar al pedido</button><button class="btn btn-ghost" onclick="waiterCancelPick()">Cancelar</button></div>`;
        } else {
          menuH+=`<div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn-ghost" onclick="waiterCancelPick()">Cancelar</button></div>`;
        }
        menuH+=`</div>`;
      }
      if(d.isMitadMitad){
        const _isOpen=C.mitadDishId===d._key;
        // Mostrar items de mitad en carrito
        myEntries.forEach(([k,v])=>{menuH+='<div style="font-size:11px;color:var(--muted);margin-top:2px">🍕 '+(v._mitadName||k)+'<div class="qty-ctrl" style="display:inline-flex;margin-left:6px"><button class="qty-btn" onclick="waiterRemove(\''+k+'\')">−</button><span class="qty-val">'+v.qty+'</span></div></div>';});
        menuH+='<div class="menu-card-footer"><span style="font-size:11px;color:var(--muted)">A definir</span><button class="add-btn" onclick="waiterAddDish(\''+d._key+'\',\'dish\')">+</button></div>';
        // Picker inline
        if(_isOpen&&d.mitadMitadCat){
          const _opts=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(dd=>dd.cat===d.mitadMitadCat&&!dd.unavailable&&!dd.oculto).sort((a,b)=>a.name.localeCompare(b.name,'es'));
          const _s=C.mitadStep||1;
          const _m1=C.mitad1?_opts.find(dd=>dd._key===C.mitad1):null;
          const _m2=C.mitad2?_opts.find(dd=>dd._key===C.mitad2):null;
          const _price=_m1&&_m2?Math.max(Number(_m1.price),Number(_m2.price)):null;
          menuH+=`<div style="margin-top:10px;padding-top:10px;border-top:0.5px solid var(--border)">
            <div style="display:flex;gap:8px;margin-bottom:10px">
              <div style="flex:1;padding:7px 10px;border-radius:8px;border:1.5px solid ${_m1?'var(--accent)':'var(--border)'};background:${_m1?'#fff5f7':'var(--bg)'};font-size:12px;text-align:center">
                <div style="font-size:10px;color:var(--muted)">1° mitad</div>
                <div style="font-weight:600">${_m1?_m1.name:'—'}</div>
              </div>
              <div style="flex:1;padding:7px 10px;border-radius:8px;border:1.5px solid ${_m2?'var(--accent)':'var(--border)'};background:${_m2?'#fff5f7':'var(--bg)'};font-size:12px;text-align:center">
                <div style="font-size:10px;color:var(--muted)">2° mitad</div>
                <div style="font-weight:600">${_m2?_m2.name:'—'}</div>
              </div>
            </div>
            <div style="font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px">Elegí la ${_s===1?'primera':'segunda'} mitad:</div>
            <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:10px">
              ${_opts.map(dd=>{const _sel=(_s===1&&C.mitad1===dd._key)||(_s===2&&C.mitad2===dd._key);return `<button onclick="waiterMitadPick('${dd._key}')" style="padding:8px 12px;border-radius:8px;border:1.5px solid ${_sel?'var(--accent)':'var(--border)'};background:${_sel?'#fff5f7':'var(--card)'};font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;display:flex;justify-content:space-between;align-items:center"><span>${dd.name}</span><span style="color:var(--accent)">$${Number(dd.price).toLocaleString()}</span></button>`;}).join('')}
            </div>
            ${_price!==null?`<div style="text-align:center;font-size:14px;font-weight:700;color:var(--accent);margin-bottom:8px">Total: $${_price.toLocaleString()}</div>`:''}
            <div style="display:flex;gap:8px">
              <button class="btn btn-primary" style="flex:1;font-size:13px" ${_m1&&_m2?'':'disabled'} onclick="waiterConfirmMitad()">Agregar al pedido</button>
              <button class="btn btn-ghost" style="font-size:13px" onclick="waiterCancelMitad()">Cancelar</button>
            </div>
          </div>`;
        }
      } else if(myEntries.length>0&&(hasTypes||hasCustom)){
        myEntries.forEach(([k,v])=>{const lbl=v.selectedType?'<span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">'+v.selectedType+'</span>':'';const excl=v.excluded&&v.excluded.length?'<div class="excl-note">sin: '+v.excluded.join(', ')+'</div>':'';menuH+=excl+'<div style="display:flex;align-items:center;gap:6px;margin-top:2px">'+lbl+'<div class="qty-ctrl"><button class="qty-btn" onclick="waiterRemove(\''+k+'\')">−</button><span class="qty-val">'+v.qty+'</span><button class="qty-btn" onclick="waiterQuickAdd(\''+k+'\',\'dish\')">+</button></div></div>';});
        if(!pickerOpen)menuH+='<div class="menu-card-footer"><span class="menu-card-price">'+(fp===null?'<span style="font-size:11px;color:var(--muted)">A definir</span>':'$'+fp.toLocaleString())+'</span><button class="add-btn" onclick="waiterAddDish(\''+d._key+'\',\'dish\')">+</button></div>';
      } else {
        if(!pickerOpen){menuH+='<div class="menu-card-footer"><span class="menu-card-price">$'+fp.toLocaleString()+'</span>';
        if(totalQty===0){menuH+='<button class="add-btn" onclick="waiterAddDish(\''+d._key+'\',\'dish\')">+</button>';}
        else{menuH+='<div class="qty-ctrl"><button class="qty-btn" onclick="waiterRemove(\''+d._key+'\')">−</button><span class="qty-val">'+totalQty+'</span><button class="qty-btn" onclick="waiterQuickAdd(\''+d._key+'\',\'dish\')">+</button></div>';}
        menuH+='</div>';}
      }
      menuH+='</div>';
    });
    menuH+='</div>';
  }
  return menuH;
}
function refreshWaiterMenuCol(){
  const _sl=document.querySelector('.cat-tabs')?.scrollLeft||0;
  const col=document.querySelector('.waiter-menu-col');
  if(col){col.innerHTML=buildWaiterMenuH();requestAnimationFrame(()=>{const el=document.querySelector('.cat-tabs');if(el)el.scrollLeft=_sl;const si=document.getElementById('waiter-search');if(si&&C.waiterSearch){si.focus();si.setSelectionRange(si.value.length,si.value.length);}});
    // Refresh mobile bar
    renderWaiterMenu(document.getElementById('main-content'));
    if(document.getElementById('waiter-cart-sheet'))showWaiterCartSheet();
    return;}
  const mc=document.getElementById('main-content');
  if(mc)renderWaiterMenu(mc);
}
function renderWaiterMenu(mc){
  const ct=waiterCartCount();
  const section=C.waiterMenuSection||'platos';
  if(section==='platos'){const _ad=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(d=>!d.unavailable);const _fc=getCats().find(c=>!c.isPromo&&_ad.some(d=>d.cat===c._key));if(!C.waiterCat&&_fc)C.waiterCat=_fc._key;}
  else{const _ai=Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k})).filter(d=>!d.unavailable);const _cc=getCafCats().filter(c=>_ai.some(d=>d.cat===c._key));if(!C.waiterCafCat&&_cc.length)C.waiterCafCat=_cc[0]._key;}
  const menuH=buildWaiterMenuH();
  const total=waiterCartTotal();
  const cartEntries=Object.entries(C.waiterCart).filter(([,v])=>v.qty>0);
  let cartH='<div class="cart-header"><span>'+(C.waiterOrderMode==='individual'?C.waiterPersonName:'Mesa')+'</span>'+(ct>0?'<span class="cart-tag">'+ct+' ítem'+(ct>1?'s':'')+'</span>':'')+'</div><div class="cart-body">';
  if(cartEntries.length===0)cartH+='<div class="cart-empty">Todavía no agregaste ningún plato.</div>';
  else cartEntries.forEach(([k,v])=>{
    // Mitad y mitad
    if(k.startsWith('mitad|')){
      cartH+='<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🍕</div><div class="cart-item-info"><div class="cart-item-name">'+(v._mitadName||'Pizza M&M')+'</div></div><div class="cart-qty"><button class="cqbtn" onclick="waiterRemove(\''+k+'\')">−</button><span class="cqval">'+v.qty+'</span><button class="cqbtn" onclick="waiterQuickAdd(\''+k+'\',\'dish\')">+</button></div><div class="cart-item-price">$'+((v._mitadPrice||0)*v.qty).toLocaleString()+'</div></div>';
      return;
    }
    const id=k.includes('|')?k.split('|')[0]:k;const d=DB.dishes[id]||DB.cafeteriaItems[id];if(!d)return;const isCaf=!!DB.cafeteriaItems[id];const fp=isCaf?Number(d.price):dishFinalPrice(d,v.qty);const icon=isCaf?(d.emoji||'☕'):(getCats().find(c=>c._key===d.cat)||{}).icon||'🍽';const typeTag=v.selectedType?'<span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">'+v.selectedType+'</span>':'';const exclNote=v.excluded&&v.excluded.length?'<div class="excl-note">sin: '+v.excluded.join(', ')+'</div>':'';cartH+='<div class="cart-item"><div style="font-size:16px;flex-shrink:0;color:var(--muted)">'+icon+'</div><div class="cart-item-info"><div class="cart-item-name">'+d.name+' '+typeTag+'</div>'+exclNote+'</div><div class="cart-qty"><button class="cqbtn" onclick="waiterRemove(\''+k+'\')">−</button><span class="cqval">'+v.qty+'</span><button class="cqbtn" onclick="waiterQuickAdd(\''+k+'\',\''+(isCaf?'caf':'dish')+'\')">+</button></div><div class="cart-item-price">$'+(fp*v.qty).toLocaleString()+'</div></div>';
  });
  cartH+='</div><div class="cart-footer">';
  if(cartEntries.length>0){cartH+='<div class="cart-total-row big"><span>Total</span><span>$'+total.toLocaleString()+'</span></div><button class="btn btn-primary btn-block" style="margin-top:10px" onclick="waiterPlaceOrder()">Confirmar pedido</button><button class="btn btn-ghost btn-block" style="margin-top:6px;color:var(--danger);border-color:var(--danger)" onclick="waiterLimpiarCarrito()">Limpiar carrito</button>';}
  cartH+='<button class="btn btn-outline btn-block" style="margin-top:8px" onclick="waiterNuevaMesa()">← Mis mesas</button></div>';
  const _wct=waiterCartCount();const _wtotal=waiterCartTotal();
  mc.innerHTML='<div class="content" style="padding:0;max-width:none"><div class="menu-layout"><div class="menu-col waiter-menu-col">'+menuH+'</div><div class="cart-col"><div class="cart-widget">'+cartH+'</div></div></div></div>'+(_wct>0?`<div class="mobile-cart-bar"><div class="mobile-cart-bar-left"><span class="mobile-cart-badge">${_wct}</span><span style="font-size:14px;font-weight:500">$${_wtotal.toLocaleString()}</span></div><button onclick="showWaiterCartSheet()" style="padding:10px 20px;border-radius:10px;border:none;background:#fff;color:var(--brand);font-family:inherit;font-size:14px;font-weight:700;cursor:pointer;flex-shrink:0">Ver carrito</button></div>`:'');
  updateTopbarCart();
}
// Waiter nav helpers
window.setWaiterStep=s=>{C.waiterStep=s;render();};
window.setWaiterSection=s=>{C.waiterMenuSection=s;C.waiterSearch='';if(s==='platos')C.waiterCat=null;else C.waiterCafCat=null;C._catScrollReset=true;render();scrollActiveCat();};
window.setWaiterCat=id=>{C.waiterCat=id;C.waiterSearch='';render();scrollActiveCat();};
window.waiterSearchInput=val=>{
  C.waiterSearch=val;
  const wsq=val.toLowerCase().trim();
  const allDishes=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(d=>!d.unavailable);
  const cats=getCats();
  const inp=document.getElementById('waiter-search');
  if(inp)inp.style.borderColor=wsq?'var(--brand)':'var(--border)';
  // Show/hide cat-tabs
  const tabsEl=document.getElementById('waiter-cat-tabs');
  if(tabsEl)tabsEl.style.display=wsq?'none':'';
  // Show/hide clear button (sibling of input)
  const wrap=inp&&inp.parentNode;
  if(wrap){let cb=wrap.querySelector('button');if(wsq&&!cb){cb=document.createElement('button');cb.onclick=()=>window.waiterSearchClear();cb.style.cssText='position:absolute;right:8px;top:50%;transform:translateY(-50%);border:none;background:none;cursor:pointer;font-size:16px;color:var(--muted);line-height:1';cb.textContent='✕';wrap.appendChild(cb);}else if(!wsq&&cb)cb.remove();}
  // Update grid
  const grid=document.getElementById('waiter-dish-grid');
  if(!grid)return;
  const filtered=(wsq
    ? allDishes.filter(d=>d.name.toLowerCase().includes(wsq)||(d.desc||'').toLowerCase().includes(wsq))
    : (C.waiterCat?allDishes.filter(d=>d.cat===C.waiterCat):allDishes)
  ).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
  if(filtered.length===0){grid.innerHTML=`<div style="grid-column:1/-1;text-align:center;padding:2rem;color:var(--muted);font-size:14px">Sin resultados para "${val}"</div>`;return;}
  grid.innerHTML=filtered.map(d=>{
    const cat=cats.find(c=>c._key===d.cat);
    const catLabel=wsq&&cat?`<span style="font-size:10px;background:#f3f4f6;color:var(--muted);padding:1px 6px;border-radius:4px;margin-left:4px">${cat.icon} ${cat.label}</span>`:'';
    const fp=dishFinalPrice(d,1);
    const myEntries=Object.entries(C.waiterCart).filter(([k])=>k===d._key||k.startsWith(d._key+'|'));
    const totalQty=myEntries.reduce((s,[,v])=>s+v.qty,0);
    return `<div class="menu-card"><div class="menu-card-name">${d.name}${catLabel}</div><div class="menu-card-desc">${d.desc||''}</div><div class="menu-card-footer"><span class="menu-card-price">$${fp.toLocaleString()}</span>${totalQty===0?`<button class="add-btn" onclick="waiterAddDish('${d._key}','dish')">+</button>`:`<div class="qty-ctrl"><button class="qty-btn" onclick="waiterRemove('${d._key}')">−</button><span class="qty-val">${totalQty}</span><button class="qty-btn" onclick="waiterAddDish('${d._key}','dish')">+</button></div>`}</div></div>`;
  }).join('');
};
window.waiterSearchClear=()=>{
  C.waiterSearch='';
  const inp=document.getElementById('waiter-search');
  if(inp){inp.value='';inp.focus();inp.style.borderColor='var(--border)';}
  window.waiterSearchInput('');
};
window.setWaiterCafCat=id=>{C.waiterCafCat=id;render();scrollActiveCat();};
window.waiterNuevaMesa=()=>{C.waiterTableId=null;C.waiterCart={};C.waiterCat=null;C.waiterCafCat=null;C.waiterStep='mesas';render();};
window.waiterLimpiarCarrito=()=>{C.waiterCart={};render();};
window.showWaiterCartSheet=()=>{
  document.getElementById('waiter-cart-sheet')?.remove();
  const cartEntries=Object.entries(C.waiterCart).filter(([,v])=>v.qty>0);
  const wct=waiterCartCount();
  let itemsH='';
  let total=0;
  cartEntries.forEach(([k,v])=>{
    // mitad y mitad
    if(k.startsWith('mitad|')){
      total+=(v._mitadPrice||0)*v.qty;
      itemsH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🍕</div><div class="cart-item-info"><div class="cart-item-name">${v._mitadName||'Pizza M&M'}</div></div><div class="cart-qty"><button class="cqbtn" onclick="waiterRemove('${k}')">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="waiterQuickAdd('${k}','dish')">+</button></div><div class="cart-item-price">$${((v._mitadPrice||0)*v.qty).toLocaleString()}</div></div>`;
      return;
    }
    const id=k.includes('|')?k.split('|')[0]:k;
    const d=DB.dishes[id]||DB.cafeteriaItems[id];if(!d)return;
    const isCaf=!!DB.cafeteriaItems[id];
    const fp=isCaf?Number(d.price):dishFinalPrice(d,v.qty);
    total+=fp*v.qty;
    const icon=isCaf?(d.emoji||'☕'):(getCats().find(c=>c._key===d.cat)||{}).icon||'🍽';
    const typeTag=v.selectedType?`<span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:4px">${v.selectedType}</span>`:'';
    const exclNote=exclArr(v.excluded).length?`<div style="font-size:11px;color:#b45309">sin: ${exclArr(v.excluded).join(", ")}</div>`:'';
    itemsH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">${icon}</div><div class="cart-item-info"><div class="cart-item-name">${d.name} ${typeTag}</div>${exclNote}</div><div class="cart-qty"><button class="cqbtn" onclick="waiterRemove('${k}')">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="waiterQuickAdd('${k}','${isCaf?'caf':'dish'}')">+</button></div><div class="cart-item-price">$${(fp*v.qty).toLocaleString()}</div></div>`;
  });
  const table=DB.tables[C.waiterTableId];
  const overlay=document.createElement('div');
  overlay.id='waiter-cart-sheet';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:600;display:flex;align-items:flex-end;justify-content:center';
  overlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;max-height:85vh;display:flex;flex-direction:column;padding-bottom:env(safe-area-inset-bottom)">
    <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px 12px;border-bottom:0.5px solid var(--border)">
      <div style="font-size:15px;font-weight:600">${table?table.label:'Mesa'} <span style="font-size:13px;font-weight:400;color:var(--muted);margin-left:4px">${wct} ítem${wct!==1?'s':''}</span></div>
      <button onclick="document.getElementById('waiter-cart-sheet').remove()" style="border:none;background:var(--bg);border-radius:50%;width:30px;height:30px;font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;color:var(--muted)">✕</button>
    </div>
    <div style="overflow-y:auto;flex:1;padding:4px 0">${itemsH||'<div style="padding:2rem;text-align:center;color:var(--muted)">Carrito vacío</div>'}</div>
    <div style="padding:14px 18px;border-top:0.5px solid var(--border)">
      <div class="cart-total-row big" style="margin-bottom:12px"><span>Total</span><span>$${total.toLocaleString()}</span></div>
      <button class="btn btn-primary btn-block" onclick="document.getElementById('waiter-cart-sheet').remove();waiterPlaceOrder()">Confirmar pedido</button>
      <button class="btn btn-ghost btn-block" style="margin-top:6px;color:var(--danger);border-color:var(--danger)" onclick="document.getElementById('waiter-cart-sheet').remove();waiterLimpiarCarrito()">Limpiar carrito</button>
      <button class="btn btn-outline btn-block" style="margin-top:6px" onclick="document.getElementById('waiter-cart-sheet').remove();waiterNuevaMesa()">← Mis mesas</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
};
window.waiterOpenPayPickerGroup=(tableId,pKey)=>{C.waiterPayMesa=tableId+'|'+pKey;C.waiterPayMethod=null;render();};
window.waiterOpenPayPicker=tableId=>{C.waiterPayMesa=tableId;C.waiterPayMethod=null;render();};
window.waiterCancelPayPicker=()=>{C.waiterPayMesa=null;C.waiterPayMethod=null;render();};
window.waiterSelectPayMethod=pm=>{C.waiterPayMethod=pm;render();};
window.waiterRequestBillGroup=async(keys,tableId,pKey)=>{
  if(!C.waiterPayMethod){alert('Seleccioná el medio de pago');return;}
  const pm=C.waiterPayMethod;
  for(const k of keys){
    await update(ref(db,`orders/${k}`),{status:'billed',billRequested:true,paymentMethod:pm});
  }
  C.waiterPayMesa=null;C.waiterPayMethod=null;render();
};
window.waiterMarkCobradoGroup=async(keys)=>{
  if(!getCajaAbierta()){alert('La caja está cerrada.');return;}
  let total=0;let tableLabel='';let personName='';
  for(const k of keys){
    const o=DB.orders[k];if(!o)continue;
    total+=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
    if(!tableLabel){const t=DB.tables[o.tableId];tableLabel=t?t.label:(o.tableId||'Mesa');}
    if(!personName&&o.personName)personName=o.personName;
  }
  const grupoDisc=keys.map(k=>DB.orders[k]).find(o=>o&&o._grupoDescuento!=null);
  const preDisc=grupoDisc?{descuento:grupoDisc._grupoDescuento||0,pct:grupoDisc._grupoPct||0}:null;
  const existingPm=keys.map(k=>DB.orders[k]?.paymentMethod).find(Boolean)||null;
  const yaPagado=keys.reduce((s,k)=>{const o=DB.orders[k];return s+(o?o._pagosParciales||0:0);},0);
  const totalConDesc=preDisc?total-preDisc.descuento:total;
  const saldoRestante=Math.max(0,totalConDesc-yaPagado);

  // Verificar deudas pendientes del cliente
  const deudaPersonaW=personName?Object.values(DB.orders||{}).filter(o=>
    o.status==='deudor'&&
    ((o.deudorNombre||'').toLowerCase().trim()===personName.toLowerCase().trim()||
     (o.personName||'').toLowerCase().trim()===personName.toLowerCase().trim())
  ):[];
  const deudaTotalW=(()=>{const nom=(personName||"").toLowerCase().trim();return (window._deudorSaldoByNombre&&window._deudorSaldoByNombre[nom]!=null?window._deudorSaldoByNombre[nom]:[...Object.values(DB.orders||{}),...Object.values(DB.deudoresDB||{})].filter(o=>o.status==="deudor"&&((o.deudorNombre||"").toLowerCase().trim()===nom||(o.personName||"").toLowerCase().trim()===nom)).reduce((s,o)=>s+(o.saldoPendiente!=null?Number(o.saldoPendiente):0),0));})();

  // Elección total / parcial
  const eleccion=await new Promise(res=>{
    const ov=document.createElement('div');
    ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
    ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
      <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Cobrar</div>
      <div style="font-size:13px;color:var(--muted);margin-bottom:12px">${tableLabel}${personName?' · '+personName:''}</div>
      ${deudaTotalW>0?`<div style="padding:10px 14px;background:#fef2f2;border:0.5px solid #fca5a5;border-radius:10px;margin-bottom:12px">
        <div style="font-size:13px;font-weight:600;color:#dc2626;margin-bottom:2px">⚠️ Este cliente tiene deudas pendientes</div>
        <div style="font-size:11px;color:#b91c1c">¿Desea cobrarla junto con este pedido?</div>
        <button id="ch-cobrar-deuda" style="margin-top:8px;width:100%;padding:7px;border-radius:7px;border:none;background:#dc2626;color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">→ Ir a Deudores</button>
      </div>`:''}
      <div style="background:var(--bg);border-radius:10px;padding:10px 14px;margin-bottom:12px">
        ${yaPagado>0?`<div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:12px;color:#059669">Ya pagado</span><span style="font-size:13px;font-weight:600;color:#059669">$${yaPagado.toLocaleString()}</span></div>`:''}
        <div style="display:flex;justify-content:space-between"><span style="font-size:13px;font-weight:600">Saldo</span><span style="font-size:18px;font-weight:700;color:var(--accent)">$${saldoRestante.toLocaleString()}</span></div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <button id="ch-total" style="padding:11px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💵 Cobrar total ($${saldoRestante.toLocaleString()})</button>
        <button id="ch-parcial" style="padding:11px;border-radius:8px;border:0.5px solid #d97706;background:#fef3c7;color:#92400e;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💳 Pago parcial</button>
        <button id="ch-cancel" style="padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>
    </div>`;
    document.body.appendChild(ov);
    ov.querySelector('#ch-cobrar-deuda')?.addEventListener('click',()=>{ov.remove();res('ir-deudores');});
    ov.querySelector('#ch-total').onclick=()=>{ov.remove();res('total');};
    ov.querySelector('#ch-parcial').onclick=()=>{ov.remove();res('parcial');};
    ov.querySelector('#ch-cancel').onclick=()=>{ov.remove();res(null);};
  });
  if(!eleccion)return;
  if(eleccion==='ir-deudores'){adminMainTab('deudores');return;}

  if(eleccion==='parcial'){
    const resultado=await new Promise(res=>{
      const ov=document.createElement('div');
      ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
      const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];
      let montoParcial=saldoRestante;let pmSel=null;
      const renderOv=()=>{
        ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
          <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Pago parcial</div>
          <div style="font-size:13px;color:var(--muted);margin-bottom:12px">Saldo: <strong>$${saldoRestante.toLocaleString()}</strong></div>
          <div class="form-group" style="margin-bottom:12px"><label>Monto a cobrar ahora</label>
            <input id="pp-monto" type="number" min="1" max="${saldoRestante}" value="${montoParcial}" style="font-size:20px;font-weight:700;text-align:center;padding:10px;width:100%;border:1.5px solid var(--brand);border-radius:8px;font-family:inherit;box-sizing:border-box">
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">
            ${pms.map(p=>`<button data-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:1.5px solid ${pmSel===p.v?'var(--accent)':'var(--border)'};background:${pmSel===p.v?'#fff5f7':'var(--card)'};color:${pmSel===p.v?'var(--accent)':'var(--text)'};font-size:12px;font-weight:${pmSel===p.v?600:400};cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
          </div>
          <button id="pp-ok" ${pmSel?'':' disabled'} style="width:100%;padding:11px;border-radius:8px;border:none;background:${pmSel?'#059669':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${pmSel?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${pmSel?1:.6}">Registrar pago</button>
          <button id="pp-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
        </div>`;
        ov.querySelector('#pp-monto').addEventListener('input',e=>{montoParcial=Math.min(saldoRestante,Math.max(0,Number(e.target.value)||0));});
        ov.querySelectorAll('[data-pm]').forEach(btn=>{btn.onclick=()=>{pmSel=btn.dataset.pm;renderOv();};});
        ov.querySelector('#pp-ok')?.addEventListener('click',()=>{const m=Math.max(0,Number(ov.querySelector('#pp-monto').value)||0);if(!m||!pmSel)return;ov.remove();res({monto:m,pm:pmSel});});
        ov.querySelector('#pp-cancel').onclick=()=>{ov.remove();res(null);};
      };
      document.body.appendChild(ov);renderOv();
    });
    if(!resultado)return;
    const {monto:montoCobrado,pm}=resultado;
    const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
    const hoy=new Date().toISOString().slice(0,10);
    await push(ref(db,'caja'),{tipo:'venta',concepto:`Pago parcial: ${tableLabel}${personName?' · '+personName:''} (${pmL[pm]||pm}) — quedan $${(saldoRestante-montoCobrado).toLocaleString()}`,monto:montoCobrado,fecha:hoy,ts:Date.now(),paymentMethod:pm,parcial:true});
    const nuevoYaPagado=yaPagado+montoCobrado;
    const cubierto=nuevoYaPagado>=totalConDesc;
    const nuevoPago={monto:montoCobrado,pm,fecha:new Date().toISOString().slice(0,10),ts:Date.now()};
    let isFirst1=true;for(const k of keys){const o=DB.orders[k];if(!o)continue;const histData=isFirst1?[...( Array.isArray(o._historialPagos)?o._historialPagos:Object.values(o._historialPagos||{})),nuevoPago]:undefined;isFirst1=false;const upd={...(histData!==undefined?{_pagosParciales:nuevoYaPagado,_yaPago:nuevoYaPagado}:{}),_ultimoPm:pm,...(histData!==undefined?{_historialPagos:histData}:{}),...(cubierto?{status:'cobrado',paymentMethod:pm,cobradoAt:Date.now()}:{})};await update(ref(db,`orders/${k}`),upd);}
    if(cubierto){const _pd=splitPrevDesc(keys);if(_pd)await update(ref(db,`orders/${keys[0]}`),{descuento:_pd});await descontarStockOrders(keys);}
    render();return;
  }

  // Pago total
  const creditoInfo=personName?findClienteByName(personName):null;
  const creditoDisp2=creditoInfo?creditoInfo.credito||0:0;
  let creditoUsado=0;
  if(creditoDisp2>0){
    const confirmar=await new Promise(res=>{
      const ov=document.createElement('div');
      ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
      const usado=Math.min(creditoDisp2,saldoRestante);const resto=Math.max(0,saldoRestante-usado);
      ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:700;margin-bottom:8px">💚 Crédito a favor</div>
        <div style="background:#f0fdf4;border-radius:10px;padding:12px 14px;margin-bottom:14px;border:0.5px solid #bbf7d0">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:13px">Saldo</span><span style="font-weight:600">$${saldoRestante.toLocaleString()}</span></div>
          <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:13px;color:#059669">Crédito</span><span style="font-weight:600;color:#059669">-$${creditoDisp2.toLocaleString()}</span></div>
          <div style="border-top:0.5px solid #bbf7d0;margin:8px 0"></div>
          <div style="display:flex;justify-content:space-between"><span style="font-weight:600">A cobrar</span><span style="font-size:18px;font-weight:700;color:${resto===0?'#059669':'var(--accent)'}>$${resto.toLocaleString()}</span></div>
        </div>
        <div style="display:flex;gap:8px">
          <button id="cr-si" style="flex:1;padding:10px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">✓ Aplicar</button>
          <button id="cr-no" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">No</button>
        </div>
      </div>`;
      document.body.appendChild(ov);
      ov.querySelector('#cr-si').onclick=()=>{ov.remove();res('si');};
      ov.querySelector('#cr-no').onclick=()=>{ov.remove();res('no');};
    });
    if(confirmar==='si')creditoUsado=Math.min(creditoDisp2,saldoRestante);
  }
  const totalParaPagar=Math.max(0,saldoRestante-creditoUsado);
  const res=totalParaPagar>0?await showPaymentChoiceModal(null,totalParaPagar,null,existingPm):null;
  if(totalParaPagar>0&&!res)return;
  const pm=res?.pm||'credito_cliente';const pmDetail=res?.pmDetail||null;
  const descuento=(res?.descuento||0)+creditoUsado+(preDisc?.descuento||0)+splitPrevDesc(keys);const pct=preDisc?.pct||res?.pct||0;
  const totalFinal=totalParaPagar-(res?.descuento||0);
  const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  for(const k of keys){await update(ref(db,`orders/${k}`),{status:'cobrado',paymentMethod:pm,cobradoAt:Date.now(),descuento:k===keys[0]?descuento:0,pct});}
  if(creditoUsado>0)await update(ref(db,`clientes/${creditoInfo.key}`),{credito:Math.max(0,creditoDisp2-creditoUsado)});
  await descontarStockOrders(keys);
  const hoy=new Date().toISOString().slice(0,10);
  if(getCajaAbierta()&&totalFinal>0){
    if(pmDetail&&pmDetail.length>1){
      for(const p of pmDetail){const montoP=Number(p.monto)||0;if(!montoP)continue;await push(ref(db,'caja'),{tipo:'venta',concepto:`${tableLabel}${personName?' · '+personName:''} (${pmL[p.pm]||p.pm})${pct>0?` -${pct}%`:''}`,monto:montoP,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:p.pm});}
    } else {
      await push(ref(db,'caja'),{tipo:'venta',concepto:`${tableLabel}${personName?' · '+personName:''} (${pmL[pm]||pm})${pct>0?` -${pct}%`:''}`,monto:totalFinal,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm,descuento,pct});
    }
  }
  render();
};

// ══════════════════════════════════════════════════
// DIVIDIR CUENTA (mozas): cada persona paga su parte, con su medio de pago y su descuento
// ══════════════════════════════════════════════════
// Modelo: cada pago queda en orders/<primer pedido>/_cobrosDiv (lista). Las unidades (u) son
// fracciones de la cantidad pedida (¼ de pizza = 0.25). _pagosParciales/_yaPago guardan lo
// cobrado en valor de lista (sin descuento ni redondeo) para que el saldo coincida con el
// resto de la app. El pedido pasa a 'cobrado' recién cuando todas las unidades están cobradas.

// <split-pure>
const _r10=n=>Math.round(n/10)*10;                       // redondeo a $10
const _EPS=0.005;
function _fracTxt(u){
  const w=Math.floor(u+1e-9), f=u-w;
  const m=[[0,''],[0.25,'¼'],[1/3,'⅓'],[0.5,'½'],[2/3,'⅔'],[0.75,'¾'],[1,'']];
  const hit=m.find(([v])=>Math.abs(f-v)<0.004);
  if(hit){ const ww=hit[0]===1?w+1:w; const fr=hit[1]; if(!ww&&fr)return fr; if(!ww)return '0'; return ww+fr; }
  return String(Math.round(u*100)/100);
}
function _splitRemaining(items,prior,personas,k){
  const it=items.find(x=>x.k===k); if(!it)return 0;
  const used=(prior[k]||0)+personas.reduce((s,p)=>s+(p.asig[k]||0),0);
  const r=it.qty-used; return r<_EPS?0:r;
}
function _splitGross(items,p){ return items.reduce((s,it)=>s+Math.round((p.asig[it.k]||0)*it.unit),0); }
// Monto a cobrar: descuento % (si corresponde) y luego redondeo a $10. Lo que sobre o falte lo absorbe el bar.
function _splitNeto(gross,disc,pct){
  const conDesc=disc?gross-Math.round(gross*(pct||0)/100):gross;
  const neto=Math.max(0,_r10(conDesc));
  return {neto,desc:gross-neto};
}
// ¿Quedan cubiertas todas las unidades si se cobra a la persona p (más lo ya cobrado)?
function _splitCoversAll(items,prior,personas,p){
  return items.every(it=>{
    const paid=(prior[it.k]||0)+personas.filter(x=>x.paid).reduce((s,x)=>s+(x.asig[it.k]||0),0)+(p.paid?0:(p.asig[it.k]||0));
    return it.qty-paid<_EPS;
  });
}
// </split-pure>

function _esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
const _SPLIT_PMS=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transfer.'},{v:'mercadopago',l:'📱 Mercado Pago'}];
const _SPLIT_PM_LABEL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};

window.waiterSplitBill=(keys,tableId)=>{ openSplitBill(keys,tableId); };
// Descuento + redondeo ya registrado por pagos divididos (para no perderlo al cobrar el resto por otra vía)
function splitPrevDesc(keys){
  const h=(keys||[]).map(k=>DB.orders[k]).find(o=>o&&o._cobrosDiv); if(!h)return 0;
  const arr=Array.isArray(h._cobrosDiv)?h._cobrosDiv:Object.values(h._cobrosDiv||{});
  return arr.reduce((t,c)=>t+(Number(c.desc)||0),0);
}

async function openSplitBill(keys,tableId){
  if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
  const orders=(keys||[]).map(k=>({k,o:DB.orders[k]})).filter(x=>x.o&&x.o.status!=='cobrado'&&x.o.status!=='deudor');
  if(!orders.length)return;
  if(orders.some(x=>x.o.status==='pending'||x.o.status==='preparing')){
    alert('Hay pedidos que todavía no se entregaron. Dividí la cuenta cuando estén entregados.');return;
  }
  const tLabel=tableLabel(tableId);
  const groupName=orders.map(x=>x.o.personName).find(Boolean)||'';

  // Ítems agregados (por nombre + tipo) con precio unitario promedio
  const map={};
  orders.forEach(({o})=>(o.items||[]).forEach(i=>{
    const k=i.name+(i.selectedType?'|'+i.selectedType:'');
    const p=Number(i.finalPrice||i.price)||0;
    if(!map[k])map[k]={k,name:i.name,type:i.selectedType||null,qty:0,total:0};
    map[k].qty+=Number(i.qty)||0; map[k].total+=p*(Number(i.qty)||0);
  }));
  const items=Object.values(map).filter(x=>x.qty>0).map(x=>({...x,unit:x.total/x.qty}));
  const G=items.reduce((s,x)=>s+Math.round(x.total),0);
  if(!items.length||G<=0)return;

  // Cobros anteriores de esta cuenta (si ya se había empezado a dividir)
  const holder=orders.find(x=>x.o._cobrosDiv);
  const prevCobros=holder?(Array.isArray(holder.o._cobrosDiv)?holder.o._cobrosDiv:Object.values(holder.o._cobrosDiv||{})):[];
  const prior={}; let priorGross=0;
  prevCobros.forEach(c=>{priorGross+=Number(c.bruto)||0;(c.items||[]).forEach(i=>{prior[i.k]=(prior[i.k]||0)+(Number(i.u)||0);});});
  const hadGroupDisc=orders.some(x=>(x.o._grupoDescuento||0)>0);
  // Si ya hay un pago parcial hecho con "Pago parcial" (no dividido), no mezclar los dos métodos
  const yaPagoRegistrado=Math.max(0,...orders.map(x=>Number(x.o._pagosParciales)||0));
  if(yaPagoRegistrado>priorGross+1){
    alert(`Esta cuenta ya tiene un pago parcial de $${yaPagoRegistrado.toLocaleString('es-AR')} registrado con "Pago parcial". Cobrá el saldo con el botón "Cobrar ✓" para no cobrar dos veces.`);
    return;
  }
  // Historial de pagos del grupo: se acumula durante la sesión para no pisar los pagos anteriores
  const firstKey=holder?holder.k:orders[0].k;
  const _h0=(holder?holder.o:orders[0].o)._historialPagos;
  const histAcc=Array.isArray(_h0)?[..._h0]:Object.values(_h0||{});

  const S={mode:null,ready:false,n:2,names:[],personas:[],active:0,nextId:1,ticketSent:{}};
  const newPersona=name=>{const id=S.nextId++;return{id,nombre:(name||'').trim().slice(0,30)||('Persona '+id),asig:{},pm:null,disc:false,pct:C._splitPct||10,paid:false,grossPaid:0,netoPaid:0,busy:false};};

  const ov=document.createElement('div');
  ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:flex-end;justify-content:center;padding:0';
  const box=document.createElement('div');
  box.style.cssText='background:var(--card);border-radius:16px 16px 0 0;width:100%;max-width:520px;max-height:94vh;overflow-y:auto;box-shadow:0 -10px 40px rgba(0,0,0,.3);position:relative';
  ov.appendChild(box); document.body.appendChild(ov);
  const close=()=>{ if(ov.parentNode)ov.remove(); render(); };

  const rem=k=>_splitRemaining(items,prior,S.personas,k);
  const remMoney=()=>items.reduce((s,it)=>s+Math.round(rem(it.k)*it.unit),0);
  const act=()=>S.personas[S.active];
  const money=n=>'$'+Math.round(n).toLocaleString('es-AR');

  const addUnits=(p,it,u)=>{
    const r=rem(it.k); if(r<=0)return;
    let add=Math.min(u,r); if(r-add<0.02)add=r;
    p.asig[it.k]=(p.asig[it.k]||0)+add;
  };
  const grossFor=p=>{
    // La persona que cierra la cuenta paga exactamente lo que falta (evita diferencias por redondeo)
    if(_splitCoversAll(items,prior,S.personas,p)){
      const paidSession=S.personas.filter(x=>x.paid).reduce((s,x)=>s+x.grossPaid,0);
      return Math.max(0,G-priorGross-paidSession);
    }
    return _splitGross(items,p);
  };

  const view=()=>{
    const scroll=box.scrollTop;
    const p=act();
    const sinAsignar=remMoney();
    const paidSession=S.personas.filter(x=>x.paid).reduce((s,x)=>s+x.grossPaid,0);
    const falta=Math.max(0,G-priorGross-paidSession);          // lo que todavía no se cobró (valor de lista)
    const cobrado=priorGross+paidSession;
    const nadiePago=!S.personas.some(x=>x.paid);
    const cuentaCerrada=falta<=0&&S.personas.some(x=>x.paid);

    // ── encabezado (siempre visible): cuenta, cobrado y lo que falta
    let h=`<div style="position:sticky;top:0;background:var(--card);z-index:2;padding:14px 16px 10px;border-bottom:0.5px solid var(--border)">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
        <div><div style="font-size:16px;font-weight:700">✂️ Dividir cuenta</div>
        <div style="font-size:12px;color:var(--muted)">${_esc(tLabel)}${groupName?' · '+_esc(groupName):''}</div></div>
        <button id="sp-close" style="border:none;background:none;font-size:22px;line-height:1;cursor:pointer;color:var(--muted);padding:0 4px">✕</button>
      </div>
      <div style="display:flex;gap:6px;margin-top:8px">
        <div style="flex:1;background:var(--bg);border-radius:8px;padding:6px 8px"><div style="font-size:10px;color:var(--muted)">CUENTA</div><div style="font-size:14px;font-weight:700">${money(G)}</div></div>
        <div style="flex:1;background:#ecfdf5;border-radius:8px;padding:6px 8px"><div style="font-size:10px;color:#047857">COBRADO</div><div style="font-size:14px;font-weight:700;color:#047857">${money(cobrado)}</div></div>
        <div style="flex:1;background:${falta>0?'#fff7ed':'#ecfdf5'};border-radius:8px;padding:6px 8px"><div style="font-size:10px;color:${falta>0?'#c2410c':'#047857'}">FALTA</div><div style="font-size:14px;font-weight:700;color:${falta>0?'#c2410c':'#047857'}">${money(falta)}</div></div>
      </div>
      ${hadGroupDisc?`<div style="margin-top:6px;font-size:11px;color:#92400e;background:#fef3c7;border-radius:6px;padding:4px 8px">El descuento general del grupo no se aplica al dividir: se elige por persona.</div>`:''}
    </div><div style="padding:12px 16px 16px">`;

    if(prevCobros.length){
      h+=`<div style="margin-bottom:10px;font-size:12px;color:var(--muted)">Ya pagaron antes: ${prevCobros.map(c=>`<span style="display:inline-block;background:#d1fae5;color:#065f46;border-radius:6px;padding:1px 7px;margin:2px 2px 0 0">${_esc(c.nombre)} ${money(c.neto)}</span>`).join('')}</div>`;
    }

    // ═════════ PASO 1: elegir cómo dividir ═════════
    if(!S.mode){
      const ejemplo=n=>money(_r10(sinAsignar/n));
      h+=`<div style="font-size:15px;font-weight:700;margin:4px 0 10px">¿Cómo dividimos la cuenta?</div>
        <button id="sp-mode-equal" style="display:block;width:100%;text-align:left;padding:14px;border-radius:12px;border:1.5px solid var(--border);background:var(--card);cursor:pointer;font-family:inherit;margin-bottom:10px">
          <div style="font-size:16px;font-weight:700">➗ En partes iguales</div>
          <div style="font-size:12px;color:var(--muted);margin-top:3px">Todos pagan lo mismo. Por ejemplo, entre 4 son ${ejemplo(4)} cada uno.</div>
        </button>
        <button id="sp-mode-items" style="display:block;width:100%;text-align:left;padding:14px;border-radius:12px;border:1.5px solid var(--border);background:var(--card);cursor:pointer;font-family:inherit">
          <div style="font-size:16px;font-weight:700">🍕 Por ítem</div>
          <div style="font-size:12px;color:var(--muted);margin-top:3px">Cada uno paga lo que consumió: ¼ de pizza, ½ botella, etc.</div>
        </button>`;
      h+=`</div>`;
      box.innerHTML=h; box.scrollTop=scroll;
      box.querySelector('#sp-close').onclick=close;
      box.querySelector('#sp-mode-equal').onclick=()=>{S.mode='iguales';S.ready=false;view();};
      box.querySelector('#sp-mode-items').onclick=()=>{S.mode='items';S.ready=true;S.personas=[];S.active=0;view();};
      return;
    }

    const volver=nadiePago?`<button id="sp-back" style="border:none;background:none;color:var(--accent);font-size:13px;font-weight:600;cursor:pointer;padding:0 0 8px;font-family:inherit">← Cambiar forma de dividir</button>`:'';

    // ═════════ PARTES IGUALES · configurar cuántos y quiénes ═════════
    if(S.mode==='iguales'&&!S.ready){
      const n=S.n; const cada=_r10(sinAsignar/n);
      h+=volver+`<div style="font-size:15px;font-weight:700;margin-bottom:8px">➗ Partes iguales</div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:6px">¿Entre cuántas personas?</div>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
          <button id="sp-n-minus" style="width:44px;height:44px;border-radius:50%;border:1.5px solid var(--border);background:var(--card);font-size:22px;cursor:pointer;font-family:inherit">−</button>
          <div style="font-size:28px;font-weight:800;min-width:44px;text-align:center">${n}</div>
          <button id="sp-n-plus" style="width:44px;height:44px;border-radius:50%;border:1.5px solid var(--border);background:var(--card);font-size:22px;cursor:pointer;font-family:inherit">+</button>
          <div style="margin-left:auto;text-align:right"><div style="font-size:10px;color:var(--muted)">CADA UNO</div><div style="font-size:20px;font-weight:800;color:var(--brand)">${money(cada)}</div></div>
        </div>
        <div style="display:flex;gap:6px;margin-bottom:12px">${[2,3,4,5,6,8].map(k=>`<button data-nq="${k}" style="flex:1;padding:6px 0;border-radius:8px;border:1px solid ${n===k?'var(--accent)':'var(--border)'};background:${n===k?'#fff5f7':'var(--card)'};font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">${k}</button>`).join('')}</div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:6px">Nombres (opcional, podés dejarlos vacíos):</div>
        ${Array.from({length:n},(_,i)=>`<input data-nm="${i}" value="${_esc(S.names[i]||'')}" placeholder="Persona ${i+1}" maxlength="30" style="display:block;width:100%;margin-bottom:6px;padding:10px 12px;border:0.5px solid var(--border);border-radius:8px;font-size:15px;font-family:inherit;box-sizing:border-box">`).join('')}
        <button id="sp-go" style="width:100%;margin-top:6px;padding:13px;border-radius:10px;border:none;background:var(--brand);color:#fff;font-size:16px;font-weight:700;cursor:pointer;font-family:inherit">Continuar →</button>
        <div style="font-size:11px;color:var(--muted);margin-top:8px">Los montos se redondean a $10; quien paga último completa la diferencia para que la cuenta cierre exacta.</div>
      </div>`;
      box.innerHTML=h; box.scrollTop=scroll;
      box.querySelector('#sp-close').onclick=close;
      box.querySelector('#sp-back').onclick=()=>{S.mode=null;view();};
      box.querySelector('#sp-n-minus').onclick=()=>{S.n=Math.max(2,S.n-1);view();};
      box.querySelector('#sp-n-plus').onclick=()=>{S.n=Math.min(20,S.n+1);view();};
      box.querySelectorAll('[data-nq]').forEach(b=>b.onclick=()=>{S.n=Number(b.dataset.nq);view();});
      box.querySelectorAll('[data-nm]').forEach(i=>i.addEventListener('input',e=>{S.names[Number(i.dataset.nm)]=e.target.value;}));
      box.querySelector('#sp-go').onclick=()=>{
        // todo lo que no está cobrado se reparte en N partes iguales
        const avail={};
        items.forEach(it=>{const u=it.qty-(prior[it.k]||0)-S.personas.reduce((s,x)=>s+(x.asig[it.k]||0),0);avail[it.k]=u<_EPS?0:u;});
        S.personas=[];
        for(let i=0;i<S.n;i++){const np=newPersona(S.names[i]);items.forEach(it=>{if(avail[it.k]>0)np.asig[it.k]=avail[it.k]/S.n;});S.personas.push(np);}
        S.active=0;S.ready=true;view();
      };
      return;
    }

    // ═════════ PARTES IGUALES · cobrar a cada uno ═════════
    if(S.mode==='iguales'){
      h+=volver+`<div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px"><div style="font-size:15px;font-weight:700">➗ Entre ${S.personas.length}</div><div style="font-size:12px;color:var(--muted)">Tocá a cada persona para cobrarle</div></div>`;
      S.personas.forEach((x,i)=>{
        const sel=i===S.active;
        h+=`<button data-pi="${i}" style="display:flex;align-items:center;justify-content:space-between;width:100%;padding:11px 12px;margin-bottom:6px;border-radius:10px;border:1.5px solid ${sel?'var(--accent)':'var(--border)'};background:${x.paid?'#d1fae5':sel?'#fff5f7':'var(--card)'};cursor:pointer;font-family:inherit;text-align:left">
          <span style="font-size:15px;font-weight:${sel?700:600};color:${x.paid?'#065f46':'var(--text)'}">${x.paid?'✓ ':''}${_esc(x.nombre)}</span>
          <span style="font-size:15px;font-weight:700;color:${x.paid?'#065f46':'var(--brand)'}">${money(x.paid?x.netoPaid:grossFor(x))}${x.paid?'':'<span style="font-size:10px;font-weight:500;color:var(--muted)"> aprox.</span>'}</span>
        </button>`;
      });
    }

    // ═════════ POR ÍTEM ═════════
    if(S.mode==='items'){
      h+=volver+`<div style="font-size:15px;font-weight:700;margin-bottom:8px">🍕 Por ítem</div>
        <div style="font-size:11px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">1 · Personas</div>
        <div style="display:flex;gap:6px;margin-bottom:8px">
          <input id="sp-newname" placeholder="Nombre (ej: Pepito)" maxlength="30" style="flex:1;min-width:0;padding:10px 12px;border:1.5px solid ${S.personas.length?'var(--border)':'var(--accent)'};border-radius:8px;font-size:15px;font-family:inherit">
          <button id="sp-add" style="padding:0 16px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit">+ Agregar</button>
        </div>`;
      if(S.personas.length){
        h+=`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">`;
        S.personas.forEach((x,i)=>{
          const sel=i===S.active;
          h+=`<button data-pi="${i}" style="padding:7px 11px;border-radius:20px;border:1.5px solid ${sel?'var(--accent)':'var(--border)'};background:${x.paid?'#d1fae5':sel?'#fff5f7':'var(--card)'};color:${x.paid?'#065f46':sel?'var(--accent)':'var(--text)'};font-size:13px;font-weight:${sel?700:500};cursor:pointer;font-family:inherit">${x.paid?'✓ ':''}${_esc(x.nombre)} <span style="font-size:11px;opacity:.8">${money(x.paid?x.netoPaid:grossFor(x))}</span></button>`;
        });
        h+=`</div>`;
        h+=`<button id="sp-rest" ${sinAsignar>0?'':'disabled'} style="padding:6px 12px;border-radius:20px;border:1.5px dashed #d97706;background:transparent;font-size:12px;cursor:pointer;font-family:inherit;color:#92400e;margin-bottom:6px;${sinAsignar>0?'':'opacity:.4'}">+ Persona con todo lo que queda (${money(sinAsignar)})</button>`;
      } else {
        h+=`<div style="font-size:12px;color:var(--accent);margin-bottom:6px">Escribí un nombre y tocá "+ Agregar" para empezar.</div>`;
      }
      if(S.personas.length){
        h+=`<div style="font-size:11px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin:12px 0 6px">2 · Ítems${p&&!p.paid?` — sumá a <span style="color:var(--accent)">${_esc(p.nombre)}</span>`:''}</div>`;
        items.forEach((it,ii)=>{
          const r=rem(it.k); const quien=S.personas.filter(x=>(x.asig[it.k]||0)>0);
          const done=r<=0;
          h+=`<div style="padding:8px 10px;border:0.5px solid var(--border);border-radius:10px;margin-bottom:6px;background:${done?'#f9fafb':'var(--card)'}">
            <div style="display:flex;justify-content:space-between;gap:8px;font-size:13px">
              <span style="font-weight:600">${_fracTxt(it.qty)}× ${_esc(it.name)}${it.type?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${_esc(it.type)}</span>`:''}</span>
              <span style="color:var(--muted);white-space:nowrap">${money(it.unit)} c/u</span>
            </div>
            <div style="font-size:11px;color:${done?'#059669':'#d97706'};margin:2px 0 6px">${done?'✓ todo asignado':'quedan '+_fracTxt(r)}</div>`;
          if(p&&!p.paid&&!done){
            h+=`<div style="display:flex;gap:5px;flex-wrap:wrap">`;
            [['1',1],['½',0.5],['⅓',1/3],['¼',0.25]].forEach(([l,u])=>{
              h+=`<button data-add="${ii}|${u}" style="padding:6px 12px;border-radius:8px;border:0.5px solid var(--border);background:var(--bg);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+${l}</button>`;
            });
            h+=`<button data-add="${ii}|rest" style="padding:6px 12px;border-radius:8px;border:0.5px solid #d97706;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit">+ resto</button></div>`;
          }
          if(quien.length){
            h+=`<div style="margin-top:6px;display:flex;gap:5px;flex-wrap:wrap">${quien.map(x=>`<span style="font-size:11px;background:${x.paid?'#d1fae5':'#ede9fe'};color:${x.paid?'#065f46':'#5b21b6'};border-radius:6px;padding:2px 7px">${_esc(x.nombre)} ${_fracTxt(x.asig[it.k])}${x.paid?'':` <a data-rm="${S.personas.indexOf(x)}|${ii}" style="cursor:pointer;font-weight:700"> ✕</a>`}</span>`).join('')}</div>`;
          }
          h+=`</div>`;
        });
      }
    }

    // ═════════ Panel de cobro de la persona seleccionada ═════════
    if(p){
      h+=`<div style="position:sticky;bottom:0;margin:10px -16px -16px;padding:12px 16px 16px;background:var(--card);border-top:1.5px solid var(--border)">`;
      if(p.paid){
        h+=`<div style="font-size:14px;font-weight:700;color:#065f46;margin-bottom:6px">✓ ${_esc(p.nombre)} pagó ${money(p.netoPaid)}</div>
          <button id="sp-ticket" style="width:100%;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:var(--bg);font-size:14px;cursor:pointer;font-family:inherit">${S.ticketSent[p.id]?'✓ Ticket enviado · reenviar':'🖨️ Imprimir ticket de '+_esc(p.nombre)}</button>`;
      } else {
        const gross=grossFor(p);
        const {neto,desc}=_splitNeto(gross,p.disc,p.pct);
        const hasAsig=gross>0;
        const closing=_splitCoversAll(items,prior,S.personas,p)&&hasAsig;
        h+=`<div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
          <span style="font-size:12px;color:var(--muted)">Cobrar a</span>
          <input id="sp-name" value="${_esc(p.nombre)}" maxlength="30" style="flex:1;min-width:0;padding:7px 9px;border:0.5px solid var(--border);border-radius:8px;font-size:14px;font-weight:600;font-family:inherit">
          ${S.mode==='items'?`<button id="sp-del" title="Quitar persona" style="padding:7px 10px;border-radius:8px;border:0.5px solid #fca5a5;background:#fef2f2;color:#b91c1c;cursor:pointer;font-family:inherit">🗑</button>`:''}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">${_SPLIT_PMS.map(m=>`<button data-pm="${m.v}" style="padding:7px 9px;border-radius:8px;border:1.5px solid ${p.pm===m.v?'var(--accent)':'var(--border)'};background:${p.pm===m.v?'#fff5f7':'var(--card)'};color:${p.pm===m.v?'var(--accent)':'var(--text)'};font-size:12px;font-weight:${p.pm===m.v?700:500};cursor:pointer;font-family:inherit">${m.l}</button>`).join('')}</div>
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:7px 10px;background:var(--bg);border-radius:8px">
          <label style="display:flex;align-items:center;gap:7px;flex:1;cursor:pointer;font-size:13px;font-weight:600"><input type="checkbox" id="sp-disc" ${p.disc?'checked':''} style="width:18px;height:18px;accent-color:var(--brand)"> Descuento</label>
          <input id="sp-pct" type="number" min="1" max="100" value="${p.pct}" ${p.disc?'':'disabled'} style="width:56px;padding:4px 6px;border:0.5px solid var(--border);border-radius:6px;font-size:14px;font-weight:700;text-align:center;font-family:inherit"><span style="font-size:13px;font-weight:700">%</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
          <span style="font-size:12px;color:var(--muted)">${hasAsig?`Consumo ${money(gross)}${p.disc?` · desc. ${p.pct}%`:''}${closing?' · cierra la cuenta':''}`:'Asigná ítems a esta persona'}</span>
          <span style="font-size:22px;font-weight:800;color:var(--brand)">${money(neto)}</span>
        </div>
        ${hasAsig&&desc!==0&&!p.disc?`<div style="font-size:10px;color:var(--muted);margin:-4px 0 6px;text-align:right">redondeo a $10 (${desc>0?'-':'+'}${money(Math.abs(desc))})</div>`:''}
        <button id="sp-pay" ${(hasAsig&&p.pm&&neto>0&&!p.busy)?'':'disabled'} style="width:100%;padding:12px;border-radius:10px;border:none;background:${(hasAsig&&p.pm&&neto>0)?'#059669':'#d1d5db'};color:#fff;font-size:16px;font-weight:700;cursor:pointer;font-family:inherit">${p.busy?'Cobrando…':!hasAsig?'Sin ítems':!p.pm?'Elegí medio de pago':'Cobrar '+money(neto)+' ✓'}</button>`;
      }
      h+=`</div>`;
    } else if(S.mode==='items'&&!S.personas.length){
      /* esperando la primera persona */
    }
    if(cuentaCerrada){
      h+=`<div style="margin-top:12px;padding:12px;border-radius:10px;background:#ecfdf5;border:0.5px solid #a7f3d0;text-align:center"><div style="font-size:15px;font-weight:700;color:#047857">✅ Cuenta cobrada completa</div><button id="sp-done" style="margin-top:8px;padding:9px 20px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit">Listo</button></div>`;
    }
    h+=`</div>`;
    box.innerHTML=h; box.scrollTop=scroll;

    // ── eventos ──
    box.querySelector('#sp-close').onclick=close;
    box.querySelector('#sp-done')?.addEventListener('click',close);
    box.querySelector('#sp-back')?.addEventListener('click',()=>{S.mode=null;S.ready=false;S.personas=[];S.active=0;view();});
    box.querySelectorAll('[data-pi]').forEach(b=>b.onclick=()=>{S.active=Number(b.dataset.pi);view();});
    const addPersona=()=>{
      const inp=box.querySelector('#sp-newname'); const nm=(inp?inp.value:'').trim();
      S.personas.push(newPersona(nm)); S.active=S.personas.length-1; view();
      box.querySelector('#sp-newname')?.focus();
    };
    box.querySelector('#sp-add')?.addEventListener('click',addPersona);
    box.querySelector('#sp-newname')?.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addPersona();}});
    box.querySelector('#sp-rest')?.addEventListener('click',()=>{
      const inp=box.querySelector('#sp-newname'); const np=newPersona(inp?inp.value:'');
      items.forEach(it=>{const r=rem(it.k);if(r>0)np.asig[it.k]=r;});
      S.personas.push(np);S.active=S.personas.length-1;view();
    });
    box.querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>{
      const [ii,u]=b.dataset.add.split('|'); const it=items[Number(ii)]; const pp=act(); if(!pp||pp.paid)return;
      addUnits(pp,it,u==='rest'?Infinity:Number(u)); view();
    });
    box.querySelectorAll('[data-rm]').forEach(a=>a.onclick=e=>{
      e.stopPropagation(); const [pi,ii]=a.dataset.rm.split('|').map(Number);
      delete S.personas[pi].asig[items[ii].k]; view();
    });
    box.querySelector('#sp-name')?.addEventListener('input',e=>{ p.nombre=e.target.value.slice(0,30); });
    box.querySelector('#sp-name')?.addEventListener('change',()=>view());
    box.querySelector('#sp-del')?.addEventListener('click',()=>{
      S.personas.splice(S.active,1); S.active=Math.max(0,Math.min(S.active,S.personas.length-1)); view();
    });
    box.querySelectorAll('[data-pm]').forEach(b=>b.onclick=()=>{p.pm=b.dataset.pm;view();});
    box.querySelector('#sp-disc')?.addEventListener('change',e=>{p.disc=e.target.checked;view();});
    box.querySelector('#sp-pct')?.addEventListener('change',e=>{p.pct=Math.min(100,Math.max(1,Number(e.target.value)||10));C._splitPct=p.pct;view();});
    box.querySelector('#sp-ticket')?.addEventListener('click',()=>printTicket(p));
    box.querySelector('#sp-pay')?.addEventListener('click',()=>cobrar(p));
  };

  const printTicket=async p=>{
    const lineItems=items.filter(it=>(p.asig[it.k]||0)>0).map(it=>{
      const u=p.asig[it.k]; const b=Math.round(u*it.unit);
      return {name:`${_fracTxt(u)} ${it.name}`,selectedType:it.type,qty:1,finalPrice:b,price:b};
    });
    const synthetic={tableId,personName:p.nombre,takenBy:null,createdAt:Date.now(),items:lineItems,descuento:p.grossPaid-p.netoPaid,pct:p.pctPaid||0,totalFinal:p.netoPaid};
    try{
      await push(ref(db,'reprints'),{orderKey:'__summary__',order:synthetic,tableLabel:`${tLabel} · ${p.nombre}`,total:p.netoPaid,ts:Date.now()});
      S.ticketSent[p.id]=true; view();
    }catch(e){alert('No se pudo enviar a imprimir: '+e.message);}
  };

  const cobrar=async p=>{
    if(p.busy||p.paid)return;
    if(!getCajaAbierta()){alert('La caja está cerrada.');return;}
    const gross=grossFor(p); const {neto,desc}=_splitNeto(gross,p.disc,p.pct);
    if(gross<=0||!p.pm||neto<=0)return;
    const covered=_splitCoversAll(items,prior,S.personas,p);
    p.busy=true; view();
    const hoy=new Date().toISOString().slice(0,10); const ts=Date.now();
    const pctUsed=p.disc?p.pct:0;
    const entry={nombre:p.nombre||'Persona',pm:p.pm,bruto:gross,neto,desc,pct:pctUsed,ts,
      items:items.filter(it=>(p.asig[it.k]||0)>0).map(it=>({k:it.k,name:it.name,u:p.asig[it.k],b:Math.round(p.asig[it.k]*it.unit)}))};
    try{
      const cobros=[...prevCobros,...S.personas.filter(x=>x.paid).map(x=>x.entry),entry];
      const paidGross=cobros.reduce((s,c)=>s+(Number(c.bruto)||0),0);
      const hist=[...histAcc,{monto:neto,pm:p.pm,fecha:hoy,ts,persona:entry.nombre,bruto:gross}];
      for(const {k} of orders){
        // _pagosParciales va SOLO en el primer pedido: otras pantallas lo suman entre pedidos del grupo
        const upd=k===firstKey?{_pagosParciales:paidGross,_yaPago:paidGross,_ultimoPm:p.pm,_cobrosDiv:cobros,_historialPagos:hist}:{};
        if(covered){
          const pms=[...new Set(cobros.map(c=>c.pm))];
          const pcts=[...new Set(cobros.map(c=>c.pct||0))];
          const totalDesc=cobros.reduce((s,c)=>s+(Number(c.desc)||0),0);
          Object.assign(upd,{status:'cobrado',paymentMethod:pms.length===1?pms[0]:'mixto',cobradoAt:Date.now(),_cobroDividido:true,
            descuento:k===firstKey?totalDesc:0,pct:k===firstKey&&pcts.length===1?pcts[0]:0});
        }
        if(Object.keys(upd).length) await update(ref(db,`orders/${k}`),upd);
      }
      // Caja: un movimiento por persona, con su medio de pago y su descuento
      try{
        await push(ref(db,'caja'),{tipo:'venta',
          concepto:`${tLabel}${groupName?' · '+groupName:''} — ${entry.nombre} (${_SPLIT_PM_LABEL[p.pm]||p.pm})${pctUsed>0?` -${pctUsed}%`:''}${covered?'':' · pago dividido'}`,
          monto:neto,fecha:hoy,ts,desc:'',paymentMethod:p.pm,parcial:!covered,descuento:desc,pct:pctUsed});
      }catch(e){
        alert(`El pago de ${entry.nombre} se registró en el pedido pero NO en la caja. Anotá $${neto} (${_SPLIT_PM_LABEL[p.pm]||p.pm}) en Caja a mano.\n${e.message}`);
      }
      histAcc.push(hist[hist.length-1]);
      p.paid=true;p.grossPaid=gross;p.netoPaid=neto;p.pctPaid=pctUsed;p.entry=entry;p.busy=false;
      if(covered){
        try{ await descontarStockOrders(orders.map(x=>x.k)); }catch(e){console.warn('Stock no descontado',e);}
        view();
        showNotif('bill','Cuenta cobrada',`${tLabel} · ${cobros.length} pago${cobros.length!==1?'s':''}`);
      } else {
        { const nx=S.personas.findIndex(x=>!x.paid); S.active=nx>=0?nx:S.personas.length; }
        view();
      }
    }catch(e){
      p.busy=false; view();
      alert('No se pudo registrar el cobro: '+e.message+'\nRevisá el estado de la mesa antes de reintentar.');
    }
  };

  view();
}

window.waiterPrintCuentaGroup=async(keys,tableId)=>{
  const orders=keys.map(k=>DB.orders[k]).filter(Boolean);
  if(!orders.length)return;
  const table=DB.tables[tableId];
  const tLabel=table?table.label:tableId;
  const itemMap={};
  orders.forEach(o=>(o.items||[]).forEach(i=>{
    const k=i.name+(i.selectedType?'|'+i.selectedType:'');
    if(!itemMap[k])itemMap[k]={name:i.name,selectedType:i.selectedType||null,price:i.finalPrice||i.price,qty:0};
    itemMap[k].qty+=i.qty;
  }));
  const items=Object.values(itemMap);
  const totalBase=items.reduce((s,i)=>s+i.price*i.qty,0);
  const grupoDisc=orders.find(o=>o._grupoDescuento!=null);
  const descuento=grupoDisc?grupoDisc._grupoDescuento:0;
  const pct=grupoDisc?grupoDisc._grupoPct:0;
  const totalFinal=totalBase-descuento;
  const syntheticOrder={tableId,personName:orders[0]?.personName||null,takenBy:null,createdAt:Date.now(),items:items.map(i=>({name:i.name,selectedType:i.selectedType,qty:i.qty,finalPrice:i.price,price:i.price})),descuento,pct,totalFinal};
  await push(ref(db,'reprints'),{orderKey:'__summary__',order:syntheticOrder,tableLabel:tLabel,total:totalFinal,ts:Date.now()});
  showNotif('order','🖨️ Enviado a imprimir',`${tLabel}${descuento>0?` · -${pct}%`:''} · $${totalFinal.toLocaleString()}`);
};
window.waiterPrintCuenta=async tableId=>{
  const orders=Object.values(DB.orders).filter(o=>o.tableId===tableId&&o.status!=='cobrado'&&o.status!=='deudor');
  if(!orders.length)return;
  const table=DB.tables[tableId];
  const tLabel=table?table.label:tableId;
  const itemMap={};
  orders.forEach(o=>(o.items||[]).forEach(i=>{
    const k=i.name+(i.selectedType?'|'+i.selectedType:'');
    if(!itemMap[k])itemMap[k]={name:i.name,selectedType:i.selectedType||null,price:i.finalPrice||i.price,qty:0};
    itemMap[k].qty+=i.qty;
  }));
  const items=Object.values(itemMap);
  const totalBase=items.reduce((s,i)=>s+i.price*i.qty,0);
  const grupoDisc=orders.find(o=>o._grupoDescuento!=null);
  const descuento=grupoDisc?grupoDisc._grupoDescuento:0;
  const pct=grupoDisc?grupoDisc._grupoPct:0;
  const totalFinal=totalBase-descuento;
  const syntheticOrder={
    tableId,personName:null,takenBy:null,createdAt:Date.now(),
    items:items.map(i=>({name:i.name,selectedType:i.selectedType,qty:i.qty,finalPrice:i.price,price:i.price})),
    descuento,pct,totalFinal,
  };
  await push(ref(db,'reprints'),{orderKey:'__summary__',order:syntheticOrder,tableLabel:tLabel,total:totalFinal,ts:Date.now()});
  showNotif('order','🖨️ Enviado a imprimir',`${tLabel}${descuento>0?` · -${pct}%`:''} · $${totalFinal.toLocaleString()}`);
};
window.waiterConfirmEntrega=async keys=>{
  for(const k of keys){
    await update(ref(db,`orders/${k}`),{readyAt:null});
  }
};
window.waiterRequestBill=async tableId=>{
  if(!C.waiterPayMethod){alert('Seleccioná el medio de pago');return;}
  const orders=Object.entries(DB.orders).filter(([,o])=>o.tableId===tableId&&o.status!=='cobrado');
  for(const [k] of orders){
    await update(ref(db,`orders/${k}`),{status:'billed',billRequested:true,paymentMethod:C.waiterPayMethod});
  }
  C.waiterPayMesa=null;C.waiterPayMethod=null;render();
};
window.waiterMarkCobrado=async tableId=>{
  if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
  const orders=Object.entries(DB.orders).filter(([,o])=>o.tableId===tableId&&(o.status==='billed'||o.status==='delivered'||o.status==='pending')&&o.status!=='deudor');
  const total=orders.reduce((s,[,o])=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
  const pm=orders.find(([,o])=>o.paymentMethod)?.[1]?.paymentMethod||C.waiterPayMethod||null;
  const grupoDisc=orders.map(([,o])=>o).find(o=>o._grupoDescuento!=null);
  const preDisc=grupoDisc?{descuento:grupoDisc._grupoDescuento,pct:grupoDisc._grupoPct}:null;
  let finalPm=pm;let pmDetail=null;let descuento=0;let pct=0;
  if(pm==='mixto'||!pm){
    // Pagar con modal completo (con descuento pre-cargado si existe)
    const res=await showPaymentChoiceModal(null,total,preDisc);
    if(!res)return;
    finalPm=res.pm;pmDetail=res.pmDetail||null;descuento=res.descuento||0;pct=res.pct||0;
  } else {
    // Ya tiene medio de pago — solo descuento
    const disc=await showDiscountModal(total,preDisc);
    if(!disc)return;
    descuento=disc.descuento;pct=disc.pct;
  }
  const totalFinal=total-descuento;
  for(const [k] of orders){
    await update(ref(db,`orders/${k}`),{status:'cobrado',paymentMethod:finalPm,descuento,pct});
  }
  if(getCajaAbierta()&&totalFinal>0){
    const table=DB.tables[tableId];const tLabel=table?table.label:tableId;
    const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
    const hoy=new Date().toISOString().slice(0,10);
    if(pmDetail&&pmDetail.length>1){
      for(const p of pmDetail){
        const montoP=Number(p.monto)||0;if(!montoP)continue;
        const concepto=`${tLabel} (${pmL[p.pm]||p.pm})${pct>0?` -${pct}%`:''}`;
        await push(ref(db,'caja'),{tipo:'venta',concepto,monto:montoP,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:p.pm,descuento:0,pct:0});
      }
    } else {
      const concepto=`${tLabel} (${pmL[finalPm]||finalPm})${pct>0?` -${pct}%`:''}`;
      await push(ref(db,'caja'),{tipo:'venta',concepto,monto:totalFinal,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:finalPm,descuento,pct});
    }
  }
  render();
};
// Picker functions
window.waiterAddDish=(dishId,src)=>{
  const d=src==='caf'?DB.cafeteriaItems[dishId]:DB.dishes[dishId];
  if(!d)return;
  // Mitad y mitad
  if(d.isMitadMitad&&d.mitadMitadCat){
    C.mitadDishId=dishId;C.mitad1=null;C.mitad2=null;C.mitadStep=1;
    refreshWaiterMenuCol();return;
  }
  const hasTypes=src!=='caf'&&d.hasTypes&&(d.types||[]).length>0;
  const hasCustom=d.customizable&&(d.ingredients||[]).length>0;
  if(!hasTypes&&!hasCustom){
    if(!C.waiterCart[dishId])C.waiterCart[dishId]={qty:0,selectedType:null,excluded:[]};
    C.waiterCart[dishId].qty++;render();return;
  }
  C.waiterCustDishId=dishId;C.waiterPickType=null;C.waiterPickExcl=[];refreshWaiterMenuCol();
};
window.waiterMitadPick=id=>{
  if(C.mitadStep===1){C.mitad1=id;C.mitadStep=2;}
  else{C.mitad2=id;}
  refreshWaiterMenuCol();
};
window.waiterConfirmMitad=()=>{
  const mm=DB.dishes[C.mitadDishId];if(!mm)return;
  const d1=DB.dishes[C.mitad1];const d2=DB.dishes[C.mitad2];
  if(!d1||!d2){alert('Elegí las dos mitades');return;}
  const price=Math.max(Number(d1.price),Number(d2.price));
  const name=`${mm.name} — ${d1.name} / ${d2.name}`;
  const key=`mitad|${C.mitadDishId}|${C.mitad1}|${C.mitad2}`;
  if(!C.waiterCart[key])C.waiterCart[key]={qty:0,selectedType:null,excluded:[],_mitadName:name,_mitadPrice:price};
  C.waiterCart[key].qty++;
  C.mitadDishId=null;C.mitad1=null;C.mitad2=null;C.mitadStep=1;
  render();
};
window.waiterCancelMitad=()=>{C.mitadDishId=null;C.mitad1=null;C.mitad2=null;C.mitadStep=1;refreshWaiterMenuCol();};
window.waiterPickType=t=>{C.waiterPickType=t;refreshWaiterMenuCol();};
window.waiterOpenCustModal=(dishId,selType,src)=>{
  const d=src==='caf'?DB.cafeteriaItems[dishId]:DB.dishes[dishId];if(!d)return;
  const ings=(d.ingredients||[]).map(i=>typeof i==='string'?i:(i.name||String(i))).filter(Boolean);
  let excluded=new Set(C.waiterPickExcl||[]);
  document.getElementById('waiter-cust-overlay')?.remove();
  const overlay=document.createElement('div');
  overlay.id='waiter-cust-overlay';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:2000;display:flex;align-items:flex-end;justify-content:center';
  const renderO=()=>{
    overlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;padding:20px;padding-bottom:calc(20px + env(safe-area-inset-bottom));max-height:80vh;display:flex;flex-direction:column">
      <div style="flex-shrink:0;margin-bottom:14px">
        <div style="font-size:16px;font-weight:700">${d.name}${selType?` <span style="font-size:13px;color:var(--muted)">— ${selType}</span>`:''}</div>
        <div style="font-size:13px;color:var(--muted);margin-top:2px">Destildá lo que no querés</div>
      </div>
      <div style="overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
        ${ings.map(ing=>{const ex=excluded.has(ing);return `<button class="wcust-btn" data-ing="${ing.replace(/"/g,'&quot;')}" style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-radius:10px;border:1.5px solid ${ex?'#dc2626':'var(--border)'};background:${ex?'#fef2f2':'var(--card)'};cursor:pointer;font-size:14px;font-family:inherit;width:100%;text-align:left"><span style="color:${ex?'#dc2626':'var(--text)'};${ex?'text-decoration:line-through':''}">${ing}</span><span style="font-size:18px;flex-shrink:0">${ex?'❌':'✓'}</span></button>`;}).join('')}
      </div>
      ${excluded.size>0?`<div style="flex-shrink:0;margin-bottom:10px;padding:8px 12px;background:#fef3c7;border-radius:8px;font-size:12px;color:#92400e;font-weight:600">⚠️ SIN: ${[...excluded].join(', ')}</div>`:''}
      <div style="display:flex;gap:8px;flex-shrink:0">
        <button id="wcust-confirm" style="flex:1;padding:12px;border-radius:10px;border:none;background:var(--accent);color:#fff;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit">Agregar al pedido</button>
        <button id="wcust-cancel" style="padding:12px 16px;border-radius:10px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
      </div>
    </div>`;
    overlay.querySelectorAll('.wcust-btn').forEach(btn=>{btn.onclick=()=>{const ing=btn.dataset.ing;if(excluded.has(ing))excluded.delete(ing);else excluded.add(ing);renderO();};});
    overlay.querySelector('#wcust-confirm').onclick=()=>{C.waiterPickExcl=[...excluded];overlay.remove();waiterConfirmDish(dishId,src);};
    overlay.querySelector('#wcust-cancel').onclick=()=>overlay.remove();
  };
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  renderO();
};
window.waiterToggleExcl=ing=>{
  if(!C.waiterPickExcl)C.waiterPickExcl=[];
  const i=C.waiterPickExcl.indexOf(ing);
  if(i>=0)C.waiterPickExcl.splice(i,1);else C.waiterPickExcl.push(ing);
  refreshWaiterMenuCol();
};
window.waiterConfirmDish=(dishId,src)=>{
  const d=src==='caf'?DB.cafeteriaItems[dishId]:DB.dishes[dishId];
  if(!d)return;
  const hasTypes=src!=='caf'&&d.hasTypes&&(d.types||[]).length>0;
  if(hasTypes&&!C.waiterPickType){alert('Elegí una variante');return;}
  // Key compuesta para distinguir variantes
  const key=C.waiterPickType?dishId+'|'+C.waiterPickType:dishId;
  if(!C.waiterCart[key])C.waiterCart[key]={qty:0,selectedType:C.waiterPickType||null,excluded:[]};
  C.waiterCart[key].qty++;
  if(C.waiterPickExcl&&C.waiterPickExcl.length)C.waiterCart[key].excluded=C.waiterPickExcl.slice();
  C.waiterCustDishId=null;C.waiterPickType=null;C.waiterPickExcl=[];render();
};
window.waiterCancelPick=()=>{C.waiterCustDishId=null;C.waiterPickType=null;C.waiterPickExcl=[];refreshWaiterMenuCol();};
window.waiterQuickAdd=(key,src)=>{if(!C.waiterCart[key])C.waiterCart[key]={qty:0};C.waiterCart[key].qty++;render();};
window.waiterRemove=key=>{if(C.waiterCart[key]){if(C.waiterCart[key].qty>1)C.waiterCart[key].qty--;else delete C.waiterCart[key];}render();};
window.waiterPlaceOrder=async()=>{
  if(waiterCartCount()===0)return;
  const items=Object.entries(C.waiterCart).map(([key,v])=>{
    // Mitad y mitad — key: mitad|dishId|m1Id|m2Id
    if(key.startsWith('mitad|')){
      return{name:v._mitadName||key,qty:v.qty,price:v._mitadPrice||0,finalPrice:v._mitadPrice||0,excluded:[],selectedType:null,isCafeteria:false,emoji:'🍕'};
    }
    const id=key.includes('|')?key.split('|')[0]:key;
    const dP=DB.dishes[id];const dC=DB.cafeteriaItems[id];const d=dP||dC;
    if(!d)return null;
    const isCaf=!!dC;
    return{name:d.name,qty:v.qty,price:Number(d.price),finalPrice:isCaf?Number(d.price):dishFinalPrice(d,v.qty,v.selectedType||null),excluded:v.excluded||[],selectedType:v.selectedType||null,isCafeteria:isCaf,emoji:d.emoji||null};
  }).filter(Boolean);
  await push(ref(db,'orders'),{tableId:C.waiterTableId,items,status:'pending',time:nowStr(),billRequested:false,orderMode:C.waiterOrderMode,personName:C.waiterOrderMode==='individual'?C.waiterPersonName:null,createdAt:Date.now(),takenBy:C.waiterName});
  deductTypeStock(items);
  C.waiterCart={};C.waiterStep='mesas';C.waiterTableId=null;render();
};

window.toggleCatOpen=id=>{catOpen[id]=!catOpen[id];render();};

// ── DISHES TAB ────────────────────────────────────
function renderDishesTab(){
  const cats=getCats();
  const f=C.editingDish||C.newDish; const ings=f.ingredients||[];
  const selCat=cats.find(c=>c._key===f.cat)||cats.find(c=>c.isPromo);
  const isPromo=selCat&&selCat.isPromo;

  // sub-tabs: platos | categorias
  const subTab=C.dishSubTab||'platos';

  let tabsH=`<div style="display:flex;gap:6px;margin-bottom:1rem">
    <button onclick="setDishSubTab('platos')" style="padding:5px 14px;border-radius:20px;font-size:13px;border:none;cursor:pointer;font-family:inherit;background:${subTab==='platos'?'var(--brand)':'var(--bg)'};color:${subTab==='platos'?'#fff':'var(--muted)'}">Platos</button>
    <button onclick="setDishSubTab('categorias')" style="padding:5px 14px;border-radius:20px;font-size:13px;border:none;cursor:pointer;font-family:inherit;background:${subTab==='categorias'?'var(--brand)':'var(--bg)'};color:${subTab==='categorias'?'#fff':'var(--muted)'}">Categorías</button>
  </div>`;

  if(subTab==='categorias') return tabsH+renderCategoriesTab();

  // ── DISH FORM ──────────────────────────────────
  const isEditing=!!(C.editingDish||C._showDishForm);
  const sec=C.dishSections||{};
  const toggleSec=name=>`toggleDishSection('${name}')`;

  let formH='<div class="card" style="padding:0;overflow:hidden">';
  // Header
  formH+='<div style="padding:14px 16px;border-bottom:0.5px solid var(--border);background:var(--bg)">';
  formH+='<div style="font-size:15px;font-weight:600">'+(C.editingDish?'✏️ Editar plato':'➕ Agregar plato')+'</div>';
  formH+='</div>';
  formH+='<div style="padding:14px 16px">';

  // Categoría + Nombre en top
  formH+='<div class="form-group"><label>Categoría</label><select onchange="uF(\'dish\',\'cat\',this.value)">';
  formH+=cats.length===0?'<option value="">Sin categorías</option>':cats.map(c=>'<option value="'+c._key+'"'+(f.cat===c._key?' selected':'')+'>'+c.icon+' '+c.label+'</option>').join('');
  formH+='</select></div>';
  formH+='<div class="form-group"><label>Nombre</label><input placeholder="Nombre del plato" value="'+f.name+'" oninput="uF(\'dish\',\'name\',this.value)"></div>';
  formH+='<div class="form-group"><label>Descripción</label><textarea rows="2" style="resize:vertical;min-height:52px" oninput="uF(\'dish\',\'desc\',this.value)">'+f.desc+'</textarea></div>';

  // Precio + Stock en misma fila
  formH+='<div class="two-col" style="margin-bottom:10px">';
  formH+='<div class="form-group" style="margin-bottom:0"><label>Precio ($)</label><input type="number" placeholder="0" value="'+f.price+'" oninput="uF(\'dish\',\'price\',this.value)"></div>';
  const _s2=Number(f.stock);const _hasStock=f.stock!=null&&f.stock!=='';
  const _catDirectStock=selCat&&selCat.directStock;
  if(_catDirectStock) formH+=`<div style="padding:6px 10px;background:#eff6ff;border:0.5px solid #93c5fd;border-radius:6px;font-size:12px;color:#1e40af;margin-bottom:8px">📦 La categoría <b>${selCat.label||selCat.icon||''}</b> requiere stock directo</div>`;
  formH+='<div class="form-group" style="margin-bottom:0"><label>Stock <span style="font-size:10px;color:var(--muted)">(opcional)</span></label><input id="dish-stock-inp" type="number" min="0" placeholder="∞" value="'+(_hasStock?f.stock:'')+'" oninput="uFStock(this.value)"></div>';
  formH+='</div>';

  // Badge + campo alerta — siempre en el DOM, visibilidad controlada por JS
  const stockCol=_s2===0?'#b91c1c':_s2<=5?'#92400e':'#065f46';
  const stockBg=_s2===0?'#fee2e2':_s2<=5?'#fef3c7':'#d1fae5';
  const stockLabel=_s2===0?'Sin stock':_s2<=5?'⚠️ Bajo':'✓ OK';
  formH+='<div id="dish-alertat-row" style="display:'+(_hasStock?'flex':'none')+';align-items:center;gap:8px;margin-bottom:10px">';
  formH+='<span id="dish-stock-badge" style="font-size:12px;padding:3px 10px;border-radius:6px;font-weight:600;background:'+stockBg+';color:'+stockCol+'">'+stockLabel+' ('+_s2+')</span>';
  formH+='<div style="flex:1"><label style="font-size:11px;color:var(--muted)">Alerta ≤ <span style="color:#b91c1c;font-weight:600">*obligatorio</span></label><input type="number" min="0" placeholder="Ej: 3" value="'+(f.alertAt!=null&&f.alertAt!==''?f.alertAt:'')+'" oninput="uF(\'dish\',\'alertAt\',this.value)" style="padding:4px 8px;height:30px;font-size:12px"></div>';
  formH+='</div>';

  // ── Sección AVANZADO (agrupa todo lo opcional)
  const openAvanz=sec.avanzado||false;
  const types=f.types||[];
  const isMM=f.isMitadMitad||false;
  const allDishIngs=Object.entries(DB.ingredients||{}).map(([k,v])=>({...v,_key:k}));
  const recipe=f.recipe||[];
  const _hasAdvBadges=(f.barcode?1:0)+(types.length>0||f.hasTypes?1:0)+(isMM?1:0)+(ings.length>0?1:0)+(recipe.length>0?1:0)+(isPromo?1:0);
  formH+='<div class="form-section">';
  formH+='<button onclick="openDishAdvModal()" style="width:100%;padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:var(--bg);font-size:14px;font-weight:500;cursor:pointer;font-family:inherit;display:flex;align-items:center;justify-content:space-between;text-align:left">'+
    '<span>⚙️ Avanzado'+(_hasAdvBadges>0?' <span style="font-size:11px;background:#f3f4f6;color:#374151;padding:1px 7px;border-radius:10px">'+_hasAdvBadges+' opcion'+(_hasAdvBadges!==1?'es':'')+'</span>':'')+'</span>'+
    '<span style="font-size:13px;color:var(--muted)">Abrir →</span>'+
  '</button>';
  formH+='</div>';
  formH+='</div>'; // end padding div

  // Botones fijos al fondo
  formH+='<div style="padding:12px 16px;border-top:0.5px solid var(--border);background:var(--bg);display:flex;gap:8px">';
  formH+='<button class="btn btn-primary" style="flex:1" onclick="'+(C.editingDish?'saveEditDish()':'addDish()')+'">'+(C.editingDish?'💾 Guardar cambios':'➕ Agregar plato')+'</button>';
  if(C.editingDish) formH+='<button class="btn btn-ghost" onclick="cancelDishForm()">Cancelar</button>';
  formH+='</div></div>';

  const dishes=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k}));
  let listH=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem"><div style="font-size:16px;font-weight:600">🍽 Platos</div>${!isEditing?`<button onclick="window._startNewDish()" style="padding:7px 16px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Agregar plato</button>`:''}</div><div class="cat-sections">`;
  cats.forEach(cat=>{
    const catDishes=dishes.filter(d=>d.cat===cat._key).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
    if(!catOpen[cat._key] && catOpen[cat._key]===undefined) catOpen[cat._key]=true;
    const open=catOpen[cat._key]!==false;
    listH+=`<div class="cat-section"><div class="cat-section-header" onclick="toggleCatOpen('${cat._key}')"><div class="cat-section-title"><span style="font-size:16px">${cat.icon}</span><span>${cat.label}</span><span class="cat-count">${catDishes.length}</span></div><span class="cat-chevron${open?' open':''}">▼</span></div>`;
    if(open){
      listH+=`<div>`;
      if(catDishes.length===0)listH+=`<div style="padding:10px 14px;font-size:13px;color:var(--muted)">Sin platos en esta categoría</div>`;
      catDishes.forEach((d,idx)=>{
        const fp=dishFinalPrice(d);const isP=cat.isPromo&&d.promoDiscount>0;
        const r=DB.ratings[d.name];const avg=r?r.total/r.count:null;
        const unavail=d.unavailable===true;
        listH+=`<div class="dish-row" style="${unavail?'background:#f3f4f6;opacity:0.7':''}">
          <div style="display:flex;flex-direction:column;gap:2px;margin-right:2px">
            <button onclick="dishMoveUp('${d._key}','${cat._key}')" ${idx===0?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:var(--bg);font-size:12px;cursor:pointer;line-height:1;opacity:${idx===0?.3:1}">↑</button>
            <button onclick="dishMoveDown('${d._key}','${cat._key}')" ${idx===catDishes.length-1?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:var(--bg);font-size:12px;cursor:pointer;line-height:1;opacity:${idx===catDishes.length-1?.3:1}">↓</button>
          </div>
          <div class="dish-emoji" style="background:var(--bg);border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:13px;color:var(--muted)">${(cats.find(c=>c._key===d.cat)||{}).icon||'🍽'}</div>
          <div class="dish-info">
            <div style="display:flex;align-items:center;gap:6px">
              <div class="dish-name">${d.name}</div>
              ${unavail?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:#e5e7eb;color:#6b7280">Deshabilitado</span>`:''}
              ${!unavail&&d.stock!=null?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:${Number(d.stock)===0?'#fee2e2':Number(d.stock)<=5?'#fef3c7':'#d1fae5'};color:${Number(d.stock)===0?'#b91c1c':Number(d.stock)<=5?'#92400e':'#065f46'}">📦 ${d.stock}</span>`:''}
              ${(d.recipe||[]).length>0?`<span style="font-size:10px;padding:1px 6px;border-radius:4px;background:#ede9fe;color:#5b21b6">🧾 receta</span>`:''}
            </div>
            <div class="dish-desc">${d.desc}</div>
            <div class="dish-price-wrap">${isP?`<span class="dish-price-original">$${d.price.toLocaleString()}</span>`:''}<span class="dish-price">$${fp.toLocaleString()}</span>${isP?`<span class="promo-chip">-${d.promoDiscount}%</span>`:''}${d.customizable&&(d.ingredients||[]).length>0?`<span class="ing-tag">🧩 ${d.ingredients.length} ing.</span>`:''}${d.hasTypes&&(d.types||[]).length>0?`<span style="font-size:11px;padding:2px 7px;border-radius:6px;background:#fef9c3;color:#854d0e;margin-left:4px">↕ ${d.types.length} tipo${d.types.length>1?'s':''}</span>`:''}</div>
            ${avg?`<div style="display:flex;align-items:center;gap:3px;margin-top:2px">${starsHtml(avg,11)}<span style="font-size:11px;color:var(--muted)">${avg.toFixed(1)}</span></div>`:''}
          </div>
          <div class="row-btns">
            <button class="btn btn-sm" onclick="toggleAvailability('${d._key}',${unavail})" style="font-size:12px;padding:4px 8px;border-radius:6px;border:0.5px solid ${unavail?'#10b981':'#9ca3af'};color:${unavail?'#065f46':'#374151'};background:${unavail?'#d1fae5':'#f3f4f6'};cursor:pointer">${unavail?'✓ Habilitar':'Deshabilitar'}</button>
            <button class="btn btn-sm" onclick="toggleDishOculto('${d._key}',${!!d.oculto})" title="${d.oculto?'Mostrar en carta':'Ocultar de carta'}" style="font-size:12px;padding:4px 8px;border-radius:6px;border:0.5px solid ${d.oculto?'#f59e0b':'#9ca3af'};color:${d.oculto?'#92400e':'#374151'};background:${d.oculto?'#fef3c7':'#f3f4f6'};cursor:pointer">${d.oculto?'👁 Mostrar carta':'👁 Ocultar carta'}</button>
            <button class="btn btn-ghost btn-sm" onclick="editDish('${d._key}')">✏️</button>
            <button class="btn btn-danger btn-sm" onclick="deleteDish('${d._key}')">✕</button>
          </div>
        </div>`;
      });
      listH+=`</div>`;
    }
    listH+=`</div>`;
  });
  listH+=`</div>`;
  const mobileSheet=isEditing?`<div class="dish-form-overlay" onclick="cancelDishForm()" style="display:block"></div><div class="dish-form-sheet"><div style="text-align:center;padding:10px 0 4px"><div style="width:36px;height:4px;background:var(--border);border-radius:2px;margin:0 auto"></div></div>${formH}</div>`:'';
  const formPanel=isEditing?`<div class="dishes-form-panel">${formH}</div>`:'';
  return tabsH+mobileSheet+`<div class="dishes-layout${isEditing?'':' no-form'}">${formPanel}<div class="dishes-list-panel">${listH}</div></div>`;
}

// ── CATEGORIES TAB ────────────────────────────────
function renderCategoriesTab(){
  const cats=getCats();
  const fc=C.editingCat||C.newCat;
  let formH=`<div class="card">
    <div class="card-title">${C.editingCat?'Editar categoría':'Nueva categoría'}</div>
    <div class="two-col">
      <div class="form-group"><label>Emoji / ícono</label><input value="${fc.icon}" oninput="uCat('icon',this.value)" style="font-size:18px"></div>
      <div class="form-group"><label>Nombre</label><input placeholder="Ej: Tragos, Entradas..." value="${fc.label}" oninput="uCat('label',this.value)"></div>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
      <label class="toggle-switch"><input type="checkbox" ${fc.isPromo?'checked':''} onchange="uCat('isPromo',this.checked)"><span class="toggle-slider"></span></label>
      <span style="font-size:13px">Es categoría de <strong>Promo del día</strong> (muestra descuentos)</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
      <label class="toggle-switch"><input type="checkbox" ${fc.noRating?'checked':''} onchange="uCat('noRating',this.checked)"><span class="toggle-slider"></span></label>
      <span style="font-size:13px">No calificar platos de esta categoría</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">
      <label class="toggle-switch"><input type="checkbox" ${fc.directStock?'checked':''} onchange="uCat('directStock',this.checked)"><span class="toggle-slider"></span></label>
      <span style="font-size:13px">📦 <strong>Stock directo</strong> — todos los platos de esta categoría manejan stock individual</span>
    </div>
    <div style="display:flex;gap:8px">
      <button class="btn btn-primary" onclick="${C.editingCat?'saveEditCat()':'addCat()'}">${C.editingCat?'Guardar':'Agregar categoría'}</button>
      ${C.editingCat?`<button class="btn btn-ghost" onclick="cancelEditCat()">Cancelar</button>`:''}
    </div>
  </div>`;

  let listH=`<div class="card">
    <div class="card-title">Categorías (${cats.length})</div>
    <div style="font-size:12px;color:var(--muted);margin-bottom:10px">Usá las flechas para cambiar el orden en el menú</div>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto">`;
  if(cats.length===0){listH+=`<div class="empty-state">No hay categorías</div>`;}
  cats.forEach((cat,idx)=>{
    const dishCount=Object.values(DB.dishes).filter(d=>d.cat===cat._key).length;
    const isFirst=idx===0;
    const isLast=idx===cats.length-1;
    listH+=`<div style="display:flex;align-items:center;gap:8px;padding:10px;background:var(--bg);border-radius:8px;border:0.5px solid var(--border)">
      <!-- order arrows -->
      <div style="display:flex;flex-direction:column;gap:2px;flex-shrink:0">
        <button onclick="moveCat('${cat._key}',-1)" ${isFirst?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:${isFirst?'transparent':'var(--card)'};color:${isFirst?'var(--border)':'var(--muted)'};cursor:${isFirst?'default':'pointer'};font-size:11px;display:flex;align-items:center;justify-content:center;line-height:1">▲</button>
        <button onclick="moveCat('${cat._key}',1)" ${isLast?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:${isLast?'transparent':'var(--card)'};color:${isLast?'var(--border)':'var(--muted)'};cursor:${isLast?'default':'pointer'};font-size:11px;display:flex;align-items:center;justify-content:center;line-height:1">▼</button>
      </div>
      <div style="font-size:22px;width:32px;text-align:center;flex-shrink:0">${cat.icon}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:14px;font-weight:500">${cat.label}</div>
        <div style="font-size:12px;color:var(--muted)">${dishCount} plato${dishCount!==1?'s':''}${cat.isPromo?' · 🔥 Promo':''}${cat.noRating?' · ⭐ No calificar':''}${cat.directStock?' · 📦 Stock directo':''}</div>
      </div>
      <div class="row-btns">
        <button class="btn btn-ghost btn-sm" onclick="editCat('${cat._key}')">✏️</button>
        <button class="btn btn-danger btn-sm" onclick="deleteCat('${cat._key}',${dishCount})">✕</button>
      </div>
    </div>`;
  });
  listH+=`</div></div>`;

  return`<div class="admin-grid">${formH}${listH}</div>`;
}

// ── CAFETERÍA TAB ─────────────────────────────────
function getCafCats(){
  const cats=Object.entries(DB.cafeteriaCategories||{}).map(([k,v])=>({...v,_key:k}));
  cats.sort((a,b)=>(a.order||0)-(b.order||0));
  return cats;
}
function getKioskCats(){
  return Object.entries(DB.kioskCategories||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.order||0)-(b.order||0));
}
const cafCatOpen={};
function renderCafeteriaTab(){
  const cats=getCafCats();
  const f=C.editingCafItem||C.newCafItem;
  const ings=f.ingredients||[];
  const subTab=C.cafSubTab||'items';
  let tabsH=`<div style="display:flex;gap:6px;margin-bottom:1rem">
    <button onclick="setCafSubTab('items')" style="padding:5px 14px;border-radius:20px;font-size:13px;border:none;cursor:pointer;font-family:inherit;background:${subTab==='items'?'var(--brand)':'var(--bg)'};color:${subTab==='items'?'#fff':'var(--muted)'}">Items</button>
    <button onclick="setCafSubTab('categorias')" style="padding:5px 14px;border-radius:20px;font-size:13px;border:none;cursor:pointer;font-family:inherit;background:${subTab==='categorias'?'var(--brand)':'var(--bg)'};color:${subTab==='categorias'?'#fff':'var(--muted)'}">Categorías</button>
  </div>`;
  if(subTab==='categorias') return tabsH+renderCafCategoriesTab();

  let formH='<div class="card">';
  formH+='<div class="card-title">'+(C.editingCafItem?'✏️ Editar item':'+ Agregar item')+'</div>';
  // Categoría
  formH+='<div class="form-group" style="margin-bottom:8px"><label>Categoría</label><select onchange="uCafF(\'cat\',this.value)">';
  formH+=cats.length===0?'<option value="">Sin categorías</option>':cats.map(c=>'<option value="'+c._key+'"'+(f.cat===c._key?' selected':'')+'>'+c.icon+' '+c.label+'</option>').join('');
  formH+='</select></div>';
  // Nombre
  formH+='<div class="form-group" style="margin-bottom:8px"><label>Nombre</label><input placeholder="Nombre del item" value="'+f.name+'" oninput="uCafF(\'name\',this.value)"></div>';
  // Descripción
  formH+='<div class="form-group" style="margin-bottom:8px"><label>Descripción <span style="font-size:11px;font-weight:400;color:var(--muted)">(opcional)</span></label><textarea style="min-height:44px" oninput="uCafF(\'desc\',this.value)">'+f.desc+'</textarea></div>';
  formH+='<div class="form-group" style="margin-bottom:8px"><label>🔍 Código de barras <span style="font-size:11px;font-weight:400;color:var(--muted)">(opcional)</span></label><input placeholder="Escaneá o escribí el código" value="'+(f.barcode||'')+'" oninput="uCafF(\'barcode\',this.value)" style="font-family:monospace;padding:4px 8px;height:30px;font-size:12px"></div>';
  // Precio / Stock
  const _sc=Number(f.stock);const _hs=f.stock!=null&&f.stock!=='';
  const _scCol=_sc===0?'#b91c1c':_sc<=5?'#92400e':'#065f46';
  const _scBg=_sc===0?'#fee2e2':_sc<=5?'#fef3c7':'#d1fae5';
  const _sb=`<span id="caf-stock-badge" style="font-size:12px;padding:3px 8px;border-radius:6px;font-weight:600;background:${_hs?_scBg:'transparent'};color:${_hs?_scCol:'transparent'};display:${_hs?'':'none'}">${_hs?(_sc===0?'Sin stock':_sc<=5?'⚠️ Bajo':'✓ OK'):''}</span>`;
  formH+='<div class="two-col" style="margin-bottom:8px">';
  formH+='<div class="form-group" style="margin-bottom:0"><label>Precio ($)</label><input type="number" placeholder="0" value="'+f.price+'" oninput="uCafF(\'price\',this.value)"></div>';
  formH+='<div class="form-group" style="margin-bottom:0"><label>Stock <span style="font-size:11px;font-weight:400;color:var(--muted)">(opcional)</span></label><div style="display:flex;align-items:center;gap:6px"><input id="caf-stock-inp" type="number" min="0" placeholder="Sin límite" value="'+(_hs?f.stock:'')+'" oninput="uCafStock(this.value)" style="flex:1">'+_sb+'</div></div>';
  formH+='</div>';
  formH+='<div id="caf-alertat-row" style="display:'+(_hs?'block':'none')+';margin-bottom:8px"><div class="form-group"><label>Alerta cuando quede ≤ <span style="font-size:11px;color:#b91c1c;font-weight:600">*obligatorio</span></label><input type="number" min="0" placeholder="Ej: 3" value="'+(f.alertAt!=null&&f.alertAt!==''?f.alertAt:'')+'" oninput="uCafF(\'alertAt\',this.value)"></div></div>';
  formH+='<div class="ing-section" style="margin-bottom:8px"><div style="display:flex;align-items:center;gap:8px;margin-bottom:'+(f.customizable?'8':'0')+'px"><label class="toggle-switch"><input type="checkbox" '+(f.customizable?'checked':'')+' onchange="toggleCafCustomizable(this.checked)"><span class="toggle-slider"></span></label><span style="font-size:13px;font-weight:500">Personalizar ingredientes</span></div>';
  if(f.customizable){
    formH+='<div class="ing-list">'+ings.map((ing,i)=>'<div class="ing-chip">'+ing+'<button class="ing-chip-remove" onclick="removeCafIngredient('+i+')">×</button></div>').join('')+(ings.length===0?'<span style="font-size:12px;color:var(--muted)">Sin ingredientes aún</span>':'')+'</div>';
    formH+='<div class="ing-add-row"><input id="caf-ing-input" placeholder="Ej: Leche, Azúcar..." value="'+(C.newCafIngInput||'')+'" oninput="C.newCafIngInput=this.value"><button class="btn btn-primary btn-sm" onclick="addCafIngredient()">+ Agregar</button></div>';
  }
  formH+='</div>';
  const allIngsCaf=Object.entries(DB.ingredients||{}).map(([k,v])=>({...v,_key:k}));
  if(allIngsCaf.length>0){
    const recipeCaf=f.recipe||[];
    formH+='<div class="ing-section" style="margin-bottom:8px"><div style="font-size:13px;font-weight:500;margin-bottom:6px">🧾 Receta (stock)</div>';
    if(recipeCaf.length>0){
      formH+='<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:8px">';
      recipeCaf.forEach((r,ri)=>{
        const ing=DB.ingredients[r.ingredientId];if(!ing)return;
        formH+='<div style="display:flex;align-items:center;gap:8px;padding:5px 8px;background:var(--bg);border-radius:6px;border:0.5px solid var(--border)">'+
          '<span style="flex:1;font-size:13px">'+ing.name+'</span>'+
          '<input type="number" min="0.1" step="0.1" value="'+r.qty+'" oninput="updateRecipeQty('+ri+',this.value,\'caf\')" style="width:60px;padding:4px 6px;border:0.5px solid var(--border);border-radius:4px;font-size:12px">'+
          '<span style="font-size:11px;color:var(--muted)">'+ing.unit+'</span>'+
          '<button onclick="removeFromRecipe('+ri+',\'caf\')" style="width:22px;height:22px;border-radius:50%;border:1px solid #fca5a5;background:#fff1f2;color:#b91c1c;cursor:pointer;font-size:12px">✕</button>'+
          '</div>';
      });
      formH+='</div>';
    }
    formH+='<select onchange="addToRecipe(this.value,\'caf\');this.value=\'\'" style="width:100%;padding:6px 10px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:13px"><option value="">+ Agregar ingrediente...</option>';
    allIngsCaf.filter(ing=>!(recipeCaf||[]).some(r=>r.ingredientId===ing._key)).forEach(ing=>{formH+='<option value="'+ing._key+'">'+ing.name+' ('+(ing.stock||0)+' '+ing.unit+')</option>';});
    formH+='</select></div>';
  }

  formH+='<div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn-primary" onclick="'+(C.editingCafItem?'saveEditCafItem()':'addCafItem()') +'">'+(C.editingCafItem?'Guardar cambios':'Agregar item')+'</button>'+(C.editingCafItem?'<button class="btn btn-ghost" onclick="cancelEditCafItem()">Cancelar</button>':'')+'</div></div>';

  const isEditingCaf=!!(C.editingCafItem||C._showCafForm);

  let listH=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem"><div style="font-size:16px;font-weight:600">☕ Cafetería</div>${!isEditingCaf?`<button onclick="window._startNewCafItem()" style="padding:7px 16px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Agregar ítem</button>`:''}</div><div class="cat-sections">`;
  const allItems=Object.entries(DB.cafeteriaItems).map(([k,v])=>({...v,_key:k}));
  if(cats.length===0){
    listH+=`<div class="cat-section" style="padding:2rem;text-align:center;color:var(--muted)"><div style="font-size:32px;margin-bottom:8px">☕</div><div>Primero creá una categoría en la pestaña Categorías</div></div>`;
  }
  cats.forEach(cat=>{
    const catItems=allItems.filter(d=>d.cat===cat._key);
    const open=cafCatOpen[cat._key]!==false;
    listH+=`<div class="cat-section"><div class="cat-section-header" onclick="toggleCafCatOpen('${cat._key}')"><div class="cat-section-title"><span style="font-size:16px">${cat.icon}</span><span>${cat.label}</span><span class="cat-count">${catItems.length}</span></div><span class="cat-chevron${open?' open':''}">▼</span></div>`;
    if(open){
      listH+=`<div>`;
      if(catItems.length===0)listH+=`<div style="padding:10px 14px;font-size:13px;color:var(--muted)">Sin items en esta categoría</div>`;
      catItems.forEach(d=>{
        const unavail=d.unavailable===true;
        const stockChip=(!unavail&&d.stock!=null)?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:${Number(d.stock)===0?'#fee2e2':Number(d.stock)<=5?'#fef3c7':'#d1fae5'};color:${Number(d.stock)===0?'#b91c1c':Number(d.stock)<=5?'#92400e':'#065f46'}">📦 ${d.stock}</span>`:'';
        listH+=`<div class="dish-row" style="${unavail?'background:#f3f4f6;opacity:0.7':''}"><div class="dish-emoji">${d.emoji||'☕'}</div><div class="dish-info"><div style="display:flex;align-items:center;gap:6px"><div class="dish-name">${d.name}</div>${unavail?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:#e5e7eb;color:#6b7280">Deshabilitado</span>`:''}${d.oculto?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:#fef3c7;color:#92400e">Oculto carta</span>`:''}${stockChip}${(d.recipe||[]).length>0?`<span style="font-size:10px;padding:1px 6px;border-radius:4px;background:#ede9fe;color:#5b21b6">🧾</span>`:''}</div><div class="dish-desc">${d.desc||''}</div><div class="dish-price-wrap"><span class="dish-price">$${Number(d.price).toLocaleString()}</span></div></div><div class="row-btns"><button class="btn btn-sm" onclick="toggleCafAvailability('${d._key}',${unavail})" style="font-size:12px;padding:4px 8px;border-radius:6px;border:0.5px solid ${unavail?'#10b981':'#9ca3af'};color:${unavail?'#065f46':'#374151'};background:${unavail?'#d1fae5':'#f3f4f6'};cursor:pointer">${unavail?'✓ Habilitar':'Deshabilitar'}</button><button class="btn btn-sm" onclick="toggleCafOculto('${d._key}',${!!d.oculto})" style="font-size:12px;padding:4px 8px;border-radius:6px;border:0.5px solid ${d.oculto?'#f59e0b':'#9ca3af'};color:${d.oculto?'#92400e':'#374151'};background:${d.oculto?'#fef3c7':'#f3f4f6'};cursor:pointer">${d.oculto?'👁 Mostrar carta':'👁 Ocultar carta'}</button><button class="btn btn-ghost btn-sm" onclick="editCafItem('${d._key}')">✏️</button><button class="btn btn-danger btn-sm" onclick="deleteCafItem('${d._key}')">✕</button></div></div>`;
      });
      listH+=`</div>`;
    }
    listH+=`</div>`;
  });
  listH+=`</div>`;
  const mobileSheetCaf=isEditingCaf?`<div class="dish-form-overlay" onclick="cancelCafForm()" style="display:block"></div><div class="dish-form-sheet"><div style="text-align:center;padding:10px 0 4px"><div style="width:36px;height:4px;background:var(--border);border-radius:2px;margin:0 auto"></div></div>${formH}</div>`:'';
  const formPanelCaf=isEditingCaf?`<div class="dishes-form-panel">${formH}</div>`:'';
  return tabsH+mobileSheetCaf+`<div class="dishes-layout${isEditingCaf?'':' no-form'}">${formPanelCaf}<div class="dishes-list-panel">${listH}</div></div>`;
}
function renderCafCategoriesTab(){
  const cats=getCafCats();
  const fc=C.editingCafCat||C.newCafCat;
  let formH=`<div class="card">
    <div class="card-title">${C.editingCafCat?'Editar categoría':'Nueva categoría'}</div>
    <div class="two-col">
      <div class="form-group"><label>Emoji</label><input value="${fc.icon}" oninput="uCafCat('icon',this.value)" style="font-size:18px"></div>
      <div class="form-group"><label>Nombre</label><input placeholder="Ej: Cafés, Infusiones..." value="${fc.label}" oninput="uCafCat('label',this.value)"></div>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
      <label class="toggle-switch"><input type="checkbox" ${fc.isPromo?'checked':''} onchange="uCafCat('isPromo',this.checked);render()"><span class="toggle-slider"></span></label>
      <span style="font-size:13px">Es categoría de <strong>Promo del día</strong> (muestra descuentos)</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">
      <label class="toggle-switch"><input type="checkbox" ${fc.noRating?'checked':''} onchange="uCafCat('noRating',this.checked);render()"><span class="toggle-slider"></span></label>
      <span style="font-size:13px">No calificar platos de esta categoría</span>
    </div>
    <div style="display:flex;gap:8px">
      <button class="btn btn-primary" onclick="${C.editingCafCat?'saveEditCafCat()':'addCafCat()'}">
        ${C.editingCafCat?'Guardar':'Agregar categoría'}</button>
      ${C.editingCafCat?`<button class="btn btn-ghost" onclick="cancelEditCafCat()">Cancelar</button>`:''}
    </div>
  </div>`;
  let listH=`<div class="card"><div class="card-title">Categorías (${cats.length})</div>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto">`;
  if(cats.length===0)listH+=`<div class="empty-state">No hay categorías</div>`;
  cats.forEach((cat,idx)=>{
    const itemCount=Object.values(DB.cafeteriaItems).filter(d=>d.cat===cat._key).length;
    const isFirst=idx===0,isLast=idx===cats.length-1;
    listH+=`<div style="display:flex;align-items:center;gap:8px;padding:10px;background:var(--bg);border-radius:8px;border:0.5px solid var(--border)">
      <div style="display:flex;flex-direction:column;gap:2px;flex-shrink:0">
        <button onclick="moveCafCat('${cat._key}',-1)" ${isFirst?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:${isFirst?'transparent':'var(--card)'};cursor:${isFirst?'default':'pointer'};font-size:11px;display:flex;align-items:center;justify-content:center">▲</button>
        <button onclick="moveCafCat('${cat._key}',1)" ${isLast?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:${isLast?'transparent':'var(--card)'};cursor:${isLast?'default':'pointer'};font-size:11px;display:flex;align-items:center;justify-content:center">▼</button>
      </div>
      <div style="font-size:22px;width:32px;text-align:center">${cat.icon}</div>
      <div style="flex:1"><div style="font-size:14px;font-weight:500">${cat.label}</div>
        <div style="font-size:12px;color:var(--muted)">${itemCount} item${itemCount!==1?'s':''}</div></div>
      <div class="row-btns">
        <button class="btn btn-ghost btn-sm" onclick="editCafCat('${cat._key}')">✏️</button>
        <button class="btn btn-danger btn-sm" onclick="deleteCafCat('${cat._key}',${itemCount})">✕</button>
      </div>
    </div>`;
  });
  listH+=`</div></div>`;
  return`<div class="admin-grid">${formH}${listH}</div>`;
}
window.setCafSubTab=tab=>{C.cafSubTab=tab;render();};
window.toggleCafCatOpen=id=>{cafCatOpen[id]=cafCatOpen[id]===false;render();};
window.uCafF=(field,val)=>{
  const o=C.editingCafItem||C.newCafItem;
  if(field==='stock'||field==='alertAt'){
    o[field]=val===''||val==null?null:Math.max(0,Number(val));
    return;
  }o[field]=(field==='price')?Number(val):val;if(field==='cat'){render();return;}};
window.uCafCat=(field,val)=>{const o=C.editingCafCat||C.newCafCat;o[field]=val;};
window.addCafItem=()=>{
  const d=C.newCafItem;
  const stockInp=document.getElementById('caf-stock-inp');
  if(stockInp&&stockInp.value!=='')d.stock=stockInp.value;
  if(!d.name||((!d.price&&d.price!==0&&d.price!=='0')&&!d.isMitadMitad)){alert('Completá nombre y precio');return;}
  if(d.stock!=null&&d.stock!==''&&(d.alertAt===''||d.alertAt==null)){alert('Ingresá el valor de alerta de stock');return;}
  const cats=getCafCats();if(!cats.find(c=>c._key===d.cat)&&cats.length>0)d.cat=cats[0]._key;
  push(ref(db,'cafeteriaItems'),{...d,ingredients:d.ingredients||[],unavailable:false,stock:d.stock!=null&&d.stock!==''?Number(d.stock):null,alertAt:d.alertAt!=null&&d.alertAt!==''?Number(d.alertAt):null});
  C.newCafItem={name:'',desc:'',price:'',cat:cats.length>0?cats[0]._key:'',emoji:'☕',customizable:false,ingredients:[]};
  C.newCafIngInput='';render();
};
window.editCafItem=key=>{C.editingCafItem={...DB.cafeteriaItems[key],_key:key,ingredients:[...(DB.cafeteriaItems[key].ingredients||[])]};render();};
window.saveEditCafItem=()=>{
  const stockInp=document.getElementById('caf-stock-inp');
  if(stockInp&&stockInp.value!=='')C.editingCafItem.stock=stockInp.value;
  const {_key,...data}=C.editingCafItem;
  if(data.stock!=null&&data.stock!==''&&(data.alertAt===''||data.alertAt==null)){alert('Ingresá el valor de alerta de stock');return;}
  set(ref(db,`cafeteriaItems/${_key}`),{...data,stock:data.stock!=null&&data.stock!==''?Number(data.stock):null,alertAt:data.alertAt!=null&&data.alertAt!==''?Number(data.alertAt):null});
  C.editingCafItem=null;render();
};
window.cancelEditCafItem=()=>{C.editingCafItem=null;render();};
window.deleteCafItem=key=>{if(confirm('¿Eliminar este item?'))remove(ref(db,`cafeteriaItems/${key}`));};
window.toggleCafAvailability=(key,currentlyUnavail)=>{update(ref(db,`cafeteriaItems/${key}`),{unavailable:!currentlyUnavail});};
window.toggleDishOculto=(key,currentlyOculto)=>{update(ref(db,`dishes/${key}`),{oculto:!currentlyOculto});};
window.toggleCafOculto=(key,currentlyOculto)=>{update(ref(db,`cafeteriaItems/${key}`),{oculto:!currentlyOculto});};
window.toggleCafCustomizable=val=>{const f=C.editingCafItem||C.newCafItem;f.customizable=val;if(!f.ingredients)f.ingredients=[];render();};
window.addCafIngredient=()=>{const inp=document.getElementById('caf-ing-input');const v=inp?inp.value.trim():'';if(!v)return;const f=C.editingCafItem||C.newCafItem;if(!f.ingredients)f.ingredients=[];f.ingredients.push(v);C.newCafIngInput='';render();};
window.removeCafIngredient=idx=>{const f=C.editingCafItem||C.newCafItem;f.ingredients.splice(idx,1);render();};
window.addCafCat=()=>{
  const c=C.newCafCat;if(!c.label){alert('Ingresá un nombre');return;}
  const cats=getCafCats();const order=cats.length>0?Math.max(...cats.map(x=>x.order||0))+1:0;
  push(ref(db,'cafeteriaCategories'),{label:c.label.trim(),icon:c.icon||'☕',isPromo:c.isPromo||false,noRating:c.noRating||false,order});
  C.newCafCat={label:'',icon:'☕',isPromo:false,noRating:false};render();
};
window.editCafCat=key=>{C.editingCafCat={...DB.cafeteriaCategories[key],_key:key};render();};
window.saveEditCafCat=()=>{const {_key,...data}=C.editingCafCat;set(ref(db,`cafeteriaCategories/${_key}`),data);C.editingCafCat=null;render();};
window.cancelEditCafCat=()=>{C.editingCafCat=null;render();};
window.deleteCafCat=(key,count)=>{if(count>0&&!confirm(`Esta categoría tiene ${count} item${count>1?'s':''}. ¿Eliminarla?`))return;remove(ref(db,`cafeteriaCategories/${key}`));};
window.moveCafCat=(key,dir)=>{const cats=getCafCats();const idx=cats.findIndex(c=>c._key===key);const swapIdx=idx+dir;if(swapIdx<0||swapIdx>=cats.length)return;const aOrder=cats[idx].order||idx,bOrder=cats[swapIdx].order||swapIdx;update(ref(db,`cafeteriaCategories/${key}`),{order:bOrder});update(ref(db,`cafeteriaCategories/${cats[swapIdx]._key}`),{order:aOrder});};

// ── STOCK TAB ─────────────────────────────────────
// ── KIOSKO TAB ────────────────────────────────────
function renderKioskoTab(){
  const kioskSubTab=C.kioskSubTab||'items';
  let h=`<div style="display:flex;gap:4px;margin-bottom:1rem;border-bottom:0.5px solid var(--border)">`;
  h+=`<button onclick="setKioskSubTab('items')" style="padding:6px 14px;border-radius:0;border:none;border-bottom:2px solid ${kioskSubTab==='items'?'var(--brand)':'transparent'};cursor:pointer;font-family:inherit;font-size:13px;font-weight:${kioskSubTab==='items'?'600':'400'};background:transparent;color:${kioskSubTab==='items'?'var(--brand)':'var(--muted)'};margin-bottom:-1px">🏪 Items</button>`;
  h+=`<button onclick="setKioskSubTab('cats')" style="padding:6px 14px;border-radius:0;border:none;border-bottom:2px solid ${kioskSubTab==='cats'?'var(--brand)':'transparent'};cursor:pointer;font-family:inherit;font-size:13px;font-weight:${kioskSubTab==='cats'?'600':'400'};background:transparent;color:${kioskSubTab==='cats'?'var(--brand)':'var(--muted)'};margin-bottom:-1px">🗂 Categorías</button>`;
  h+=`</div>`;
  if(kioskSubTab==='cats') return h+renderKioskCatsTab();

  const isEditingKiosko=!!(C.editingKioskItem||C._showKioskoForm);
  const f=C.editingKioskItem||C.newKioskItem;
  const items=Object.entries(DB.kioskItems||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.name||'').localeCompare(b.name||''));
  const kioskCats=getKioskCats();

  let formH=`<div class="card">`;
  formH+=`<div class="card-title">${C.editingKioskItem?'✏️ Editar item':'+ Agregar item'}</div>`;
  formH+=`<div class="form-group" style="margin-bottom:8px"><label>Nombre</label><input placeholder="Nombre del producto" value="${f.name||''}" oninput="uKiosk('name',this.value)"></div>`;
  if(kioskCats.length>0){
    formH+=`<div class="form-group" style="margin-bottom:8px"><label>Categoría</label><select oninput="uKiosk('cat',this.value)"><option value="">Sin categoría</option>`;
    kioskCats.forEach(c=>{formH+=`<option value="${c._key}"${f.cat===c._key?' selected':''}>${c.icon} ${c.label}</option>`;});
    formH+=`</select></div>`;
  }
  formH+=`<div class="form-group" style="margin-bottom:8px"><label>Descripción <span style="font-size:11px;font-weight:400;color:var(--muted)">(opcional)</span></label><textarea style="min-height:44px" oninput="uKiosk('desc',this.value)">${f.desc||''}</textarea></div>`;
  formH+=`<div class="form-group" style="margin-bottom:8px"><label>🔍 Código de barras <span style="font-size:11px;font-weight:400;color:var(--muted)">(opcional)</span></label><input placeholder="Escaneá o escribí el código" value="${f.barcode||''}" oninput="uKiosk('barcode',this.value)" style="font-family:monospace;padding:4px 8px;height:30px;font-size:12px"></div>`;
  const _sc=Number(f.stock);const _hs=f.stock!=null&&f.stock!=='';
  const _scCol=_sc===0?'#b91c1c':_sc<=5?'#92400e':'#065f46';
  const _scBg=_sc===0?'#fee2e2':_sc<=5?'#fef3c7':'#d1fae5';
  const _sb=_hs?`<span id="kiosk-stock-badge" style="font-size:12px;padding:3px 8px;border-radius:6px;font-weight:600;background:${_scBg};color:${_scCol}">${_sc===0?'Sin stock':_sc<=5?'⚠️ Bajo':'✓ OK'}</span>`:`<span id="kiosk-stock-badge" style="display:none"></span>`;
  formH+=`<div class="two-col" style="margin-bottom:8px">`;
  formH+=`<div class="form-group" style="margin-bottom:0"><label>Precio ($)</label><input type="number" placeholder="0" value="${f.price||''}" oninput="uKiosk('price',this.value)"></div>`;
  formH+=`<div class="form-group" style="margin-bottom:0"><label>Stock <span style="font-size:11px;color:#b91c1c;font-weight:600">*obligatorio</span></label><div style="display:flex;align-items:center;gap:6px"><input id="kiosk-stock-inp" type="number" min="0" placeholder="0" value="${_hs?f.stock:''}" oninput="uKioskStock(this.value)" style="flex:1">${_sb}</div></div>`;
  formH+=`</div>`;
  formH+=`<div id="kiosk-alertat-row" style="display:block;margin-bottom:12px"><div class="form-group"><label>Alerta cuando quede ≤ <span style="font-size:11px;color:#b91c1c;font-weight:600">*obligatorio</span></label><input type="number" min="0" placeholder="Ej: 3" value="${f.alertAt!=null&&f.alertAt!==''?f.alertAt:''}" oninput="uKiosk('alertAt',this.value)"></div></div>`;
  formH+=`<div style="display:flex;gap:8px"><button class="btn btn-primary" onclick="${C.editingKioskItem?'saveKioskItem()':'addKioskItem()'}">`;
  formH+=`${C.editingKioskItem?'Guardar cambios':'Agregar item'}</button>`;
  formH+=`${C.editingKioskItem?`<button class="btn btn-ghost" onclick="cancelKioskItem()">Cancelar</button>`:''}</div></div>`;

  let listH=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem"><div style="font-size:16px;font-weight:600">🏪 Kiosko</div>${!isEditingKiosko?`<button onclick="window._startNewKioskoItem()" style="padding:7px 16px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Agregar ítem</button>`:''}</div><div class="cat-sections">`;
  const allKioskItems=Object.entries(DB.kioskItems||{}).map(([k,v])=>({...v,_key:k}));
  if(kioskCats.length===0){
    // Sin categorías: lista plana
    if(items.length===0){
      listH+=`<div style="padding:2rem;text-align:center;color:var(--muted);font-size:13px">Sin items aún. Agregá el primero.</div>`;
    } else {
      listH+=`<div class="cat-section"><div style="display:flex;flex-direction:column;gap:6px;padding:6px">`;
      items.forEach(d=>{
        const sc=d.stock!=null?Number(d.stock):null;
        const stockChip=sc!=null?`<span style="font-size:11px;font-weight:600;padding:2px 7px;border-radius:5px;background:${sc===0?'#fee2e2':sc<=5?'#fef3c7':'#d1fae5'};color:${sc===0?'#b91c1c':sc<=5?'#92400e':'#065f46'}">📦 ${sc}</span>`:'';
        listH+=`<div class="dish-row"><div class="dish-info"><div style="display:flex;align-items:center;gap:6px"><div class="dish-name">🏪 ${d.name}</div>${stockChip}</div>`;
        if(d.desc)listH+=`<div class="dish-desc">${d.desc}</div>`;
        listH+=`<div class="dish-price-wrap"><span class="dish-price">$${Number(d.price||0).toLocaleString()}</span></div></div>`;
        listH+=`<div class="row-btns"><button class="btn btn-ghost btn-sm" onclick="editKioskItem('${d._key}')">✏️</button><button class="btn btn-danger btn-sm" onclick="deleteKioskItem('${d._key}')">✕</button></div></div>`;
      });
      listH+=`</div></div>`;
    }
  } else {
    // Agrupado por categoría
    kioskCats.forEach(cat=>{
      const catItems=allKioskItems.filter(d=>d.cat===cat._key);
      const open=(C._kioskCatOpen||{})[cat._key]!==false;
      listH+=`<div class="cat-section"><div class="cat-section-header" onclick="toggleKioskCatOpen('${cat._key}')"><div class="cat-section-title"><span style="font-size:16px">${cat.icon}</span><span>${cat.label}</span><span class="cat-count">${catItems.length}</span></div><span class="cat-chevron${open?' open':''}">▼</span></div>`;
      if(open){
        listH+=`<div>`;
        if(catItems.length===0)listH+=`<div style="padding:10px 14px;font-size:13px;color:var(--muted)">Sin items en esta categoría</div>`;
        catItems.forEach(d=>{
          const sc=d.stock!=null?Number(d.stock):null;
          const stockChip=sc!=null?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:${sc===0?'#fee2e2':sc<=5?'#fef3c7':'#d1fae5'};color:${sc===0?'#b91c1c':sc<=5?'#92400e':'#065f46'}">📦 ${sc}</span>`:'';
          listH+=`<div class="dish-row"><div class="dish-info"><div style="display:flex;align-items:center;gap:6px"><div class="dish-name">${cat.icon} ${d.name}</div>${stockChip}</div>`;
          if(d.desc)listH+=`<div class="dish-desc">${d.desc}</div>`;
          listH+=`<div class="dish-price-wrap"><span class="dish-price">$${Number(d.price||0).toLocaleString()}</span></div></div>`;
          listH+=`<div class="row-btns"><button class="btn btn-ghost btn-sm" onclick="editKioskItem('${d._key}')">✏️</button><button class="btn btn-danger btn-sm" onclick="deleteKioskItem('${d._key}')">✕</button></div></div>`;
        });
        // Items sin categoría asignada
        listH+=`</div>`;
      }
      listH+=`</div>`;
    });
    // Items sin categoría
    const uncatItems=allKioskItems.filter(d=>!d.cat||!kioskCats.find(c=>c._key===d.cat));
    if(uncatItems.length>0){
      const open=(C._kioskCatOpen||{})['__uncat']!==false;
      listH+=`<div class="cat-section"><div class="cat-section-header" onclick="toggleKioskCatOpen('__uncat')"><div class="cat-section-title"><span style="font-size:16px">📦</span><span>Sin categoría</span><span class="cat-count">${uncatItems.length}</span></div><span class="cat-chevron${open?' open':''}">▼</span></div>`;
      if(open){
        listH+=`<div>`;
        uncatItems.forEach(d=>{
          const sc=d.stock!=null?Number(d.stock):null;
          const stockChip=sc!=null?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:${sc===0?'#fee2e2':sc<=5?'#fef3c7':'#d1fae5'};color:${sc===0?'#b91c1c':sc<=5?'#92400e':'#065f46'}">📦 ${sc}</span>`:'';
          listH+=`<div class="dish-row"><div class="dish-info"><div style="display:flex;align-items:center;gap:6px"><div class="dish-name">🏪 ${d.name}</div>${stockChip}</div>`;
          if(d.desc)listH+=`<div class="dish-desc">${d.desc}</div>`;
          listH+=`<div class="dish-price-wrap"><span class="dish-price">$${Number(d.price||0).toLocaleString()}</span></div></div>`;
          listH+=`<div class="row-btns"><button class="btn btn-ghost btn-sm" onclick="editKioskItem('${d._key}')">✏️</button><button class="btn btn-danger btn-sm" onclick="deleteKioskItem('${d._key}')">✕</button></div></div>`;
        });
        listH+=`</div>`;
      }
      listH+=`</div>`;
    }
  }
  listH+=`</div>`;
  const mobileSheetK=isEditingKiosko?`<div class="dish-form-overlay" onclick="cancelKioskoForm()" style="display:block"></div><div class="dish-form-sheet"><div style="text-align:center;padding:10px 0 4px"><div style="width:36px;height:4px;background:var(--border);border-radius:2px;margin:0 auto"></div></div>${formH}</div>`:'';
  const formPanelK=isEditingKiosko?`<div class="dishes-form-panel">${formH}</div>`:'';
  return h+mobileSheetK+`<div class="dishes-layout${isEditingKiosko?'':' no-form'}">${formPanelK}<div class="dishes-list-panel">${listH}</div></div>`;
}

function renderKioskCatsTab(){
  const cats=getKioskCats();
  const fc=C.editingKioskCat||C.newKioskCat;
  let formH=`<div class="card">
    <div class="card-title">${C.editingKioskCat?'Editar categoría':'Nueva categoría'}</div>
    <div class="two-col">
      <div class="form-group"><label>Emoji</label><input value="${fc.icon||'🛍'}" oninput="uKioskCat('icon',this.value)" style="font-size:18px"></div>
      <div class="form-group"><label>Nombre</label><input placeholder="Ej: Bebidas, Snacks..." value="${fc.label||''}" oninput="uKioskCat('label',this.value)"></div>
    </div>
    <div style="display:flex;gap:8px">
      <button class="btn btn-primary" onclick="${C.editingKioskCat?'saveKioskCat()':'addKioskCat()'}">
        ${C.editingKioskCat?'Guardar':'Agregar categoría'}</button>
      ${C.editingKioskCat?`<button class="btn btn-ghost" onclick="cancelKioskCat()">Cancelar</button>`:''}
    </div>
  </div>`;
  let listH=`<div class="card"><div class="card-title">Categorías (${cats.length})</div>
    <div style="display:flex;flex-direction:column;gap:8px">`;
  if(cats.length===0)listH+=`<div class="empty-state">No hay categorías</div>`;
  cats.forEach((cat,idx)=>{
    const cnt=Object.values(DB.kioskItems||{}).filter(d=>d.cat===cat._key).length;
    const isFirst=idx===0,isLast=idx===cats.length-1;
    listH+=`<div style="display:flex;align-items:center;gap:8px;padding:10px;background:var(--bg);border-radius:8px;border:0.5px solid var(--border)">
      <div style="display:flex;flex-direction:column;gap:2px;flex-shrink:0">
        <button onclick="moveKioskCat('${cat._key}',-1)" ${isFirst?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:${isFirst?'transparent':'var(--card)'};cursor:${isFirst?'default':'pointer'};font-size:11px;display:flex;align-items:center;justify-content:center">▲</button>
        <button onclick="moveKioskCat('${cat._key}',1)" ${isLast?'disabled':''} style="width:22px;height:22px;border-radius:4px;border:0.5px solid var(--border);background:${isLast?'transparent':'var(--card)'};cursor:${isLast?'default':'pointer'};font-size:11px;display:flex;align-items:center;justify-content:center">▼</button>
      </div>
      <div style="font-size:22px;width:32px;text-align:center">${cat.icon}</div>
      <div style="flex:1"><div style="font-size:14px;font-weight:500">${cat.label}</div>
        <div style="font-size:12px;color:var(--muted)">${cnt} item${cnt!==1?'s':''}</div></div>
      <div class="row-btns">
        <button class="btn btn-ghost btn-sm" onclick="editKioskCat('${cat._key}')">✏️</button>
        <button class="btn btn-danger btn-sm" onclick="deleteKioskCat('${cat._key}',${cnt})">✕</button>
      </div>
    </div>`;
  });
  listH+=`</div></div>`;
  return `<div class="admin-grid">${formH}${listH}</div>`;
}
window.uKioskCat=(f,v)=>{const o=C.editingKioskCat||C.newKioskCat;o[f]=v;};
window.addKioskCat=()=>{
  const f=C.newKioskCat;
  if(!f.label||!f.label.trim()){alert('Ingresá un nombre');return;}
  const cats=getKioskCats();
  push(ref(db,'kioskCategories'),{label:f.label.trim(),icon:f.icon||'🛍',order:cats.length});
  C.newKioskCat={label:'',icon:'🛍'};render();
};
window.editKioskCat=key=>{C.editingKioskCat={...DB.kioskCategories[key],_key:key};render();};
window.saveKioskCat=()=>{
  const {_key,...data}=C.editingKioskCat;
  set(ref(db,`kioskCategories/${_key}`),data);
  C.editingKioskCat=null;render();
};
window.cancelKioskCat=()=>{C.editingKioskCat=null;render();};
window.deleteKioskCat=(key,cnt)=>{
  if(cnt>0&&!confirm(`Esta categoría tiene ${cnt} item${cnt!==1?'s':''}. ¿Eliminar igual?`))return;
  remove(ref(db,`kioskCategories/${key}`));
};
window.moveKioskCat=async(key,dir)=>{
  const cats=getKioskCats();
  const idx=cats.findIndex(c=>c._key===key);
  const swapIdx=idx+dir;
  if(swapIdx<0||swapIdx>=cats.length)return;
  const a=cats[idx],b=cats[swapIdx];
  await update(ref(db,`kioskCategories/${a._key}`),{order:b.order??swapIdx});
  await update(ref(db,`kioskCategories/${b._key}`),{order:a.order??idx});
};

window.uCafStock=val=>{
  const o=C.editingCafItem||C.newCafItem;
  o.stock=val===''||val==null?null:val;
  const num=val===''||val==null?null:Number(val);
  const badge=document.getElementById('caf-stock-badge');
  if(badge){
    if(val===''||val==null){badge.style.display='none';}
    else{
      badge.style.display='';
      const col=num===0?'#b91c1c':num<=5?'#92400e':'#065f46';
      const bg=num===0?'#fee2e2':num<=5?'#fef3c7':'#d1fae5';
      badge.style.background=bg;badge.style.color=col;
      badge.textContent=num===0?'Sin stock':num<=5?'⚠️ Bajo':'✓ OK';
    }
  }
  const alertRow=document.getElementById('caf-alertat-row');
  if(alertRow)alertRow.style.display=(val!==''&&val!=null)?'block':'none';
};
window.uFStock=val=>{
  const o=C.editingDish||C.newDish;
  o.stock=val===''||val==null?null:val;
  const num=val===''||val==null?null:Number(val);
  const badge=document.getElementById('dish-stock-badge');
  if(badge){
    if(val===''||val==null){badge.style.display='none';}
    else{
      badge.style.display='';
      const col=num===0?'#b91c1c':num<=5?'#92400e':'#065f46';
      const bg=num===0?'#fee2e2':num<=5?'#fef3c7':'#d1fae5';
      const lbl=num===0?'Sin stock':num<=5?'⚠️ Bajo':'✓ OK';
      badge.style.background=bg;badge.style.color=col;
      badge.textContent=`${lbl} (${num})`;
    }
  }
  const alertRow=document.getElementById('dish-alertat-row');
  if(alertRow)alertRow.style.display=(val!==''&&val!=null)?'':'none';
};
window.uKioskStock=val=>{
  const o=C.editingKioskItem||C.newKioskItem;
  o.stock=val===''||val==null?null:val;
  const num=val===''||val==null?null:Number(val);
  const badge=document.getElementById('kiosk-stock-badge');
  if(badge){
    if(val===''||val==null){badge.style.display='none';}
    else{
      badge.style.display='';
      const col=num===0?'#b91c1c':num<=5?'#92400e':'#065f46';
      const bg=num===0?'#fee2e2':num<=5?'#fef3c7':'#d1fae5';
      const lbl=num===0?'Sin stock':num<=5?'⚠️ Bajo':'✓ OK';
      badge.style.background=bg;badge.style.color=col;
      badge.textContent=`${lbl}`;
    }
  }
  const alertRow=document.getElementById('kiosk-alertat-row');
  if(alertRow)alertRow.style.display=(val!==''&&val!=null)?'':'none';
};
window.uKiosk=(field,val)=>{const o=C.editingKioskItem||C.newKioskItem;o[field]=val;};
window.addKioskItem=()=>{
  const f=C.newKioskItem;
  const stockInp=document.getElementById('kiosk-stock-inp');
  if(stockInp&&stockInp.value!=='')f.stock=stockInp.value;
  if(!f.name||!f.price){alert('Ingresá nombre y precio');return;}
  if(f.stock===''||f.stock==null){alert('Ingresá el stock del producto');return;}
  if(f.alertAt===''||f.alertAt==null){alert('Ingresá el valor de alerta de stock');return;}
  push(ref(db,'kioskItems'),{name:f.name.trim(),desc:f.desc||'',price:Number(f.price),stock:f.stock!==''&&f.stock!=null?Number(f.stock):null,alertAt:f.alertAt!==''&&f.alertAt!=null?Number(f.alertAt):null,barcode:f.barcode&&f.barcode.trim()?f.barcode.trim():null,cat:f.cat||null});
  C.newKioskItem={name:'',desc:'',price:'',stock:''};C._prevKioskStock=null;render();
};
window._prevKioskStockHelper=key=>{C._prevKioskStock=DB.kioskItems[key]?.stock;};
window.saveKioskItem=()=>{
  const stockInp=document.getElementById('kiosk-stock-inp');
  if(stockInp&&stockInp.value!=='')C.editingKioskItem.stock=stockInp.value;
  const {_key,...data}=C.editingKioskItem;
  if(data.stock===''||data.stock==null){alert('Ingresá el stock del producto');return;}
  if(data.alertAt===''||data.alertAt==null){alert('Ingresá el valor de alerta de stock');return;}
  set(ref(db,`kioskItems/${_key}`),{name:data.name,desc:data.desc||'',price:Number(data.price),stock:data.stock!==''&&data.stock!=null?Number(data.stock):null,alertAt:data.alertAt!==''&&data.alertAt!=null?Number(data.alertAt):null,barcode:data.barcode&&data.barcode.trim()?data.barcode.trim():null,cat:data.cat||null});
  C.editingKioskItem=null;C._prevKioskStock=null;render();
};
window.cancelKioskItem=()=>{C.editingKioskItem=null;C._showKioskoForm=false;render();};
window.deleteKioskItem=key=>{if(confirm('¿Eliminar este item?'))remove(ref(db,`kioskItems/${key}`));};

function renderStockTab(){
  const ings=Object.entries(DB.ingredients||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.name||'').localeCompare(b.name||''));
  const fi=C.editingIng||C.newIng||{name:'',unit:'u',stock:'',alertAt:''};
  const UNITS=['u','kg','g','l','ml'];

  const directStockCats=new Set(getCats().filter(c=>c.directStock).map(c=>c._key));
  const directStockDishes=[];
  Object.entries(DB.dishes).filter(([,d])=>{
    if(d.recipe&&d.recipe.length>0)return false;
    return directStockCats.has(d.cat);
  }).forEach(([k,d])=>{
    const allTypes=(d.types||[]).filter(t=>t);
    if(d.hasTypes&&allTypes.length>0){
      allTypes.forEach((t,typeIdx)=>{
        const tObj=typeof t==='object'?t:{name:t,priceMode:'base'};
        directStockDishes.push({
          ...d,_key:k,_src:'dishes',
          _isTypeRow:true,_typeName:tObj.name,_typeIdx:typeIdx,
          name:`${d.name} — ${tObj.name}`,
          stock:tObj.stock??null,alertAt:tObj.alertAt??null,
          barcodes:tObj.barcodes||[],barcode:tObj.barcode||null,_typeObj:tObj,
        });
      });
    } else {
      directStockDishes.push({...d,_key:k,_src:'dishes',stock:d.stock??0});
    }
  });
  Object.entries(DB.cafeteriaItems||{}).filter(([,d])=>d.stock!=null&&(!d.recipe||d.recipe.length===0)).forEach(([k,d])=>directStockDishes.push({...d,_key:k,_src:'cafeteria'}));
  Object.entries(DB.kioskItems||{}).forEach(([k,d])=>directStockDishes.push({...d,_key:k,_src:'kiosko',stock:d.stock!=null?d.stock:0}));

  // ── Scanner de código de barras (modo carga masiva) ──
  let h=`<div style="max-width:900px">`;
  const batchItems = C._barcodeBatch || [];
  const batchCount = batchItems.length;
  h+=`<div class="card" style="margin-bottom:1.25rem;padding:14px;border-color:var(--brand)">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
      <div style="font-size:14px;font-weight:600">🔍 Carga de stock por código de barras</div>
      ${batchCount>0?`<button onclick="stockBatchClear()" style="padding:4px 10px;border-radius:6px;border:0.5px solid #ef4444;background:#fff;color:#ef4444;font-size:12px;cursor:pointer;font-family:inherit">✕ Limpiar</button>`:''}
    </div>
    <div style="display:flex;gap:8px;align-items:center">
      <input id="barcode-scanner-input" placeholder="Escaneá o escribí el código y presioná Enter..."
        autocomplete="off"
        style="flex:1;padding:8px 12px;border:0.5px solid var(--border);border-radius:8px;font-family:monospace;font-size:14px;background:var(--bg)"
        onkeydown="if(event.key==='Enter'){stockBatchScan(this.value);this.value='';}"
      >
      <div style="font-size:12px;color:var(--muted);white-space:nowrap">${batchCount} producto${batchCount!==1?'s':''}</div>
    </div>`;

  // Lista de productos escaneados
  if(batchCount>0){
    h+=`<div style="margin-top:10px;border:0.5px solid var(--border);border-radius:8px;overflow:hidden">`;
    h+=`<div style="display:grid;grid-template-columns:1fr auto auto 32px;gap:8px;padding:6px 10px;background:#f8f7f4;font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase">
      <span>Producto</span><span style="text-align:center">Stock</span><span style="text-align:center">Ajuste</span><span></span>
    </div>`;
    batchItems.forEach((item,idx)=>{
      const col=item.delta>0?'#065f46':'#b91c1c';
      const bg=item.delta>0?'#f0fdf4':'#fff8f8';
      h+=`<div style="display:grid;grid-template-columns:1fr 60px 100px 32px;gap:8px;padding:8px 10px;border-top:0.5px solid var(--border);align-items:center;background:${bg}">
        <div>
          <div style="font-size:13px;font-weight:600">${item.name}</div>
          <div style="font-size:11px;color:var(--muted)">${item.barcode}</div>
        </div>
        <div style="text-align:center;font-size:13px;font-weight:600">${item.currentStock} ${item.unit||'u'}</div>
        <div style="display:flex;align-items:center;gap:4px;justify-content:center">
          <button onclick="stockBatchDelta(${idx},-1)" style="width:24px;height:24px;border-radius:4px;border:0.5px solid var(--border);background:var(--bg);cursor:pointer;font-size:14px;line-height:1">−</button>
          <input type="number" value="${item.delta}" oninput="stockBatchSetDelta(${idx},this.value)" style="width:42px;padding:3px;border:0.5px solid var(--border);border-radius:4px;font-size:13px;text-align:center;font-family:inherit;font-weight:600;color:${col}">
          <button onclick="stockBatchDelta(${idx},1)" style="width:24px;height:24px;border-radius:4px;border:0.5px solid var(--border);background:var(--bg);cursor:pointer;font-size:14px;line-height:1">+</button>
        </div>
        <button onclick="stockBatchRemove(${idx})" style="width:24px;height:24px;border-radius:4px;border:none;background:#fee2e2;color:#b91c1c;cursor:pointer;font-size:12px;line-height:1">✕</button>
      </div>`;
    });
    h+=`</div>`;
    h+=`<div style="margin-top:10px;display:flex;justify-content:flex-end">
      <button onclick="stockBatchApply()" style="padding:10px 24px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">✓ Confirmar actualización (${batchCount})</button>
    </div>`;
  }
  h+=`</div>`;

  // ── Métricas ──
  const allItems=[
    ...ings.map(i=>({stock:i.stock||0,alertAt:i.alertAt})),
    ...directStockDishes.map(d=>({stock:d.stock||0,alertAt:d.alertAt}))
  ];
  const cntOk=allItems.filter(i=>i.stock>0&&(i.alertAt==null||i.stock>i.alertAt)).length;
  const cntLow=allItems.filter(i=>i.stock>0&&i.alertAt!=null&&i.stock<=i.alertAt).length;
  const cntEmpty=allItems.filter(i=>i.stock===0).length;

  // ── Helper: fila de item ──
  const itemRow=(id,name,stock,unit,alertAt,src,badge,d)=>{
    const adjKey=src?`dish-${id}`:id;
    const adjMode=(C._adjMode||{})[adjKey]||'add';
    const empty=stock===0;
    const low=alertAt!=null&&stock<=alertAt&&!empty;
    const col=empty?'#ef4444':low?'#f59e0b':'#10b981';
    const bg=empty?'#fee2e2':low?'#fef3c7':'#f0fdf4';
    const pct=alertAt&&alertAt>0?Math.min(100,Math.round(stock/Math.max(alertAt*4,1)*100)):Math.min(100,stock);
    return `<div style="padding:10px 14px;border-bottom:0.5px solid var(--border);${empty?'background:#fff8f8':low?'background:#fffbeb':''}">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px">
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600">${name}${badge||''}</div>
          ${(()=>{const bcs=[];if(d&&d.barcode)bcs.push(d.barcode);if(d&&d.barcodes)bcs.push(...d.barcodes);return bcs.length>0?`<div style="font-size:10px;color:var(--muted);font-family:monospace;margin-top:2px">${bcs.join(' · ')}</div>`:''})()}
          ${alertAt!=null?`<div style="height:5px;background:#f3f4f6;border-radius:3px;margin-top:5px;overflow:hidden"><div style="height:100%;width:${pct}%;background:${col};border-radius:3px;transition:width 0.3s"></div></div>`:''}
        </div>
        <div style="text-align:right;flex-shrink:0">
          <span style="font-size:20px;font-weight:700;color:${col}">${stock}</span>
          <span style="font-size:11px;color:var(--muted);display:block">${unit||'u'}</span>
        </div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <button onclick="stockDelta('${id}','${src||'ing'}',-1)" style="width:32px;height:32px;border-radius:6px;border:0.5px solid var(--border);background:var(--bg);font-size:18px;cursor:pointer;font-family:inherit;line-height:1">−</button>
        <input id="restock-${src?'dish-':''}${id}" type="number" step="${src?'1':'0.1'}" placeholder="0" style="width:60px;padding:6px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:14px;text-align:center">
        <button onclick="stockDelta('${id}','${src||'ing'}',+1)" style="width:32px;height:32px;border-radius:6px;border:0.5px solid var(--border);background:var(--bg);font-size:18px;cursor:pointer;font-family:inherit;line-height:1">+</button>
        <button onclick="applyStockAdj('${id}','${src||'ing'}')" style="padding:7px 14px;border-radius:6px;border:0.5px solid #10b981;background:#d1fae5;color:#065f46;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">✓ Aplicar</button>
        ${!src?`<button class="btn btn-ghost btn-sm" onclick="editIng('${id}')">✏️</button><button class="btn btn-danger btn-sm" onclick="deleteIng('${id}')">✕</button>`:`<button class="btn btn-ghost btn-sm" onclick="openStockEditModal('${id}','${src}')">✏️</button>`}
      </div>
    </div>`;
  };

  // Métricas
  h+=`<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:1.5rem">`;
  h+=`<div class="card" style="text-align:center;padding:14px"><div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px">✅ OK</div><div style="font-size:28px;font-weight:700;color:#065f46">${cntOk}</div></div>`;
  h+=`<div class="card" style="text-align:center;padding:14px;${cntLow>0?'border-color:#fcd34d;background:#fffbeb':''}"><div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px">⚠️ Stock bajo</div><div style="font-size:28px;font-weight:700;color:${cntLow>0?'#92400e':'var(--muted)'}">${cntLow}</div></div>`;
  h+=`<div class="card" style="text-align:center;padding:14px;${cntEmpty>0?'border-color:#fca5a5;background:#fff8f8':''}"><div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px">🔴 Sin stock</div><div style="font-size:28px;font-weight:700;color:${cntEmpty>0?'#b91c1c':'var(--muted)'}">${cntEmpty}</div></div>`;
  h+=`</div>`;

  // Alertas destacadas
  const alertItems=[
    ...ings.filter(i=>(i.stock||0)===0||(i.alertAt!=null&&(i.stock||0)<=i.alertAt)),
    ...directStockDishes.filter(d=>(d.stock||0)===0||(d.alertAt!=null&&(d.stock||0)<=d.alertAt))
  ];
  if(alertItems.length>0){
    const alertOpen=C._stockAlertOpen===true;
    h+=`<div class="card" style="padding:0;overflow:hidden;margin-bottom:1.5rem;border-color:#fca5a5">`;
    h+=`<div onclick="toggleStockAlert()" style="padding:10px 14px;background:#fff8f8;border-bottom:${alertOpen?'0.5px solid #fca5a5':'none'};font-size:13px;font-weight:600;color:#b91c1c;display:flex;align-items:center;justify-content:space-between;cursor:pointer">
      <span>🚨 Requieren atención (${alertItems.length})</span>
      <span style="font-size:12px">${alertOpen?'▲':'▼'}</span>
    </div>`;
    if(alertOpen){
      h+=`<div style="display:grid;grid-template-columns:80px 1fr;gap:0;padding:8px 14px;font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;border-bottom:0.5px solid var(--border)"><span>Stock</span><span>Item</span></div>`;
      alertItems.forEach(item=>{
      const empty=(item.stock||0)===0;
      const src=item._src||null;
      h+=`<div style="display:flex;align-items:center;gap:12px;padding:8px 14px;border-bottom:0.5px solid var(--border)">`;
      h+=`<span style="font-size:18px;font-weight:700;color:${empty?'#b91c1c':'#92400e'};min-width:40px">${item.stock||0}</span>`;
      h+=`<span style="flex:1;font-size:13px;font-weight:500">${item.name}</span>`;
      const srcLabel=src==='cafeteria'?'☕':src==='kiosko'?'🏪':'🧪';
      h+=`<span style="font-size:11px;color:var(--muted)">${srcLabel}</span>`;
      h+=`<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:${empty?'#fee2e2':'#fef3c7'};color:${empty?'#b91c1c':'#92400e'}">${empty?'Sin stock':'Stock bajo'}</span>`;
      h+=`</div>`;
    });
    h+=`</div>`;
    } // fin alertOpen
    h+=`</div>`;
  }

  // ── Sección Ingredientes ──
  const showForm=C.showIngForm||!!C.editingIng;
  h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:.75rem">`;
  h+=`<div style="font-size:15px;font-weight:600">🧪 Ingredientes</div>`;
  if(!showForm){
    h+=`<button onclick="toggleIngForm()" style="padding:7px 16px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Agregar ingrediente</button>`;
  }
  h+=`</div>`;

  // Formulario inline (colapsable)
  if(showForm){
    h+=`<div class="card" style="border-color:var(--accent);margin-bottom:1rem">`;
    h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">`;
    h+=`<div style="font-size:14px;font-weight:600">${C.editingIng?'Editar ingrediente':'Nuevo ingrediente'}</div>`;
    if(!C.editingIng)h+=`<button onclick="toggleIngForm()" style="border:none;background:none;font-size:20px;cursor:pointer;color:var(--muted)">✕</button>`;
    h+=`</div>`;
    h+=`<div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:10px;margin-bottom:12px">`;
    h+=`<div class="form-group" style="margin-bottom:0"><label>Nombre</label><input placeholder="Ej: Carne, Pan..." value="${fi.name||''}" oninput="uIng('name',this.value)"></div>`;
    h+=`<div class="form-group" style="margin-bottom:0"><label>Stock</label><input type="number" min="0" step="0.1" placeholder="0" value="${fi.stock!=null&&fi.stock!==''?fi.stock:''}" oninput="uIng('stock',this.value)"></div>`;
    h+=`<div class="form-group" style="margin-bottom:0"><label>Unidad</label><select onchange="uIng('unit',this.value)">${UNITS.map(u=>`<option value="${u}"${fi.unit===u?' selected':''}>${u}</option>`).join('')}</select></div>`;
    h+=`<div class="form-group" style="margin-bottom:0"><label>Alerta ≤</label><input type="number" min="0" step="0.1" placeholder="Ej: 5" value="${fi.alertAt!=null&&fi.alertAt!==''?fi.alertAt:''}" oninput="uIng('alertAt',this.value)"></div>`;
    h+=`</div>`;
    h+=`<div class="form-group" style="margin-bottom:12px"><label>🔍 Código de barras <span style="font-size:11px;font-weight:400;color:var(--muted)">(opcional)</span></label><input placeholder="Escaneá o escribí el código" value="${fi.barcode||''}" oninput="uIng('barcode',this.value)" style="font-family:monospace"></div>`;
    h+=`<div style="display:flex;gap:8px">`;
    h+=`<button class="btn btn-primary" onclick="${C.editingIng?'saveEditIng()':'addIng()'}">`;
    h+=`${C.editingIng?'Guardar cambios':'Agregar ingrediente'}</button>`;
    h+=`${C.editingIng?`<button class="btn btn-ghost" onclick="cancelEditIng()">Cancelar</button>`:''}`;
    h+=`</div></div>`;
  }

  // Lista ingredientes
  if(ings.length===0){
    h+=`<div class="card" style="text-align:center;color:var(--muted);padding:2rem"><div style="font-size:32px;margin-bottom:8px">🧪</div><div>No hay ingredientes todavía</div></div>`;
  } else {
    h+=`<div class="card" style="padding:0;overflow:hidden;margin-bottom:1.5rem">`;
    h+=`<div style="display:grid;grid-template-columns:1fr 80px 120px 180px;gap:12px;padding:8px 14px;background:#f8f7f4;border-bottom:1.5px solid var(--border);font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">
      <span>Ingrediente</span><span style="text-align:right">Stock</span><span style="text-align:center">Ajustar</span><span></span>
    </div>`;
    ings.forEach(ing=>{
      const relatedDishes=[
        ...Object.entries(DB.dishes).filter(([,d])=>(d.recipe||[]).some(r=>r.ingredientId===ing._key)).map(([,d])=>d.name),
        ...Object.entries(DB.cafeteriaItems||{}).filter(([,d])=>(d.recipe||[]).some(r=>r.ingredientId===ing._key)).map(([,d])=>d.name)
      ];
      const badge=relatedDishes.length>0?`<span style="font-size:10px;color:var(--muted);font-weight:400;display:block;margin-top:1px">Usado en: ${relatedDishes.join(', ')}</span>`:'';
      h+=itemRow(ing._key,ing.name,ing.stock||0,ing.unit,ing.alertAt,null,badge,ing);
    });
    h+=`</div>`;
  }

  // Sección Stock directo
  if(directStockDishes.length>0){
    const bySection={dishes:[],cafeteria:[],kiosko:[]};
    directStockDishes.forEach(d=>bySection[d._src].push(d));
    const sectionLabel={dishes:'🍽 Restaurant',cafeteria:'☕ Cafetería',kiosko:'🏪 Kiosko'};
    h+=`<div style="font-size:15px;font-weight:600;margin-bottom:.75rem">📦 Stock directo</div>`;
    h+=`<div class="card" style="padding:0;overflow:hidden">`;
    h+=`<div style="display:grid;grid-template-columns:1fr 80px 120px 180px;gap:12px;padding:8px 14px;background:#f8f7f4;border-bottom:0.5px solid var(--border);font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">
      <span>Plato / Item</span><span style="text-align:right">Stock</span><span style="text-align:center">Ajustar</span><span></span>
    </div>`;
    ['dishes','cafeteria','kiosko'].forEach(sec=>{
      if(bySection[sec].length===0)return;
      h+=`<div style="padding:6px 14px;background:#fafaf9;border-bottom:0.5px solid var(--border);font-size:11px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">${sectionLabel[sec]}</div>`;
      bySection[sec].forEach(d=>{
        // Key única por fila — para tipo usa dishKey+typeName
        const editKey=d._isTypeRow?`${d._key}__${d._typeName}`:d._key;
        const storeKey=`${sec}-${editKey}`;
        const isOpen=(C._stockEdit||{})[storeKey];
        const _allBarcodes=(C._stockEditData&&C._stockEditData[storeKey]?.barcodes)||[];
        h+=`<div style="border-bottom:0.5px solid var(--border)">`;
        h+=itemRow(editKey,d.name,d.stock||0,'u',d.alertAt,d._isTypeRow?'__type__':d._src,'',d);
        if(isOpen){
          if(d._isTypeRow){
            const dish=DB.dishes[d._key];
            const typeIdx=(dish?.types||[]).findIndex(t=>(typeof t==='string'?t:t.name)===d._typeName);
            h+=`<div style="padding:10px 14px;background:#f8f7f4;">
            <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px">
              <div class="form-group" style="margin:0;flex:2;min-width:140px">
                <label style="font-size:11px">Nombre variante</label>
                <input id="type-name-${d._key}-${typeIdx}" type="text" value="${d._typeName}"
                  style="padding:5px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:13px;width:100%">
              </div>
              <div class="form-group" style="margin:0;flex:1;min-width:80px">
                <label style="font-size:11px">Stock</label>
                <input type="number" min="0" placeholder="0" value="${d.stock!=null?d.stock:''}"
                  id="type-stock-${d._key}-${typeIdx}"
                  style="padding:5px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:13px;width:100%">
              </div>
            </div>
            <div style="font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px">🔍 Códigos de barras</div>
            ${_allBarcodes.length>0?`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">${_allBarcodes.map((bc,bi)=>`<div style="display:flex;align-items:center;gap:4px;background:var(--bg);border:0.5px solid var(--border);border-radius:6px;padding:3px 8px;font-family:monospace;font-size:12px">${bc}<button onclick="typeRowRemoveBarcode('${d._key}',${typeIdx},${bi})" style="border:none;background:none;color:#b91c1c;cursor:pointer;font-size:12px;line-height:1;margin-left:2px">✕</button></div>`).join('')}</div>`:'<div style="font-size:12px;color:var(--muted);margin-bottom:8px">Sin códigos asignados</div>'}
            <div style="display:flex;gap:6px;align-items:center;margin-bottom:10px">
              <input id="new-bc-type-${d._key}-${typeIdx}" placeholder="Escaneá o escribí un código nuevo"
                style="flex:1;padding:5px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:monospace;font-size:13px"
                onkeydown="if(event.key==='Enter'){typeRowAddBarcode('${d._key}',${typeIdx},'${storeKey}');event.preventDefault();}">
              <button onclick="typeRowAddBarcode('${d._key}',${typeIdx},'${storeKey}')" style="padding:5px 12px;border-radius:6px;border:0.5px solid var(--brand);color:var(--brand);background:transparent;font-size:13px;cursor:pointer;font-family:inherit">+ Agregar</button>
            </div>
            <button onclick="typeRowSave('${d._key}',${typeIdx},'${storeKey}')" style="padding:6px 14px;border-radius:6px;border:none;background:var(--brand);color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>
          </div>`;
          } else {
            // Editor normal para plato/cafetería/kiosko
            h+=`<div style="padding:10px 14px;background:#f8f7f4;">
            <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px">
              <div class="form-group" style="margin:0;flex:1;min-width:120px">
                <label style="font-size:11px">Alerta ≤</label>
                <input type="number" min="0" placeholder="Ej: 3" value="${d.alertAt!=null?d.alertAt:''}"
                  oninput="stockDirectUpdate('${d._key}','${sec}','alertAt',this.value)"
                  style="padding:5px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:13px;width:100%">
              </div>
            </div>
            <div style="font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px">🔍 Códigos de barras</div>
            ${_allBarcodes.length>0?`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">${_allBarcodes.map((bc,bi)=>`<div style="display:flex;align-items:center;gap:4px;background:var(--bg);border:0.5px solid var(--border);border-radius:6px;padding:3px 8px;font-family:monospace;font-size:12px">${bc}<button onclick="stockDirectRemoveBarcode('${d._key}','${sec}',${bi})" style="border:none;background:none;color:#b91c1c;cursor:pointer;font-size:12px;line-height:1;margin-left:2px">✕</button></div>`).join('')}</div>`:'<div style="font-size:12px;color:var(--muted);margin-bottom:8px">Sin códigos asignados</div>'}
            <div style="display:flex;gap:6px;align-items:center;margin-bottom:10px">
              <input id="new-barcode-${sec}-${d._key}" placeholder="Escaneá o escribí un código nuevo"
                style="flex:1;padding:5px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:monospace;font-size:13px"
                onkeydown="if(event.key==='Enter'){stockDirectAddBarcode('${d._key}','${sec}');event.preventDefault();}">
              <button onclick="stockDirectAddBarcode('${d._key}','${sec}')" style="padding:5px 12px;border-radius:6px;border:0.5px solid var(--brand);color:var(--brand);background:transparent;font-size:13px;cursor:pointer;font-family:inherit">+ Agregar</button>
            </div>
            <button onclick="stockDirectSave('${d._key}','${sec}')" style="padding:6px 14px;border-radius:6px;border:none;background:var(--brand);color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>
          </div>`;
          }
        }
        h+=`</div>`;
      });
    });
    h+=`</div>`;
  }

  h+=`</div>`;
  return h;
}

// ── INGREDIENT ACTIONS ────────────────────────────
window.openStockEditModal=(key,src)=>{
  const isType=key.includes('__');
  let dishId,typeName,typeIdx,dish,t,item,itemName,stock,alertAt,barcodes;

  if(isType){
    [dishId,typeName]=key.split('__');
    dish=DB.dishes[dishId]||{};
    typeIdx=(dish.types||[]).findIndex(t2=>(typeof t2==='string'?t2:t2.name)===typeName);
    t=dish.types[typeIdx];
    const tObj=typeof t==='object'?t:{name:t,priceMode:'base'};
    itemName=`${dish.name} — ${tObj.name}`;
    stock=tObj.stock??'';
    alertAt=tObj.alertAt??'';
    barcodes=tObj.barcodes?[...tObj.barcodes]:(tObj.barcode?[tObj.barcode]:[]);
  } else {
    const dbObj=src==='dishes'?DB.dishes:src==='cafeteria'?DB.cafeteriaItems:DB.kioskItems;
    item=dbObj[key]||{};
    itemName=item.name||key;
    stock=item.stock??'';
    alertAt=item.alertAt??'';
    barcodes=item.barcodes?[...item.barcodes]:(item.barcode?[item.barcode]:[]);
  }

  const overlay=document.createElement('div');
  overlay.id='stock-edit-overlay';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';

  const renderModal=()=>{
    overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;width:100%;max-width:480px;box-shadow:0 20px 60px rgba(0,0,0,.3);overflow:hidden">
      <div style="padding:16px 20px;border-bottom:0.5px solid var(--border);display:flex;align-items:center;justify-content:space-between">
        <div style="font-size:15px;font-weight:600">✏️ Editar — ${itemName}</div>
        <button onclick="document.getElementById('stock-edit-overlay').remove()" style="border:none;background:none;font-size:22px;cursor:pointer;color:var(--muted);line-height:1">✕</button>
      </div>
      <div style="padding:16px 20px">
        ${isType?`<div class="form-group" style="margin-bottom:14px">
          <label>Nombre variante</label>
          <input id="se-name" type="text" value="${typeName}" style="font-size:15px">
        </div>`:''}
        <div style="display:flex;gap:12px;margin-bottom:14px">
          <div class="form-group" style="margin-bottom:0;flex:1">
            <label>Stock actual</label>
            <input id="se-stock" type="number" min="0" value="${stock}" style="font-size:18px;font-weight:700;text-align:center">
          </div>
          ${!isType?`<div class="form-group" style="margin-bottom:0;flex:1">
            <label>Alerta de stock</label>
            <input id="se-alertat" type="number" min="0" value="${alertAt}" style="font-size:15px;text-align:center">
          </div>`:''}
        </div>
        <div style="margin-bottom:16px">
          <div style="font-size:13px;font-weight:600;color:var(--muted);margin-bottom:8px">🔍 Códigos de barras</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px" id="se-barcodes">
            ${barcodes.map((bc,bi)=>`<div style="display:flex;align-items:center;gap:4px;background:var(--bg);border:0.5px solid var(--border);border-radius:6px;padding:3px 8px;font-family:monospace;font-size:12px">${bc}<button onclick="seRemoveBarcode(${bi})" style="border:none;background:none;color:#b91c1c;cursor:pointer;font-size:14px;line-height:1;margin-left:2px">✕</button></div>`).join('')}
            ${barcodes.length===0?'<span style="font-size:12px;color:var(--muted)">Sin códigos</span>':''}
          </div>
          <div style="display:flex;gap:6px">
            <input id="se-bc-inp" placeholder="Escaneá o escribí un código"
              style="flex:1;padding:7px 10px;border:0.5px solid var(--border);border-radius:8px;font-family:monospace;font-size:13px"
              onkeydown="if(event.key==='Enter'){seAddBarcode();event.preventDefault();}">
            <button onclick="seAddBarcode()" style="padding:7px 14px;border-radius:8px;border:0.5px solid var(--brand);color:var(--brand);background:transparent;font-size:13px;cursor:pointer;font-family:inherit">+ Agregar</button>
          </div>
        </div>
        <div style="display:flex;gap:8px">
          <button onclick="seGuardar()" style="flex:1;padding:11px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit">💾 Guardar</button>
          <button onclick="document.getElementById('stock-edit-overlay').remove()" style="padding:11px 16px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit;color:var(--muted)">Cancelar</button>
        </div>
      </div>
    </div>`;
  };

  window.seAddBarcode=()=>{
    const inp=document.getElementById('se-bc-inp');
    if(!inp||!inp.value.trim())return;
    const bc=inp.value.trim();
    if(!barcodes.includes(bc))barcodes.push(bc);
    inp.value='';
    renderModal();setTimeout(()=>document.getElementById('se-bc-inp')?.focus(),30);
  };
  window.seRemoveBarcode=(bi)=>{barcodes.splice(bi,1);renderModal();};
  window.seGuardar=async()=>{
    if(isType){
      const nombre=(document.getElementById('se-name')?.value||'').trim()||typeName;
      const stockVal=document.getElementById('se-stock')?.value;
      const newStock=stockVal===''?null:Math.max(0,Number(stockVal));
      const updatedTypes=[...(DB.dishes[dishId]?.types||[])];
      const tObj=typeof updatedTypes[typeIdx]==='object'?{...updatedTypes[typeIdx]}:{name:updatedTypes[typeIdx],priceMode:'base'};
      tObj.name=nombre;tObj.stock=newStock;tObj.barcodes=barcodes;
      updatedTypes[typeIdx]=tObj;
      await update(ref(db,`dishes/${dishId}`),{types:updatedTypes});
    } else {
      const stockVal=document.getElementById('se-stock')?.value;
      const alertVal=document.getElementById('se-alertat')?.value;
      const newStock=stockVal===''?null:Math.max(0,Number(stockVal));
      const newAlert=alertVal===''?null:Math.max(0,Number(alertVal));
      const dbPath=src==='dishes'?'dishes':src==='cafeteria'?'cafeteriaItems':'kioskItems';
      const updates={stock:newStock,alertAt:newAlert};
      if(barcodes.length>0)updates.barcodes=barcodes;
      await update(ref(db,`${dbPath}/${key}`),updates);
    }
    document.getElementById('stock-edit-overlay')?.remove();
    render();
  };

  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  renderModal();
  setTimeout(()=>document.getElementById('se-stock')?.select(),50);
};
window.toggleStockEdit=(key,src)=>{
  if(!C._stockEdit) C._stockEdit={};
  // key puede ser dishKey o dishKey__typeName para filas de tipo
  const storeKey=src==='__type__'?`dishes-${key}`:`${src}-${key}`;
  const opening=!C._stockEdit[storeKey];
  C._stockEdit[storeKey]=opening;
  if(opening){
    if(!C._stockEditData) C._stockEditData={};
    if(!C._stockEditData[storeKey]) C._stockEditData[storeKey]={};
    // Inicializar barcodes desde DB
    if(key.includes('__')){
      // Fila de tipo
      const [dishId,typeName]=key.split('__');
      const dish=DB.dishes[dishId]||{};
      const t=(dish.types||[]).find(t2=>(typeof t2==='string'?t2:t2.name)===typeName);
      if(t&&typeof t==='object'){
        const bs=t.barcodes?[...t.barcodes]:(t.barcode?[t.barcode]:[]);
        C._stockEditData[storeKey].barcodes=[...new Set(bs.filter(Boolean))];
      } else {
        C._stockEditData[storeKey].barcodes=[];
      }
    } else {
      const dbObj=src==='dishes'?DB.dishes:src==='cafeteria'?DB.cafeteriaItems:DB.kioskItems;
      const item=dbObj[key]||{};
      if(!('alertAt' in C._stockEditData[storeKey]))C._stockEditData[storeKey].alertAt=item.alertAt!=null?item.alertAt:'';
      if(!('barcodes' in C._stockEditData[storeKey])){
        let bs=[];
        if(item.barcodes&&item.barcodes.length>0)bs=[...item.barcodes];
        else if(item.barcode)bs=[item.barcode];
        C._stockEditData[storeKey].barcodes=[...new Set(bs.filter(Boolean))];
      }
    }
  }
  render();
  setTimeout(()=>{
    const inp=document.getElementById(`new-barcode-${src}-${key}`)
      ||document.getElementById(`new-bc-type-${key.split('__')[0]}-${key.includes('__')?'x':''}`);
    if(inp)inp.focus();
  },50);
};
// Type row barcode actions
window.typeRowAddBarcode=async(dishId,typeIdx,storeKey)=>{
  const inp=document.getElementById(`new-bc-type-${dishId}-${typeIdx}`);
  if(!inp||!inp.value.trim())return;
  const bc=inp.value.trim();
  const dish=DB.dishes[dishId];if(!dish||!dish.types||!dish.types[typeIdx])return;
  const updatedTypes=[...dish.types];
  if(typeof updatedTypes[typeIdx]==='string')updatedTypes[typeIdx]={name:updatedTypes[typeIdx],priceMode:'base'};
  const t=updatedTypes[typeIdx];
  const bcs=t.barcodes?[...t.barcodes]:(t.barcode?[t.barcode]:[]);
  if(!bcs.includes(bc))bcs.push(bc);
  updatedTypes[typeIdx]={...t,barcodes:bcs,barcode:null};
  await update(ref(db,`dishes/${dishId}`),{types:updatedTypes});
  // Update local state
  if(C._stockEditData&&C._stockEditData[storeKey]){
    C._stockEditData[storeKey].barcodes=bcs;
  }
  inp.value='';render();
  setTimeout(()=>{const i2=document.getElementById(`new-bc-type-${dishId}-${typeIdx}`);if(i2)i2.focus();},50);
};
window.typeRowRemoveBarcode=async(dishId,typeIdx,bcIdx)=>{
  const dish=DB.dishes[dishId];if(!dish||!dish.types||!dish.types[typeIdx])return;
  const updatedTypes=[...dish.types];
  const t=updatedTypes[typeIdx];
  const bcs=[...(t.barcodes||[])];
  bcs.splice(bcIdx,1);
  updatedTypes[typeIdx]={...t,barcodes:bcs};
  await update(ref(db,`dishes/${dishId}`),{types:updatedTypes});
  render();
};
window.typeRowSave=async(dishId,typeIdx,storeKey)=>{
  const dish=DB.dishes[dishId];if(!dish||!dish.types||!dish.types[typeIdx])return;
  const updatedTypes=[...dish.types];
  const t=typeof updatedTypes[typeIdx]==='string'?{name:updatedTypes[typeIdx],priceMode:'base'}:{...updatedTypes[typeIdx]};
  // Read name and stock from DOM inputs
  const nameInp=document.getElementById(`type-name-${dishId}-${typeIdx}`);
  const stockInp=document.getElementById(`type-stock-${dishId}-${typeIdx}`);
  if(nameInp&&nameInp.value.trim())t.name=nameInp.value.trim();
  if(stockInp)t.stock=stockInp.value===''?null:Math.max(0,Number(stockInp.value));
  updatedTypes[typeIdx]=t;
  await update(ref(db,`dishes/${dishId}`),{types:updatedTypes});
  if(C._stockEdit)C._stockEdit[storeKey]=false;
  if(C._stockEditData)delete C._stockEditData[storeKey];
  render();
};

window.stockDirectUpdate=(key,src,field,val)=>{
  // Guardar temporalmente en C para no perder cambios al re-render
  if(!C._stockEditData) C._stockEditData={};
  const k=`${src}-${key}`;
  if(!C._stockEditData[k]) C._stockEditData[k]={};
  C._stockEditData[k][field]=val;
};

window.stockDirectSave=async(key,src)=>{
  const k=`${src}-${key}`;
  const data=(C._stockEditData||{})[k]||{};
  const dbPath=src==='dishes'?'dishes':src==='cafeteria'?'cafeteriaItems':'kioskItems';
  const dbObj=src==='dishes'?DB.dishes:src==='cafeteria'?DB.cafeteriaItems:DB.kioskItems;
  const item=dbObj[key]||{};
  const updates={};
  // Siempre guardar alertAt (del estado o del DB)
  const alertVal='alertAt' in data?data.alertAt:item.alertAt;
  updates.alertAt=alertVal===''||alertVal==null?null:Number(alertVal);
  // Siempre guardar barcodes (del estado o del DB)
  const bcsRaw='barcodes' in data?data.barcodes:(()=>{const bs=[];if(item.barcodes&&item.barcodes.length>0)bs.push(...item.barcodes);else if(item.barcode)bs.push(item.barcode);return bs;})();
  const bcs=[...new Set(bcsRaw.filter(b=>b&&b.trim()))];
  updates.barcodes=bcs;
  updates.barcode=null;
  await update(ref(db,`${dbPath}/${key}`),updates);
  if(C._stockEdit) C._stockEdit[k]=false;
  if(C._stockEditData) delete C._stockEditData[k];
  render();
};

function _getBarcodes(key,src){
  const k=`${src}-${key}`;
  // Si ya hay estado temporal, usarlo directamente
  if(C._stockEditData&&C._stockEditData[k]&&'barcodes' in C._stockEditData[k])
    return [...C._stockEditData[k].barcodes];
  // Si no, construir desde DB sin duplicados
  const dbObj=src==='dishes'?DB.dishes:src==='cafeteria'?DB.cafeteriaItems:DB.kioskItems;
  const item=dbObj[key]||{};
  const bs=[];
  if(item.barcode&&!bs.includes(item.barcode))bs.push(item.barcode);
  if(item.barcodes)item.barcodes.forEach(b=>{if(b&&!bs.includes(b))bs.push(b);});
  return bs;
}

window.stockDirectAddBarcode=(key,src)=>{
  const inp=document.getElementById(`new-barcode-${src}-${key}`);
  const val=(inp?inp.value:'').trim();
  if(!val)return;
  const k=`${src}-${key}`;
  if(!C._stockEditData)C._stockEditData={};
  if(!C._stockEditData[k])C._stockEditData[k]={};
  const current=_getBarcodes(key,src);
  if(!current.includes(val))current.push(val);
  C._stockEditData[k].barcodes=[...current];
  // Re-render solo el form sin perder foco
  render();
  setTimeout(()=>{const i=document.getElementById(`new-barcode-${src}-${key}`);if(i){i.value='';i.focus();}},30);
};

window.stockDirectRemoveBarcode=(key,src,idx)=>{
  const k=`${src}-${key}`;
  if(!C._stockEditData)C._stockEditData={};
  if(!C._stockEditData[k])C._stockEditData[k]={};
  const current=[..._getBarcodes(key,src)];
  current.splice(idx,1);
  C._stockEditData[k].barcodes=current;
  render();
};
// ── BARCODE SCANNER ───────────────────────────────
// ── BARCODE BATCH SCANNER ─────────────────────────
window.stockBatchScan=(code)=>{
  const q=(code||'').trim();
  if(!q) return;
  // Buscar en todos los orígenes
  let found=null, foundSrc=null, foundTypeName=null;
  const ingMatch=Object.entries(DB.ingredients||{}).find(([,i])=>i.barcode===q||(i.barcodes&&i.barcodes.includes(q)));
  if(ingMatch){found={...ingMatch[1],_key:ingMatch[0]};foundSrc='ing';}
  if(!found){const m=Object.entries(DB.dishes||{}).find(([,d])=>d.barcode===q||(d.barcodes&&d.barcodes.includes(q)));if(m){found={...m[1],_key:m[0]};foundSrc='dishes';}}
  // Buscar en barcodes de tipos de platos
  if(!found){
    for(const [dishId,d] of Object.entries(DB.dishes||{})){
      if(!d.types)continue;
      for(const t of d.types){
        if(typeof t!=='object')continue;
        const tbc=t.barcodes||[];
        if(t.barcode)tbc.push(t.barcode);
        if(tbc.includes(q)){found={...d,_key:dishId};foundSrc='dishes';foundTypeName=t.name;break;}
      }
      if(found)break;
    }
  }
  if(!found){const m=Object.entries(DB.cafeteriaItems||{}).find(([,d])=>d.barcode===q||(d.barcodes&&d.barcodes.includes(q)));if(m){found={...m[1],_key:m[0]};foundSrc='cafeteria';}}
  if(!found){const m=Object.entries(DB.kioskItems||{}).find(([,d])=>d.barcode===q||(d.barcodes&&d.barcodes.includes(q)));if(m){found={...m[1],_key:m[0]};foundSrc='kiosko';}}

  if(!found){
    alert(`❌ Código "${q}" no encontrado.\nEditá el ingrediente o plato y asignale este código.`);
    return;
  }
  if(!C._barcodeBatch) C._barcodeBatch=[];

  // Si ya está en la lista (mismo plato + mismo tipo), sumar 1
  const existing=C._barcodeBatch.find(i=>i.key===found._key&&i.src===foundSrc&&(i.typeName||null)===(foundTypeName||null));
  if(existing){
    existing.delta+=1;
  } else {
    const displayName=foundTypeName?`${found.name} — ${foundTypeName}`:found.name;
    C._barcodeBatch.push({
      key: found._key,
      src: foundSrc,
      name: displayName,
      typeName: foundTypeName||null,
      barcode: q,
      unit: found.unit||'u',
      currentStock: foundTypeName
        ? (()=>{const t=(found.types||[]).find(t2=>(typeof t2==='string'?t2:t2.name)===foundTypeName);return t&&typeof t==='object'&&t.stock!=null?t.stock:0;})()
        : found.stock||0,
      delta: 1
    });
  }
  render();
  // Re-enfocar input después del render
  setTimeout(()=>{const inp=document.getElementById('barcode-scanner-input');if(inp)inp.focus();},50);
};

window.stockBatchDelta=(idx,delta)=>{
  if(!C._barcodeBatch)return;
  C._barcodeBatch[idx].delta=Number(C._barcodeBatch[idx].delta||0)+delta;
  render();
  setTimeout(()=>{const inp=document.getElementById('barcode-scanner-input');if(inp)inp.focus();},50);
};

window.stockBatchSetDelta=(idx,val)=>{
  if(!C._barcodeBatch)return;
  C._barcodeBatch[idx].delta=Number(val)||0;
};

window.stockBatchRemove=(idx)=>{
  if(!C._barcodeBatch)return;
  C._barcodeBatch.splice(idx,1);
  render();
};

window.stockBatchClear=()=>{
  C._barcodeBatch=[];
  render();
};

window.stockBatchApply=async()=>{
  const batch=C._barcodeBatch||[];
  if(!batch.length)return;
  for(const item of batch){
    const dbPath=item.src==='ing'?'ingredients':item.src==='dishes'?'dishes':item.src==='cafeteria'?'cafeteriaItems':'kioskItems';
    const newStock=Math.max(0,(item.currentStock||0)+Number(item.delta||0));
    if(item.typeName&&item.src==='dishes'){
      // Actualizar stock del tipo específico
      const dish=DB.dishes[item.key];
      if(dish&&dish.types){
        const updatedTypes=dish.types.map(t=>{
          if(typeof t==='string'||t.name!==item.typeName)return t;
          return{...t,stock:newStock};
        });
        await update(ref(db,`dishes/${item.key}`),{types:updatedTypes});
      }
    } else {
      await update(ref(db,`${dbPath}/${item.key}`),{stock:newStock});
    }
  }
  C._barcodeBatch=[];
  render();
  setTimeout(()=>{const inp=document.getElementById('barcode-scanner-input');if(inp)inp.focus();},50);
};

window.uIng=(field,val)=>{
  const o=C.editingIng||(C.newIng=C.newIng||{name:'',unit:'u',stock:'',alertAt:''});
  o[field]=(field==='stock'||field==='alertAt')?Number(val):val;
};
window.toggleIngForm=()=>{C.showIngForm=!C.showIngForm;if(!C.showIngForm)C.editingIng=null;render();};
window.addIng=()=>{
  const d=C.newIng||{};
  if(!d.name){alert('Ingresá el nombre del ingrediente');return;}
  push(ref(db,'ingredients'),{name:d.name.trim(),unit:d.unit||'u',stock:Number(d.stock||0),alertAt:d.alertAt!=null&&d.alertAt!==''?Number(d.alertAt):null,barcode:d.barcode&&d.barcode.trim()?d.barcode.trim():null});
  C.newIng={name:'',unit:'u',stock:'',alertAt:''};C.showIngForm=false;render();
};
window.toggleStockAlert=()=>{C._stockAlertOpen=!C._stockAlertOpen;render();};
window.editIng=key=>{C.editingIng={...DB.ingredients[key],_key:key};C.showIngForm=true;render();};
window.saveEditIng=async()=>{
  const {_key,...data}=C.editingIng;
  await set(ref(db,`ingredients/${_key}`),{...data,stock:Number(data.stock||0),barcode:data.barcode&&data.barcode.trim()?data.barcode.trim():null});
  C.editingIng=null;C.showIngForm=false;render();
};
window.cancelEditIng=()=>{C.editingIng=null;C.showIngForm=false;render();};
window.deleteIng=key=>{
  if(!confirm('¿Eliminar este ingrediente? Se quitará de todas las recetas.'))return;
  // Remove from all dish recipes
  Object.entries(DB.dishes).forEach(([dk,d])=>{
    const r=(d.recipe||[]).filter(r=>r.ingredientId!==key);
    update(ref(db,`dishes/${dk}`),{recipe:r});
  });
  Object.entries(DB.cafeteriaItems||{}).forEach(([dk,d])=>{
    const r=(d.recipe||[]).filter(r=>r.ingredientId!==key);
    update(ref(db,`cafeteriaItems/${dk}`),{recipe:r});
  });
  remove(ref(db,`ingredients/${key}`));
};
window.stockDelta=(key,src,delta)=>{
  const inputId=src==='ing'?`restock-${key}`:`restock-dish-${key}`;
  const inp=document.getElementById(inputId);
  if(!inp)return;
  const cur=Number(inp.value)||0;
  inp.value=cur+delta;
};
window.setAdjustMode=(key,mode)=>{
  if(!C._adjMode)C._adjMode={};
  C._adjMode[key]=mode;
  const inp=document.getElementById('restock-'+key)||document.getElementById('restock-dish-'+key.replace('dish-',''));
  if(inp)inp.placeholder=mode==='set'?'Nuevo valor':'+/- cantidad';
  render();
};
window.applyStockAdj=async(key,src)=>{
  const adjKey=src==='ing'?key:'dish-'+key;
  const mode=(C._adjMode||{})[adjKey]||'add';
  const inputId=src==='ing'?`restock-${key}`:`restock-dish-${key}`;
  const inp=document.getElementById(inputId);
  const raw=inp?inp.value.trim():'';
  if(raw===''||isNaN(Number(raw))){alert('Ingresá un valor');return;}
  const val=Number(raw);
  if(inp)inp.value='';
  if(src==='ing'){
    const ing=DB.ingredients[key];if(!ing)return;
    const newStock=mode==='set'?Math.max(0,val):Math.max(0,(ing.stock||0)+val);
    await update(ref(db,`ingredients/${key}`),{stock:newStock});
  } else if(src==='__type__'&&key.includes('__')){
    // Fila de tipo — key = dishId__typeName
    const [dishId,typeName]=key.split('__');
    const dish=DB.dishes[dishId];if(!dish||!dish.types)return;
    const updatedTypes=dish.types.map(t=>{
      if((typeof t==='string'?t:t.name)!==typeName)return t;
      const cur=typeof t==='object'&&t.stock!=null?t.stock:0;
      return{...(typeof t==='object'?t:{name:t,priceMode:'base'}),stock:mode==='set'?Math.max(0,val):Math.max(0,cur+val)};
    });
    await update(ref(db,`dishes/${dishId}`),{types:updatedTypes});
  } else {
    const dbPath=src==='cafeteria'?'cafeteriaItems':src==='kiosko'?'kioskItems':'dishes';
    const d=src==='cafeteria'?DB.cafeteriaItems[key]:src==='kiosko'?DB.kioskItems[key]:DB.dishes[key];
    if(!d)return;
    const newStock=mode==='set'?Math.max(0,val):Math.max(0,(d.stock||0)+val);
    await update(ref(db,`${dbPath}/${key}`),{stock:newStock});
  }
};
// Keep restockIng for backwards compat (called from nowhere now but just in case)
window.restockIng=key=>applyStockAdj(key,'ing');
window.restockDish=(key,src)=>applyStockAdj(key,src);

// Recipe helpers for dish/caf forms
window.addToRecipe=(ingId,type)=>{
  if(!ingId)return;
  const f=type==='dish'?(C.editingDish||C.newDish):(C.editingCafItem||C.newCafItem);
  if(!f.recipe)f.recipe=[];
  if(!f.recipe.some(r=>r.ingredientId===ingId))f.recipe.push({ingredientId:ingId,qty:1});
  if(type==='dish')renderOrModal();else render();
};
window.removeFromRecipe=(idx,type)=>{
  const f=type==='dish'?(C.editingDish||C.newDish):(C.editingCafItem||C.newCafItem);
  if(f.recipe)f.recipe.splice(idx,1);
  if(type==='dish')renderOrModal();else render();
};
window.updateRecipeQty=(idx,val,type)=>{
  const f=type==='dish'?(C.editingDish||C.newDish):(C.editingCafItem||C.newCafItem);
  if(f.recipe&&f.recipe[idx])f.recipe[idx].qty=Math.max(0.1,Number(val)||1);
};

// Auto-enable/disable dishes based on ingredient stock
function checkIngredientStock(){
  const ings=DB.ingredients||{};
  // Check dishes
  Object.entries(DB.dishes).forEach(([key,d])=>{
    const recipe=d.recipe||[];
    if(recipe.length===0)return;
    const outOfStock=recipe.some(r=>{
      const ing=ings[r.ingredientId];
      return ing&&(ing.stock||0)===0;
    });
    // Only auto-change if it was previously auto-managed (stockManaged flag)
    if(outOfStock&&!d.unavailable){
      update(ref(db,`dishes/${key}`),{unavailable:true,stockManaged:true});
      showNotif('alert',`Sin stock: ${d.name}`,'Plato ocultado automáticamente');
    }
  });
  // Check cafeteria items
  Object.entries(DB.cafeteriaItems||{}).forEach(([key,d])=>{
    const recipe=d.recipe||[];
    if(recipe.length===0)return;
    const outOfStock=recipe.some(r=>{
      const ing=ings[r.ingredientId];
      return ing&&(ing.stock||0)===0;
    });
    if(outOfStock&&!d.unavailable){
      update(ref(db,`cafeteriaItems/${key}`),{unavailable:true,stockManaged:true});
      showNotif('alert',`Sin stock: ${d.name}`,'Item ocultado automáticamente');
    }
  });
  // Alert for low stock
  Object.entries(ings).forEach(([,ing])=>{
    if(ing.alertAt!=null&&(ing.stock||0)>0&&(ing.stock||0)<=ing.alertAt){
      showNotif('alert',`⚠️ Stock bajo: ${ing.name}`,`Quedan ${ing.stock} ${ing.unit}`);
    }
  });
}

// ── TABLES TAB ────────────────────────────────────
function renderTablesTab(){
  const f=C.editingTable||C.newTable;
  const tables=Object.entries(DB.tables).map(([k,v])=>({...v,_key:k}));
  return`<div style="display:grid;grid-template-columns:1fr 1fr;gap:1rem">
    <div class="card">
      <div class="card-title">${C.editingTable?'Editar mesa':'Agregar mesa'}</div>
      <div class="form-group"><label>Nombre o número</label><input placeholder="Ej: Mesa 5, Barra, Terraza VIP..." value="${f.label}" oninput="uF('table','label',this.value)"></div>
      <div class="form-group"><label>Capacidad (personas)</label><input type="number" min="1" placeholder="Ej: 4" value="${f.capacity||''}" oninput="uF('table','capacity',this.value)"></div>
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px"><label class="toggle-switch"><input type="checkbox" ${f.showKiosko?'checked':''} onchange="uF('table','showKiosko',this.checked)"><span class="toggle-slider"></span></label><span style="font-size:13px">🏪 Mostrar Kiosko al comensal</span></div>
      <div style="display:flex;gap:8px"><button class="btn btn-primary" onclick="${C.editingTable?'saveEditTable()':'addTable()'}">${C.editingTable?'Guardar':'Agregar mesa'}</button>${C.editingTable?`<button class="btn btn-ghost" onclick="cancelEditTable()">Cancelar</button>`:''}</div>
    </div>
    <div class="card">
      <div class="card-title">Mesas del salón (${tables.length})</div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:380px;overflow-y:auto">
        ${tables.length===0?`<div class="empty-state">No hay mesas</div>`:tables.map(t=>{
          const occ=tableOccupied(t._key);
          const qrUrl=`${window.location.origin}/mesa/${t._key}`;
          return`<div style="display:flex;align-items:center;gap:10px;padding:10px;background:var(--bg);border-radius:8px;border:0.5px solid var(--border)">
            <div style="width:36px;height:36px;border-radius:8px;background:var(--brand);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:14px;flex-shrink:0">${t.label.replace(/\D/g,'').slice(0,2)||'#'}</div>
            <div style="flex:1;min-width:0">
              <div style="font-size:14px;font-weight:500">${t.label}</div>
              <div style="font-size:12px;color:var(--muted)">${t.capacity?`${t.capacity} personas · `:''}<span style="font-size:11px;padding:2px 8px;border-radius:6px;font-weight:500;background:${occ?'#fef3c7':'#d1fae5'};color:${occ?'#92400e':'#065f46'}">${occ?'Ocupada':'Libre'}</span>${t.showKiosko?' <span style="font-size:11px;background:#fce7f3;color:#be185d;padding:2px 7px;border-radius:6px">🏪 Kiosko</span>':''}</div>
              <div style="font-size:11px;color:#5b21b6;margin-top:2px;cursor:pointer" onclick="copyQR('${qrUrl}')">🔗 Copiar link QR</div>
            </div>
            <div class="row-btns"><button class="btn btn-ghost btn-sm" onclick="editTable('${t._key}')">✏️</button><button class="btn btn-danger btn-sm" onclick="deleteTable('${t._key}')"${occ?' disabled':''}>✕</button></div>
          </div>`;
        }).join('')}
      </div>
    </div>
  </div>`;
}

window.copyQR=url=>{navigator.clipboard.writeText(url).then(()=>alert('Link copiado: '+url));};

// ── ORDERS TAB ────────────────────────────────────
function renderOrdersTab(){
  const orders=Object.entries(DB.orders).map(([k,v])=>({...v,_key:k})).sort((a,b)=>b.createdAt-a.createdAt);
  const active=orders.filter(o=>o.status!=='cobrado'&&o.status!=='deudor');
  const pendingAlerts=Object.entries(DB.alerts||{}).filter(([,a])=>a.status==='pending');
  const pendingCount=new Set(orders.filter(o=>o.status==='pending').map(o=>o.tableId+'|'+(o.orderMode==='individual'&&o.personName?o.personName:'__general__'))).size;
  const deliveredCount=new Set(orders.filter(o=>o.status==='delivered').map(o=>o.tableId+'|'+(o.orderMode==='individual'&&o.personName?o.personName:'__general__'))).size;
  const billedCount=new Set(orders.filter(o=>o.status==='billed').map(o=>o.tableId+'|'+(o.orderMode==='individual'&&o.personName?o.personName:'__general__'))).size;

  // ── Formulario de pedido manual ──
  let manualH='';
  if(C.manualOrder){
    const mo=C.manualOrder;
    const tables=Object.entries(DB.tables).map(([k,v])=>({...v,_key:k}));
    const moTotal=(mo.items||[]).reduce((s,i)=>s+i.price*i.qty,0);
    const clientesList=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
    const hasItems=(mo.items||[]).length>0;
    const canConfirm=hasItems&&!(mo.orderMode==='individual'&&!mo.personName?.trim());

    manualH=`<div class="card" style="border:1.5px solid var(--brand);margin-bottom:1.25rem">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem">
        <div style="font-size:15px;font-weight:600;color:var(--text)">📋 Nuevo pedido</div>
        <button onclick="cancelManualOrder()" style="border:none;background:none;font-size:20px;cursor:pointer;color:var(--muted)">✕</button>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <div class="form-group" style="flex:1;min-width:140px;margin-bottom:0"><label>Mesa</label>
          <select onchange="updateManualOrder('tableId',this.value)">
            <option value="" ${!mo.tableId?'selected':''}>— Sin mesa —</option>
            ${tables.map(t=>`<option value="${t._key}"${mo.tableId===t._key?' selected':''}>${t.label}</option>`).join('')}
          </select>
        </div>
        <div class="form-group" style="flex:1;min-width:140px;margin-bottom:0"><label>Modo</label>
          <select onchange="updateManualOrder('orderMode',this.value)">
            <option value="general"${mo.orderMode==='general'?' selected':''}>👥 General</option>
            <option value="individual"${mo.orderMode==='individual'?' selected':''}>👤 Individual</option>
          </select>
        </div>
        ${mo.orderMode==='individual'?`<div class="form-group" style="flex:1;min-width:140px;margin-bottom:0;position:relative">
          <label>Nombre <span style="color:var(--danger)">*</span></label>
          <input id="manual-nombre" placeholder="Nombre o elegí de la lista" value="${mo.personName||''}"
            oninput="manualNombreInput(this.value)" autocomplete="off"
            style="font-size:16px;width:100%;padding:8px 10px;border:0.5px solid var(--border);border-radius:8px;font-family:inherit;box-sizing:border-box">
          <div id="clientes-dropdown" style="display:none;position:absolute;left:0;right:0;top:100%;background:var(--card);border:0.5px solid var(--border);border-radius:8px;z-index:100;max-height:180px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,.1)">
            ${clientesList.map(n=>`<div onclick="selectCliente('${n.replace(/'/g,"\\'")}') " style="padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid var(--border)" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">${n}</div>`).join('')}
          </div>
        </div>`:''}
      </div>
      <div style="margin-bottom:10px">
        <div class="form-group" style="margin-bottom:6px"><label>Buscar plato, kiosko o cafetería</label>
          <input id="manual-search" placeholder="Escribí para buscar..." value="${C.manualOrderSearch||''}" oninput="updateManualSearch()" autocomplete="off" style="font-size:16px">
        </div>
        <div id="manual-search-results" style="border:0.5px solid var(--border);border-radius:8px;max-height:200px;overflow-y:auto;background:var(--card);margin-top:4px"></div>
      </div>
      ${C.manualOrderPicker?`<div style="margin-bottom:12px;padding:12px;border:1px dashed #c4b5fd;border-radius:8px;background:#faf5ff">
        ${(()=>{const pk=C.manualOrderPicker;const d=pk.src==='cafeteria'?DB.cafeteriaItems[pk.key]:pk.src==='kiosko'?DB.kioskItems[pk.key]:DB.dishes[pk.key];if(!d)return'';
          let ph=`<div style="font-size:14px;font-weight:600;margin-bottom:10px">🛠 Configurar: ${d.name}</div>`;
          if(d.hasTypes&&(d.types||[]).length>0){
            ph+=`<div style="font-size:12px;font-weight:500;color:var(--muted);margin-bottom:6px">TIPO (obligatorio)</div><div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">`;
            (d.types||[]).forEach(t=>{const tn=typeof t==='string'?t:t.name;const tp=typeof t==='object'&&t.priceMode!=='base'?(t.priceMode==='extra'?'+$'+(t.priceExtra||0).toLocaleString():'$'+(t.priceVal||0).toLocaleString()):null;ph+=`<button onclick="setManualPickerType('${tn.replace(/'/g,"\\'")}') " style="padding:6px 14px;border-radius:6px;border:1.5px solid ${pk.selectedType===tn?'#5b21b6':'var(--border)'};background:${pk.selectedType===tn?'#ede9fe':'var(--bg)'};color:${pk.selectedType===tn?'#5b21b6':'var(--text)'};font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">${tn}${tp?'<span style="font-size:11px;color:#7c3aed;margin-left:4px">'+tp+'</span>':''}</button>`;});
            ph+=`</div>`;
          }
          if(d.customizable&&(d.ingredients||[]).length>0){
            ph+=`<div style="font-size:12px;font-weight:500;color:var(--muted);margin-bottom:6px">INGREDIENTES</div><div style="display:flex;flex-direction:column;gap:4px;margin-bottom:10px">`;
            (d.ingredients||[]).forEach(ing=>{const ex=pk.excluded.has(ing);ph+=`<div onclick="toggleManualPickerIng('${ing.replace(/'/g,"\\'")}') " style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:6px;background:${ex?'#fee2e2':'var(--bg)'};cursor:pointer"><div style="width:18px;height:18px;border-radius:4px;border:1.5px solid ${ex?'#ef4444':'#10b981'};background:${ex?'transparent':'#d1fae5'};display:flex;align-items:center;justify-content:center;font-size:12px">${ex?'':'✓'}</div><span style="${ex?'text-decoration:line-through;color:var(--muted)':''}">${ing}</span>${ex?`<span style="font-size:11px;color:#b45309;margin-left:auto">Sin esto</span>`:''}</div>`;});
            ph+=`</div>`;
          }
          ph+=`<div style="display:flex;gap:8px"><button onclick="confirmManualPicker()" ${d.hasTypes&&(d.types||[]).length>0&&!pk.selectedType?'disabled':''} style="flex:1;padding:8px;border-radius:6px;border:none;background:${d.hasTypes&&(d.types||[]).length>0&&!pk.selectedType?'var(--border)':'var(--brand)'};color:${d.hasTypes&&(d.types||[]).length>0&&!pk.selectedType?'var(--muted)':'#fff'};font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">Agregar al pedido</button><button onclick="cancelManualPicker()" style="padding:8px 14px;border-radius:6px;border:0.5px solid var(--border);background:transparent;font-size:13px;cursor:pointer;font-family:inherit">Cancelar</button></div>`;
          return ph;
        })()}
      </div>`:''}
      ${hasItems?`<div style="margin-bottom:12px">
        <div style="font-size:13px;font-weight:600;color:var(--muted);margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">Items del pedido</div>
        ${(mo.items||[]).map((item,idx)=>`<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:0.5px solid #f3f4f6">
          <div style="flex:1;font-size:13px;font-weight:500">${item.name}${item.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${item.selectedType}</span>`:''}${item.excluded&&item.excluded.length>0?`<div style="font-size:11px;color:#b45309">sin: ${item.excluded.join(', ')}</div>`:''}<div style="font-size:11px;color:var(--muted)">$${Number(item.price).toLocaleString()} c/u</div></div>
          <button onclick="manualOrderQty(${idx},-1)" style="width:28px;height:28px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:16px;cursor:pointer;font-family:inherit">−</button>
          <span style="font-size:14px;font-weight:600;min-width:20px;text-align:center">${item.qty}</span>
          <button onclick="manualOrderQty(${idx},+1)" style="width:28px;height:28px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:16px;cursor:pointer;font-family:inherit">+</button>
          <button onclick="manualOrderRemoveItem(${idx})" style="width:28px;height:28px;border-radius:50%;border:1px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:14px;cursor:pointer;font-family:inherit">✕</button>
        </div>`).join('')}
        <div style="display:flex;justify-content:space-between;padding:10px 0 4px;font-weight:600;font-size:15px">
          <span>Total</span><span style="color:var(--accent)">$${moTotal.toLocaleString()}</span>
        </div>
      </div>`:'<div style="font-size:13px;color:var(--muted);margin-bottom:12px;text-align:center;padding:12px 0">Buscá y agregá items al pedido ↑</div>'}
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="manual-confirm-btn" onclick="submitManualOrder('pending')" ${canConfirm?'':'disabled'} style="flex:1;min-width:120px;padding:11px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;opacity:${canConfirm?1:.45}">📋 Confirmar pedido</button>
        <button id="manual-cobrar-btn" onclick="submitManualOrder('cobrado')" ${canConfirm?'':'disabled'} style="flex:1;min-width:120px;padding:11px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;opacity:${canConfirm?1:.45}">💵 Cobrar</button>
        <button id="manual-deudor-btn" onclick="submitManualOrder('deudor')" ${canConfirm?'':'disabled'} style="flex:1;min-width:120px;padding:11px;border-radius:8px;border:0.5px solid #dc2626;background:#fef2f2;color:#dc2626;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;opacity:${canConfirm?1:.45}">💳 Deudor</button>
      </div>
    </div>`;
  }

  let kioskoH='';
  if(C.kioskoOrder){
    const ko=C.kioskoOrder;
    const koTotal=(ko.items||[]).reduce((s,i)=>s+i.price*i.qty,0);
    kioskoH=`<div class="card" style="border:1.5px solid #059669;margin-bottom:1.25rem">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem">
        <div style="font-size:15px;font-weight:600;color:#059669">🏪 Venta Kiosko</div>
        <button onclick="cancelKioskoOrder()" style="border:none;background:none;font-size:20px;cursor:pointer;color:var(--muted)">✕</button>
      </div>
      <div class="form-group" style="margin-bottom:12px">
        <label>Nombre del cliente <span style="font-size:11px;color:var(--muted)">(opcional)</span></label>
        <input id="kiosko-nombre" placeholder="Nombre..." value="${ko.personName||''}" oninput="if(C.kioskoOrder)C.kioskoOrder.personName=this.value" autocomplete="off">
      </div>
      <div style="margin-bottom:10px">
        <div class="form-group" style="margin-bottom:6px"><label>Buscar producto</label>
          <input id="kiosko-search" placeholder="Nombre o código de barras..." value="${C.kioskoSearch||''}" oninput="updateKioskoSearch()" onkeydown="if(event.key==='Enter'){kioskoSearchEnter();}" autocomplete="off">
        </div>
        <div id="kiosko-search-results" style="border:0.5px solid var(--border);border-radius:8px;max-height:200px;overflow-y:auto;background:var(--card);margin-top:4px"></div>
      </div>
      ${(()=>{
        if(!C._kioskoTypePicker)return '';
        const {key,src}=C._kioskoTypePicker;
        const dish=src==='dish'?DB.dishes[key]:null;
        if(!dish)return '';
        const avTypes=availableTypes(dish);
        if(!avTypes.length)return '';
        return `<div style="margin-bottom:12px;padding:10px 12px;background:#f0fdf4;border:1.5px solid #86efac;border-radius:10px">
          <div style="font-size:13px;font-weight:600;color:#166534;margin-bottom:8px">Elegí el tipo — ${dish.name}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">
            ${avTypes.map(t=>{const tn=typeof t==='string'?t:t.name;const ts=typeof t==='object'&&t.stock!=null?t.stock:null;const tp=typeof t==='object'&&t.priceMode!=='base'?(t.priceMode==='extra'?'+$'+(t.priceExtra||0).toLocaleString():'$'+(t.priceVal||0).toLocaleString()):null;return`<button onclick="kioskoAddItem('${key}','dish','${tn.replace(/'/g,"\\'")}')" style="padding:8px 16px;border-radius:20px;border:0.5px solid #059669;background:#fff;color:#059669;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">${tn}${tp?`<span style="font-size:11px;margin-left:4px">${tp}</span>`:''}${ts!=null?`<span style="font-size:10px;color:var(--muted);margin-left:4px">📦${ts}</span>`:''}</button>`;}).join('')}
          </div>
          <button onclick="C._kioskoTypePicker=null;render()" style="font-size:12px;color:var(--muted);border:none;background:none;cursor:pointer;font-family:inherit">Cancelar</button>
        </div>`;
      })()}
      ${(ko.items||[]).length>0?`<div style="margin-bottom:12px">
        <div style="font-size:13px;font-weight:600;color:var(--muted);margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">Items</div>
        ${(ko.items||[]).map((item,idx)=>`<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:0.5px solid #f3f4f6">
          <div style="flex:1;font-size:13px;font-weight:500">${item.name}<div style="font-size:11px;color:var(--muted)">$${Number(item.price).toLocaleString()} c/u</div></div>
          <button onclick="kioskoQty(${idx},-1)" style="width:28px;height:28px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:16px;cursor:pointer;font-family:inherit">−</button>
          <span style="font-size:14px;font-weight:600;min-width:20px;text-align:center">${item.qty}</span>
          <button onclick="kioskoQty(${idx},+1)" style="width:28px;height:28px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:16px;cursor:pointer;font-family:inherit">+</button>
          <button onclick="kioskoRemoveItem(${idx})" style="width:28px;height:28px;border-radius:50%;border:1px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:14px;cursor:pointer;font-family:inherit">✕</button>
        </div>`).join('')}
        <div style="display:flex;justify-content:space-between;padding:10px 0 4px;font-weight:600;font-size:15px">
          <span>Total</span><span style="color:#059669">$${koTotal.toLocaleString()}</span>
        </div>
      </div>`:'<div style="font-size:13px;color:var(--muted);margin-bottom:12px;text-align:center;padding:12px 0">Buscá y agregá productos ↑</div>'}
      <div style="display:flex;gap:8px">
        <button onclick="submitKioskoOrder('cobrado')" style="flex:1;padding:12px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;opacity:${(ko.items||[]).length===0?'0.45':'1'}">
          💵 Cobrado
        </button>
        <button onclick="submitKioskoOrder('deudor')" style="flex:1;padding:12px;border-radius:8px;border:0.5px solid #dc2626;background:#fef2f2;color:#dc2626;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;opacity:${(ko.items||[]).length===0?'0.45':'1'}">
          💳 Deudor
        </button>
      </div>
    </div>`;
  }

  let h=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem;flex-wrap:wrap;gap:8px">
    <div class="metrics" style="margin-bottom:0;flex:1">
      <div class="metric"><div class="metric-val">${pendingCount}</div><div class="metric-lbl">Pendientes</div></div>
      <div class="metric"><div class="metric-val">${deliveredCount}</div><div class="metric-lbl">Entregados</div></div>
      <div class="metric" style="${billedCount>0?'background:#ede9fe;border-color:#c4b5fd':''}"><div class="metric-val" style="${billedCount>0?'color:#5b21b6':''}">${billedCount}</div><div class="metric-lbl">Piden cuenta</div></div>
      <div class="metric" style="${pendingAlerts.length>0?'background:#fef3c7;border-color:#fcd34d':''}"><div class="metric-val" style="${pendingAlerts.length>0?'color:#92400e':''}">${pendingAlerts.length}</div><div class="metric-lbl">🛎 Llamadas</div></div>
    </div>
    <div style="display:flex;flex-direction:column;gap:6px">
      <button onclick="startManualOrder()" style="padding:9px 16px;border-radius:8px;border:0.5px solid var(--brand);background:${C.manualOrder?'var(--brand)':'transparent'};color:${C.manualOrder?'#fff':'var(--brand)'};font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;white-space:nowrap">📋 + Nuevo pedido</button>
    </div>
  </div>
  ${manualH}
  ${kioskoH}
  ${pendingAlerts.length>0?`<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:1rem">
    ${pendingAlerts.map(([k,a])=>`<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#fef3c7;border:0.5px solid #fcd34d;border-radius:10px">
      <div style="display:flex;align-items:center;gap:8px"><span style="font-size:18px">🛎</span><div><div style="font-weight:500;font-size:14px">${a.tableLabel}${a.personName?` · <span style="color:var(--brand)">${a.personName}</span>`:''} llama al mozo</div>${a.message?`<div style="font-size:13px;color:#92400e;margin-top:2px;font-style:italic">"${a.message}"</div>`:''}<div style="font-size:12px;color:#92400e;margin-top:2px">${a.time}</div></div></div>
      <button onclick="dismissAlert('${k}')" style="padding:5px 12px;border-radius:6px;border:0.5px solid #92400e;background:transparent;color:#92400e;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit">Atendido ✓</button>
    </div>`).join('')}
  </div>`:''}
  ${(()=>{
    const lowIngs=Object.values(DB.ingredients||{}).filter(ing=>ing.alertAt!=null&&(ing.stock||0)<=ing.alertAt);
    const emptyIngs=lowIngs.filter(ing=>(ing.stock||0)===0);
    const warnIngs=lowIngs.filter(ing=>(ing.stock||0)>0);
    if(!lowIngs.length)return'';
    return`<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:1rem">
      ${emptyIngs.map(ing=>`<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#fee2e2;border:0.5px solid #fca5a5;border-radius:10px">
        <div style="display:flex;align-items:center;gap:8px"><span style="font-size:18px">🚫</span><div><div style="font-weight:500;font-size:14px;color:#b91c1c">Sin stock: ${ing.name}</div><div style="font-size:12px;color:#b91c1c">Stock: 0 ${ing.unit} · Los platos que lo usan fueron ocultados</div></div></div>
        <button onclick="adminMainTab('stock')" style="padding:5px 12px;border-radius:6px;border:0.5px solid #b91c1c;background:transparent;color:#b91c1c;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit">Ver stock →</button>
      </div>`).join('')}
      ${warnIngs.map(ing=>`<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#fef3c7;border:0.5px solid #fcd34d;border-radius:10px">
        <div style="display:flex;align-items:center;gap:8px"><span style="font-size:18px">⚠️</span><div><div style="font-weight:500;font-size:14px;color:#92400e">Stock bajo: ${ing.name}</div><div style="font-size:12px;color:#92400e">Quedan ${ing.stock} ${ing.unit} (alerta ≤ ${ing.alertAt} ${ing.unit})</div></div></div>
        <button onclick="adminMainTab('stock')" style="padding:5px 12px;border-radius:6px;border:0.5px solid #92400e;background:transparent;color:#92400e;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit">Reponer →</button>
      </div>`).join('')}
    </div>`;
  })()}
  <div class="orders-list">`;
  // ── Nuevo diseño: dos columnas, colapsable por mesa ──
  if(!C._ordersExpanded) C._ordersExpanded={};
  window._pgKeys=[];window._editNameKeys=[];

  // Agrupar todos los pedidos activos por mesa
  const allTableGroups={};
  active.forEach(o=>{
    const tKey=o.tableId||'__notable__';
    if(!allTableGroups[tKey]) allTableGroups[tKey]={tableId:o.tableId,orders:[]};
    allTableGroups[tKey].orders.push(o);
  });

  const allTableList=Object.values(allTableGroups).sort((a,b)=>{
    const latA=Math.max(...a.orders.map(o=>o.createdAt||0));
    const latB=Math.max(...b.orders.map(o=>o.createdAt||0));
    return latB-latA;
  });

  if(active.length===0) h+=`<div class="empty-state">No hay pedidos activos</div>`;

  h+=`<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start">`;

  allTableList.forEach(tg=>{
    const tOrders=tg.orders;
    const isExpanded=C._ordersExpanded[tg.tableId||'__notable__'];
    const tTotal=tOrders.reduce((s,o)=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
    const tLabel=tableLabel(tg.tableId);

    // Chips de estado resumidos
    const statusCounts={};
    tOrders.forEach(o=>{
      const st=o.status==='delivered'&&o.readyAt?'listo':o.status;
      statusCounts[st]=(statusCounts[st]||0)+1;
    });
    const stMap={pending:{label:'Pend.',bg:'#fef3c7',col:'#92400e'},preparing:{label:'Prep.',bg:'#fff7ed',col:'#c2410c'},delivered:{label:'Entregado',bg:'#d1fae5',col:'#065f46'},listo:{label:'✅ Listo',bg:'#d1fae5',col:'#065f46'},billed:{label:'Cuenta',bg:'#ede9fe',col:'#5b21b6'}};
    const stChips=Object.entries(statusCounts).map(([st,cnt])=>{
      const s=stMap[st]||{label:st,bg:'#f3f4f6',col:'#374151'};
      const lbl=s.label+(cnt>1?' ×'+cnt:'');
      return '<span style="font-size:10px;font-weight:600;padding:2px 7px;border-radius:5px;background:'+s.bg+';color:'+s.col+'">'+lbl+'</span>';
    }).join('');

    // Mozas únicas
    const mozas=[...new Set(tOrders.map(o=>o.takenBy).filter(Boolean))];
    const mozaChips='';

    // ── Card de mesa ──
    h+=`<div style="border:1px solid var(--border);border-radius:12px;overflow:hidden;background:var(--card)">`;

    // Header colapsable
    h+=`<div onclick="toggleOrderExpand('${tg.tableId||'__notable__'}')" style="padding:10px 14px;background:#f8f7f4;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;user-select:none">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0">
        <span style="font-size:15px;font-weight:700;white-space:nowrap">${tLabel}</span>
        ${mozaChips}
        ${stChips}
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
        <span style="font-size:14px;color:var(--muted)">${isExpanded?'▲':'▼'}</span>
      </div>
    </div>`;

    if(!isExpanded){ h+=`</div>`; return; }

    // Agrupar por persona
    const personGroups={};
    tOrders.forEach(o=>{
      const pKey=o.orderMode==='individual'&&o.personName?o.personName:'__general__';
      if(!personGroups[pKey]) personGroups[pKey]={personName:o.personName||null,orderMode:o.orderMode,orders:[]};
      personGroups[pKey].orders.push(o);
    });
    const personList=Object.values(personGroups);

    personList.forEach(pg=>{
      const pgOrders=pg.orders;
      const pgTotal=pgOrders.reduce((s,o)=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
      const hasReadyAt=pgOrders.some(o=>o.status==='delivered'&&o.readyAt);
      const hasPreparing=pgOrders.some(o=>o.status==='preparing');
      const hasPending=pgOrders.some(o=>o.status==='pending');
      const allKeys=pgOrders.map(o=>o._key);
      const isBilled=pgOrders.every(o=>o.status==='billed');
      // Leer descuento guardado del grupo
      const grupoDisc=pgOrders.find(o=>o._grupoDescuento!=null);
      const grupoDescuento=grupoDisc?grupoDisc._grupoDescuento:0;
      const grupoPct=grupoDisc?grupoDisc._grupoPct:0;
      const pgTotalConDesc=pgTotal-grupoDescuento;

      if(personList.length>1||pg.personName||!pg.personName){
        const _discIdx=window._pgKeys.push(allKeys)-1;
        const discBtn=`<button onclick="event.stopPropagation();setGrupoDescuento(window._pgKeys[${_discIdx}])" title="Descuento" style="width:22px;height:22px;border-radius:50%;border:none;background:${grupoDescuento>0?'#059669':'#e5e7eb'};color:${grupoDescuento>0?'#fff':'#6b7280'};font-size:10px;font-weight:700;cursor:pointer;line-height:1;display:flex;align-items:center;justify-content:center">%</button>`;
        const addBtn=pg.personName
          ?`<button onclick="event.stopPropagation();addOrderToIndividual('${tg.tableId||''}','${(pg.personName||'').replace(/'/g,"\\'")}') " title="Agregar pedido a ${pg.personName}" style="width:22px;height:22px;border-radius:50%;border:none;background:#3b82f6;color:#fff;font-size:14px;font-weight:700;cursor:pointer;line-height:1;display:flex;align-items:center;justify-content:center">+</button>`
          :`<button onclick="event.stopPropagation();addOrderToGeneral('${tg.tableId||''}')" title="Agregar pedido general" style="width:22px;height:22px;border-radius:50%;border:none;background:#3b82f6;color:#fff;font-size:14px;font-weight:700;cursor:pointer;line-height:1;display:flex;align-items:center;justify-content:center">+</button>`;
        const creditoCli=pg.personName?findClienteByName(pg.personName):null;
        const creditoChip=creditoCli&&creditoCli.credito>0?`<span style="font-size:10px;background:#d1fae5;color:#065f46;padding:1px 6px;border-radius:10px;font-weight:600">💚 $${creditoCli.credito.toLocaleString()}</span>`:'';
        if(!window._editNameKeys)window._editNameKeys=[];
        const _enIdx=window._editNameKeys.push(allKeys)-1;
        const editNameBtn=pg.personName?`<button onclick="event.stopPropagation();editOrderPersonName(window._editNameKeys[${_enIdx}],'${(pg.personName||'').replace(/'/g,"\\'")}') " title="Editar nombre" style="width:20px;height:20px;border-radius:50%;border:none;background:#e0e7ff;color:#3730a3;font-size:10px;cursor:pointer;line-height:1;display:flex;align-items:center;justify-content:center">✏️</button>`:'';
        h+=`<div style="padding:6px 14px;background:#f0f4ff;border-bottom:0.5px solid var(--border);font-size:12px;font-weight:600;color:#1e40af;display:flex;align-items:center;gap:6px">👤 ${pg.personName||'General'}${creditoChip}${editNameBtn}<div style="margin-left:auto;display:flex;gap:6px">${discBtn}${addBtn}</div></div>`;
      }

      // Items de todos los pedidos de esta persona
      pgOrders.forEach(o=>{
        const oTotal=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
        const _st=o.status==='delivered'&&o.readyAt?'listo':o.status;
        const _stInfo={pending:{label:'Pendiente',css:'status-pending'},preparing:{label:'🔥 Preparando',css:'status-preparing'},delivered:{label:'Entregado',css:'status-delivered'},listo:{label:'✅ Listo',css:'status-delivered'},billed:{label:'Pide cuenta',css:'status-billed'}}[_st]||{label:_st,css:''};
        const hora=o.createdAt?new Date(o.createdAt).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'}):o.time||'';

        const isEditing=C.adminEditOrderKey===o._key;
        h+=`<div style="padding:8px 14px;border-bottom:0.5px solid #f3f4f6">`;

        if(isEditing){
          // Form de edición inline
          const editItems=window._adminEditItems||o.items||[];
          const editTotal=editItems.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
          h+=`<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Editar pedido</div>`;
          editItems.forEach((item,idx)=>{
            const price=(item.finalPrice||item.price);
            h+=`<div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:0.5px solid #f3f4f6">`;
            h+=`<div style="flex:1;font-size:12px"><strong>${item.name}</strong>${item.selectedType?` <span style="font-size:10px;background:#dbeafe;color:#1e40af;padding:1px 4px;border-radius:3px">${item.selectedType}</span>`:''}<div style="font-size:11px;color:var(--muted)">$${price.toLocaleString()} c/u</div></div>`;
            h+=`<button onclick="adminOrderQty(${idx},-1)" style="width:22px;height:22px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:14px;cursor:pointer;font-family:inherit;line-height:1">−</button>`;
            h+=`<span style="font-size:13px;font-weight:600;min-width:16px;text-align:center">${item.qty}</span>`;
            h+=`<button onclick="adminOrderQty(${idx},+1)" style="width:22px;height:22px;border-radius:50%;border:1px solid var(--border);background:var(--bg);font-size:14px;cursor:pointer;font-family:inherit;line-height:1">+</button>`;
            h+=`<button onclick="adminOrderRemoveItem(${idx})" style="width:22px;height:22px;border-radius:50%;border:1px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:12px;cursor:pointer;font-family:inherit;line-height:1">✕</button>`;
            h+=`</div>`;
          });
          h+=`<div style="font-size:12px;font-weight:600;text-align:right;padding:6px 0;color:var(--accent)">$${editTotal.toLocaleString()}</div>`;
          h+=`<input id="edit-order-search" placeholder="+ Agregar plato..." oninput="updateEditOrderSearch()" autocomplete="off" style="width:100%;padding:5px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:12px;margin-bottom:4px">`;
          h+=`<div id="edit-order-results" style="border:0.5px solid var(--border);border-radius:6px;max-height:140px;overflow-y:auto;background:var(--card);display:none;margin-bottom:8px"></div>`;
          h+=`<div style="display:flex;gap:6px">`;
          h+=`<button onclick="adminSaveOrderEdit()" style="flex:1;padding:5px;border-radius:6px;border:none;background:var(--brand);color:#fff;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>`;
          h+=`<button onclick="adminCancelEdit()" style="padding:5px 10px;border-radius:6px;border:0.5px solid var(--border);background:transparent;font-size:12px;cursor:pointer;font-family:inherit">Cancelar</button>`;
          h+=`<button onclick="adminDeleteOrder()" style="padding:5px 10px;border-radius:6px;border:0.5px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:12px;cursor:pointer;font-family:inherit">🗑</button>`;
          h+=`</div>`;
        } else {
          // Vista normal
          h+=`<div style="font-size:12px;margin-bottom:6px;line-height:1.6">`;
          const _multiItems=(o.items||[]).length>1;
          (o.items||[]).forEach(i=>{
            h+='<div style="display:flex;justify-content:space-between;gap:8px"><span>'+i.qty+'× <strong>'+i.name+'</strong>'+(i.selectedType?' <em style="color:var(--muted);font-size:11px">('+i.selectedType+')</em>':'')+(i.excluded&&i.excluded.length?' <span class="removed-ing">sin: '+i.excluded.join(', ')+'</span>':'')+'</span>'+(_multiItems?'<span style="color:var(--accent);white-space:nowrap">$'+((i.finalPrice||i.price)*i.qty).toLocaleString()+'</span>':'')+'</div>';
          });
          h+=`</div>`;
          // Fila de estado + acciones
          h+=`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="status ${_stInfo.css}" style="font-size:10px">${_stInfo.label}</span>
            <span style="font-size:11px;color:var(--muted)">${hora}</span>
            ${o.takenBy?`<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:5px;background:#dbeafe;color:#1e40af">👩 ${o.takenBy}</span>`:''}
            <span style="flex:1"></span>
            <span style="font-size:12px;font-weight:600">$${oTotal.toLocaleString()}</span>`;
          if(o.status==='pending'){
            h+=`<button onclick="markDelivered('${o._key}')" style="padding:3px 8px;font-size:11px;border-radius:5px;border:none;background:var(--brand);color:#fff;cursor:pointer;font-family:inherit">Entregado</button>`;
            
            h+=`<button onclick="adminEditOrder('${o._key}')" style="padding:3px 8px;font-size:11px;border-radius:5px;border:0.5px solid #d97706;color:#d97706;background:#fffbeb;cursor:pointer;font-family:inherit">✏️</button>`;
          }
          if(o.status==='preparing'){
            h+=`<button onclick="markDelivered('${o._key}')" style="padding:3px 8px;font-size:11px;border-radius:5px;border:none;background:var(--brand);color:#fff;cursor:pointer;font-family:inherit">Entregado</button>`;
          }
          if(o.status==='delivered'&&o.readyAt){
            h+=`<button onclick="adminConfirmEntrega('${o._key}')" style="padding:3px 8px;font-size:11px;border-radius:5px;border:none;background:#10b981;color:#fff;cursor:pointer;font-family:inherit">🛎</button>`;
          }
          if(o.status==='delivered'||o.status==='preparing'){
            h+=`<button onclick="adminEditOrder('${o._key}')" style="padding:3px 8px;font-size:11px;border-radius:5px;border:0.5px solid #d97706;color:#d97706;background:#fffbeb;cursor:pointer;font-family:inherit">✏️</button>`;
          }
          h+=`<button onclick="reprintOrder('${o._key}')" title="Reimprimir comanda" style="padding:3px 8px;font-size:13px;border-radius:5px;border:0.5px solid #9ca3af;background:#f3f4f6;cursor:pointer;font-family:inherit">🖨️</button>`;
          h+=`</div>`;
        }
        h+=`</div>`;
      });

      // Footer de cobro por persona/grupo
      const yaPagado=pgOrders.reduce((s,o)=>Math.max(s,o._yaPago||o._pagosParciales||0),0);
      const pgTotalFinal=grupoDescuento>0?pgTotalConDesc:pgTotal;
      const saldoRestante=Math.max(0,pgTotalFinal-yaPagado);
      const canCobrar=!hasPending&&!hasPreparing&&!hasReadyAt&&!isBilled;
      const creditoFooter=pg.personName?findClienteByName(pg.personName):null;
      const creditoDisp=creditoFooter?creditoFooter.credito||0:0;
      const creditoChipFooter=creditoDisp>0?`<span style="font-size:10px;background:#d1fae5;color:#065f46;padding:1px 6px;border-radius:8px;font-weight:600">💚 $${creditoDisp.toLocaleString()}</span>`:'';
      const pagoParcialChip=yaPagado>0?`<span style="font-size:10px;background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:8px;font-weight:600">Pagado: $${yaPagado.toLocaleString()}</span>`:'';
      const totalDisplay=grupoDescuento>0
        ?`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${creditoChipFooter}${pagoParcialChip}<span style="font-size:11px;text-decoration:line-through;color:var(--muted)">$${pgTotal.toLocaleString()}</span><span style="font-size:13px;font-weight:700;color:#059669">$${saldoRestante.toLocaleString()}</span><span style="font-size:10px;background:#d1fae5;color:#065f46;padding:1px 5px;border-radius:4px">-${grupoPct}%</span></div>`
        :`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${creditoChipFooter}${pagoParcialChip}<span style="font-size:13px;font-weight:600;color:var(--accent)">$${saldoRestante.toLocaleString()}</span>${yaPagado>0?`<span style="font-size:10px;color:var(--muted)">de $${pgTotal.toLocaleString()}</span>`:''}</div>`;
      if(isBilled){
        const pm=pgOrders.find(o=>o.paymentMethod)?.paymentMethod;
        const pmLabels={efectivo:'Efectivo',credito:'Créd.',debito:'Déb.',transferencia:'Transfer.',mercadopago:'Mercado Pago'};
        const _pgIdx=window._pgKeys.push(allKeys)-1;
        h+=`<div style="padding:8px 14px;background:#faf5ff;border-top:0.5px solid #e9d5ff">`;
        h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px"><span style="font-size:12px;color:#7c3aed;font-weight:500">⚡ Pide cuenta${pm?' · '+(pmLabels[pm]||pm):''}</span>${totalDisplay}</div>`;
        h+=`<div style="display:flex;gap:6px;flex-wrap:wrap"><button onclick="adminPrintGroup(window._pgKeys[${_pgIdx}])" style="padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid var(--border);color:var(--muted);background:var(--bg);cursor:pointer;font-family:inherit">🖨️</button><button onclick="waiterSplitBill(window._pgKeys[${_pgIdx}],'${pgOrders[0].tableId}')" style="padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid #059669;color:#065f46;background:#d1fae5;font-weight:600;cursor:pointer;font-family:inherit">✂️ Dividir</button><button onclick="adminGroupCobrado(window._pgKeys[${_pgIdx}])" style="flex:1;min-width:80px;padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid #5b21b6;color:#5b21b6;background:#ede9fe;cursor:pointer;font-family:inherit">Cobrar ✓</button><button onclick="adminGroupDeudor(window._pgKeys[${_pgIdx}])" style="flex:1;min-width:80px;padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid #dc2626;color:#dc2626;background:#fef2f2;cursor:pointer;font-family:inherit">💳 Deudor</button></div>`;
        h+=`</div>`;
      } else if(canCobrar){
        const _pgIdx=window._pgKeys.push(allKeys)-1;
        h+=`<div style="padding:8px 14px;border-top:0.5px solid var(--border)">`;
        h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">${totalDisplay}</div>`;
        h+=`<div style="display:flex;gap:6px;flex-wrap:wrap"><button onclick="adminPrintGroup(window._pgKeys[${_pgIdx}])" style="padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid var(--border);color:var(--muted);background:var(--bg);cursor:pointer;font-family:inherit">🖨️</button><button onclick="waiterSplitBill(window._pgKeys[${_pgIdx}],'${pgOrders[0].tableId}')" style="padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid #059669;color:#065f46;background:#d1fae5;font-weight:600;cursor:pointer;font-family:inherit">✂️ Dividir</button><button onclick="adminGroupCobrado(window._pgKeys[${_pgIdx}])" style="flex:1;min-width:80px;padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid #5b21b6;color:#5b21b6;background:#ede9fe;cursor:pointer;font-family:inherit">Cobrar ✓</button><button onclick="adminGroupDeudor(window._pgKeys[${_pgIdx}])" style="flex:1;min-width:80px;padding:6px 10px;font-size:12px;border-radius:6px;border:0.5px solid #dc2626;color:#dc2626;background:#fef2f2;cursor:pointer;font-family:inherit">💳 Deudor</button></div>`;
        h+=`</div>`;
      } else if(hasPending||hasPreparing){
        h+=`<div style="padding:8px 14px;border-top:0.5px solid var(--border);display:flex;align-items:center;justify-content:space-between">${totalDisplay}<span style="font-size:11px;color:var(--muted)">⏳ Esperando entrega</span></div>`;
      }
    });

    h+=`</div>`; // cierre card mesa
  });

  h+=`</div>`; // cierre grid
  return h+`</div></div>`;
}

// ── DEUDORES TAB ──────────────────────────────────
function renderClientesTab(){
  const clientes=Object.entries(DB.clientes||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.nombre||'').localeCompare(b.nombre||'','es'));
  const conCredito=clientes.filter(c=>(c.credito||0)>0);
  let h=`<div style="max-width:600px">`;
  h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1.25rem">`;
  h+=`<div><div style="font-size:18px;font-weight:600">👥 Clientes recurrentes</div><div style="font-size:13px;color:var(--muted);margin-top:2px">${clientes.length} cliente${clientes.length!==1?'s':''}${conCredito.length>0?` · <span style="color:#059669;font-weight:600">${conCredito.length} con crédito a favor</span>`:''}</div></div>`;
  h+=`<button onclick="showAddClienteForm()" style="padding:8px 16px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Agregar cliente</button>`;
  h+=`</div>`;
  if(C._showAddCliente){
    h+=`<div class="card" style="border-color:var(--accent);margin-bottom:1rem">
      <div style="font-size:14px;font-weight:600;margin-bottom:12px">Nuevo cliente</div>
      <div class="form-group" style="margin-bottom:12px"><label>Nombre completo</label>
        <input id="new-cliente-nombre" placeholder="Nombre y apellido" style="font-size:16px" oninput="" autocomplete="off">
      </div>
      <div style="display:flex;gap:8px">
        <button onclick="addCliente()" class="btn btn-primary">Agregar</button>
        <button onclick="C._showAddCliente=false;render()" class="btn btn-ghost">Cancelar</button>
      </div>
    </div>`;
  }
  if(clientes.length===0&&!C._showAddCliente){
    h+=`<div style="text-align:center;padding:3rem 1rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px">
      <div style="font-size:40px;margin-bottom:12px">👥</div>
      <div style="font-size:16px;font-weight:500">Sin clientes cargados</div>
      <div style="font-size:13px;margin-top:4px">Agregá clientes recurrentes para seleccionarlos rápido en los pedidos</div>
    </div>`;
  } else {
    h+=`<div class="card" style="padding:0;overflow:hidden">`;
    clientes.forEach(c=>{
      const credito=c.credito||0;
      h+=`<div style="display:flex;align-items:center;padding:12px 16px;border-bottom:0.5px solid var(--border);gap:8px">
        <div style="flex:1;min-width:0">
          <div style="font-size:14px;font-weight:500">👤 ${c.nombre}</div>
          ${credito>0?`<div style="font-size:12px;color:#059669;font-weight:600;margin-top:2px">💚 Crédito a favor: $${credito.toLocaleString()}</div>`:''}
        </div>
        <button onclick="editCreditoCliente('${c._key}','${c.nombre.replace(/'/g,"\\'")}',${credito})" style="padding:4px 8px;border-radius:6px;border:0.5px solid #059669;background:#f0fdf4;color:#065f46;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit">💚 Crédito</button>
        <button onclick="editCliente('${c._key}','${c.nombre.replace(/'/g,"\\'")}') " style="width:28px;height:28px;border-radius:50%;border:none;background:#dbeafe;color:#1e40af;font-size:13px;cursor:pointer;line-height:1">✏️</button>
        <button onclick="deleteCliente('${c._key}')" style="width:28px;height:28px;border-radius:50%;border:none;background:#fee2e2;color:#b91c1c;font-size:14px;cursor:pointer;line-height:1">✕</button>
      </div>`;
    });
    h+=`</div>`;
  }
  h+=`</div>`;
  return h;
}
window.editCreditoCliente=(key,nombre,creditoActual)=>{
  const waiters=Object.entries(DB.waiters||{}).map(([k,v])=>({...v,_key:k}));
  const leaders=waiters.filter(w=>w.isLeader);
  let pinInput='';let step='pin';
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  const renderO=()=>{
    if(step==='pin'){
      const dots='●'.repeat(pinInput.length)+'○'.repeat(4-pinInput.length);
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:280px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center">
        <div style="font-size:28px;margin-bottom:8px">🔐</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:4px">Editar crédito</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:14px">PIN de moza líder</div>
        <div style="font-size:28px;letter-spacing:14px;color:var(--brand);margin-bottom:14px">${dots}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">
          ${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(k=>k===''?'<div></div>':`<button data-k="${k}" style="padding:14px;border-radius:10px;border:0.5px solid var(--border);background:var(--bg);font-size:20px;font-weight:600;cursor:pointer;font-family:inherit">${k}</button>`).join('')}
        </div>
        <button id="cc-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      overlay.querySelector('#cc-cancel').onclick=()=>overlay.remove();
      overlay.querySelectorAll('[data-k]').forEach(btn=>{
        btn.onclick=()=>{
          const k=btn.dataset.k;
          if(k==='⌫'){pinInput=pinInput.slice(0,-1);renderO();return;}
          if(pinInput.length>=4)return;
          pinInput+=k;
          if(pinInput.length===4){
            if(!leaderByPin(pinInput)){pinInput='';setTimeout(()=>renderO(),600);}
            else{step='edit';renderO();}
          } else renderO();
        };
      });
    } else {
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:700;margin-bottom:4px">💚 Crédito a favor</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:16px">👤 ${nombre}</div>
        <div style="padding:10px 14px;background:#f0fdf4;border-radius:8px;margin-bottom:14px;border:0.5px solid #bbf7d0">
          <div style="font-size:12px;color:#6b7280">Crédito actual</div>
          <div style="font-size:22px;font-weight:700;color:#059669">$${creditoActual.toLocaleString()}</div>
        </div>
        <div class="form-group" style="margin-bottom:14px">
          <label>Nuevo monto de crédito</label>
          <input id="cc-monto" type="number" min="0" value="${creditoActual}" style="font-size:20px;font-weight:700;text-align:center;padding:10px;width:100%;border:1.5px solid var(--brand);border-radius:8px;font-family:inherit;box-sizing:border-box">
        </div>
        <div style="display:flex;gap:8px">
          <button id="cc-ok" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>
          <button id="cc-close" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
        </div>
      </div>`;
      overlay.querySelector('#cc-close').onclick=()=>overlay.remove();
      overlay.querySelector('#cc-ok').onclick=async()=>{
        const nuevo=Math.max(0,Number(overlay.querySelector('#cc-monto').value)||0);
        await update(ref(db,`clientes/${key}`),{credito:nuevo});
        overlay.remove();render();
      };
      setTimeout(()=>{const i=overlay.querySelector('#cc-monto');i?.focus();i?.select();},50);
    }
  };
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  renderO();
};

// Helper: busca cliente por nombre y devuelve {key, credito}
function findClienteByName(nombre){
  if(!nombre)return null;
  const normalize=s=>s.toLowerCase().trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const n=normalize(nombre);
  // Exact match first
  let entry=Object.entries(DB.clientes||{}).find(([,v])=>normalize(v.nombre||'')===n);
  // Partial match: nombre starts with or contains search
  if(!entry) entry=Object.entries(DB.clientes||{}).find(([,v])=>normalize(v.nombre||'').startsWith(n)||n.startsWith(normalize(v.nombre||'')));
  if(!entry)return null;
  return {key:entry[0],credito:entry[1].credito||0,data:entry[1]};
}

// Aplica crédito a un cobro: devuelve {creditoUsado, totalFinal, creditoRestante}
function calcularCredito(nombre,totalBase,usarCredito){
  const cli=findClienteByName(nombre);
  if(!cli||!usarCredito||cli.credito<=0)return{creditoUsado:0,totalFinal:totalBase,creditoRestante:cli?cli.credito:0};
  const usado=Math.min(cli.credito,totalBase);
  return{creditoUsado:usado,totalFinal:Math.max(0,totalBase-usado),creditoRestante:cli.credito-usado,clienteKey:cli.key};
}

async function actualizarCreditoCliente(nombre,nuevoCreditoRestante,exceso=0){
  const cli=findClienteByName(nombre);
  if(!cli)return;
  const nuevoCredito=Math.max(0,(cli.credito||0)-cli.credito+nuevoCreditoRestante+exceso);
  await update(ref(db,`clientes/${cli.key}`),{credito:Math.max(0,nuevoCredito)});
}
function renderEstadisticasTab(){
  const mesesNombres=['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  const ventas={};const gastos={};

  // 1. Datos históricos acumulados (de cierres de caja anteriores)
  Object.entries(DB.estadisticasMensuales||{}).forEach(([mes,data])=>{
    ventas[mes]=(ventas[mes]||0)+(data.ventas||0);
    gastos[mes]=(gastos[mes]||0)+(data.gastos||0);
  });

  // 2. Datos del día actual (caja abierta, aún no cerrada)
  Object.values(DB.caja||{}).forEach(e=>{
    if(!e.fecha||typeof e.fecha!=='string')return;
    const mes=e.fecha.slice(0,7);
    if(e.tipo==='venta'){
      ventas[mes]=(ventas[mes]||0)+Math.abs(Number(e.monto)||0);
    } else if(e.tipo==='gasto'||Number(e.monto)<0){
      gastos[mes]=(gastos[mes]||0)+Math.abs(Number(e.monto)||0);
    }
  });

  // Obtener todos los meses con datos, ordenados
  const allMeses=[...new Set([...Object.keys(ventas),...Object.keys(gastos)])].sort();
  if(allMeses.length===0){
    return`<div style="max-width:700px"><div style="font-size:18px;font-weight:600;margin-bottom:1rem">📊 Estadísticas</div>
      <div style="text-align:center;padding:3rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px">
        <div style="font-size:40px;margin-bottom:12px">📊</div>
        <div style="font-size:16px;font-weight:500">Sin datos aún</div>
        <div style="font-size:13px;margin-top:4px">Los datos aparecen cuando hay movimientos en caja o compras pagadas</div>
      </div></div>`;
  }

  const labels=allMeses.map(m=>{
    const[y,mo]=m.split('-');
    return`${mesesNombres[parseInt(mo)-1]} ${y}`;
  });
  const dataVentas=allMeses.map(m=>ventas[m]||0);
  const dataGastos=allMeses.map(m=>gastos[m]||0);
  const totalVentas=dataVentas.reduce((a,b)=>a+b,0);
  const totalGastos=dataGastos.reduce((a,b)=>a+b,0);
  const balance=totalVentas-totalGastos;

  const chartId='estadisticasChart_'+Date.now();

  setTimeout(()=>{
    const canvas=document.getElementById(chartId);
    if(!canvas)return;
    if(window._estadChart)try{window._estadChart.destroy();}catch(e){}
    const ctx=canvas.getContext('2d');
    window._estadChart=new Chart(ctx,{
      type:'bar',
      data:{
        labels,
        datasets:[
          {label:'Ventas',data:dataVentas,backgroundColor:'rgba(59,130,246,0.7)',borderColor:'rgba(59,130,246,1)',borderWidth:1,borderRadius:4},
          {label:'Gastos',data:dataGastos,backgroundColor:'rgba(239,68,68,0.7)',borderColor:'rgba(239,68,68,1)',borderWidth:1,borderRadius:4}
        ]
      },
      options:{
        responsive:true,maintainAspectRatio:false,
        plugins:{legend:{position:'top'},tooltip:{callbacks:{label:ctx=>`$${Number(ctx.raw).toLocaleString('es-AR')}`}}},
        scales:{y:{beginAtZero:true,ticks:{callback:v=>`$${Number(v).toLocaleString('es-AR')}`}}}
      }
    });
  },50);

  return`<div style="max-width:760px">
    <div style="font-size:18px;font-weight:600;margin-bottom:1rem">📊 Estadísticas</div>
    <div class="card" style="padding:16px">
      <div style="height:340px"><canvas id="${chartId}"></canvas></div>
    </div>
    <div class="card" style="margin-top:1rem;padding:0;overflow:hidden">
      <div style="padding:10px 14px;background:var(--bg);font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;border-bottom:0.5px solid var(--border)">Detalle por mes</div>
      ${allMeses.map((m,i)=>{
        const v=dataVentas[i];const g=dataGastos[i];const b=v-g;
        return`<div style="display:flex;align-items:center;padding:10px 14px;border-bottom:0.5px solid var(--border);gap:8px">
          <div style="flex:1;font-size:13px;font-weight:600">${labels[i]}</div>
          <div style="text-align:right;min-width:80px"><div style="font-size:11px;color:#3b82f6">Ventas</div><div style="font-size:13px;font-weight:600">$${v.toLocaleString('es-AR')}</div></div>
          <div style="text-align:right;min-width:80px"><div style="font-size:11px;color:#ef4444">Gastos</div><div style="font-size:13px;font-weight:600">$${g.toLocaleString('es-AR')}</div></div>
          <div style="text-align:right;min-width:80px"><div style="font-size:11px;color:var(--muted)">Balance</div><div style="font-size:13px;font-weight:700;color:${b>=0?'#059669':'#dc2626'}">$${b.toLocaleString('es-AR')}</div></div>
        </div>`;
      }).join('')}
    </div>
    ${renderTop5Platos()}
  </div>`;
}
function renderTop5Platos(){
  const hace30=Date.now()-30*24*60*60*1000;
  const countsFoods={};
  const countsDrinks={};
  const NO_PRINT_CATS=['bebida','trago','drink','bar'];

  Object.values(DB.orders||{}).forEach(o=>{
    if(o.status!=='cobrado')return;
    if((o.cobradoAt||0)<hace30)return;
    (o.items||[]).forEach(i=>{
      if(i.isKiosko||i.isCafeteria)return;
      const nombre=i.name||'';if(!nombre)return;
      const dish=Object.values(DB.dishes||{}).find(d=>d.name===nombre);
      const cat=dish?DB.categories?.[dish.cat]:null;
      const label=(cat?.label||'').toLowerCase();
      const isBebida=NO_PRINT_CATS.some(nc=>label.includes(nc));
      // Incluir variante en el nombre para bebidas
      const key=isBebida?(i.selectedType?`${nombre} (${i.selectedType})`:nombre):nombre;
      if(isBebida){
        countsDrinks[key]=(countsDrinks[key]||0)+(i.qty||1);
      } else {
        countsFoods[nombre]=(countsFoods[nombre]||0)+(i.qty||1);
      }
    });
  });

  const top5=Object.entries(countsFoods).sort((a,b)=>b[1]-a[1]).slice(0,5);
  const top3drinks=Object.entries(countsDrinks).sort((a,b)=>b[1]-a[1]).slice(0,3);
  const medals=['🥇','🥈','🥉','4°','5°'];

  // Guardar los conteos para la descarga
  window._lastCountsFoods=countsFoods;
  window._lastCountsDrinks=countsDrinks;

  let h='';
  h+=`<div style="display:flex;justify-content:flex-end;margin-bottom:10px">
    <button onclick="descargarVentasCSV()" style="padding:8px 14px;border-radius:8px;border:0.5px solid #059669;background:#f0fdf4;color:#065f46;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">📥 Descargar ventas 30 días</button>
  </div>`;

  // Top 5 platos
  if(top5.length){
    const maxQty=top5[0][1]||1;
    h+=`<div class="card" style="margin-top:1rem;padding:0;overflow:hidden">
      <div style="padding:10px 14px;background:var(--bg);font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;border-bottom:0.5px solid var(--border)">🍽 Top 5 platos — últimos 30 días</div>
      ${top5.map(([nombre,qty],i)=>{
        const pct=Math.round((qty/maxQty)*100);
        return`<div style="padding:10px 16px;border-bottom:0.5px solid var(--border)">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
            <div style="display:flex;align-items:center;gap:8px">
              <span style="font-size:18px">${medals[i]}</span>
              <span style="font-size:13px;font-weight:600">${nombre}</span>
            </div>
            <span style="font-size:14px;font-weight:700;color:var(--accent)">${qty} unid.</span>
          </div>
          <div style="height:6px;background:var(--border);border-radius:3px;overflow:hidden">
            <div style="height:100%;width:${pct}%;background:${i===0?'#f59e0b':i===1?'#94a3b8':i===2?'#b45309':'#3b82f6'};border-radius:3px"></div>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  // Top 3 bebidas
  if(top3drinks.length){
    const maxD=top3drinks[0][1]||1;
    const drinkMedals=['🥇','🥈','🥉'];
    h+=`<div class="card" style="margin-top:1rem;padding:0;overflow:hidden">
      <div style="padding:10px 14px;background:var(--bg);font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;border-bottom:0.5px solid var(--border)">🍹 Top 3 bebidas — últimos 30 días</div>
      ${top3drinks.map(([nombre,qty],i)=>{
        const pct=Math.round((qty/maxD)*100);
        return`<div style="padding:10px 16px;border-bottom:0.5px solid var(--border)">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
            <div style="display:flex;align-items:center;gap:8px">
              <span style="font-size:18px">${drinkMedals[i]}</span>
              <span style="font-size:13px;font-weight:600">${nombre}</span>
            </div>
            <span style="font-size:14px;font-weight:700;color:#3b82f6">${qty} unid.</span>
          </div>
          <div style="height:6px;background:var(--border);border-radius:3px;overflow:hidden">
            <div style="height:100%;width:${pct}%;background:${i===0?'#6366f1':i===1?'#3b82f6':'#7dd3fc'};border-radius:3px"></div>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  if(!top5.length&&!top3drinks.length)
    return`<div class="card" style="margin-top:1rem;padding:14px 16px;color:var(--muted);font-size:13px;text-align:center">Sin datos de pedidos cobrados en los últimos 30 días</div>`;

  return h;
}
window.showAddClienteForm=()=>{C._showAddCliente=true;render();setTimeout(()=>document.getElementById('new-cliente-nombre')?.focus(),50);};
window.addCliente=async()=>{
  const inp=document.getElementById('new-cliente-nombre');
  const nombre=(inp?.value||'').trim();
  if(!nombre){inp?.focus();return;}
  await push(ref(db,'clientes'),{nombre});
  C._showAddCliente=false;render();
};
window.deleteCliente=async key=>{
  if(!confirm('¿Eliminar este cliente?'))return;
  await remove(ref(db,`clientes/${key}`));
};
window.editCliente=(key,nombreActual)=>{
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
    <div style="font-size:16px;font-weight:600;margin-bottom:14px">✏️ Editar cliente</div>
    <div class="form-group" style="margin-bottom:14px">
      <label>Nombre</label>
      <input id="edit-cliente-inp" value="${nombreActual}" style="font-size:16px" autocomplete="off">
    </div>
    <div style="display:flex;gap:8px">
      <button id="edit-cliente-ok" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>
      <button onclick="this.closest('[style*=fixed]').remove()" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit;color:var(--muted)">Cancelar</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  const inp=overlay.querySelector('#edit-cliente-inp');
  setTimeout(()=>{inp.focus();inp.select();},50);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  overlay.querySelector('#edit-cliente-ok').onclick=async()=>{
    const nombre=(inp.value||'').trim();
    if(!nombre){inp.focus();return;}
    await update(ref(db,`clientes/${key}`),{nombre});
    overlay.remove();
  };
  inp.addEventListener('keydown',e=>{if(e.key==='Enter')overlay.querySelector('#edit-cliente-ok').click();});
};
function renderComprasTab(){
  const compras=Object.entries(DB.compras||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(b.fecha||'').localeCompare(a.fecha||''));
  const ahora=new Date();
  const hace60=new Date(ahora);hace60.setDate(hace60.getDate()-60);
  const hace60Str=hace60.toISOString().slice(0,10);
  const getSaldo=c=>c.saldoPendiente!=null?Number(c.saldoPendiente):Number(c.totalBoleta||0);
  const fmtFecha=f=>{if(!f)return'';const[y,m,d]=f.split('-');return`${d||''}/${m||''}/${y||''}`;};
  const pendientes=compras.filter(c=>getSaldo(c)>0&&c.estado!=='pagado');
  const historial=compras.filter(c=>c.estado==='pagado'||(getSaldo(c)===0&&c.totalBoleta>0)).filter(c=>(c.fecha||'')>=hace60Str);
  const proveedores=Object.entries(DB.proveedores||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.nombre||'').localeCompare(b.nombre||'','es'));
  const addF=C._addingCompra||false;
  const newC=C._newCompra||{};
  const subTab=C._comprasSubTab||'deudas';

  let h=`<div style="max-width:700px">`;

  // Header
  h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem">`;
  h+=`<div><div style="font-size:18px;font-weight:600">🛒 Mis Compras</div><div style="font-size:13px;color:var(--muted);margin-top:2px">${pendientes.length} deuda${pendientes.length!==1?'s':''} pendiente${pendientes.length!==1?'s':''}</div></div>`;
  h+=`<button onclick="startAddCompra()" style="padding:8px 16px;border-radius:8px;border:none;background:var(--accent);color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Nueva compra</button>`;
  h+=`</div>`;

  // Form nueva compra
  if(addF){
    h+=`<div class="card" style="border-color:var(--accent);margin-bottom:1.25rem">
      <div style="font-size:15px;font-weight:700;margin-bottom:14px;color:var(--accent)">🛒 Nueva compra</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div class="form-group" style="margin-bottom:0">
          <label>Fecha</label>
          <input type="date" id="nc-fecha" value="${newC.fecha||new Date().toISOString().slice(0,10)}" oninput="C._newCompra=C._newCompra||{};C._newCompra.fecha=this.value">
        </div>
        <div class="form-group" style="margin-bottom:0">
          <label>N° Boleta <span style="font-size:11px;color:var(--muted)">(opcional)</span></label>
          <input id="nc-boleta" placeholder="Ej: 0001-00012345" value="${newC.boleta||''}" oninput="C._newCompra=C._newCompra||{};C._newCompra.boleta=this.value">
        </div>
      </div>
      <div class="form-group" style="margin-top:10px">
        <label>Proveedor</label>
        <select id="nc-prov" onchange="C._newCompra=C._newCompra||{};C._newCompra.proveedorKey=this.value;C._newCompra.proveedorNombre=this.options[this.selectedIndex].text">
          <option value="">— Elegí un proveedor —</option>
          ${proveedores.map(p=>`<option value="${p._key}"${newC.proveedorKey===p._key?' selected':''}>${p.nombre}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label>Descripción <span style="font-size:11px;color:var(--muted)">(opcional)</span></label>
        <textarea id="nc-desc" rows="2" placeholder="Qué se compró..." oninput="C._newCompra=C._newCompra||{};C._newCompra.descripcion=this.value" style="width:100%;padding:8px 10px;border:0.5px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;resize:vertical">${newC.descripcion||''}</textarea>
      </div>
      <div class="form-group" style="margin-bottom:0">
        <label>Total de la boleta</label>
        <input type="number" id="nc-total" min="1" placeholder="$0" value="${newC.total||''}" oninput="C._newCompra=C._newCompra||{};C._newCompra.total=Number(this.value)"
          style="font-size:20px;font-weight:700;text-align:center;padding:10px">
      </div>
      <div style="display:flex;gap:8px;margin-top:14px">
        <button onclick="abrirPagoCompra('nueva')" style="flex:1;padding:10px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💵 Pagar total</button>
        <button onclick="abrirPagoCompra('parcial')" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid #d97706;background:#fef3c7;color:#92400e;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💳 Pago parcial</button>
        <button onclick="guardarCompraDeuda()" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:var(--bg);color:var(--muted);font-size:14px;cursor:pointer;font-family:inherit">📋 Guardar sin pagar</button>
      </div>
      <button onclick="cancelAddCompra()" style="width:100%;margin-top:8px;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
    </div>`;
  }

  // Sub-tabs
  h+=`<div style="display:flex;gap:4px;border-bottom:0.5px solid var(--border);margin-bottom:1rem">`;
  h+=`<button onclick="setComprasSubTab('deudas')" style="padding:7px 16px;border:none;border-bottom:2px solid ${subTab==='deudas'?'var(--accent)':'transparent'};background:transparent;font-size:13px;font-weight:${subTab==='deudas'?600:400};color:${subTab==='deudas'?'var(--text)':'var(--muted)'};cursor:pointer;font-family:inherit">⚠️ Mis deudas ${pendientes.length>0?`<span style="font-size:11px;background:#dc2626;color:#fff;padding:1px 6px;border-radius:10px;margin-left:4px">${pendientes.length}</span>`:''}</button>`;
  h+=`<button onclick="setComprasSubTab('historial')" style="padding:7px 16px;border:none;border-bottom:2px solid ${subTab==='historial'?'var(--accent)':'transparent'};background:transparent;font-size:13px;font-weight:${subTab==='historial'?600:400};color:${subTab==='historial'?'var(--text)':'var(--muted)'};cursor:pointer;font-family:inherit">📜 Historial (60 días) ${historial.length>0?`<span style="font-size:11px;background:#6b7280;color:#fff;padding:1px 6px;border-radius:10px;margin-left:4px">${historial.length}</span>`:''}</button>`;
  h+=`</div>`;

  if(subTab==='deudas'){
    if(pendientes.length===0){
      h+=`<div style="text-align:center;padding:3rem 1rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px">
        <div style="font-size:40px;margin-bottom:12px">✅</div>
        <div style="font-size:16px;font-weight:500">Sin deudas pendientes</div>
      </div>`;
    } else {
      // Agrupar por proveedor
      const porProveedor={};
      pendientes.forEach(c=>{
        const pk=c.proveedorKey||c.proveedorNombre||'sin-proveedor';
        if(!porProveedor[pk])porProveedor[pk]={nombre:c.proveedorNombre||'Sin proveedor',compras:[]};
        porProveedor[pk].compras.push(c);
      });

      Object.entries(porProveedor).forEach(([pk,grupo])=>{
        grupo.compras.sort((a,b)=>(a.fecha||'').localeCompare(b.fecha||''));
        // Solo las que realmente tienen saldo pendiente
        const comprasPendientes=grupo.compras.filter(c=>(c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta)>0&&c.estado!=='pagado');
        if(!comprasPendientes.length)return; // Skip si todas pagadas
        const totalGrupo=comprasPendientes.reduce((s,c)=>s+(c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta),0);
        const totalOriginal=comprasPendientes.reduce((s,c)=>s+c.totalBoleta,0);
        const totalPagado=totalOriginal-totalGrupo;

        h+=`<div class="card" style="margin-bottom:1rem;padding:0;overflow:hidden;border-left:3px solid #dc2626">`;

        // Header proveedor — estilo deudores
        h+=`<div style="padding:12px 16px;background:#fff1f2;border-bottom:0.5px solid #fca5a5">`;
        h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:${totalPagado>0?8:0}px">`;
        h+=`<span style="font-size:16px;font-weight:700">🏭 ${grupo.nombre}</span>`;
        h+=`</div>`;
        if(totalPagado>0){
          h+=`<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:2px"><span style="color:var(--muted)">Pendiente de pago:</span><span style="font-weight:700;color:#dc2626">$${totalGrupo.toLocaleString()}</span></div>`;
          h+=`<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:2px"><span style="color:var(--muted)">Ya se pagó:</span><span style="font-weight:600;color:#059669">$${totalPagado.toLocaleString()}</span></div>`;
          h+=`<div style="display:flex;justify-content:space-between;font-size:13px;border-top:0.5px solid #fca5a5;margin-top:4px;padding-top:4px"><span style="color:var(--muted)">Deuda inicial:</span><span style="font-weight:700;color:#dc2626">$${totalOriginal.toLocaleString()}</span></div>`;
        } else {
          h+=`<div style="font-size:18px;font-weight:700;color:#dc2626">$${totalGrupo.toLocaleString()}</div>`;
        }
        h+=`</div>`;

        // Boletas pendientes
        comprasPendientes.forEach(c=>{
          const saldo=c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta;
          h+=`<div style="padding:10px 16px;border-bottom:0.5px solid #fee2e2">`;
          h+=`<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">`;
          h+=`<div style="flex:1"><div style="font-size:12px;color:var(--muted)">${fmtFecha(c.fecha)}${c.boleta?` · Boleta: ${c.boleta}`:''}</div>`;
          if(c.descripcion)h+=`<div style="font-size:13px;color:var(--text);margin-top:2px">${c.descripcion}</div>`;
          h+=`</div><div style="text-align:right;flex-shrink:0"><div style="font-size:15px;font-weight:700;color:#dc2626">$${saldo.toLocaleString()}</div></div></div>`;
          h+=`<div style="display:flex;justify-content:flex-end;margin-top:4px"><button onclick="if(confirm('¿Eliminar esta compra?'))eliminarCompra('${c._key}')" style="padding:3px 8px;border-radius:6px;border:0.5px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:11px;cursor:pointer;font-family:inherit">✕ Eliminar</button></div>`;
          h+=`</div>`;
        });

        // Pagos realizados
        const todosLosPagos=comprasPendientes.flatMap(c=>{
          const h2=c._historialPagos;if(!h2)return[];
          return (Array.isArray(h2)?h2:Object.values(h2)).filter(p=>p.ts&&p.ts>1000000000);
        }).sort((a,b)=>(a.ts||0)-(b.ts||0));
        const pmL={efectivo:'💵 Ef.',debito:'💳 Déb.',credito:'💳 Créd.',transferencia:'📱 Trans.',mercadopago:'📱 MP'};
        if(todosLosPagos.length>0){
          h+=`<div style="padding:10px 16px;border-bottom:0.5px solid #fca5a5;background:#f8f9ff">`;
          h+=`<div style="font-size:11px;font-weight:700;color:#1e40af;margin-bottom:6px;text-transform:uppercase">Pagos realizados</div>`;
          todosLosPagos.forEach(p=>{
            const hora=new Date(p.ts).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',hour12:false});
            h+=`<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:12px;border-bottom:0.5px solid #e0e7ff">`;
            h+=`<span style="color:#3b82f6">${fmtFecha(p.fecha)} ${hora} · ${pmL[p.pm]||p.pm||''}</span>`;
            h+=`<span style="font-weight:600;color:#1e40af">$${Number(p.monto||0).toLocaleString()}</span>`;
            h+=`</div>`;
          });
          h+=`</div>`;
        }

        // Botón único de pago
        h+=`<div style="padding:12px 16px;background:#fff1f2;border-top:0.5px solid #fca5a5">`;
        h+=`<button onclick="pagarProveedorModal('${pk}')" style="width:100%;padding:10px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💵 Pagar a ${grupo.nombre}</button>`;
        h+=`</div>`;

        h+=`</div>`;
      });
    }
  } else if(subTab==='historial'){
    // Filtro por proveedor
    const filtroProvH=C._comprasHistFiltro||'todos';
    const proveedoresHistorial=[...new Set(historial.map(c=>c.proveedorNombre||'Sin proveedor'))].sort((a,b)=>a.localeCompare(b,'es'));
    const histFiltrado=filtroProvH==='todos'?historial:historial.filter(c=>(c.proveedorNombre||'Sin proveedor')===filtroProvH);

    if(proveedoresHistorial.length>1){
      h+=`<div style="display:flex;align-items:center;gap:8px;margin-bottom:14px">
        <label style="font-size:12px;color:var(--muted);font-weight:600;white-space:nowrap">Proveedor:</label>
        <select onchange="setComprasHistFiltro(this.value)" style="flex:1;padding:7px 10px;border:0.5px solid var(--border);border-radius:8px;font-size:13px;font-family:inherit;background:var(--card);color:var(--text)">
          <option value="todos" ${filtroProvH==='todos'?'selected':''}>Todos</option>
          ${proveedoresHistorial.map(n=>`<option value="${n.replace(/"/g,'&quot;')}" ${filtroProvH===n?'selected':''}>${n}</option>`).join('')}
        </select>
      </div>`;
    }

    if(histFiltrado.length===0){
      h+=`<div style="text-align:center;padding:3rem 1rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px">
        <div style="font-size:40px;margin-bottom:12px">📜</div>
        <div style="font-size:16px;font-weight:500">${filtroProvH==='todos'?'Sin compras en los últimos 60 días':'Sin compras de '+filtroProvH}</div>
      </div>`;
    } else {
      histFiltrado.forEach(c=>{
        h+=`<div class="card" style="margin-bottom:.875rem;border-left:3px solid #10b981;opacity:.9">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">
            <div style="flex:1">
              <div style="font-size:14px;font-weight:600">🏭 ${c.proveedorNombre||'Sin proveedor'}</div>
              <div style="font-size:12px;color:var(--muted);margin-top:2px">${fmtFecha(c.fecha)} ${c.boleta?`· Boleta: ${c.boleta}`:''}</div>
              ${c.descripcion?`<div style="font-size:13px;color:var(--muted);margin-top:2px">${c.descripcion}</div>`:''}
            </div>
            <div style="text-align:right;flex-shrink:0">
              <div style="font-size:16px;font-weight:700;color:#059669">$${c.totalBoleta.toLocaleString()}</div>
              <div style="font-size:11px;color:#059669">✓ Pagado</div>
            </div>
          </div>
        </div>`;
      });
    }
  }

  h+=`</div>`;
  return h;
}

// ── Helpers de pago de compras ──
function getNewCompraData(){
  const newC=C._newCompra||{};
  return {
    fecha:document.getElementById('nc-fecha')?.value||newC.fecha||new Date().toISOString().slice(0,10),
    boleta:document.getElementById('nc-boleta')?.value||newC.boleta||'',
    proveedorKey:document.getElementById('nc-prov')?.value||newC.proveedorKey||'',
    proveedorNombre:(()=>{const sel=document.getElementById('nc-prov');return sel?sel.options[sel.selectedIndex]?.text||'':newC.proveedorNombre||''})(),
    descripcion:document.getElementById('nc-desc')?.value||newC.descripcion||'',
    total:Number(document.getElementById('nc-total')?.value||newC.total||0),
  };
}

window.guardarCompraDeuda=async()=>{
  const d=getNewCompraData();
  if(!d.total||d.total<=0){alert('Ingresá el total de la boleta');return;}
  await push(ref(db,'compras'),{...d,totalBoleta:d.total,saldoPendiente:d.total,estado:'pendiente',creadoAt:Date.now()});
  C._addingCompra=false;C._newCompra={};C._comprasSubTab='deudas';render();
};

window.abrirPagoCompra=async(tipo)=>{
  const d=getNewCompraData();
  if(!d.total||d.total<=0){alert('Ingresá el total de la boleta');return;}
  if(!d.proveedorKey){alert('Elegí un proveedor');return;}
  const montoPagar=tipo==='parcial'?null:d.total;
  const resultado=await modalPagoCompra(d.proveedorNombre,d.total,montoPagar);
  if(!resultado)return;
  const {monto,payments}=resultado;
  const saldoPendiente=Math.max(0,d.total-monto);
  const estado=saldoPendiente===0?'pagado':'pendiente';
  const compraKey=(await push(ref(db,'compras'),{...d,totalBoleta:d.total,saldoPendiente,estado,creadoAt:Date.now()})).key;
  await registrarPagoEnCaja(payments,monto,d.proveedorNombre,compraKey);
  C._addingCompra=false;C._newCompra={};C._comprasSubTab=estado==='pagado'?'historial':'deudas';render();
};

window.pagarProveedorModal=async(provKey)=>{
  const compras=Object.entries(DB.compras||{}).map(([k,v])=>({...v,_key:k}))
    .filter(c=>c.estado==='pendiente'&&(c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta)>0&&(c.proveedorKey||c.proveedorNombre||'sin-proveedor')===provKey)
    .sort((a,b)=>(a.fecha||'').localeCompare(b.fecha||''));
  if(!compras.length)return;
  const totalGrupo=compras.reduce((s,c)=>s+(c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta),0);
  const nombreProv=compras[0].proveedorNombre||'Proveedor';
  const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];

  const resultado=await new Promise(res=>{
    const ov=document.createElement('div');
    ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
    let monto=totalGrupo;let pmSel=null;
    const renderOv=()=>{
      ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Pago a proveedor</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:12px">🏭 ${nombreProv} · Total pendiente: <strong style="color:#dc2626">$${totalGrupo.toLocaleString()}</strong></div>
        <div class="form-group" style="margin-bottom:12px"><label>Monto a pagar</label>
          <input id="pp-monto" type="number" min="1" max="${totalGrupo}" value="${monto}" style="font-size:20px;font-weight:700;text-align:center;padding:10px;width:100%;border:1.5px solid var(--brand);border-radius:8px;font-family:inherit;box-sizing:border-box">
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">
          ${pms.map(p=>`<button data-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:1.5px solid ${pmSel===p.v?'var(--accent)':'var(--border)'};background:${pmSel===p.v?'#fff5f7':'var(--card)'};color:${pmSel===p.v?'var(--accent)':'var(--text)'};font-size:12px;font-weight:${pmSel===p.v?600:400};cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
        </div>
        <button id="pp-ok" ${pmSel?'':'disabled'} style="width:100%;padding:11px;border-radius:8px;border:none;background:${pmSel?'#059669':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${pmSel?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${pmSel?1:.6}">Registrar pago</button>
        <button id="pp-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      ov.querySelector('#pp-monto').addEventListener('input',e=>{monto=Math.min(totalGrupo,Math.max(0,Number(e.target.value)||0));});
      ov.querySelectorAll('[data-pm]').forEach(btn=>{btn.onclick=()=>{pmSel=btn.dataset.pm;renderOv();};});
      ov.querySelector('#pp-ok')?.addEventListener('click',()=>{const m=Math.max(0,Number(ov.querySelector('#pp-monto').value)||0);if(!m||!pmSel)return;ov.remove();res({monto:m,pm:pmSel});});
      ov.querySelector('#pp-cancel').onclick=()=>{ov.remove();res(null);};
    };
    document.body.appendChild(ov);renderOv();
  });
  if(!resultado)return;
  await aplicarPagoProveedor(compras,resultado.monto,[{pm:resultado.pm,monto:resultado.monto}],nombreProv);
};
window.pagarProveedorTotal=async(provKey)=>{
  const compras=Object.entries(DB.compras||{}).map(([k,v])=>({...v,_key:k}))
    .filter(c=>c.estado==='pendiente'&&(c.proveedorKey||c.proveedorNombre||'sin-proveedor')===provKey)
    .sort((a,b)=>(a.fecha||'').localeCompare(b.fecha||''));
  if(!compras.length)return;
  const totalGrupo=compras.reduce((s,c)=>s+(c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta),0);
  const nombreProv=compras[0].proveedorNombre||'Proveedor';
  const resultado=await modalPagoCompra(nombreProv,totalGrupo,totalGrupo,totalGrupo);
  if(!resultado)return;
  const {monto,payments}=resultado;
  await aplicarPagoProveedor(compras,monto,payments,nombreProv);
};

window.pagarProveedorParcial=async(provKey)=>{
  const compras=Object.entries(DB.compras||{}).map(([k,v])=>({...v,_key:k}))
    .filter(c=>c.estado==='pendiente'&&(c.proveedorKey||c.proveedorNombre||'sin-proveedor')===provKey)
    .sort((a,b)=>(a.fecha||'').localeCompare(b.fecha||''));
  if(!compras.length)return;
  const totalGrupo=compras.reduce((s,c)=>s+(c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta),0);
  const nombreProv=compras[0].proveedorNombre||'Proveedor';
  // Modal parcial
  const resultado=await new Promise(res=>{
    const ov=document.createElement('div');
    ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
    const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];
    let monto=totalGrupo;let pmSel=null;
    const renderOv=()=>{
      ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Pago parcial</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:12px">🏭 ${nombreProv} · Total: <strong style="color:#dc2626">$${totalGrupo.toLocaleString()}</strong></div>
        <div class="form-group" style="margin-bottom:12px"><label>Monto a pagar ahora</label>
          <input id="pp-monto" type="number" min="1" max="${totalGrupo}" value="${monto}" style="font-size:20px;font-weight:700;text-align:center;padding:10px;width:100%;border:1.5px solid var(--brand);border-radius:8px;font-family:inherit;box-sizing:border-box">
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">
          ${pms.map(p=>`<button data-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:1.5px solid ${pmSel===p.v?'var(--accent)':'var(--border)'};background:${pmSel===p.v?'#fff5f7':'var(--card)'};color:${pmSel===p.v?'var(--accent)':'var(--text)'};font-size:12px;font-weight:${pmSel===p.v?600:400};cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
        </div>
        <button id="pp-ok" ${pmSel?'':'disabled'} style="width:100%;padding:11px;border-radius:8px;border:none;background:${pmSel?'#059669':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${pmSel?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${pmSel?1:.6}">Registrar pago</button>
        <button id="pp-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      ov.querySelector('#pp-monto').addEventListener('input',e=>{monto=Math.min(totalGrupo,Math.max(0,Number(e.target.value)||0));});
      ov.querySelectorAll('[data-pm]').forEach(btn=>{btn.onclick=()=>{pmSel=btn.dataset.pm;renderOv();};});
      ov.querySelector('#pp-ok')?.addEventListener('click',()=>{const m=Math.max(0,Number(ov.querySelector('#pp-monto').value)||0);if(!m||!pmSel)return;ov.remove();res({monto:m,pm:pmSel});});
      ov.querySelector('#pp-cancel').onclick=()=>{ov.remove();res(null);};
    };
    document.body.appendChild(ov);renderOv();
  });
  if(!resultado)return;
  await aplicarPagoProveedor(compras,resultado.monto,[{pm:resultado.pm,monto:resultado.monto}],nombreProv);
};

async function aplicarPagoProveedor(compras,montoTotal,payments,nombreProv){
  let restante=montoTotal;
  const pm=payments[0]?.pm||'efectivo';
  const fecha=new Date().toISOString().slice(0,10);
  const ts=Date.now();
  for(const c of compras){
    if(restante<=0)break;
    const saldo=c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta;
    if(saldo<=0)continue;
    const abono=Math.min(saldo,restante);
    const nuevoSaldo=Math.max(0,saldo-abono);
    const estado=nuevoSaldo===0?'pagado':'pendiente';
    // Guardar el pago como nuevo nodo (push) para no pisar historial existente
    await push(ref(db,`compras/${c._key}/_historialPagos`),{monto:abono,pm,fecha,ts});
    await update(ref(db,`compras/${c._key}`),{saldoPendiente:nuevoSaldo,estado});
    restante-=abono;
  }
  await registrarPagoEnCaja(payments,montoTotal,nombreProv,'proveedor');
  render();
}
window.pagarCompraModal=async(key)=>{
  const c=DB.compras[key];if(!c)return;
  const saldo=c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta;
  const resultado=await modalPagoCompra(c.proveedorNombre||'Proveedor',c.totalBoleta,saldo,saldo);
  if(!resultado)return;
  const {monto,payments}=resultado;
  const nuevoSaldo=Math.max(0,saldo-monto);
  const estado=nuevoSaldo===0?'pagado':'pendiente';
  const nuevoPago={monto,pm:payments[0]?.pm||'efectivo',fecha:new Date().toISOString().slice(0,10),ts:Date.now()};
  await push(ref(db,`compras/${key}/_historialPagos`),nuevoPago);
  await update(ref(db,`compras/${key}`),{saldoPendiente:nuevoSaldo,estado});
  await registrarPagoEnCaja(payments,monto,c.proveedorNombre||'',key);
  render();
};

window.pagarCompraModalParcial=async(key)=>{
  const c=DB.compras[key];if(!c)return;
  const saldo=c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta;
  // Modal pago parcial
  const resultado=await new Promise(res=>{
    const ov=document.createElement('div');
    ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
    const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];
    let monto=saldo;let pmSel=null;
    const renderOv=()=>{
      ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Pago parcial</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:12px">🏭 ${c.proveedorNombre||'Proveedor'} · Saldo: <strong style="color:#dc2626">$${saldo.toLocaleString()}</strong></div>
        <div class="form-group" style="margin-bottom:12px"><label>Monto a pagar ahora</label>
          <input id="pp-monto" type="number" min="1" max="${saldo}" value="${monto}" style="font-size:20px;font-weight:700;text-align:center;padding:10px;width:100%;border:1.5px solid var(--brand);border-radius:8px;font-family:inherit;box-sizing:border-box">
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">
          ${pms.map(p=>`<button data-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:1.5px solid ${pmSel===p.v?'var(--accent)':'var(--border)'};background:${pmSel===p.v?'#fff5f7':'var(--card)'};color:${pmSel===p.v?'var(--accent)':'var(--text)'};font-size:12px;font-weight:${pmSel===p.v?600:400};cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
        </div>
        <button id="pp-ok" ${pmSel?'':'disabled'} style="width:100%;padding:11px;border-radius:8px;border:none;background:${pmSel?'#059669':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${pmSel?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${pmSel?1:.6}">Registrar pago</button>
        <button id="pp-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      ov.querySelector('#pp-monto').addEventListener('input',e=>{monto=Math.min(saldo,Math.max(0,Number(e.target.value)||0));});
      ov.querySelectorAll('[data-pm]').forEach(btn=>{btn.onclick=()=>{pmSel=btn.dataset.pm;renderOv();};});
      ov.querySelector('#pp-ok')?.addEventListener('click',()=>{const m=Math.max(0,Number(ov.querySelector('#pp-monto').value)||0);if(!m||!pmSel)return;ov.remove();res({monto:m,pm:pmSel});});
      ov.querySelector('#pp-cancel').onclick=()=>{ov.remove();res(null);};
    };
    document.body.appendChild(ov);renderOv();
  });
  if(!resultado)return;
  const {monto:montoParcial,pm}=resultado;
  const nuevoSaldo=Math.max(0,saldo-montoParcial);
  const estado=nuevoSaldo===0?'pagado':'pendiente';
  const nuevoPago={monto:montoParcial,pm,fecha:new Date().toISOString().slice(0,10),ts:Date.now()};
  await push(ref(db,`compras/${key}/_historialPagos`),nuevoPago);
  await update(ref(db,`compras/${key}`),{saldoPendiente:nuevoSaldo,estado});
  const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  const hoy=new Date().toISOString().slice(0,10);
  if(getCajaAbierta()){
    await push(ref(db,'caja'),{tipo:'gasto',concepto:`Pago parcial proveedor ${c.proveedorNombre||''} (${pmL[pm]||pm}) — quedan $${nuevoSaldo.toLocaleString()}`,monto:-montoParcial,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm,compraKey:key});
  }
  render();
};
window.abrirPagoCompraPendiente=async(key)=>{
  const c=DB.compras[key];if(!c)return;
  const saldo=c.saldoPendiente!=null?c.saldoPendiente:c.totalBoleta;
  const resultado=await modalPagoCompra(c.proveedorNombre||'Proveedor',c.totalBoleta,null,saldo);
  if(!resultado)return;
  const {monto,payments}=resultado;
  const nuevoSaldo=Math.max(0,saldo-monto);
  const estado=nuevoSaldo===0?'pagado':'pendiente';
  await update(ref(db,`compras/${key}`),{saldoPendiente:nuevoSaldo,estado});
  await registrarPagoEnCaja(payments,monto,c.proveedorNombre||'',key);
  render();
};

window.eliminarCompra=async(key)=>{await remove(ref(db,`compras/${key}`));render();};

async function registrarPagoEnCaja(payments,monto,proveedorNombre,compraKey){
  if(!getCajaAbierta())return;
  const hoy=new Date().toISOString().slice(0,10);
  const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  for(const p of payments){
    const montoP=Number(p.monto)||0;if(!montoP)continue;
    await push(ref(db,'caja'),{
      tipo:'gasto',
      concepto:`Pago a proveedor ${proveedorNombre} (${pmL[p.pm]||p.pm})`,
      monto:-montoP,
      fecha:hoy,ts:Date.now(),desc:'',
      paymentMethod:p.pm,
      compraKey
    });
  }
}

function modalPagoCompra(proveedorNombre,totalBoleta,montoPredefinido=null,saldoMax=null){
  return new Promise(resolve=>{
    if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de pagar.');resolve(null);return;}
    const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];
    let payments=[];
    let montoTotal=montoPredefinido!=null?montoPredefinido:(saldoMax||totalBoleta);
    const limiteMax=saldoMax||totalBoleta;
    const overlay=document.createElement('div');
    overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
    document.body.appendChild(overlay);

    const renderO=()=>{
      const totalPagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
      const resta=Math.max(0,montoTotal-totalPagado);
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);max-height:90vh;overflow-y:auto">
        <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Pago a proveedor</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:14px">${proveedorNombre} · Boleta: <strong style="color:#111">$${totalBoleta.toLocaleString()}</strong></div>
        <div class="form-group" style="margin-bottom:12px">
          <label>Monto a pagar</label>
          <input id="pm-monto" type="number" min="1" max="${limiteMax}" value="${montoTotal}"
            style="width:100%;padding:10px 12px;border:1.5px solid var(--brand);border-radius:8px;font-size:20px;font-weight:700;font-family:inherit;text-align:center;box-sizing:border-box">
        </div>
        <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px">MEDIOS DE PAGO</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
          ${pms.map(p=>`<button data-add-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:0.5px solid #e5e7eb;background:#fff;font-size:13px;cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
        </div>
        ${payments.length>0?`<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px">
          ${payments.map((p,i)=>{const pm=pms.find(x=>x.v===p.pm);return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:#f8f7f4;border-radius:8px;border:0.5px solid #e5e7eb">
            <span style="font-size:13px;flex:1;font-weight:500">${pm?pm.l:p.pm}</span>
            <span style="font-size:12px;color:#6b7280">$</span>
            <input type="number" min="0" value="${p.monto||''}" data-pm-idx="${i}"
              style="width:90px;padding:4px 8px;border:0.5px solid #d1d5db;border-radius:6px;font-family:inherit;font-size:14px;font-weight:600;text-align:right">
            <button data-rm-pm="${i}" style="width:22px;height:22px;border-radius:50%;border:none;background:#fee2e2;color:#b91c1c;font-size:14px;cursor:pointer;line-height:1">×</button>
          </div>`;}).join('')}
        </div>`:''}
        <div style="padding:10px 14px;background:${resta===0&&payments.length>0?'#f0fdf4':'#fff7ed'};border-radius:8px;margin-bottom:14px;border:0.5px solid ${resta===0&&payments.length>0?'#bbf7d0':'#fed7aa'};display:flex;justify-content:space-between">
          <span style="font-size:13px;color:#6b7280">A pagar: <strong style="color:#111">$${montoTotal.toLocaleString()}</strong></span>
          <span style="font-size:13px;font-weight:600;color:${resta===0&&payments.length>0?'#059669':'#d97706'}">
            ${resta===0&&payments.length>0?'✓ Completo':`Falta: $${resta.toLocaleString()}`}
          </span>
        </div>
        <button id="pm-ok" style="width:100%;padding:11px;border-radius:8px;border:none;background:${payments.length>0&&resta===0?'#059669':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${payments.length>0&&resta===0?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${payments.length>0&&resta===0?1:0.6}" ${payments.length===0||resta>0?'disabled':''}>
          ${payments.length===0?'Elegí al menos un medio':resta>0?`Falta $${resta.toLocaleString()}`:'Registrar pago'}
        </button>
        <button id="pm-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;

      overlay.querySelector('#pm-monto')?.addEventListener('change',e=>{
        montoTotal=Math.min(limiteMax,Math.max(0,Number(e.target.value)||0));
        renderO();
      });
      overlay.querySelectorAll('[data-add-pm]').forEach(btn=>{
        btn.addEventListener('click',()=>{
          const montoInp=overlay.querySelector('#pm-monto');
          if(montoInp)montoTotal=Math.min(limiteMax,Math.max(0,Number(montoInp.value)||0));
          if(!payments.find(p=>p.pm===btn.dataset.addPm)){
            const pagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
            payments.push({pm:btn.dataset.addPm,monto:Math.max(0,montoTotal-pagado)});
            renderO();
          }
        });
      });
      overlay.querySelectorAll('[data-pm-idx]').forEach(inp=>{
        inp.addEventListener('change',()=>{payments[parseInt(inp.dataset.pmIdx)].monto=Number(inp.value);renderO();});
        inp.addEventListener('input',e=>{payments[parseInt(inp.dataset.pmIdx)].monto=e.target.value;});
      });
      overlay.querySelectorAll('[data-rm-pm]').forEach(btn=>{
        btn.addEventListener('click',()=>{payments.splice(parseInt(btn.dataset.rmPm),1);renderO();});
      });
      overlay.querySelector('#pm-ok')?.addEventListener('click',()=>{
        if(!payments.length)return;
        const montoInp=overlay.querySelector('#pm-monto');
        if(montoInp)montoTotal=Math.min(limiteMax,Math.max(0,Number(montoInp.value)||0));
        if(payments.length>1){
          const totalPagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
          if(Math.abs(totalPagado-montoTotal)>1){alert(`La suma ($${totalPagado.toLocaleString()}) no coincide con el monto ($${montoTotal.toLocaleString()})`);return;}
        }
        overlay.remove();
        resolve({monto:montoTotal,payments});
      });
      overlay.querySelector('#pm-cancel')?.addEventListener('click',()=>{overlay.remove();resolve(null);});
    };
    renderO();
  });
}

function renderProveedoresTab(){
  const provs=Object.entries(DB.proveedores||{}).map(([k,v])=>({...v,_key:k})).sort((a,b)=>(a.nombre||'').localeCompare(b.nombre||'','es'));
  const editing=C._editingProveedor||null;
  const adding=C._addingProveedor||false;
  let h=`<div style="max-width:600px">`;
  h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1.25rem">`;
  h+=`<div><div style="font-size:18px;font-weight:600">🏭 Proveedores</div><div style="font-size:13px;color:var(--muted);margin-top:2px">${provs.length} proveedor${provs.length!==1?'es':''}</div></div>`;
  h+=`<button onclick="startAddProveedor()" style="padding:8px 16px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Agregar</button>`;
  h+=`</div>`;

  // Form nuevo
  if(adding){
    const f=C._newProveedor||{};
    h+=`<div class="card" style="border-color:var(--accent);margin-bottom:1rem">
      <div style="font-size:14px;font-weight:600;margin-bottom:12px;color:var(--accent)">+ Nuevo proveedor</div>
      <div class="form-group"><label>Nombre <span style="color:#dc2626">*</span></label>
        <input id="prov-nombre" placeholder="Nombre del proveedor" value="${f.nombre||''}" oninput="C._newProveedor=C._newProveedor||{};C._newProveedor.nombre=this.value"></div>
      <div class="form-group"><label>Teléfono <span style="font-size:11px;color:var(--muted)">(opcional)</span></label>
        <input id="prov-tel" placeholder="Ej: +54 11 1234-5678" value="${f.telefono||''}" oninput="C._newProveedor=C._newProveedor||{};C._newProveedor.telefono=this.value"></div>
      <div class="form-group" style="margin-bottom:0"><label>Descripción <span style="font-size:11px;color:var(--muted)">(opcional)</span></label>
        <textarea id="prov-desc" placeholder="Productos que provee, condiciones, etc." rows="2" oninput="C._newProveedor=C._newProveedor||{};C._newProveedor.descripcion=this.value" style="width:100%;padding:8px 10px;border:0.5px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;resize:vertical">${f.descripcion||''}</textarea></div>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button onclick="saveNewProveedor()" class="btn btn-primary">Guardar</button>
        <button onclick="cancelAddProveedor()" class="btn btn-ghost">Cancelar</button>
      </div>
    </div>`;
  }

  if(provs.length===0&&!adding){
    h+=`<div style="text-align:center;padding:3rem 1rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px">
      <div style="font-size:40px;margin-bottom:12px">🏭</div>
      <div style="font-size:16px;font-weight:500">Sin proveedores cargados</div>
      <div style="font-size:14px;margin-top:4px">Tocá "+ Agregar" para cargar el primero</div>
    </div>`;
  }

  provs.forEach(p=>{
    const isEditing=editing&&editing._key===p._key;
    h+=`<div class="card" style="margin-bottom:.875rem;${isEditing?'border-color:var(--brand)':''}">`;
    if(isEditing){
      h+=`<div style="font-size:13px;font-weight:600;color:var(--brand);margin-bottom:12px">✏️ Editar proveedor</div>
        <div class="form-group"><label>Nombre <span style="color:#dc2626">*</span></label>
          <input id="eprov-nombre" value="${editing.nombre||''}" oninput="C._editingProveedor.nombre=this.value"></div>
        <div class="form-group"><label>Teléfono</label>
          <input id="eprov-tel" value="${editing.telefono||''}" oninput="C._editingProveedor.telefono=this.value"></div>
        <div class="form-group" style="margin-bottom:0"><label>Descripción</label>
          <textarea id="eprov-desc" rows="2" oninput="C._editingProveedor.descripcion=this.value" style="width:100%;padding:8px 10px;border:0.5px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;resize:vertical">${editing.descripcion||''}</textarea></div>
        <div style="display:flex;gap:8px;margin-top:12px">
          <button onclick="saveEditProveedor()" class="btn btn-primary">Guardar</button>
          <button onclick="cancelEditProveedor()" class="btn btn-ghost">Cancelar</button>
        </div>`;
    } else {
      h+=`<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">`;
      h+=`<div style="flex:1">
        <div style="font-size:16px;font-weight:600;margin-bottom:2px">🏭 ${p.nombre}</div>
        ${p.telefono?`<div style="font-size:13px;color:var(--muted);margin-bottom:2px">📞 ${p.telefono}</div>`:''}
        ${p.descripcion?`<div style="font-size:13px;color:var(--muted);white-space:pre-line">${p.descripcion}</div>`:''}
      </div>`;
      h+=`<div style="display:flex;gap:6px;flex-shrink:0">
        ${p.telefono?`<a href="tel:${p.telefono}" style="padding:5px 10px;border-radius:8px;border:0.5px solid #10b981;background:#d1fae5;color:#065f46;font-size:12px;font-weight:600;text-decoration:none;display:flex;align-items:center">📞</a>`:''}
        <button onclick="startEditProveedor('${p._key}')" style="padding:5px 10px;border-radius:8px;border:0.5px solid var(--border);background:var(--bg);font-size:12px;cursor:pointer;font-family:inherit">✏️</button>
        <button onclick="deleteProveedor('${p._key}')" style="padding:5px 10px;border-radius:8px;border:0.5px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:12px;cursor:pointer;font-family:inherit">✕</button>
      </div>`;
      h+=`</div>`;
    }
    h+=`</div>`;
  });

  h+=`</div>`;
  return h;
}
window.startAddProveedor=()=>{C._addingProveedor=true;C._newProveedor={};C._editingProveedor=null;render();};
window.cancelAddProveedor=()=>{C._addingProveedor=false;C._newProveedor={};render();};
window.cancelEditProveedor=()=>{C._editingProveedor=null;render();};
window.startAddCompra=()=>{C._addingCompra=true;C._newCompra={fecha:new Date().toISOString().slice(0,10)};C._comprasSubTab='deudas';render();};
window.cancelAddCompra=()=>{C._addingCompra=false;C._newCompra={};render();};
window.setComprasSubTab=(tab)=>{C._comprasSubTab=tab;render();};
window.setComprasHistFiltro=(v)=>{C._comprasHistFiltro=v;render();};
window.saveNewProveedor=async()=>{
  const nombre=(document.getElementById('prov-nombre')?.value||C._newProveedor?.nombre||'').trim();
  if(!nombre){alert('El nombre es obligatorio');return;}
  const telefono=(document.getElementById('prov-tel')?.value||C._newProveedor?.telefono||'').trim();
  const descripcion=(document.getElementById('prov-desc')?.value||C._newProveedor?.descripcion||'').trim();
  await push(ref(db,'proveedores'),{nombre,telefono,descripcion,creadoAt:Date.now()});
  C._addingProveedor=false;C._newProveedor={};render();
};
window.startEditProveedor=(key)=>{C._editingProveedor={...DB.proveedores[key],_key:key};C._addingProveedor=false;render();};
window.saveEditProveedor=async()=>{
  const e=C._editingProveedor;if(!e)return;
  const nombre=(document.getElementById('eprov-nombre')?.value||e.nombre||'').trim();
  if(!nombre){alert('El nombre es obligatorio');return;}
  const telefono=(document.getElementById('eprov-tel')?.value||e.telefono||'').trim();
  const descripcion=(document.getElementById('eprov-desc')?.value||e.descripcion||'').trim();
  await update(ref(db,`proveedores/${e._key}`),{nombre,telefono,descripcion});
  C._editingProveedor=null;render();
};
window.deleteProveedor=async(key)=>{
  if(!confirm('¿Eliminar este proveedor?'))return;
  await remove(ref(db,`proveedores/${key}`));
  render();
};
function renderDeudoresTab(){
  window._deudorKeys=[];
  window._deudorSaldos=[];

  // Combinar orders de DB.orders + DB.deudoresDB
  const fromOrders=Object.entries(DB.orders)
    .map(([k,v])=>({...v,_key:k,_src:'orders'}))
    .filter(o=>o.status==='deudor');
  const fromDeudoresDB=Object.entries(DB.deudoresDB||{})
    .map(([k,v])=>({...v,_key:k,_src:'deudores'}))
    .filter(o=>o.status==='deudor'&&!DB.orders[o._key]);
  const deudores=[...fromOrders,...fromDeudoresDB];

  const totalDeuda=deudores.reduce((s,o)=>s+(o.saldoPendiente!=null?Number(o.saldoPendiente):(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,0)),0);
  const nDeudores=new Set(deudores.map(o=>(o.deudorNombre||o.personName||'?').trim())).size;

  let h='<div style="max-width:720px">';
  h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1.25rem">`;
  h+=`<div><div style="font-size:18px;font-weight:600">💳 Deudores</div><div style="font-size:13px;color:var(--muted);margin-top:2px">${nDeudores} deudor${nDeudores!==1?'es':''} · <strong style="color:#dc2626">$${totalDeuda.toLocaleString()}</strong> total</div></div>`;
  h+=`<div style="display:flex;gap:8px">`;
  h+=`<button onclick="descargarDeudoresExcel()" style="padding:8px 14px;border-radius:8px;border:0.5px solid #059669;background:#f0fdf4;color:#065f46;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">📥 Descargar</button>`;
  h+=`<button onclick="agregarDeudaVieja()" style="padding:8px 14px;border-radius:8px;border:0.5px solid #dc2626;background:#fef2f2;color:#dc2626;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Deuda vieja</button>`;
  h+=`</div></div>`;

  if(deudores.length===0){
    h+=`<div style="text-align:center;padding:3rem 1rem;color:var(--muted);border:1.5px dashed var(--border);border-radius:14px"><div style="font-size:40px;margin-bottom:12px">✅</div><div style="font-size:16px;font-weight:500">Sin deudas pendientes</div></div>`;
    h+=`</div>`;return h;
  }

  // Agrupar por nombre
  const grupos={};
  deudores.forEach(o=>{
    const nombre=(o.deudorNombre||o.personName||'Sin nombre').trim();
    if(!grupos[nombre])grupos[nombre]={nombre,orders:[]};
    grupos[nombre].orders.push(o);
  });

  Object.values(grupos).sort((a,b)=>(a.nombre||'').localeCompare(b.nombre||'','es')).forEach(g=>{
    // Ordenar pedidos del más nuevo al más viejo
    const ordersOrdenados=[...g.orders].sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    const keys=g.orders.map(o=>o._key);
    const _dIdx=window._deudorKeys.push(keys)-1;

    // Calcular totales reales desde historial de pagos
    const pagadoParcial=(()=>{
      let suma=0;const seen=new Set();
      g.orders.forEach(o=>{
        const hp=o._historialPagos;if(!hp)return;
        const pagos=Array.isArray(hp)?hp:Object.values(hp);
        pagos.forEach(p=>{
          const k=String(p.ts||p.fecha||Math.random());
          if(seen.has(k))return;seen.add(k);
          suma+=Number(p.monto||0);
        });
      });
      return suma;
    })();

    const saldoMostrar=saldoDeudorGrupo(g.orders);
    window._deudorSaldos[_dIdx]=saldoMostrar;
    if(!window._deudorSaldoByNombre)window._deudorSaldoByNombre={};
    window._deudorSaldoByNombre[g.nombre.toLowerCase().trim()]=saldoMostrar;

    // Estado de visibilidad tachados
    const mostrarTachados=C._deudorMostrarTachados?.[g.nombre]===true;
    const isExpanded=C._deudorExpanded?.[g.nombre]===true;

    // Calcular estado de cada pedido usando _pagadoTotal y distribución de pagos
    const ordersConEstado=[...g.orders].sort((a,b)=>(a.createdAt||0)-(b.createdAt||0)).map(o=>{
      const e=estadoOrderDeudor(o);
      return{...o,_estadoPago:e.estado,_cubierto:e.cubierto,_resta:e.resta};
    });

    const tachados=ordersConEstado.filter(o=>o._estadoPago==='pagado');
    // Guardar TODOS los estados (incluyendo tachados) para el CSV
    if(!window._deudorEstadosByNombre)window._deudorEstadosByNombre={};
    window._deudorEstadosByNombre[g.nombre.toLowerCase().trim()]=ordersConEstado.map(o=>({_key:o._key,_estadoPago:o._estadoPago}));
    const visibles=ordersConEstado.filter(o=>o._estadoPago!=='pagado'||(mostrarTachados));
    const mostrarEnLista=ordersConEstado.filter(o=>o._estadoPago!=='pagado'||(mostrarTachados));
    // Ordenar del más nuevo al más viejo para mostrar
    mostrarEnLista.sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));

    h+=`<div class="card" style="margin-bottom:1rem;padding:0;overflow:hidden;border-left:3px solid ${saldoMostrar>0?'#dc2626':'#10b981'}">`;

    // Header clickeable
    h+=`<div onclick="toggleDeudorExpanded('${g.nombre.replace(/'/g,"\\'")}') " style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px;cursor:pointer;${isExpanded?'border-bottom:0.5px solid var(--border)':''}">`;
    h+=`<div style="display:flex;align-items:center;gap:8px;flex:1;min-width:0">
      <span style="font-size:13px;color:var(--muted)">${isExpanded?'▲':'▼'}</span>
      <div style="font-size:17px;font-weight:700">👤 ${g.nombre}</div>
      <button onclick="event.stopPropagation();editDeudorNombre(window._deudorKeys[${_dIdx}],'${g.nombre.replace(/'/g,"\\'")}') " style="padding:3px 8px;border-radius:6px;border:0.5px solid var(--border);background:var(--bg);font-size:11px;color:var(--muted);cursor:pointer;font-family:inherit">✏️</button>
    </div>`;
    h+=`<div style="text-align:right;flex-shrink:0">
      <div style="font-size:20px;font-weight:700;color:${saldoMostrar>0?'#dc2626':'#059669'}">$${saldoMostrar.toLocaleString()}</div>
      ${pagadoParcial>0?`<div style="font-size:11px;color:#059669">Ya pagó $${pagadoParcial.toLocaleString()}</div>`:''}
    </div>`;
    h+=`</div>`;

    if(isExpanded){
      // Lista de pedidos
      mostrarEnLista.forEach(o=>{
        const esPagado=o._estadoPago==='pagado';
        const esParcial=o._estadoPago==='parcial';
        const fecha=o.createdAt?new Date(o.createdAt).toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit',year:'numeric'}):o.time||'—';
        const totalOrder=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0)-(o.descuento||0);
        const oTable=DB.tables?.[o.tableId];
        const oTableLabel=oTable?oTable.label:(o.tableId==='sinmesa'?'Sin Mesa':(o.tableId||'—'));

        h+=`<div style="padding:10px 16px;border-bottom:0.5px solid var(--border);${esPagado?'opacity:0.5;background:#f9fafb':''}">`;
        h+=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">`;
        h+=`<div style="font-size:11px;color:var(--muted)">${fecha} · ${oTableLabel}</div>`;
        h+=`<div style="text-align:right">`;
        if(esPagado){
          h+=`<span style="font-size:13px;font-weight:600;color:#059669;text-decoration:line-through">$${totalOrder.toLocaleString()}</span>`;
          h+=` <span style="font-size:11px;color:#059669">✓ Pagado</span>`;
        } else if(esParcial){
          h+=`<div style="font-size:13px;font-weight:700;color:#dc2626">$${o._resta.toLocaleString()} <span style="font-size:10px;color:#d97706">/ $${totalOrder.toLocaleString()}</span></div>`;
          h+=`<div style="font-size:10px;color:#059669">Cubierto $${o._cubierto.toLocaleString()}</div>`;
        } else {
          h+=`<span style="font-size:13px;font-weight:600;color:#dc2626">$${totalOrder.toLocaleString()}</span>`;
        }
        h+=`</div></div>`;
        (o.items||[]).forEach(i=>{
          const nombre=`${i.qty}× ${i.name}${i.selectedType?` (${i.selectedType})`:''}`;
          h+=`<div style="font-size:12px;color:var(--muted);${esPagado?'text-decoration:line-through':''}">${nombre} <span style="color:var(--accent)">$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</span></div>`;
        });
        if(o.descuento>0)h+=`<div style="font-size:11px;color:#059669;margin-top:2px">Descuento ${o.pct||0}% -$${o.descuento.toLocaleString()}</div>`;
        h+=`</div>`;
      });

      // Toggle tachados
      if(tachados.length>0){
        h+=`<div style="padding:8px 16px;border-bottom:0.5px solid var(--border);background:#f9fafb">`;
        h+=`<button onclick="toggleDeudorTachados('${g.nombre.replace(/'/g,"\\'")}') " style="font-size:12px;color:var(--muted);background:none;border:none;cursor:pointer;font-family:inherit;padding:0">`;
        h+=mostrarTachados?`▲ Ocultar ${tachados.length} pagado${tachados.length!==1?'s':''}`:`▼ Mostrar ${tachados.length} pagado${tachados.length!==1?'s':''}`;
        h+=`</button></div>`;
      }

      // Pagos registrados
      const allPagos=g.orders.flatMap(o=>{const hp=o._historialPagos;if(!hp)return[];return Array.isArray(hp)?hp:Object.values(hp);});
      const seen=new Set();
      const histPagos=allPagos.filter(p=>{const k=String(p.ts||p.fecha||Math.random());if(seen.has(k))return false;seen.add(k);return true;}).sort((a,b)=>(a.ts||0)-(b.ts||0));
      if(histPagos.length>0){
        const pmL={efectivo:'💵 Ef.',debito:'💳 Déb.',credito:'💳 Créd.',transferencia:'📱 Trans.',mercadopago:'📱 MP'};
        h+=`<div style="margin:0 16px 10px;padding:8px 12px;background:#f0f7ff;border-radius:8px;border:0.5px solid #bfdbfe;margin-top:10px">`;
        h+=`<div style="font-size:11px;font-weight:700;color:#1e40af;margin-bottom:6px;text-transform:uppercase;letter-spacing:.04em">Pagos registrados</div>`;
        histPagos.forEach(p=>{
          const fecha=p.fecha||'';
          const hora=p.ts&&p.ts>1000000000?new Date(p.ts).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',hour12:false}):'';
          h+=`<div style="display:flex;align-items:center;justify-content:space-between;padding:3px 0;border-bottom:0.5px solid #dbeafe">`;
          h+=`<span style="font-size:11px;color:#3b82f6">${fecha} ${hora} · ${pmL[p.pm]||p.pm||''}</span>`;
          h+=`<span style="font-size:12px;font-weight:600;color:#1e40af">$${Number(p.monto||0).toLocaleString()}</span>`;
          h+=`</div>`;
        });
        h+=`<div style="display:flex;justify-content:space-between;margin-top:4px"><span style="font-size:11px;color:#6b7280">Pagos totales registrados</span><span style="font-size:13px;font-weight:700;color:#059669">$${pagadoParcial.toLocaleString()}</span></div>`;
        h+=`</div>`;
      }

      // Footer botones
      h+=`<div style="padding:10px 16px;border-top:0.5px solid var(--border);background:#fafafa;display:flex;gap:8px;flex-wrap:wrap">`;
      h+=`<button onclick="cobrarDeuda(window._deudorKeys[${_dIdx}],window._deudorSaldos[${_dIdx}])" style="flex:1;min-width:120px;padding:10px;border-radius:8px;border:0.5px solid #d97706;background:#fffbeb;color:#92400e;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">$ Registrar pago</button>`;
      h+=`<button onclick="agregarDeudaViejaADeudor('${g.nombre.replace(/'/g,"\\'")}') " style="flex:1;min-width:100px;padding:10px;border-radius:8px;border:0.5px solid #6366f1;background:#eef2ff;color:#3730a3;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">+ Deuda</button>`;
      h+=`<button onclick="imprimirDeuda(${_dIdx})" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:var(--bg);color:var(--muted);font-size:18px;cursor:pointer;font-family:inherit" title="Imprimir">🖨️</button>`;
      h+=`<button onclick="descargarPdfDeudor(${_dIdx})" style="padding:10px 14px;border-radius:8px;border:0.5px solid #0ea5e9;background:#f0f9ff;color:#0369a1;font-size:18px;cursor:pointer;font-family:inherit" title="Descargar PDF">📄</button>`;
      h+=`<button onclick="eliminarDeuda(window._deudorKeys[${_dIdx}])" style="padding:10px 14px;border-radius:8px;border:0.5px solid #dc2626;background:#fef2f2;color:#dc2626;font-size:18px;cursor:pointer;font-family:inherit" title="Eliminar">🗑️</button>`;
      h+=`</div>`;
    }

    h+=`</div>`;
  });

  h+=`</div>`;
  return h;
}

window.editOrderPersonName=async(keys,nombreActual)=>{
  const waiters=Object.entries(DB.waiters||{}).map(([k,v])=>({...v,_key:k}));
  const leaders=waiters.filter(w=>w.isLeader);
  let pinInput='';let step='pin';
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  const clientes=Object.values(DB.clientes||{}).map(c=>c.nombre||'').filter(Boolean).sort();
  const renderO=()=>{
    if(step==='pin'){
      const dots='●'.repeat(pinInput.length)+'○'.repeat(4-pinInput.length);
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:280px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center">
        <div style="font-size:28px;margin-bottom:8px">🔐</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:4px">Editar nombre</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:14px">PIN de moza líder</div>
        <div style="font-size:28px;letter-spacing:14px;color:var(--brand);margin-bottom:14px">${dots}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">
          ${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(k=>k===''?'<div></div>':`<button data-k="${k}" style="padding:14px;border-radius:10px;border:0.5px solid var(--border);background:var(--bg);font-size:20px;font-weight:600;cursor:pointer;font-family:inherit">${k}</button>`).join('')}
        </div>
        <button id="ep-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      overlay.querySelector('#ep-cancel').onclick=()=>overlay.remove();
      overlay.querySelectorAll('[data-k]').forEach(btn=>{
        btn.onclick=()=>{
          const k=btn.dataset.k;
          if(k==='⌫'){pinInput=pinInput.slice(0,-1);renderO();return;}
          if(pinInput.length>=4)return;
          pinInput+=k;
          if(pinInput.length===4){
            if(!leaderByPin(pinInput)){pinInput='';setTimeout(()=>renderO(),600);}
            else{step='edit';renderO();}
          } else renderO();
        };
      });
    } else {
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:700;margin-bottom:4px">✏️ Editar nombre</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:12px">Nombre actual: <strong>${nombreActual}</strong></div>
        <div class="form-group" style="margin-bottom:12px;position:relative">
          <label>Nuevo nombre</label>
          <input id="ep-nombre" value="${nombreActual}" placeholder="Nombre del cliente" style="font-size:16px;width:100%;padding:8px 10px;border:1.5px solid var(--brand);border-radius:8px;font-family:inherit;box-sizing:border-box" autocomplete="off">
          <div id="ep-dd" style="display:none;position:absolute;top:100%;left:0;right:0;background:var(--card);border:0.5px solid var(--border);border-radius:8px;max-height:150px;overflow-y:auto;z-index:10;box-shadow:0 4px 12px rgba(0,0,0,.1)"></div>
        </div>
        <div style="display:flex;gap:8px">
          <button id="ep-ok" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>
          <button id="ep-close" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
        </div>
      </div>`;
      const inp=overlay.querySelector('#ep-nombre');
      const dd=overlay.querySelector('#ep-dd');
      const showDD=list=>{if(!list.length){dd.style.display='none';return;}dd.innerHTML=list.map(n=>`<div data-n="${n}" style="padding:8px 12px;cursor:pointer;font-size:14px;border-bottom:0.5px solid var(--border)">${n}</div>`).join('');dd.style.display='block';dd.querySelectorAll('[data-n]').forEach(el=>{el.onclick=()=>{inp.value=el.dataset.n;dd.style.display='none';};});};
      inp.addEventListener('input',()=>{const q=inp.value.toLowerCase();showDD(q?clientes.filter(n=>n.toLowerCase().includes(q)):clientes);});
      inp.addEventListener('focus',()=>{if(!inp.value)showDD(clientes);});
      overlay.querySelector('#ep-close').onclick=()=>overlay.remove();
      overlay.querySelector('#ep-ok').onclick=async()=>{
        const nuevo=(inp.value||'').trim();
        if(!nuevo)return;
        overlay.remove();
        for(const k of keys){
          await update(ref(db,`orders/${k}`),{personName:nuevo,deudorNombre:nuevo});
        }
        render();
      };
      setTimeout(()=>{inp.focus();inp.select();},50);
    }
  };
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  renderO();
};
window.editDeudorOrder=async(orderKey)=>{
  const waiters=Object.entries(DB.waiters||{}).map(([k,v])=>({...v,_key:k}));
  const leaders=waiters.filter(w=>w.isLeader);
  let pinInput='';let step='pin';
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';

  const renderO=()=>{
    if(step==='pin'){
      const dots='●'.repeat(pinInput.length)+'○'.repeat(4-pinInput.length);
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:280px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center">
        <div style="font-size:28px;margin-bottom:8px">🔐</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:4px">Editar pedido deudor</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:14px">PIN de moza líder</div>
        <div style="font-size:28px;letter-spacing:14px;color:var(--brand);margin-bottom:14px">${dots}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">
          ${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(k=>k===''?'<div></div>':`<button data-k="${k}" style="padding:14px;border-radius:10px;border:0.5px solid var(--border);background:var(--bg);font-size:20px;font-weight:600;cursor:pointer;font-family:inherit">${k}</button>`).join('')}
        </div>
        <button id="ed-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      overlay.querySelector('#ed-cancel').onclick=()=>overlay.remove();
      overlay.querySelectorAll('[data-k]').forEach(btn=>{
        btn.onclick=()=>{
          const k=btn.dataset.k;
          if(k==='⌫'){pinInput=pinInput.slice(0,-1);renderO();return;}
          if(pinInput.length>=4)return;
          pinInput+=k;
          if(pinInput.length===4){
            if(!leaderByPin(pinInput)){pinInput='';setTimeout(()=>renderO(),600);}
            else{step='edit';renderO();}
          } else renderO();
        };
      });
    } else {
      const o=DB.orders[orderKey];
      if(!o){overlay.remove();return;}
      let items=[...( o.items||[]).map(i=>({...i}))];

      const renderEdit=()=>{
        const total=items.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
        overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:420px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);max-height:90vh;overflow-y:auto">
          <div style="font-size:16px;font-weight:700;margin-bottom:12px">✏️ Editar pedido deudor</div>
          <div style="margin-bottom:12px">
            ${items.map((it,idx)=>`
              <div style="display:flex;align-items:center;gap:8px;padding:8px;background:var(--bg);border-radius:8px;margin-bottom:6px;border:0.5px solid var(--border)">
                <div style="flex:1;font-size:13px;font-weight:500">${it.name}${it.selectedType?` <span style="font-size:10px;background:#dbeafe;color:#1e40af;padding:1px 4px;border-radius:3px">${it.selectedType}</span>`:''}</div>
                <div style="display:flex;align-items:center;gap:4px">
                  <button data-action="dec" data-idx="${idx}" style="width:26px;height:26px;border-radius:50%;border:0.5px solid var(--border);background:var(--card);font-size:16px;cursor:pointer;font-family:inherit;line-height:1">−</button>
                  <span style="font-size:14px;font-weight:700;min-width:20px;text-align:center">${it.qty}</span>
                  <button data-action="inc" data-idx="${idx}" style="width:26px;height:26px;border-radius:50%;border:0.5px solid var(--border);background:var(--card);font-size:16px;cursor:pointer;font-family:inherit;line-height:1">+</button>
                </div>
                <span style="font-size:12px;font-weight:600;color:var(--accent);min-width:60px;text-align:right">$${((it.finalPrice||it.price)*it.qty).toLocaleString()}</span>
                <button data-action="del" data-idx="${idx}" style="width:24px;height:24px;border-radius:50%;border:none;background:#fee2e2;color:#b91c1c;font-size:12px;cursor:pointer;font-family:inherit;line-height:1">✕</button>
              </div>`).join('')}
          </div>
          <!-- Buscador para agregar/reemplazar ítem -->
          <div style="margin-bottom:12px;position:relative">
            <label style="font-size:12px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.04em">Agregar ítem</label>
            <input id="deo-search" placeholder="Buscar plato..." autocomplete="off" style="width:100%;margin-top:4px;padding:9px 12px;border:1.5px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;box-sizing:border-box">
            <div id="deo-results" style="display:none;position:absolute;left:0;right:0;top:100%;background:var(--card);border:0.5px solid var(--border);border-radius:8px;max-height:200px;overflow-y:auto;z-index:10;box-shadow:0 4px 16px rgba(0,0,0,.15)"></div>
          </div>
          <div style="display:flex;justify-content:space-between;padding:8px 4px;margin-bottom:12px;border-top:0.5px solid var(--border)">
            <span style="font-size:13px;font-weight:600">Total</span>
            <span style="font-size:16px;font-weight:700;color:var(--accent)">$${total.toLocaleString()}</span>
          </div>
          <div style="display:flex;gap:8px">
            <button id="ed-save" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>
            <button id="ed-close" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
          </div>
        </div>`;

        // Buscador
        const searchInp=overlay.querySelector('#deo-search');
        const results=overlay.querySelector('#deo-results');
        searchInp.addEventListener('input',()=>{
          const q=searchInp.value.toLowerCase().trim();
          if(!q){results.style.display='none';return;}
          const allItems=[
            ...Object.entries(DB.dishes||{}).map(([k,v])=>({...v,_key:k,_src:'dishes'})),
            ...Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k,_src:'cafeteria',emoji:v.emoji||'☕'}))
          ].filter(d=>!d.unavailable&&(d.name||'').toLowerCase().includes(q));
          if(!allItems.length){results.innerHTML='<div style="padding:8px 12px;font-size:13px;color:var(--muted)">Sin resultados</div>';results.style.display='block';return;}
          results.innerHTML=allItems.slice(0,8).map(d=>`<div data-key="${d._key}" data-src="${d._src}" style="display:flex;align-items:center;gap:10px;padding:8px 12px;cursor:pointer;border-bottom:0.5px solid var(--border)">
            <span style="font-size:16px">${d.emoji||'🍽️'}</span>
            <div style="flex:1"><div style="font-size:13px;font-weight:500">${d.name}</div><div style="font-size:11px;color:var(--muted)">${d._src==='cafeteria'?'☕ Cafetería':'🍽 Restaurant'}</div></div>
            <span style="font-size:13px;font-weight:600;color:var(--accent)">$${Number(d.price).toLocaleString()}</span>
          </div>`).join('');
          results.style.display='block';
          results.querySelectorAll('[data-key]').forEach(el=>{
            el.onclick=()=>{
              const src=el.dataset.src;
              const d=src==='cafeteria'?DB.cafeteriaItems[el.dataset.key]:DB.dishes[el.dataset.key];
              if(!d)return;
              const existing=items.find(i=>i.name===d.name);
              if(existing){existing.qty++;}
              else{items.push({name:d.name,qty:1,price:Number(d.price),finalPrice:Number(d.price),excluded:[],selectedType:null,isCafeteria:src==='cafeteria',emoji:d.emoji||null});}
              searchInp.value='';
              results.style.display='none';
              renderEdit();
            };
          });
        });
        searchInp.addEventListener('focus',()=>{if(searchInp.value)searchInp.dispatchEvent(new Event('input'));});

        overlay.querySelectorAll('[data-action]').forEach(btn=>{
          btn.onclick=()=>{
            const idx=Number(btn.dataset.idx);
            const action=btn.dataset.action;
            if(action==='inc'){items[idx].qty++;}
            else if(action==='dec'){items[idx].qty--;if(items[idx].qty<=0)items.splice(idx,1);}
            else if(action==='del'){items.splice(idx,1);}
            if(!items.length){overlay.remove();return;}
            renderEdit();
          };
        });

        overlay.querySelector('#ed-close').onclick=()=>overlay.remove();
        overlay.querySelector('#ed-save').onclick=async()=>{
          // _yaPago es lo que ya pagó — no cambia al editar ítems
          const yaPago=o._yaPago||0;
          const newTotal=items.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
          const newSaldo=Math.max(0,newTotal-yaPago);
          overlay.remove();
          await update(ref(db,`orders/${orderKey}`),{items,saldoPendiente:newSaldo});
          render();
        };
      };
      renderEdit();
    }
  };

  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  renderO();
};
window.toggleDeudorTachados=(nombre)=>{
  if(!C._deudorMostrarTachados)C._deudorMostrarTachados={};
  C._deudorMostrarTachados[nombre]=!C._deudorMostrarTachados[nombre];
  render();
};
window.toggleDeudorExpanded=(nombre)=>{
  if(!C._deudorExpanded)C._deudorExpanded={};
  C._deudorExpanded[nombre]=C._deudorExpanded[nombre]===false?true:false;
  render();
};
window.editDeudorNombre=async(keys,nombreActual)=>{
  const waiters=Object.entries(DB.waiters||{}).map(([k,v])=>({...v,_key:k}));
  const leaders=waiters.filter(w=>w.isLeader);
  const clientesList=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();

  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  let step='pin';let pinInput='';

  const render=()=>{
    if(step==='pin'){
      const dots='●'.repeat(pinInput.length)+'○'.repeat(4-pinInput.length);
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:280px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center">
        <div style="font-size:28px;margin-bottom:8px">🔐</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:4px">Editar nombre de deudor</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:14px">Ingresá el PIN de moza líder</div>
        <div style="font-size:28px;letter-spacing:14px;color:var(--brand);margin-bottom:14px">${dots}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">
          ${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(k=>k===''?'<div></div>':`<button data-key="${k}" style="padding:14px;border-radius:10px;border:0.5px solid var(--border);background:var(--bg);font-size:20px;font-weight:600;cursor:pointer;font-family:inherit">${k}</button>`).join('')}
        </div>
        <button id="pin-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>`;
      overlay.querySelector('#pin-cancel').onclick=()=>overlay.remove();
      overlay.querySelectorAll('[data-key]').forEach(btn=>{
        btn.onclick=()=>{
          const k=btn.dataset.key;
          if(k==='⌫'){pinInput=pinInput.slice(0,-1);render();return;}
          if(pinInput.length>=4)return;
          pinInput+=k;
          if(pinInput.length===4){
            const found=leaderByPin(pinInput);
            if(!found){pinInput='';const d=overlay.querySelector('div[style*="letter-spacing"]');if(d)d.style.color='#dc2626';setTimeout(()=>render(),800);}
            else{step='edit';render();}
          } else render();
        };
      });
    } else {
      overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:600;margin-bottom:4px">✏️ Editar nombre</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:16px">Cambiá el nombre del deudor</div>
        <div style="position:relative;margin-bottom:16px">
          <input id="edn-input" value="${nombreActual.replace(/"/g,'&quot;')}" autocomplete="off" style="width:100%;padding:10px 12px;border:1.5px solid var(--brand);border-radius:8px;font-size:15px;font-family:inherit;box-sizing:border-box">
          <div id="edn-dd" style="display:none;position:absolute;left:0;right:0;top:calc(100% + 2px);background:var(--card);border:0.5px solid var(--border);border-radius:8px;z-index:10;max-height:200px;overflow-y:auto;box-shadow:0 8px 24px rgba(0,0,0,.12)"></div>
        </div>
        <div style="display:flex;gap:8px">
          <button id="edn-ok" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Guardar</button>
          <button id="edn-cancel" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
        </div>
      </div>`;
      const inp=overlay.querySelector('#edn-input');
      const dd=overlay.querySelector('#edn-dd');
      const showDd=(q)=>{
        const filtered=q?clientesList.filter(n=>n.toLowerCase().includes(q.toLowerCase())):clientesList;
        if(!filtered.length){dd.style.display='none';return;}
        dd.innerHTML=filtered.map(n=>`<div class="edn-opt" data-n="${n.replace(/"/g,'&quot;')}" style="padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid #f3f4f6">${n}</div>`).join('');
        dd.style.display='block';
        dd.querySelectorAll('.edn-opt').forEach(el=>{el.onmousedown=()=>{inp.value=el.dataset.n;dd.style.display='none';};});
      };
      inp.addEventListener('input',()=>showDd(inp.value));
      inp.addEventListener('focus',()=>showDd(inp.value));
      inp.addEventListener('blur',()=>setTimeout(()=>{dd.style.display='none';},150));
      overlay.querySelector('#edn-cancel').onclick=()=>overlay.remove();
      overlay.querySelector('#edn-ok').onclick=async()=>{
        const nuevoNombre=inp.value.trim();
        if(!nuevoNombre){alert('Ingresá un nombre');return;}
        for(const k of keys) await update(ref(db,`orders/${k}`),{deudorNombre:nuevoNombre});
        overlay.remove();render();
      };
      inp.addEventListener('keydown',e=>{if(e.key==='Enter')overlay.querySelector('#edn-ok').click();});
      setTimeout(()=>inp.select(),50);
    }
  };

  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  render();
};
window.eliminarDeuda=async(keys)=>{
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  let pinInput='';
  const renderPin=(error='')=>{
    const dots='●'.repeat(pinInput.length)+'○'.repeat(4-pinInput.length);
    overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:280px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center">
      <div style="font-size:32px;margin-bottom:8px">🗑️</div>
      <div style="font-size:15px;font-weight:600;margin-bottom:4px">Eliminar deuda</div>
      <div style="font-size:13px;color:var(--muted);margin-bottom:16px">Ingresá el PIN de administrador</div>
      <div style="font-size:28px;letter-spacing:14px;color:var(--brand);margin-bottom:8px">${dots}</div>
      ${error?`<div style="font-size:12px;color:#b91c1c;background:#fee2e2;padding:6px 12px;border-radius:6px;margin-bottom:8px">${error}</div>`:'<div style="height:30px;margin-bottom:8px"></div>'}
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px">
        ${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(k=>
          k===''?'<div></div>':`<button data-key="${k}" style="padding:14px;border-radius:10px;border:0.5px solid var(--border);background:var(--bg);font-size:20px;font-weight:600;cursor:pointer;font-family:inherit">${k}</button>`
        ).join('')}
      </div>
      <button id="pin-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
    </div>`;
    overlay.querySelector('#pin-cancel').onclick=()=>overlay.remove();
    overlay.querySelectorAll('[data-key]').forEach(btn=>{
      btn.addEventListener('click',async()=>{
        const k=btn.dataset.key;
        if(k==='⌫'){pinInput=pinInput.slice(0,-1);renderPin();return;}
        if(pinInput.length>=4)return;
        pinInput+=k;
        if(pinInput.length===4){
          const waiters=Object.values(DB.waiters||{});
          const leaderMatch=leaderByPin(pinInput);
          if(!leaderMatch){
            pinInput='';
            const hasLeaders=waiters.some(w=>w.isLeader);
            renderPin(hasLeaders?'PIN incorrecto. Solo mozas líderes pueden eliminar deudas.':'No hay mozas líderes configuradas. Pedile al admin que asigne una.');
            setTimeout(()=>renderPin(),2000);
            return;
          }
          overlay.remove();
          for(const key of keys){
            await remove(ref(db,`orders/${key}`));
            await remove(ref(db,`deudores/${key}`));
          }
          render();
        } else {
          renderPin();
        }
      });
    });
  };
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  renderPin();
};

window.agregarDeudaViejaADeudor=(nombre)=>window.agregarDeudaVieja(nombre);

window.agregarDeudaVieja=(nombreFijo='')=>{
  const clientesList=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
    <div style="font-size:16px;font-weight:600;margin-bottom:14px">💳 Agregar deuda vieja</div>
    <div class="form-group" style="margin-bottom:12px;position:relative">
      <label>Nombre del deudor</label>
      ${nombreFijo
        ? `<div style="padding:10px 12px;background:#f3f4f6;border-radius:8px;font-size:16px;font-weight:600;color:var(--text)">${nombreFijo}</div>
           <input id="dv-nombre" type="hidden" value="${nombreFijo}">`
        : `<input id="dv-nombre" placeholder="Nombre" autocomplete="off"
             style="width:100%;padding:10px 12px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:16px;font-family:inherit;box-sizing:border-box">
           <div id="dv-dd" style="display:none;position:absolute;left:0;right:0;top:100%;background:var(--card);border:0.5px solid #e5e7eb;border-radius:8px;z-index:10;max-height:160px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,.1)"></div>`
      }
    </div>
    <div class="form-group" style="margin-bottom:12px">
      <label>Monto de la deuda ($) <span style="color:var(--danger)">*</span></label>
      <input id="dv-monto" type="number" min="1" placeholder="0"
        style="width:100%;padding:10px 12px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:18px;font-weight:700;font-family:inherit;text-align:center;box-sizing:border-box">
    </div>
    <div class="form-group" style="margin-bottom:12px">
      <label>Descripción <span style="font-size:11px;font-weight:400;color:var(--muted)">(opcional)</span></label>
      <input id="dv-desc" placeholder="Ej: Cena 15/04..." style="width:100%;padding:8px 12px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:14px;font-family:inherit;box-sizing:border-box">
    </div>
    <div style="margin-bottom:14px">
      <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:#f8f7f4;border-radius:10px;cursor:pointer" id="dv-disc-row">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;flex:1">
          <input type="checkbox" id="dv-disc-check" style="width:16px;height:16px;accent-color:#dc2626">
          <span style="font-size:13px;font-weight:600">Descuento</span>
        </label>
        <input type="number" id="dv-disc-pct" min="1" max="100" value="10" disabled style="width:50px;padding:3px 6px;border:0.5px solid #d1d5db;border-radius:6px;font-family:inherit;font-size:14px;font-weight:700;text-align:center;color:#9ca3af;background:#f3f4f6">
        <span id="dv-disc-pct-label" style="font-size:14px;font-weight:700;color:#9ca3af">%</span>
      </div>
      <div id="dv-disc-detail" style="display:none;justify-content:space-between;align-items:center;padding:8px 14px;background:#f0fdf4;border-radius:0 0 10px 10px;border-top:0.5px solid #bbf7d0">
        <div><div style="font-size:11px;color:#9ca3af">Original</div><div id="dv-orig" style="font-size:13px;color:#6b7280;text-decoration:line-through">$0</div></div>
        <div id="dv-pct-show" style="font-size:12px;color:#dc2626;font-weight:600">-10%</div>
        <div><div style="font-size:11px;color:#9ca3af;text-align:right">A registrar</div><div id="dv-final" style="font-size:18px;font-weight:700;color:#059669">$0</div></div>
      </div>
    </div>
    <div style="display:flex;gap:8px">
      <button id="dv-ok" style="flex:1;padding:11px;border-radius:8px;border:none;background:#dc2626;color:#fff;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit">Registrar deuda</button>
      <button id="dv-cancel" style="padding:11px 16px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit;color:var(--muted)">Cancelar</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  overlay.querySelector('#dv-cancel').onclick=()=>overlay.remove();
  // Autocomplete — solo si el nombre no es fijo
  const inp=overlay.querySelector('#dv-nombre');
  const dd=overlay.querySelector('#dv-dd');
  if(!nombreFijo && dd){
    const showDD=list=>{
      dd.innerHTML=list.map(n=>`<div data-name="${n}" style="padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid #f3f4f6">${n}</div>`).join('');
      dd.style.display=list.length?'block':'none';
      dd.querySelectorAll('[data-name]').forEach(d=>{
        d.onmouseover=()=>d.style.background='#f9fafb';
        d.onmouseout=()=>d.style.background='';
        d.onclick=()=>{inp.value=d.dataset.name;dd.style.display='none';};
      });
    };
    inp.addEventListener('input',()=>{const q=inp.value.toLowerCase();showDD(q?clientesList.filter(n=>n.toLowerCase().includes(q)):clientesList);});
    inp.addEventListener('focus',()=>{if(!inp.value)showDD(clientesList);});
    setTimeout(()=>inp.focus(),50);
  }

  // Discount logic
  const dvCheck=overlay.querySelector('#dv-disc-check');
  const dvPct=overlay.querySelector('#dv-disc-pct');
  const dvDetail=overlay.querySelector('#dv-disc-detail');
  const dvPctLabel=overlay.querySelector('#dv-disc-pct-label');
  const updateDiscDetail=()=>{
    const active=dvCheck.checked;
    const p=Math.min(100,Math.max(1,Number(dvPct.value)||10));
    const monto=Number(overlay.querySelector('#dv-monto').value)||0;
    dvPct.disabled=!active;
    dvPct.style.color=active?'var(--brand)':'#9ca3af';
    dvPct.style.background=active?'#fff':'#f3f4f6';
    dvPct.style.borderColor=active?'var(--brand)':'#d1d5db';
    dvPctLabel.style.color=active?'var(--brand)':'#9ca3af';
    dvDetail.style.display=active?'flex':'none';
    if(active&&monto>0){
      const desc=Math.round(monto*(p/100));
      overlay.querySelector('#dv-orig').textContent=`$${monto.toLocaleString()}`;
      overlay.querySelector('#dv-pct-show').textContent=`-${p}%`;
      overlay.querySelector('#dv-final').textContent=`$${(monto-desc).toLocaleString()}`;
    }
  };
  dvCheck.addEventListener('change',updateDiscDetail);
  dvPct.addEventListener('input',updateDiscDetail);
  overlay.querySelector('#dv-monto').addEventListener('input',updateDiscDetail);

  overlay.querySelector('#dv-ok').onclick=async()=>{
    const nombre=(inp.value||'').trim();
    const monto=Number(overlay.querySelector('#dv-monto').value)||0;
    const desc=(overlay.querySelector('#dv-desc').value||'').trim();
    if(!nombre){inp.focus();inp.style.borderColor='#dc2626';return;}
    if(!monto||monto<=0){overlay.querySelector('#dv-monto').focus();return;}
    const conDesc=dvCheck.checked;
    const pct=conDesc?Math.min(100,Math.max(1,Number(dvPct.value)||10)):0;
    const descuento=conDesc?Math.round(monto*(pct/100)):0;
    const saldoPendiente=monto-descuento;
    const item={name:desc||'Deuda anterior',qty:1,price:monto,finalPrice:monto,excluded:[],selectedType:null};
    const deudaViejaData={
      tableId:'sinmesa',
      items:[item],
      status:'deudor',
      orderMode:'individual',
      personName:nombre,
      deudorNombre:nombre,
      deudorApellido:'',
      createdAt:Date.now(),
      time:nowStr(),
      saldoPendiente,
      descuento,pct,
      manualEntry:true,
      _deudaVieja:true,
    };
    const dvRef=await push(ref(db,'deudores'),deudaViejaData);
    // Ya no se guarda en /orders — solo en /deudores para evitar archivado
    overlay.remove();
    C.adminTab='deudores';
    render();
  };
};
window.imprimirDeuda=async(dIdx)=>{
  const keys=window._deudorKeys[dIdx];
  const saldo=window._deudorSaldos[dIdx];
  if(!keys||!keys.length)return;
  // Armar orden sintética con todos los items (buscar en orders y deudoresDB)
  const orders=keys.map(k=>DB.orders[k]||DB.deudoresDB?.[k]).filter(Boolean);
  if(!orders.length)return;

  // Calcular estados de cada pedido para excluir los pagados
  const pagadoParcial=(()=>{
    let suma=0;const seen=new Set();
    orders.forEach(o=>{
      const hp=o._historialPagos;if(!hp)return;
      (Array.isArray(hp)?hp:Object.values(hp)).forEach(p=>{
        const k=String(p.ts||Math.random());if(seen.has(k))return;seen.add(k);suma+=Number(p.monto||0);
      });
    });
    return suma;
  })();
  const estadosMap={};
  orders.forEach(o=>{estadosMap[o._key||keys[orders.indexOf(o)]]=estadoOrderDeudor(o).estado;});

  // Solo imprimir orders NO pagados
  const ordersPendientes=orders.filter(o=>{
    const k=o._key||keys[orders.indexOf(o)];
    return estadosMap[k]!=='pagado';
  });
  if(!ordersPendientes.length){alert('No hay deudas pendientes para imprimir.');return;}

  const first=ordersPendientes[0];
  const nombre=(first.deudorNombre||'').trim();
  const table=DB.tables[first.tableId];
  const tLabel=table?table.label:(first.tableId==='sinmesa'?'Sin Mesa':(first.tableId||'Mesa'));
  // Agrupar todos los items de orders pendientes/parciales
  const itemMap={};
  ordersPendientes.forEach(o=>{
    (o.items||[]).forEach(i=>{
      const k=i.name+(i.selectedType?'|'+i.selectedType:'');
      if(!itemMap[k])itemMap[k]={name:i.name,selectedType:i.selectedType||null,price:i.finalPrice||i.price,qty:0};
      itemMap[k].qty+=i.qty;
    });
  });
  const syntheticOrder={
    tableId:first.tableId,
    personName:nombre,
    takenBy:null,
    createdAt:Date.now(),
    items:Object.values(itemMap).map(i=>({name:i.name,selectedType:i.selectedType,qty:i.qty,finalPrice:i.price,price:i.price})),
    descuento:0,pct:0,
    _deudaSaldo:saldo,
    _esDeuda:true,
  };
  await push(ref(db,'reprints'),{orderKey:'__summary__',order:syntheticOrder,tableLabel:`Deuda: ${nombre} · ${tLabel}`,total:saldo,ts:Date.now()});
};
window.marcarDeudor=async key=>{
  const o=DB.orders[key];if(!o)return;
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  overlay.innerHTML=`<div style="background:#fff;border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
    <div style="font-size:16px;font-weight:600;margin-bottom:4px">💳 Registrar deudor</div>
    <div style="font-size:13px;color:#6b7280;margin-bottom:16px">Ingresá los datos del deudor para registrar la deuda pendiente</div>
    <div class="form-group" style="margin-bottom:16px"><label>Nombre y apellido</label><input id="deudor-nombre" placeholder="Nombre y apellido" style="width:100%;padding:8px 10px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:14px;font-family:inherit"></div>
    <div style="display:flex;gap:8px">
      <button id="deudor-ok" class="btn btn-primary" style="flex:1">Registrar deuda</button>
      <button id="deudor-cancel" class="btn btn-ghost">Cancelar</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  setTimeout(()=>document.getElementById('deudor-nombre')?.focus(),50);
  const cleanup=()=>document.body.removeChild(overlay);
  document.getElementById('deudor-cancel').onclick=cleanup;
  overlay.addEventListener('click',e=>{if(e.target===overlay)cleanup();});
  document.getElementById('deudor-ok').onclick=async()=>{
    const nombre=(document.getElementById('deudor-nombre')?.value||'').trim();
    const apellido='';
    if(!nombre){alert('Ingresá nombre y apellido');return;}
    cleanup();
    // El pedido pasa a status 'deudor' con nombre/apellido guardados en el mismo registro
    const saldoInicial=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
    const deudorData={status:'deudor',deudorNombre:nombre,deudorApellido:apellido,deudorRegistradoAt:Date.now(),saldoPendiente:saldoInicial,_noArchivar:true};
    await update(ref(db,`orders/${key}`),deudorData);
    // También guardar en /deudores
    const existingOrder=DB.orders[key];
    if(existingOrder)await set(ref(db,`deudores/${key}`),{...existingOrder,...deudorData});
    if(DB.orders[key])DB.orders[key].saldoPendiente=saldoInicial;
    C.adminTab='deudores';render();
  };
};

// ── Saldo de deudores ──────────────────────────────────────────────
// Fuente de verdad: saldoPendiente de cada pedido (lo actualiza cobrarDeuda).
// Antes se restaba TODO el historial de pagos al total de los pedidos NO pagados,
// y los pagos que ya habían cancelado pedidos se descontaban dos veces.
function totalOrderDeudor(o){
  const bruto=(o.items||[]).reduce((s,i)=>s+(Number(i.finalPrice||i.price)||0)*(Number(i.qty)||0),0);
  return Math.max(0,bruto-(Number(o.descuento)||0));
}
function saldoOrderDeudor(o){
  if(!o||o._pagadoTotal)return 0;
  if(o.saldoPendiente!=null&&!isNaN(Number(o.saldoPendiente)))return Math.max(0,Number(o.saldoPendiente));
  return Math.max(0,totalOrderDeudor(o)-(Number(o._yaPago)||0));
}
function estadoOrderDeudor(o){
  const total=totalOrderDeudor(o),saldo=saldoOrderDeudor(o);
  if(saldo<=0)return{estado:'pagado',cubierto:total,resta:0};
  if(saldo<total)return{estado:'parcial',cubierto:total-saldo,resta:saldo};
  return{estado:'pendiente',cubierto:0,resta:saldo};
}
function saldoDeudorGrupo(orders){return (orders||[]).reduce((s,o)=>s+saldoOrderDeudor(o),0);}

function calcDeudaPersona(nombre){
  if(!nombre)return 0;
  const nom=nombre.toLowerCase().trim();
  const todos=[
    ...Object.values(DB.orders||{}).filter(o=>o.status==='deudor'&&((o.deudorNombre||'').toLowerCase().trim()===nom||(o.personName||'').toLowerCase().trim()===nom)),
    ...Object.values(DB.deudoresDB||{}).filter(o=>o.status==='deudor'&&!DB.orders[o._key]&&((o.deudorNombre||'').toLowerCase().trim()===nom||(o.personName||'').toLowerCase().trim()===nom))
  ];
  return saldoDeudorGrupo(todos);
}

window.cobrarDeuda=async(keys,saldoMostrado)=>{
  if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
  // Recalcular siempre desde los pedidos (no confiar en el número de pantalla)
  saldoMostrado=saldoDeudorGrupo(keys.map(k=>DB.orders[k]||DB.deudoresDB?.[k]).filter(Boolean));
  if(saldoMostrado<=0){alert('Este deudor no tiene saldo pendiente.');return;}
  let nombreDeudor='';let tableLabel='';
  for(const k of keys){const o=DB.orders[k];if(!o)continue;if(!nombreDeudor)nombreDeudor=`${o.deudorNombre||''} ${o.deudorApellido||''}`.trim();if(!tableLabel){const t=DB.tables[o.tableId];tableLabel=t?t.label:(o.tableId||'');}break;}

  const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];
  let payments=[];
  let descPct=0; // descuento en %
  let montoTotal=saldoMostrado;
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
  document.body.appendChild(overlay);

  const renderOverlay=()=>{
    const montoConDesc=descPct>0?Math.round(saldoMostrado*(1-descPct/100)):saldoMostrado;
    const totalPagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
    const resta=Math.max(0,montoTotal-totalPagado);
    overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);max-height:90vh;overflow-y:auto">
      <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Cobro de deuda</div>
      <div style="font-size:13px;color:var(--muted);margin-bottom:14px">${nombreDeudor} · Deuda total: <strong style="color:#dc2626">$${saldoMostrado.toLocaleString()}</strong></div>
      <div style="display:flex;gap:8px;margin-bottom:12px;align-items:flex-end">
        <div class="form-group" style="flex:1;margin-bottom:0">
          <label>% Descuento</label>
          <div style="display:flex;align-items:center;gap:6px">
            ${[0,10,15,20,25,50,100].map(p=>`<button data-desc-pct="${p}" style="padding:4px 8px;border-radius:6px;border:1.5px solid ${descPct===p?'var(--brand)':'var(--border)'};background:${descPct===p?'#f0f7ff':'var(--card)'};color:${descPct===p?'var(--brand)':'var(--muted)'};font-size:12px;font-weight:${descPct===p?700:400};cursor:pointer;font-family:inherit">${p===0?'Sin desc.':p+'%'}</button>`).join('')}
          </div>
        </div>
      </div>
      ${descPct>0?`<div style="display:flex;justify-content:space-between;padding:8px 12px;background:#f0fdf4;border-radius:8px;margin-bottom:12px;border:0.5px solid #bbf7d0">
        <span style="font-size:13px;color:#6b7280">Con ${descPct}% desc.:</span>
        <span style="font-size:16px;font-weight:700;color:#059669">$${montoConDesc.toLocaleString()}</span>
      </div>`:''}
      <div class="form-group" style="margin-bottom:12px">
        <label>Cantidad cobrada</label>
        <input id="cobro-monto" type="number" min="1" value="${montoTotal}"
          style="width:100%;padding:10px 12px;border:1.5px solid var(--brand);border-radius:8px;font-size:20px;font-weight:700;font-family:inherit;text-align:center;box-sizing:border-box">
      </div>
      <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px">MEDIOS DE PAGO</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
        ${pms.map(p=>`<button data-add-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:0.5px solid #e5e7eb;background:#fff;font-size:13px;cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
      </div>
      ${payments.length>0?`<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px">
        ${payments.map((p,i)=>{const pm=pms.find(x=>x.v===p.pm);const autoMonto=payments.length===1&&!p.monto?montoTotal:p.monto;return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:#f8f7f4;border-radius:8px;border:0.5px solid #e5e7eb">
          <span style="font-size:13px;flex:1;font-weight:500">${pm?pm.l:p.pm}</span>
          <span style="font-size:12px;color:#6b7280">$</span>
          <input type="number" min="0" value="${autoMonto||''}" data-pm-idx="${i}"
            style="width:90px;padding:4px 8px;border:0.5px solid #d1d5db;border-radius:6px;font-family:inherit;font-size:14px;font-weight:600;text-align:right">
          <button data-rm-pm="${i}" style="width:22px;height:22px;border-radius:50%;border:none;background:#fee2e2;color:#b91c1c;font-size:14px;cursor:pointer;line-height:1">×</button>
        </div>`;}).join('')}
      </div>`:''}
      <div style="padding:10px 14px;background:${resta===0&&payments.length>0?'#f0fdf4':'#fff7ed'};border-radius:8px;margin-bottom:14px;border:0.5px solid ${resta===0&&payments.length>0?'#bbf7d0':'#fed7aa'};display:flex;justify-content:space-between">
        <span style="font-size:13px;color:#6b7280">A cobrar: <strong style="color:#111">$${montoTotal.toLocaleString()}</strong></span>
        <span style="font-size:13px;font-weight:600;color:${resta===0&&payments.length>0?'#059669':'#d97706'}">
          ${resta===0&&payments.length>0?'✓ Completo':`Falta: $${resta.toLocaleString()}`}
        </span>
      </div>
      <button id="cobro-ok" style="width:100%;padding:11px;border-radius:8px;border:none;background:${payments.length>0&&resta===0?'#059669':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${payments.length>0&&resta===0?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${payments.length>0&&resta===0?1:0.6}" ${payments.length===0||resta>0?'disabled':''}>
        ${payments.length===0?'Elegí al menos un medio':resta>0?`Falta $${resta.toLocaleString()}`:'Registrar cobro'}
      </button>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted);margin-bottom:8px;cursor:pointer">
        <input type="checkbox" id="cobro-no-caja" style="width:16px;height:16px;cursor:pointer">
        No hacer movimiento en caja
      </label>
      <button id="cobro-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
    </div>`;

    overlay.querySelectorAll('[data-desc-pct]').forEach(btn=>{
      btn.addEventListener('click',()=>{
        descPct=Number(btn.dataset.descPct);
        montoTotal=descPct>0?Math.round(saldoMostrado*(1-descPct/100)):saldoMostrado;
        payments=[];
        renderOverlay();
      });
    });
    overlay.querySelector('#cobro-monto')?.addEventListener('input',e=>{
      montoTotal=Math.max(0,Number(e.target.value)||0);
    });
    overlay.querySelector('#cobro-monto')?.addEventListener('change',e=>{
      montoTotal=Math.max(0,Number(e.target.value)||0);
    });
    overlay.querySelectorAll('[data-add-pm]').forEach(btn=>{
      btn.addEventListener('click',()=>{
        const montoInp=overlay.querySelector('#cobro-monto');
        if(montoInp)montoTotal=Math.max(0,Number(montoInp.value)||0);
        if(!payments.find(p=>p.pm===btn.dataset.addPm)){
          const pagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
          const resta=Math.max(0,montoTotal-pagado);
          payments.push({pm:btn.dataset.addPm,monto:resta>0?resta:montoTotal});
          renderOverlay();
        }
      });
    });
    overlay.querySelectorAll('[data-pm-idx]').forEach(inp=>{
      inp.addEventListener('change',()=>{payments[parseInt(inp.dataset.pmIdx)].monto=inp.value;renderOverlay();});
      inp.addEventListener('input',e=>{payments[parseInt(inp.dataset.pmIdx)].monto=e.target.value;});
    });
    overlay.querySelectorAll('[data-rm-pm]').forEach(btn=>{
      btn.addEventListener('click',()=>{payments.splice(parseInt(btn.dataset.rmPm),1);renderOverlay();});
    });
    overlay.querySelector('#cobro-ok')?.addEventListener('click',async()=>{
      if(!payments.length)return;
      const montoInp=overlay.querySelector('#cobro-monto');
      if(montoInp)montoTotal=Math.max(0,Number(montoInp.value)||0);
      const monto=montoTotal;
      if(!monto||monto<=0)return;
      // Validar que la suma de medios de pago coincida con el monto
      if(payments.length>1){
        const totalPagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
        if(Math.abs(totalPagado-monto)>1){
          alert(`La suma de los medios de pago ($${totalPagado.toLocaleString()}) no coincide con la cantidad cobrada ($${monto.toLocaleString()}). Ajustá los montos.`);
          return;
        }
      }
      overlay.remove();
      const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
      // El descuento también cancela deuda (antes quedaba colgado como saldo)
      const descMonto=descPct>0?saldoMostrado-Math.round(saldoMostrado*(1-descPct/100)):0;
      const aplicado=monto+descMonto;
      const nuevoSaldo=Math.max(0,saldoMostrado-aplicado);
      const exceso=Math.max(0,aplicado-saldoMostrado);
      const esSaldado=nuevoSaldo===0;
      const pmPrincipal=payments.length===1?payments[0].pm:'mixto';
      const nuevoPagoDeuda={monto,pm:pmPrincipal,fecha:new Date().toISOString().slice(0,10),ts:Date.now()};

      // Obtener todos los orders del grupo (incluyendo deudoresDB)
      const allOrders=keys.map(k=>DB.orders[k]||DB.deudoresDB?.[k]).filter(Boolean).map((o,i)=>({...o,_key:keys[i]}));

      // Distribuir pago del más viejo al más nuevo
      const ordenPago=[...allOrders].sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
      let restante=Math.min(aplicado,saldoMostrado);
      let primerOrder=true;

      for(const o of ordenPago){
        const k=o._key;
        if(o._pagadoTotal)continue; // ya estaba pagado
        const saldoK=saldoOrderDeudor(o);
        if(saldoK<=0){
          // Marcar como pagado total si no lo estaba
          const upd={_pagadoTotal:true,saldoPendiente:0};
          if(DB.orders[k])await update(ref(db,`orders/${k}`),upd);
          if(DB.deudoresDB?.[k])await update(ref(db,`deudores/${k}`),upd);
          continue;
        }
        if(restante<=0)break;
        const abono=Math.min(saldoK,restante);
        const nuevoSaldoK=Math.max(0,saldoK-abono);
        const yaPagoAnterior=o._yaPago||0;
        const updateData={saldoPendiente:nuevoSaldoK,_yaPago:yaPagoAnterior+abono};
        if(nuevoSaldoK===0)updateData._pagadoTotal=true;
        if(primerOrder){
          const histExist=o._historialPagos?(Array.isArray(o._historialPagos)?o._historialPagos:Object.values(o._historialPagos)):[];
          updateData._historialPagos=[...histExist,nuevoPagoDeuda];
          primerOrder=false;
        }
        if(DB.orders[k])await update(ref(db,`orders/${k}`),updateData);
        if(DB.deudoresDB?.[k])await update(ref(db,`deudores/${k}`),updateData);
        restante-=abono;
      }

      // Si saldó todo → marcar todos como cobrado
      if(esSaldado){
        for(const k of keys){
          // Solo si el pedido existe en /orders (si no, se creaba un registro vacío)
          if(DB.orders[k])await update(ref(db,`orders/${k}`),{status:'cobrado',paymentMethod:pmPrincipal,fromDeuda:true,cobradoAt:Date.now(),saldoPendiente:0,_pagadoTotal:true}).catch(()=>{});
          if(DB.deudoresDB?.[k])await update(ref(db,`deudores/${k}`),{status:'cobrado',paymentMethod:pmPrincipal,cobradoAt:Date.now(),saldoPendiente:0,_pagadoTotal:true});
        }
      }
      // Si pagó de más → generar crédito a favor
      if(exceso>0){
        const cli=findClienteByName(nombreDeudor);
        if(cli){
          const nuevoCredito=(cli.credito||0)+exceso;
          await update(ref(db,`clientes/${cli.key}`),{credito:nuevoCredito});
        }
        showNotif('order',`💚 Crédito generado`,`$${exceso.toLocaleString()} a favor de ${nombreDeudor}`);
      }
      // Registrar en caja — el monto completo cobrado (incluye exceso si lo hay)
      const noCaja=overlay.querySelector('#cobro-no-caja')?.checked||false;
      const hoy=new Date().toISOString().slice(0,10);
      const descLabel=descPct>0?` (-${descPct}%)`:'';
      if(!noCaja){
      if(payments.length===1){
        const pm=payments[0].pm;
        const concepto=`${esSaldado?'Deudor':'Pago parcial'}: ${nombreDeudor} · ${tableLabel} (${pmL[pm]||pm})${descLabel}${!esSaldado?` — quedan $${nuevoSaldo.toLocaleString()}`:''}${exceso>0?` · +$${exceso.toLocaleString()} crédito`:''}`;
        await push(ref(db,'caja'),{tipo:'venta',concepto,monto,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm,parcial:!esSaldado,descuento:descPct>0?Math.round(saldoMostrado*descPct/100):0,pct:descPct});
      } else {
        for(const p of payments){
          const montoP=Number(p.monto)||0;if(!montoP)continue;
          const concepto=`${esSaldado?'Deudor':'Pago parcial'}: ${nombreDeudor} · ${tableLabel} (${pmL[p.pm]||p.pm})${descLabel}${!esSaldado?` — quedan $${nuevoSaldo.toLocaleString()}`:''}${exceso>0?` · +$${exceso.toLocaleString()} crédito`:''}`;
          await push(ref(db,'caja'),{tipo:'venta',concepto,monto:montoP,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:p.pm,parcial:!esSaldado,descuento:descPct>0?Math.round(saldoMostrado*descPct/100):0,pct:descPct});
        }
      }
      } // fin if(!noCaja)
      render();
    });
    overlay.querySelector('#cobro-cancel')?.addEventListener('click',()=>overlay.remove());
  };
  renderOverlay();
};

window.cobrarDeudor=async key=>{
  if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
  const pm=await showPaymentChoiceModal(null);
  if(!pm)return;
  const o=DB.orders[key];if(!o)return;
  const total=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
  // Pasar el pedido a cobrado, conservando que vino de deuda
  await update(ref(db,`orders/${key}`),{status:'cobrado',paymentMethod:pm,fromDeuda:true,cobradoAt:Date.now()});
  // Registrar en caja
  if(total>0&&getCajaAbierta()){
    const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
    const table=DB.tables[o.tableId];
    const concepto=`Deudor: ${o.deudorNombre} ${o.deudorApellido} · ${table?table.label:o.tableId} (${pmL[pm]||pm})`;
    const hoy=new Date().toISOString().slice(0,10);
    await push(ref(db,'caja'),{tipo:'venta',concepto,monto:total,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm});
  }
  render();
};

// ── RATINGS TAB ───────────────────────────────────
function renderRatingsTab(){
  const allRated=Object.entries(DB.ratings).filter(([,r])=>r&&r.count>0);
  if(allRated.length===0)return`<div class="no-ratings"><div style="font-size:40px;margin-bottom:1rem">⭐</div><div style="font-size:16px;font-weight:500">Todavía no hay calificaciones</div></div>`;
  const sorted=[...allRated].sort((a,b)=>(b[1].total/b[1].count)-(a[1].total/a[1].count));
  const totalReviews=allRated.reduce((s,[,r])=>s+r.count,0);
  const globalAvg=allRated.reduce((s,[,r])=>s+r.total,0)/allRated.reduce((s,[,r])=>s+r.count,0);
  const medals=['🥇','🥈','🥉'];const medalCls=['gold','silver','bronze'];
  let h=`<div class="ratings-hero"><div class="card"><div class="card-title">Resumen general</div><div style="display:flex;align-items:baseline;gap:8px;margin-bottom:6px"><span style="font-size:36px;font-weight:600">${globalAvg.toFixed(1)}</span><div>${starsHtml(globalAvg,18)}</div></div><div style="font-size:13px;color:var(--muted)">${totalReviews} calificación${totalReviews!==1?'es':''}</div></div><div class="card"><div class="card-title">Top 3 platos</div>`;
  const dishes=Object.values(DB.dishes);
  sorted.slice(0,3).forEach(([name,r],i)=>{const avg=(r.total/r.count).toFixed(1);const d=dishes.find(x=>x.name===name);h+=`<div class="podium-item"><div class="podium-rank ${medalCls[i]}">${medals[i]}</div><div style="font-size:18px">${d?d.emoji:''}</div><div style="flex:1;font-size:13px;font-weight:500">${name}</div><div style="font-size:13px;font-weight:600;color:var(--warn)">${avg} ★</div></div>`;});
  h+=`</div></div>`;
  sorted.forEach(([name,r])=>{const avg=r.total/r.count;const d=dishes.find(x=>x.name===name);h+=`<div class="rating-row"><div style="font-size:24px;width:36px;text-align:center;flex-shrink:0">${d?d.emoji:'🍽️'}</div><div class="rating-info"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px"><div class="rating-name">${name}</div><div style="display:flex;align-items:center;gap:8px"><div class="stars-display">${starsHtml(avg,14)}</div><div style="font-size:20px;font-weight:600;min-width:36px;text-align:right">${avg.toFixed(1)}</div><div style="font-size:11px;color:var(--muted);min-width:52px;text-align:right">${r.count} voto${r.count!==1?'s':''}</div></div></div><div class="rating-bar-wrap"><div class="rating-bar" style="width:${(avg/5)*100}%"></div></div></div></div>`;});
  return h;
}

// ── HISTORY TAB ───────────────────────────────────
function renderHistoryTab(){
  const now=new Date();
  const todayStr=now.toLocaleDateString('es-AR');
  const yesterday=new Date(now);yesterday.setDate(yesterday.getDate()-1);
  const yesterdayStr=yesterday.toLocaleDateString('es-AR');
  const fmtDate=ts=>{if(!ts)return'';const d=new Date(ts);return d.toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit',year:'numeric'});};
  const fmtTime=ts=>{if(!ts)return'';const d=new Date(ts);return d.getHours().toString().padStart(2,'0')+':'+d.getMinutes().toString().padStart(2,'0');};

  // Pedidos cobrados normales — agrupar por mesa+persona+ventana de cobro (5 min)
  const ordersAll=Object.entries(DB.orders).map(([k,v])=>({...v,_key:k})).filter(o=>o.status==='cobrado'&&!o.fromDeuda);

  // Agrupar: misma mesa + misma persona + cobradoAt dentro de 5 minutos = mismo grupo
  const grupos={};
  ordersAll.forEach(o=>{
    const cobradoAt=o.cobradoAt||o.createdAt||0;
    const tId=o.tableId||'sinmesa';
    const pName=o.personName||'General';
    // Bucket de 5 minutos para agrupar cobros simultáneos
    const bucket=Math.floor(cobradoAt/300000);
    const gKey=`${tId}|${pName}|${bucket}`;
    if(!grupos[gKey])grupos[gKey]={tableId:tId,personName:pName,orderMode:o.orderMode,cobradoAt,orders:[],paymentMethod:o.paymentMethod,descuento:0,pct:o.pct||0,isKiosko:o.isKiosko||false,takenBy:o.takenBy||null};
    grupos[gKey].orders.push(o);
    if(cobradoAt>grupos[gKey].cobradoAt)grupos[gKey].cobradoAt=cobradoAt;
    if(o.paymentMethod&&o.paymentMethod!=='credito_cliente')grupos[gKey].paymentMethod=o.paymentMethod;
    // Solo tomar el descuento del order que lo tiene (no acumular — el descuento es del grupo entero)
    if((o.descuento||0)>0){grupos[gKey].descuento=o.descuento||0;grupos[gKey].pct=o.pct||0;}
  });

  // Deudas cobradas (sin agrupar — ya son una sola entrada)
  const deudoresCol=Object.entries(DB.orders)
    .map(([k,v])=>({...v,_key:k,_tipo:'deuda'}))
    .filter(o=>o.status==='cobrado'&&o.fromDeuda===true);

  // Construir lista unificada
  const gruposList=Object.values(grupos).map(g=>({...g,_tipo:'pedido',_ts:g.cobradoAt}));
  const deudList=deudoresCol.map(o=>({...o,_ts:o.cobradoAt||o.createdAt||0}));
  const all=[...gruposList,...deudList].sort((a,b)=>(b._ts||0)-(a._ts||0));

  const cobradoKeys=ordersAll.map(o=>o._key);

  const now2=new Date();
  const curMonthStr=`${now2.getFullYear()}-${String(now2.getMonth()+1).padStart(2,'0')}`;
  const prevMonth=new Date(now2.getFullYear(),now2.getMonth()-1,1);
  const prevMonthStr=`${prevMonth.getFullYear()}-${String(prevMonth.getMonth()+1).padStart(2,'0')}`;

  const fil=all.filter(o=>{
    const ts=o._ts||0;
    if(!ts)return C.historyFilter==='todos';
    const d=new Date(ts);
    const dStr=d.toLocaleDateString('es-AR');
    const mStr=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    if(C.historyFilter==='hoy')return dStr===todayStr;
    if(C.historyFilter==='ayer')return dStr===yesterdayStr;
    if(C.historyFilter==='mes')return mStr===curMonthStr;
    if(C.historyFilter==='mes_ant')return mStr===prevMonthStr;
    return true;
  });

  const totalFil=fil.reduce((s,g)=>{
    if(g._tipo==='deuda')return s+(g.items||[]).reduce((ss,i)=>ss+(i.finalPrice||i.price)*i.qty,0);
    return s+(g.orders||[]).reduce((gs,o)=>(o.items||[]).reduce((ss,i)=>ss+(i.finalPrice||i.price)*i.qty,gs),0)-(g.descuento||0);
  },0);

  let h=`<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:1rem">`;
  h+=`<div style="display:flex;gap:6px;flex-wrap:wrap">`;
  [['hoy','Hoy'],['ayer','Ayer'],['mes','Este mes'],['mes_ant','Mes anterior'],['todos','Todos']].forEach(([val,lbl])=>{
    const a=C.historyFilter===val;
    h+=`<button onclick="setHistFilter('${val}')" style="padding:5px 12px;border-radius:16px;font-size:13px;border:0.5px solid var(--border);cursor:pointer;font-family:inherit;background:${a?'var(--brand)':'var(--card)'};color:${a?'#fff':'var(--muted)'}">${lbl}</button>`;
  });
  h+=`</div>`;
  if(cobradoKeys.length>0){
    h+=`<button onclick="clearHistory()" style="padding:6px 14px;border-radius:8px;border:0.5px solid #fca5a5;background:#fff1f2;color:#b91c1c;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">🗑 Limpiar (${cobradoKeys.length})</button>`;
  }
  h+=`</div>`;
  if(fil.length>0){
    h+=`<div style="padding:10px 14px;background:var(--card);border:0.5px solid var(--border);border-radius:10px;margin-bottom:1rem;display:flex;justify-content:space-between;align-items:center">`;
    h+=`<span style="font-size:13px;color:var(--muted)">${fil.length} registro${fil.length!==1?'s':''}</span>`;
    h+=`<span style="font-size:16px;font-weight:700;color:var(--accent)">$${totalFil.toLocaleString()}</span>`;
    h+=`</div>`;
  }

  const pmLabels={efectivo:'💵 Efectivo',credito:'💳 Créd.',debito:'💳 Déb.',transferencia:'📱 Transfer.',mercadopago:'📱 Mercado Pago',credito_cliente:'💚 Crédito',mixto:'🔀 Mixto'};

  h+=`<div class="orders-list">`;
  if(fil.length===0)h+=`<div class="empty-state">No hay registros cobrados${C.historyFilter!=='todos'?' '+C.historyFilter:''}</div>`;

  fil.forEach(g=>{
    const ts=g._ts||0;
    const dateStr=ts?`${fmtDate(ts)} ${fmtTime(ts)}`:'';

    if(g._tipo==='deuda'){
      const total=(g.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
      const pm=g.paymentMethod;
      h+=`<div class="order-card" style="border-left:3px solid #dc2626">`;
      h+=`<div class="order-header"><div class="order-tname">${tableLabel(g.tableId)} <span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:#fee2e2;color:#b91c1c">💳 Deuda</span> <span style="font-size:13px;font-weight:500">${g.deudorNombre||''}</span></div><div class="order-time">${dateStr}</div></div>`;
      h+=`<div class="order-items-text">`;
      (g.items||[]).forEach(i=>{h+=`${i.qty}× <strong>${i.name}</strong>${i.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${i.selectedType}</span>`:''}<br>`;});
      h+=`</div>`;
      h+=`<div class="order-footer"><span class="status status-cobrado">Cobrado</span>`;
      if(pm)h+=`<span style="font-size:12px;color:var(--muted)">${pmLabels[pm]||pm}</span>`;
      h+=`<span style="font-weight:600;font-size:14px">$${total.toLocaleString()}</span></div></div>`;
    } else {
      // Grupo de pedidos cobrados
      const orders=g.orders||[];
      const totalBruto=orders.reduce((s,o)=>s+(o.items||[]).reduce((ss,i)=>ss+(i.finalPrice||i.price)*i.qty,0),0);
      const desc=g.descuento||0;const pct=g.pct||0;
      const totalFinal=totalBruto-desc;
      const pm=g.paymentMethod;
      const chip=g.isKiosko?`<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:#d1fae5;color:#065f46">🏪 Kiosko</span>`
        :g.orderMode==='individual'?`<span class="order-type-chip ot-individual">👤 ${g.personName}</span>`
        :`<span class="order-type-chip ot-general">👥 General</span>`;
      const waiterChip=g.takenBy?`<span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:2px 8px;border-radius:6px;font-weight:500">👩 ${g.takenBy}</span>`:'';
      h+=`<div class="order-card"><div class="order-header"><div class="order-tname">${g.isKiosko?chip:tableLabel(g.tableId)+' '+chip}${waiterChip}</div><div class="order-time">${dateStr}</div></div>`;
      h+=`<div class="order-items-text">`;
      // Mostrar todos los items agrupados
      const itemMap={};
      orders.forEach(o=>(o.items||[]).forEach(i=>{
        const k=i.name+(i.selectedType?'|'+i.selectedType:'');
        if(!itemMap[k])itemMap[k]={name:i.name,type:i.selectedType||null,qty:0,excl:i.excluded||[]};
        itemMap[k].qty+=i.qty;
      }));
      Object.values(itemMap).forEach(i=>{
        h+=`${i.qty}× <strong>${i.name}</strong>${i.type?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${i.type}</span>`:''}${i.excl.length>0?` <span class="removed-ing">sin: ${i.excl.join(', ')}</span>`:''}<br>`;
      });
      h+=`</div>`;
      if(desc>0)h+=`<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:12px;color:#059669"><span>Descuento ${pct}%</span><span>-$${desc.toLocaleString()}</span></div>`;
      h+=`<div class="order-footer"><span class="status status-cobrado">Cobrado</span>`;
      if(pm)h+=`<span style="font-size:12px;color:var(--muted)">${pmLabels[pm]||pm}</span>`;
      h+=`<span style="font-weight:600;font-size:14px">$${totalFinal.toLocaleString()}</span></div></div>`;
    }
  });
  return h+`</div>`;
}

// ─── ADMIN ACTIONS ────────────────────────────────
window.uF=(type,field,val)=>{
  const o=type==='dish'?(C.editingDish||C.newDish):(C.editingTable||C.newTable);
  if(field==='stock'){
    // Guardar como string para no interrumpir el tipeo
    o[field]=val===''||val==null?null:val;
    // Re-render solo si el badge cambia de bucket (0, <=5, >5)
    const num=val===''||val==null?null:Number(val);
    const prev=C._prevStock;
    const bucket=n=>n===null?'null':n===0?'zero':n<=5?'low':'ok';
    if(bucket(prev)!==bucket(num)){render();}
    C._prevStock=num;
    return;
  }
  if(field==='alertAt'){
    o[field]=val===''||val==null?null:val;
    return;
  }
  o[field]=(field==='price'||field==='capacity'||field==='promoDiscount')?Number(val):val;
  // when toggling 2x1, clear discount and re-render
  if(type==='dish'&&field==='is2x1'){
    if(val)o.promoDiscount=0; // activar 2x1 limpia el descuento
    render();return;
  }
  // only re-render on category change (dropdown); for typed fields update preview inline
  if(type==='dish'&&field==='cat'){
    // Si la categoría tiene directStock, activar stock automáticamente
    const cats=getCats();
    const selCat=cats.find(c=>c._key===val);
    if(selCat&&selCat.directStock&&(o.stock===null||o.stock==='')){
      o.stock=0;
    }
    render();return;
  }
  if(type==='dish'&&(field==='price'||field==='promoDiscount')){
    // Si 2x1 activo, re-renderizar para actualizar el preview
    if(o.is2x1){render();return;}
    updateDiscountPreview();
  }
};

function updateDiscountPreview(){
  const f=C.editingDish||C.newDish;
  const cats=getCats();
  const selCat=cats.find(c=>c._key===f.cat);
  const isPromo=selCat&&selCat.isPromo;
  const el=document.getElementById('discount-preview');
  if(!el)return;
  if(isPromo&&f.promoDiscount>0&&f.price){
    const fp=Math.round(Number(f.price)*(1-Number(f.promoDiscount)/100));
    el.innerHTML=`<span style="color:var(--muted)">Normal:</span><span style="text-decoration:line-through;color:var(--muted)">$${Number(f.price).toLocaleString()}</span><span>→</span><span style="font-size:11px;font-weight:600;color:#c2410c;background:#fff7ed;border:0.5px solid #fed7aa;border-radius:4px;padding:1px 6px">-${f.promoDiscount}%</span><strong style="color:var(--accent)">$${fp.toLocaleString()}</strong>`;
  } else {
    el.innerHTML='<div style="font-size:12px;color:#92400e">Ingresá precio y descuento.</div>';
  }
}
const renderOrModal=()=>{if(window._renderDishAdvBody&&document.getElementById('dish-adv-overlay'))window._renderDishAdvBody();else render();};
window.toggleCustomizable=val=>{const f=C.editingDish||C.newDish;f.customizable=val;if(!f.ingredients)f.ingredients=[];renderOrModal();};
window.toggleHasTypes=val=>{const f=C.editingDish||C.newDish;f.hasTypes=val;if(!f.types)f.types=[];if(!val)f.types=[];renderOrModal();};
window.addType=()=>{
  const inp=document.getElementById('type-input');
  const val=(inp?inp.value:C.newTypeInput).trim();
  if(!val)return;
  const f=C.editingDish||C.newDish;
  if(!f.types)f.types=[];
  val.split(',').map(v=>v.trim()).filter(Boolean).forEach(v=>{
    const exists=f.types.some(t=>(typeof t==='string'?t:t.name)===v);
    if(!exists) f.types.push({name:v,priceMode:'base',priceExtra:0,priceVal:0});
  });
  C.newTypeInput='';
  renderOrModal();
};
window.removeType=idx=>{const f=C.editingDish||C.newDish;f.types.splice(idx,1);renderOrModal();};
window.updateTypePrice=(idx,field,val)=>{
  const f=C.editingDish||C.newDish;
  if(!f.types||!f.types[idx])return;
  // Migrate string to object if needed
  if(typeof f.types[idx]==='string') f.types[idx]={name:f.types[idx],priceMode:'base',priceExtra:0,priceVal:0};
  if(field==='mode'){
    f.types[idx].priceMode=val;
    renderOrModal(); // re-render to show/hide price input
  } else {
    const n=Number(val)||0;
    f.types[idx].priceExtra=n;
    f.types[idx].priceVal=n;
  }
};
window.updateTypeStock=(idx,val)=>{
  const f=C.editingDish||C.newDish;
  if(!f.types||!f.types[idx])return;
  if(typeof f.types[idx]==='string') f.types[idx]={name:f.types[idx],priceMode:'base',priceExtra:0,priceVal:0};
  f.types[idx].stock=val===''||val==null?null:Math.max(0,Number(val));
};
window.updateTypeStockDirect=async(dishId,typeIdx,val)=>{
  const dish=DB.dishes[dishId];
  if(!dish||!dish.types||!dish.types[typeIdx])return;
  const updatedTypes=[...dish.types];
  if(typeof updatedTypes[typeIdx]==='string')updatedTypes[typeIdx]={name:updatedTypes[typeIdx],priceMode:'base'};
  updatedTypes[typeIdx]={...updatedTypes[typeIdx],stock:val===''||val==null?null:Math.max(0,Number(val))};
  await update(ref(db,`dishes/${dishId}`),{types:updatedTypes});
};
window.toggleTypeBc=idx=>{if(!C._typeBcOpen)C._typeBcOpen={};C._typeBcOpen[idx]=!C._typeBcOpen[idx];renderOrModal();};
window.addTypeBarcode=idx=>{
  const inp=document.getElementById('type-bc-'+idx);if(!inp||!inp.value.trim())return;
  const f=C.editingDish||C.newDish;if(!f.types||!f.types[idx])return;
  if(typeof f.types[idx]==='string')f.types[idx]={name:f.types[idx],priceMode:'base'};
  if(!f.types[idx].barcodes)f.types[idx].barcodes=[];
  const bc=inp.value.trim();
  if(!f.types[idx].barcodes.includes(bc))f.types[idx].barcodes.push(bc);
  inp.value='';renderOrModal();
};
window.removeTypeBarcode=(typeIdx,bcIdx)=>{
  const f=C.editingDish||C.newDish;if(!f.types||!f.types[typeIdx])return;
  if(f.types[typeIdx].barcodes)f.types[typeIdx].barcodes.splice(bcIdx,1);
  renderOrModal();
};
window.addIngredient=()=>{const inp=document.getElementById('ing-input');const val=(inp?inp.value:C.newIngInput).trim();if(!val)return;const f=C.editingDish||C.newDish;if(!f.ingredients)f.ingredients=[];val.split(',').map(v=>v.trim()).filter(Boolean).forEach(v=>{if(!f.ingredients.includes(v))f.ingredients.push(v);});C.newIngInput='';renderOrModal();};
window.removeIngredient=idx=>{const f=C.editingDish||C.newDish;f.ingredients.splice(idx,1);renderOrModal();};
window.addDish=()=>{
  const d=C.newDish;
  // Leer stock del DOM por si no hubo render
  const stockInp=document.getElementById('dish-stock-inp');
  if(stockInp&&stockInp.value!=='')d.stock=stockInp.value;
  if(!d.name||((!d.price&&d.price!==0&&d.price!=='0')&&!d.isMitadMitad)){alert('Completá nombre y precio');return;}
  if(d.stock!=null&&d.stock!==''&&(d.alertAt===''||d.alertAt==null)){alert('Ingresá el valor de alerta de stock');return;}
  const cats=getCats();
  const validCat=cats.find(c=>c._key===d.cat);
  if(!validCat&&cats.length>0)d.cat=cats[0]._key;
  push(ref(db,'dishes'),{...d,ingredients:d.ingredients||[],types:d.types||[],hasTypes:d.hasTypes||false,is2x1:d.is2x1===true,promoDiscount:d.promoDiscount||0,unavailable:false,stock:d.stock!=null&&d.stock!==''?Number(d.stock):null,alertAt:d.alertAt!=null&&d.alertAt!==''?Number(d.alertAt):null,recipe:d.recipe||[]});
  C.newDish={name:'',desc:'',price:'',cat:cats.length>0?cats[0]._key:'',emoji:'🍽️',customizable:false,ingredients:[],types:[],hasTypes:false,promoDiscount:0,is2x1:false};
  C.newIngInput='';render();
};
window.cancelDishForm=()=>{C.editingDish=null;C._showDishForm=false;render();};
window.cancelCafForm=()=>{C.editingCafItem=null;C._showCafForm=false;render();};
window.cancelKioskoForm=()=>{C.editingKioskItem=null;C._showKioskoForm=false;render();};
window.editDish=key=>{C.editingDish={...DB.dishes[key],_key:key,ingredients:[...(DB.dishes[key].ingredients||[])]};C._showDishForm=true;render();};
window.editCafItem=key=>{C.editingCafItem={...DB.cafeteriaItems[key],_key:key,ingredients:[...(DB.cafeteriaItems[key].ingredients||[])]};C._showCafForm=true;render();};
window.editKioskItem=key=>{C.editingKioskItem={...DB.kioskItems[key],_key:key};C._showKioskoForm=true;render();};
window._startNewDish=()=>{C._showDishForm=true;C.editingDish=null;render();setTimeout(()=>document.querySelector('.dishes-form-panel input,.dish-form-sheet input')?.focus(),50);};
window._startNewCafItem=()=>{C._showCafForm=true;C.editingCafItem=null;render();setTimeout(()=>document.querySelector('.dishes-form-panel input,.dish-form-sheet input')?.focus(),50);};
window._startNewKioskoItem=()=>{C._showKioskoForm=true;C.editingKioskItem=null;render();setTimeout(()=>document.querySelector('.dishes-form-panel input,.dish-form-sheet input')?.focus(),50);};
window.saveEditDish=()=>{
  const stockInp=document.getElementById('dish-stock-inp');
  if(stockInp&&stockInp.value!=='')C.editingDish.stock=stockInp.value;
  const {_key,...data}=C.editingDish;
  if(data.stock!=null&&data.stock!==''&&(data.alertAt===''||data.alertAt==null)){alert('Ingresá el valor de alerta de stock');return;}
  set(ref(db,`dishes/${_key}`),{...data,is2x1:data.is2x1===true,promoDiscount:data.promoDiscount||0,stock:data.stock!=null&&data.stock!==''?Number(data.stock):null,alertAt:data.alertAt!=null&&data.alertAt!==''?Number(data.alertAt):null,recipe:data.recipe||[]});
  C.editingDish=null;render();
};
window.deleteDish=key=>{if(confirm('¿Eliminar este plato?'))remove(ref(db,`dishes/${key}`));};
window.dishMoveUp=async(key,catId)=>{
  const catDishes=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(d=>d.cat===catId).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
  const idx=catDishes.findIndex(d=>d._key===key);
  if(idx<=0)return;
  // Normalize all sortOrders first to avoid gaps/duplicates
  const updates={};
  catDishes.forEach((d,i)=>{updates[`dishes/${d._key}/sortOrder`]=i;});
  // Then swap idx and idx-1
  updates[`dishes/${catDishes[idx]._key}/sortOrder`]=idx-1;
  updates[`dishes/${catDishes[idx-1]._key}/sortOrder`]=idx;
  await update(ref(db),updates);
};
window.dishMoveDown=async(key,catId)=>{
  const catDishes=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(d=>d.cat===catId).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
  const idx=catDishes.findIndex(d=>d._key===key);
  if(idx>=catDishes.length-1)return;
  // Normalize all sortOrders first
  const updates={};
  catDishes.forEach((d,i)=>{updates[`dishes/${d._key}/sortOrder`]=i;});
  // Then swap idx and idx+1
  updates[`dishes/${catDishes[idx]._key}/sortOrder`]=idx+1;
  updates[`dishes/${catDishes[idx+1]._key}/sortOrder`]=idx;
  await update(ref(db),updates);
};
window.addTable=()=>{const t=C.newTable;if(!t.label){alert('Ingresá un nombre');return;}push(ref(db,'tables'),{...t});C.newTable={label:'',capacity:''};render();};
window.editTable=key=>{C.editingTable={...DB.tables[key],_key:key};render();};
window.saveEditTable=()=>{const {_key,...data}=C.editingTable;set(ref(db,`tables/${_key}`),data);C.editingTable=null;render();};
window.cancelEditTable=()=>{C.editingTable=null;render();};
window.deleteTable=key=>{if(tableOccupied(key)){alert('Mesa con pedidos activos');return;}if(confirm('¿Eliminar?'))remove(ref(db,`tables/${key}`));};
// ── GLOBAL HELPERS for inline onclick ─────────────
window.setDishSubTab=tab=>{C.dishSubTab=tab;render();};
window.toggleDishSection=name=>{if(!C.dishSections)C.dishSections={};C.dishSections[name]=!C.dishSections[name];render();};

window.openDishAdvModal=()=>{
  const f=C.editingDish||C.newDish;if(!f)return;
  const allDishIngs=Object.entries(DB.ingredients||{}).map(([k,v])=>({...v,_key:k}));
  const cats=getCats();
  const selCat=cats.find(c=>c._key===f.cat)||cats.find(c=>c.isPromo);
  const isPromo=selCat&&selCat.isPromo;

  const overlay=document.createElement('div');
  overlay.id='dish-adv-overlay';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
  overlay.innerHTML=`<div style="background:var(--card);border-radius:16px;width:100%;max-width:620px;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.3);overflow:hidden">
    <div style="padding:16px 20px;border-bottom:0.5px solid var(--border);display:flex;align-items:center;justify-content:space-between;flex-shrink:0">
      <div style="font-size:16px;font-weight:600">⚙️ Avanzado — ${f.name||'Plato'}</div>
      <button onclick="document.getElementById('dish-adv-overlay').remove();window._renderDishAdvBody=null" style="border:none;background:none;font-size:22px;cursor:pointer;color:var(--muted);line-height:1">✕</button>
    </div>
    <div id="dish-adv-modal-body" style="overflow-y:auto;flex:1"></div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay){overlay.remove();window._renderDishAdvBody=null;}});

  window._renderDishAdvBody=()=>{
    const f2=C.editingDish||C.newDish;if(!f2)return;
    const sec2=C.dishSections||{};
    const ings2=f2.ingredients||[];
    const types2=f2.types||[];
    const isMM2=f2.isMitadMitad||false;
    const recipe2=f2.recipe||[];
    let b='';

    // Barcode
    b+='<div style="padding:14px 20px;border-bottom:0.5px solid var(--border)">';
    b+='<div class="form-group" style="margin-bottom:0"><label>🔍 Código de barras <span style="font-weight:400;color:var(--muted)">(opcional)</span></label>';
    b+='<input placeholder="Escaneá o escribí el código" value="'+(f2.barcode||'')+'" oninput="uF(\'dish\',\'barcode\',this.value)" style="font-family:monospace"></div></div>';

    // Promo
    if(isPromo){
      const openPromo=sec2.promo!==false;
      b+='<div style="padding:14px 20px;border-bottom:0.5px solid var(--border)">';
      b+='<div class="form-section-header" onclick="toggleDishSection(\'promo\');window._renderDishAdvBody&&window._renderDishAdvBody()" style="padding:0;margin-bottom:'+(openPromo?'10':'0')+'px"><span>🔥 Promo del día</span><span>'+(openPromo?'▲':'▼')+'</span></div>';
      if(openPromo){
        b+='<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><label class="toggle-switch"><input type="checkbox" '+(f2.is2x1?'checked':'')+' onchange="uF(\'dish\',\'is2x1\',this.checked);window._renderDishAdvBody&&window._renderDishAdvBody()"><span class="toggle-slider"></span></label><span style="font-size:13px;font-weight:500;color:#92400e">Promoción 2x1</span></div>';
        if(!f2.is2x1)b+='<div class="form-group" style="margin-bottom:0"><label style="color:#92400e">Descuento (%)</label><input type="number" min="0" max="99" placeholder="Ej: 20" value="'+(f2.promoDiscount||'')+'" oninput="uF(\'dish\',\'promoDiscount\',this.value)" style="border-color:#fed7aa"></div>';
      }
      b+='</div>';
    }

    // Tipos
    const openTipos=sec2.tipos||false;
    b+='<div style="padding:14px 20px;border-bottom:0.5px solid var(--border)">';
    b+='<div class="form-section-header" onclick="toggleDishSection(\'tipos\');window._renderDishAdvBody&&window._renderDishAdvBody()" style="padding:0;margin-bottom:'+(openTipos?'10':'0')+'px">';
    b+='<span>↕ Tipos / variantes'+(types2.length>0?' <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 7px;border-radius:10px">'+types2.length+'</span>':'')+'</span><span>'+(openTipos?'▲':'▼')+'</span></div>';
    if(openTipos){
      if(!f2.hasTypes){
        b+='<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px"><span style="font-size:12px;color:var(--muted)">El comensal debe elegir uno</span><label class="toggle-switch"><input type="checkbox" onchange="toggleHasTypes(this.checked);window._renderDishAdvBody&&window._renderDishAdvBody()"><span class="toggle-slider"></span></label></div>';
      } else {
        b+='<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px"><span style="font-size:12px;color:var(--muted)">Activo</span><label class="toggle-switch"><input type="checkbox" checked onchange="toggleHasTypes(this.checked);window._renderDishAdvBody&&window._renderDishAdvBody()"><span class="toggle-slider"></span></label></div>';
        if(types2.length===0){b+='<div style="font-size:12px;color:var(--muted);margin-bottom:8px">Sin tipos aún</div>';}
        else{
          b+='<div style="display:flex;flex-direction:column;gap:8px;margin-bottom:8px">';
          types2.forEach((t,i)=>{
            const tname=typeof t==="string"?t:t.name;const pm=typeof t==="object"?t.priceMode:"base";
            const pval=typeof t==="object"?(pm==="total"?t.priceVal:t.priceExtra)||"":"";
            const tstock=typeof t==="object"&&t.stock!=null?t.stock:"";
            const tbarcodes=typeof t==="object"&&t.barcodes&&t.barcodes.length>0?t.barcodes:(typeof t==="object"&&t.barcode?[t.barcode]:[]);
            const bcOpen=(C._typeBcOpen||{})[i];
            b+='<div style="background:var(--bg);border-radius:8px;border:0.5px solid var(--border);overflow:hidden">';
            b+='<div style="display:flex;align-items:center;gap:6px;padding:6px 10px"><span style="flex:1;font-size:13px;font-weight:500">'+tname+'</span>';
            b+='<select onchange="updateTypePrice('+i+',\'mode\',this.value);window._renderDishAdvBody&&window._renderDishAdvBody()" style="font-size:11px;padding:3px 6px;border:0.5px solid var(--border);border-radius:5px;font-family:inherit;background:var(--card)"><option value="base"'+(pm==="base"?" selected":"")+'>Precio base</option><option value="extra"'+(pm==="extra"?" selected":"")+'>+ Extra</option><option value="total"'+(pm==="total"?" selected":"")+'>Precio total</option></select>';
            if(pm!=="base")b+='<input type="number" min="0" placeholder="$" value="'+pval+'" oninput="updateTypePrice('+i+',\'val\',this.value)" style="width:70px;font-size:12px;padding:3px 6px;border:0.5px solid var(--border);border-radius:5px;font-family:inherit">';
            b+='<input type="number" min="0" placeholder="Stock" value="'+tstock+'" oninput="updateTypeStock('+i+',this.value)" style="width:60px;font-size:12px;padding:3px 6px;border:0.5px solid var(--border);border-radius:5px;font-family:inherit">';
            b+='<button onclick="toggleTypeBc('+i+');window._renderDishAdvBody&&window._renderDishAdvBody()" style="width:26px;height:26px;border-radius:5px;border:0.5px solid var(--border);background:'+(bcOpen?'var(--brand)':'var(--card)')+';color:'+(bcOpen?'#fff':'var(--muted)')+';font-size:13px;cursor:pointer;line-height:1">🔍</button>';
            b+='<button onclick="removeType('+i+');window._renderDishAdvBody&&window._renderDishAdvBody()" style="width:20px;height:20px;border-radius:50%;border:none;background:#fee2e2;color:#b91c1c;font-size:12px;cursor:pointer;line-height:1">×</button></div>';
            if(bcOpen){
              b+='<div style="padding:8px 10px;border-top:0.5px solid var(--border);background:var(--card)">';
              if(tbarcodes.length>0){b+='<div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px">';tbarcodes.forEach((bc,bi)=>{b+='<div style="display:flex;align-items:center;gap:4px;background:var(--bg);border:0.5px solid var(--border);border-radius:6px;padding:3px 8px;font-family:monospace;font-size:12px">'+bc+'<button onclick="removeTypeBarcode('+i+','+bi+');window._renderDishAdvBody&&window._renderDishAdvBody()" style="border:none;background:none;color:#b91c1c;cursor:pointer;font-size:12px;line-height:1;margin-left:2px">✕</button></div>';});b+='</div>';}
              else{b+='<div style="font-size:12px;color:var(--muted);margin-bottom:6px">Sin códigos</div>';}
              b+='<div style="display:flex;gap:6px"><input id="type-bc-'+i+'" placeholder="Escaneá o escribí" style="flex:1;padding:4px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:monospace;font-size:12px" onkeydown="if(event.key===\'Enter\'){addTypeBarcode('+i+');window._renderDishAdvBody&&window._renderDishAdvBody();event.preventDefault();}"><button onclick="addTypeBarcode('+i+');window._renderDishAdvBody&&window._renderDishAdvBody()" style="padding:4px 10px;border-radius:6px;border:0.5px solid var(--brand);color:var(--brand);background:transparent;font-size:12px;cursor:pointer;font-family:inherit">+ Agregar</button></div>';
              b+='</div>';
            }
            b+='</div>';
          });
          b+='</div>';
        }
        b+='<div class="ing-add-row"><input id="type-input" placeholder="Ej: Pollo, Carne..." value="'+(C.newTypeInput||'')+'"><button class="btn btn-primary btn-sm" onclick="addType();window._renderDishAdvBody&&window._renderDishAdvBody()">+ Agregar</button></div>';
      }
    }
    b+='</div>';

    // Mitad y Mitad
    const openMitad=sec2.mitad||false;
    b+='<div style="padding:14px 20px;border-bottom:0.5px solid var(--border)">';
    b+='<div class="form-section-header" onclick="toggleDishSection(\'mitad\');window._renderDishAdvBody&&window._renderDishAdvBody()" style="padding:0;margin-bottom:'+(openMitad?'10':'0')+'px">';
    b+='<span>🍕 Mitad y Mitad'+(isMM2?' <span style="font-size:11px;background:#fce7f3;color:#be185d;padding:1px 7px;border-radius:10px">Activo</span>':'')+'</span><span>'+(openMitad?'▲':'▼')+'</span></div>';
    if(openMitad){
      b+='<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px"><span style="font-size:12px;color:var(--muted)">El cliente elige 2 mitades</span><label class="toggle-switch"><input type="checkbox" '+(isMM2?'checked':'')+' onchange="uF(\'dish\',\'isMitadMitad\',this.checked);window._renderDishAdvBody&&window._renderDishAdvBody()"><span class="toggle-slider"></span></label></div>';
      if(isMM2){
        const allCats2=getCats();
        b+='<div class="form-group" style="margin-bottom:0"><label>Categoría de opciones</label><select onchange="uF(\'dish\',\'mitadMitadCat\',this.value)"><option value="">— Elegí una categoría —</option>';
        allCats2.forEach(c=>{b+='<option value="'+c._key+'"'+(f2.mitadMitadCat===c._key?' selected':'')+'>'+c.icon+' '+c.label+'</option>';});
        b+='</select></div>';
      }
    }
    b+='</div>';

    // Promo con slots
    const openPromoSlots=sec2.promoSlots||false;
    const isPS=f2.isPromoSlots||false;
    const pSlots=f2.promoSlots||[];
    b+='<div style="padding:14px 20px;border-bottom:0.5px solid var(--border)">';
    b+='<div class="form-section-header" onclick="toggleDishSection(\'promoSlots\');window._renderDishAdvBody&&window._renderDishAdvBody()" style="padding:0;margin-bottom:'+(openPromoSlots?'10':'0')+'px">';
    b+='<span>🎁 Promo con elección'+(isPS?' <span style="font-size:11px;background:#fce7f3;color:#be185d;padding:1px 7px;border-radius:10px">Activo</span>':'')+'</span><span>'+(openPromoSlots?'▲':'▼')+'</span></div>';
    if(openPromoSlots){
      b+='<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px"><span style="font-size:12px;color:var(--muted)">El cliente elige ítems de categorías</span><label class="toggle-switch"><input type="checkbox" '+(isPS?'checked':'')+' onchange="uF(\'dish\',\'isPromoSlots\',this.checked);window._renderDishAdvBody&&window._renderDishAdvBody()"><span class="toggle-slider"></span></label></div>';
      if(isPS){
        const allCatsPS=getCats();
        if(pSlots.length>0){
          b+='<div style="display:flex;flex-direction:column;gap:10px;margin-bottom:10px">';
          pSlots.forEach((slot,si)=>{
            const slotCat=allCatsPS.find(c=>c._key===slot.cat);
            const slotDishes=slot.cat?Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(d=>d.cat===slot.cat&&!d.unavailable).sort((a,b)=>a.name.localeCompare(b.name,'es')):[];
            const selectedItems=slot.items||[]; // [] = todos
            b+=`<div style="background:var(--bg);border-radius:8px;border:0.5px solid var(--border);overflow:hidden">`;
            b+=`<div style="display:flex;align-items:center;gap:8px;padding:8px 12px">
              <input type="number" min="1" max="20" value="${slot.qty||1}" onchange="updatePromoSlot(${si},'qty',Number(this.value))" style="width:50px;padding:4px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:13px;text-align:center">
              <select onchange="updatePromoSlot(${si},'cat',this.value);updatePromoSlot(${si},'items',[])" style="flex:1;padding:4px 8px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:13px">
                <option value="">— Categoría —</option>
                ${allCatsPS.map(c=>`<option value="${c._key}"${slot.cat===c._key?' selected':''}>${c.icon} ${c.label}</option>`).join('')}
              </select>
              <button onclick="removePromoSlot(${si})" style="width:24px;height:24px;border-radius:50%;border:none;background:#fee2e2;color:#b91c1c;font-size:14px;cursor:pointer;line-height:1;flex-shrink:0">×</button>
            </div>`;
            if(slotDishes.length>0){
              const allSelected=selectedItems.length===0;
              b+=`<div style="padding:6px 12px 10px;border-top:0.5px solid var(--border)">`;
              b+=`<div style="font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px;text-transform:uppercase;letter-spacing:.04em">Aplica a</div>`;
              b+=`<div style="display:flex;flex-wrap:wrap;gap:5px">`;
              b+=`<button onclick="updatePromoSlot(${si},'items',[])" style="padding:3px 10px;border-radius:20px;border:1.5px solid ${allSelected?'var(--brand)':'var(--border)'};background:${allSelected?'#f0f7ff':'var(--card)'};color:${allSelected?'var(--brand)':'var(--muted)'};font-size:12px;font-weight:${allSelected?600:400};cursor:pointer;font-family:inherit">Todos</button>`;
              slotDishes.forEach(d=>{
                const sel=selectedItems.includes(d._key);
                b+=`<button onclick="togglePromoSlotItem(${si},'${d._key}')" style="padding:3px 10px;border-radius:20px;border:1.5px solid ${sel?'var(--brand)':'var(--border)'};background:${sel?'#f0f7ff':'var(--card)'};color:${sel?'var(--brand)':'var(--text)'};font-size:12px;font-weight:${sel?600:400};cursor:pointer;font-family:inherit">${d.name}</button>`;
              });
              b+=`</div></div>`;
            }
            b+=`</div>`;
          });
          b+='</div>';
        }
        b+='<button onclick="addPromoSlot()" style="width:100%;padding:7px;border-radius:8px;border:0.5px solid var(--brand);background:transparent;color:var(--brand);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Agregar grupo</button>';
      }
    }
    b+='</div>';
    const openIngs=sec2.ings||false;
    b+='<div style="padding:14px 20px;border-bottom:0.5px solid var(--border)">';
    b+='<div class="form-section-header" onclick="toggleDishSection(\'ings\');window._renderDishAdvBody&&window._renderDishAdvBody()" style="padding:0;margin-bottom:'+(openIngs?'10':'0')+'px">';
    b+='<span>🧩 Personalización'+(ings2.length>0?' <span style="font-size:11px;background:#ede9fe;color:#5b21b6;padding:1px 7px;border-radius:10px">'+ings2.length+' ing.</span>':'')+'</span><span>'+(openIngs?'▲':'▼')+'</span></div>';
    if(openIngs){
      if(!f2.customizable){b+='<div style="display:flex;align-items:center;justify-content:space-between"><span style="font-size:12px;color:var(--muted)">Comensal puede destildar ingredientes</span><label class="toggle-switch"><input type="checkbox" onchange="toggleCustomizable(this.checked);window._renderDishAdvBody&&window._renderDishAdvBody()"><span class="toggle-slider"></span></label></div>';}
      else{
        b+='<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px"><span style="font-size:12px;color:var(--muted)">Activo</span><label class="toggle-switch"><input type="checkbox" checked onchange="toggleCustomizable(this.checked);window._renderDishAdvBody&&window._renderDishAdvBody()"><span class="toggle-slider"></span></label></div>';
        b+='<div class="ing-list">'+ings2.map((ing,i)=>'<div class="ing-chip">'+ing+'<button class="ing-chip-remove" onclick="removeIngredient('+i+');window._renderDishAdvBody&&window._renderDishAdvBody()">×</button></div>').join('')+(ings2.length===0?'<span style="font-size:12px;color:var(--muted)">Sin ingredientes</span>':'')+'</div>';
        b+='<div class="ing-add-row"><input id="ing-input" placeholder="Ej: Cebolla, Tomate..." value="'+C.newIngInput+'"><button class="btn btn-primary btn-sm" onclick="addIngredient();window._renderDishAdvBody&&window._renderDishAdvBody()">+ Agregar</button></div>';
      }
    }
    b+='</div>';

    // Receta
    if(allDishIngs.length>0){
      const openReceta=sec2.receta||false;
      b+='<div style="padding:14px 20px">';
      b+='<div class="form-section-header" onclick="toggleDishSection(\'receta\');window._renderDishAdvBody&&window._renderDishAdvBody()" style="padding:0;margin-bottom:'+(openReceta?'10':'0')+'px">';
      b+='<span>🧾 Receta'+(recipe2.length>0?' <span style="font-size:11px;background:#d1fae5;color:#065f46;padding:1px 7px;border-radius:10px">'+recipe2.length+' ing.</span>':'')+'</span><span>'+(openReceta?'▲':'▼')+'</span></div>';
      if(openReceta){
        if(recipe2.length>0){
          b+='<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:8px">';
          recipe2.forEach((r,ri)=>{const ing=DB.ingredients[r.ingredientId];if(!ing)return;b+='<div style="display:flex;align-items:center;gap:6px;padding:4px 6px;background:var(--bg);border-radius:6px;border:0.5px solid var(--border)"><span style="flex:1;font-size:12px;font-weight:500">'+ing.name+'</span><input type="number" min="0.1" step="0.1" value="'+r.qty+'" oninput="updateRecipeQty('+ri+',this.value,\'dish\')" style="width:60px;padding:3px 6px;border:0.5px solid var(--border);border-radius:5px;font-family:inherit;font-size:12px"><span style="font-size:11px;color:var(--muted);min-width:16px">'+ing.unit+'</span><button onclick="removeFromRecipe('+ri+',\'dish\');window._renderDishAdvBody&&window._renderDishAdvBody()" style="width:22px;height:22px;border-radius:50%;border:1px solid #fca5a5;background:#fff1f2;color:#b91c1c;cursor:pointer;font-size:12px">✕</button></div>';});
          b+='</div>';
        }
        b+='<select onchange="addToRecipe(this.value,\'dish\');this.value=\'\';window._renderDishAdvBody&&window._renderDishAdvBody()" style="width:100%;padding:6px 10px;border:0.5px solid var(--border);border-radius:6px;font-family:inherit;font-size:12px;background:var(--bg)"><option value="">+ Agregar ingrediente...</option>';
        allDishIngs.filter(ing=>!recipe2.some(r=>r.ingredientId===ing._key)).forEach(ing=>{b+='<option value="'+ing._key+'">'+ing.name+' ('+(ing.stock||0)+' '+ing.unit+')</option>';});
        b+='</select>';
      }
      b+='</div>';
    }

    const el=document.getElementById('dish-adv-modal-body');
    if(el){el.innerHTML=b;const ingInp=document.getElementById('ing-input');if(ingInp)ingInp.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addIngredient();window._renderDishAdvBody&&window._renderDishAdvBody();}});}
  };
  window._renderDishAdvBody();
};
window.setCustomerNameInput=val=>{C.customerNameInput=val;};
window.goToModeChoice=()=>{C.customerStep='modeChoice';render();};

window.dismissAlert=key=>update(ref(db,`alerts/${key}`),{status:'dismissed'});
// ── PEDIDO MANUAL (ADMIN) ─────────────────────────
window.addOrderToIndividual=(tableId,personName)=>{
  C.manualOrder={tableId,orderMode:'individual',personName,items:[]};
  C.manualOrderSearch='';C.manualOrderPicker=null;
  render();
  setTimeout(()=>document.getElementById('manual-search')?.focus(),100);
};
window.addOrderToGeneral=(tableId)=>{
  C.manualOrder={tableId,orderMode:'general',personName:'',items:[]};
  C.manualOrderSearch='';C.manualOrderPicker=null;
  render();
  setTimeout(()=>document.getElementById('manual-search')?.focus(),100);
};
window.startManualOrder=()=>{
  if(C.manualOrder){C.manualOrder=null;}
  else{
    const tables=Object.entries(DB.tables).map(([k])=>k);
    C.manualOrder={tableId:'',orderMode:'general',personName:'',items:[]};
    C.manualOrderSearch='';
    C.manualOrderPicker=null; // {key, src, selectedType, excluded}
  }
  render();
};
window.cancelManualOrder=()=>{clearManualOrder();};
function clearManualOrder(){
  const fromWaiter=C.manualOrder&&C.manualOrder._fromWaiter;
  C.manualOrder=null;C.manualOrderSearch='';C.manualOrderPicker=null;
  if(fromWaiter){C.mode='waiter';C.waiterStep='mesas';}
  render();
}
window.updateManualOrder=(field,val)=>{if(!C.manualOrder)return;C.manualOrder[field]=val;render();};
window.manualNombreInput=val=>{
  if(C.manualOrder)C.manualOrder.personName=val;
  // Actualizar botones en tiempo real sin re-render completo
  const hasItems=(C.manualOrder?.items||[]).length>0;
  const canConfirm=hasItems&&val.trim().length>0;
  ['manual-confirm-btn','manual-cobrar-btn','manual-deudor-btn'].forEach(id=>{
    const btn=document.getElementById(id);
    if(!btn)return;
    btn.disabled=!canConfirm;
    btn.style.opacity=canConfirm?'1':'0.4';
    btn.style.cursor=canConfirm?'pointer':'not-allowed';
  });
  const dd=document.getElementById('clientes-dropdown');if(!dd)return;
  const q=val.toLowerCase().trim();
  const clientes=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
  const filtered=q?clientes.filter(n=>n.toLowerCase().includes(q)):clientes;
  if(filtered.length===0||!q){dd.style.display='none';return;}
  dd.innerHTML=filtered.map(n=>`<div onclick="selectCliente('${n.replace(/'/g,"\\'")}') " style="padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid var(--border)" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">${n}</div>`).join('');
  dd.style.display='block';
};
window.selectCliente=nombre=>{
  if(C.manualOrder)C.manualOrder.personName=nombre;
  const inp=document.getElementById('manual-nombre');if(inp)inp.value=nombre;
  const dd=document.getElementById('clientes-dropdown');if(dd)dd.style.display='none';
  // Actualizar botones
  manualNombreInput(nombre);
};
// Cerrar dropdown al hacer click fuera
document.addEventListener('click',e=>{if(!e.target.closest('#manual-nombre')&&!e.target.closest('#clientes-dropdown')){const dd=document.getElementById('clientes-dropdown');if(dd)dd.style.display='none';}});

// Search: solo actualiza la lista sin destruir el input
window.updateManualSearch=()=>{
  const inp=document.getElementById('manual-search');
  const list=document.getElementById('manual-search-results');
  if(!list)return;
  const val=inp?inp.value:(C.manualOrderSearch||'');
  if(inp)C.manualOrderSearch=inp.value;
  const search=val.toLowerCase().trim();
  if(search.length<1){list.style.display='none';list.innerHTML='';return;}
  const allItems=[
    ...Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k,_src:'dishes'})),
    ...Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k,_src:'cafeteria',emoji:v.emoji||'☕'})),
    ...Object.entries(DB.kioskItems||{}).map(([k,v])=>({...v,_key:k,_src:'kiosko',emoji:'🏪'}))
  ].filter(d=>{
    if(d.unavailable)return false;
    if(d.name.toLowerCase().includes(search))return true;
    if(d.barcode&&String(d.barcode).includes(search))return true;
    if(d.barcodes&&d.barcodes.some(b=>String(b).includes(search)))return true;
    if(d.types&&d.types.some(t=>t.barcodes&&t.barcodes.some(b=>String(b).includes(search))))return true;
    return false;
  });
  // Si el search parece un código de barras (solo números, ≥4 chars) y hay exactamente un resultado
  // que tiene una variante que coincide exactamente → agregar directo sin picker
  const looksLikeBarcode=/^\d{4,}$/.test(search);
  if(looksLikeBarcode&&allItems.length===1){
    const d=allItems[0];
    if(d.types&&d.types.length>0){
      const matchType=d.types.find(t=>t.barcodes&&t.barcodes.some(b=>String(b)===search));
      if(matchType){
        // Variante identificada exactamente → agregar sin picker
        if(inp){inp.value='';C.manualOrderSearch='';}
        list.style.display='none';list.innerHTML='';
        addItemToManualOrder(d._key,d._src,matchType.name,new Set());
        return;
      }
    }
  }
  // Deduplicar por nombre+src
  const seen=new Set();
  const unique=allItems.filter(d=>{const k=d.name+'|'+d._src;if(seen.has(k))return false;seen.add(k);return true;});
  list.style.display='block';
  if(unique.length===0){
    list.innerHTML=`<div style="padding:10px 14px;font-size:13px;color:var(--muted)">Sin resultados para "${val}"</div>`;
    return;
  }
  const srcLabel={cafeteria:'☕ Cafetería',kiosko:'🏪 Kiosko',dishes:'🍽 Restaurant'};
  list.innerHTML=unique.map(d=>`<div onclick="selectManualItem('${d._key}','${d._src}','${search}')" style="display:flex;align-items:center;gap:10px;padding:10px 14px;cursor:pointer;border-bottom:0.5px solid var(--border)" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">
    <span style="font-size:18px">${d.emoji||'🍽️'}</span>
    <div style="flex:1"><div style="font-size:14px;font-weight:500">${d.name}</div><div style="font-size:12px;color:var(--muted)">${srcLabel[d._src]||''}${d.hasTypes&&(d.types||[]).length>0?' · variantes':''}${d.customizable&&(d.ingredients||[]).length>0?' · personalizable':''}</div></div>
    <span style="font-size:14px;font-weight:600;color:var(--accent)">$${Number(d.price).toLocaleString()}</span>
  </div>`).join('');
};

// Al seleccionar un item: si tiene variantes o ingredientes, abrir picker; si no, agregar directo
function openPromoSlotsModal(d, onConfirm){
  // Build slot state: for each slot, track selections [{dishKey, name, qty}]
  const slots=(d.promoSlots||[]).filter(s=>s.cat&&s.qty>0);
  if(!slots.length){onConfirm(d.name,Number(d.price)||0,'promo|'+d._key);return;}
  const selections=slots.map(s=>({cat:s.cat,total:s.qty,chosen:[]})); // chosen: [{key,name,qty}]
  let currentSlot=0;

  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:3000;display:flex;align-items:flex-end;justify-content:center';

  const render=()=>{
    const slot=slots[currentSlot];
    const sel=selections[currentSlot];
    const cat=getCats().find(c=>c._key===slot.cat);
    const allowedItems=slot.items&&slot.items.length>0?new Set(slot.items):null;
    const opts=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k}))
      .filter(dd=>dd.cat===slot.cat&&!dd.unavailable&&(!allowedItems||allowedItems.has(dd._key)))
      .sort((a,b)=>a.name.localeCompare(b.name,'es'));
    const chosenTotal=sel.chosen.reduce((s,c)=>s+c.qty,0);
    const remaining=sel.total-chosenTotal;

    overlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;max-height:85vh;display:flex;flex-direction:column;padding-bottom:env(safe-area-inset-bottom)">
      <div style="padding:14px 18px;border-bottom:0.5px solid var(--border);display:flex;align-items:center;justify-content:space-between;flex-shrink:0">
        <div>
          <div style="font-size:15px;font-weight:700">🎁 ${d.name}</div>
          <div style="font-size:12px;color:var(--muted)">Grupo ${currentSlot+1} de ${slots.length}: elegí ${sel.total} ${cat?cat.label:'ítems'}</div>
        </div>
        <button id="ps-cancel" style="border:none;background:var(--bg);border-radius:50%;width:30px;height:30px;font-size:16px;cursor:pointer;color:var(--muted)">✕</button>
      </div>

      <!-- Selected summary -->
      ${sel.chosen.length>0?`<div style="padding:8px 18px;background:#f0f7ff;border-bottom:0.5px solid var(--border);flex-shrink:0;display:flex;flex-wrap:wrap;gap:6px">
        ${sel.chosen.map((c,ci)=>`<div style="display:flex;align-items:center;gap:4px;background:#dbeafe;border-radius:6px;padding:3px 8px;font-size:12px;font-weight:600;color:#1e40af">
          <span>${c.baseName||c.name} ×${c.qty}${c.excluded&&c.excluded.length?`<span style="font-size:10px;color:#b45309;font-weight:500;margin-left:3px">sin:${c.excluded.join(',')}</span>`:''}</span>
          <button data-rm="${ci}" style="border:none;background:none;color:#1e40af;font-size:14px;cursor:pointer;line-height:1;padding:0 0 0 2px">×</button>
        </div>`).join('')}
        <span style="font-size:12px;color:${remaining===0?'#059669':'#d97706'};font-weight:600;align-self:center">
          ${remaining===0?'✓ Completo':`Faltan ${remaining}`}
        </span>
      </div>`:''}

      <!-- Options -->
      <div style="overflow-y:auto;flex:1;padding:8px 18px;display:flex;flex-direction:column;gap:6px">
        ${opts.map(dd=>{
          const rawTypes=(dd.types||[]).map(t=>typeof t==='string'?{name:t,price:dd.price}:t).filter(t=>t&&t.name);
          const hasV=rawTypes.length>0;
          const hasC=dd.customizable&&(dd.ingredients||[]).length>0;
          return `<button class="ps-opt" data-key="${dd._key}" data-name="${dd.name.replace(/"/g,'&quot;')}" ${remaining===0?'disabled style="opacity:.5"':''} style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:var(--card);cursor:pointer;font-size:14px;font-family:inherit">
          <div><span>${dd.name}</span>${hasV?`<span style="font-size:10px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px;margin-left:6px">variantes</span>`:''}${hasC?`<span style="font-size:10px;background:#ede9fe;color:#5b21b6;padding:1px 5px;border-radius:4px;margin-left:4px">pers.</span>`:''}</div>
          <span style="color:var(--accent);font-size:12px">+ agregar</span>
        </button>`;}).join('')}
      </div>

      <!-- Footer -->
      <div style="padding:12px 18px;border-top:0.5px solid var(--border);flex-shrink:0;display:flex;gap:8px">
        ${currentSlot>0?`<button id="ps-back" style="padding:10px 14px;border-radius:10px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">← Atrás</button>`:''}
        <button id="ps-next" ${remaining!==0?'disabled':''} style="flex:1;padding:12px;border-radius:10px;border:none;background:${remaining===0?'var(--brand)':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${remaining===0?'pointer':'not-allowed'};font-family:inherit;opacity:${remaining===0?1:.6}">
          ${currentSlot<slots.length-1?'Siguiente →':'✓ Confirmar promo'}
        </button>
      </div>
    </div>`;

    overlay.querySelector('#ps-cancel').onclick=()=>overlay.remove();
    overlay.querySelector('#ps-back')?.addEventListener('click',()=>{currentSlot--;render();});
    overlay.querySelector('#ps-next')?.addEventListener('click',()=>{
      if(remaining!==0)return;
      if(currentSlot<slots.length-1){currentSlot++;render();}
      else{
        // Build name and key
        const parts=selections.map((sel,si)=>{
          const cat=getCats().find(c=>c._key===slots[si].cat);
          return sel.chosen.map(c=>`${c.name}×${c.qty}`).join(', ');
        });
        const name=`${d.name} (${parts.join(' + ')})`;
        const key=`promo|${d._key}|`+selections.map(s=>s.chosen.map(c=>`${c.key}×${c.qty}`).join(',')).join('|');
        overlay.remove();
        onConfirm(name,Number(d.price)||0,key);
      }
    });
    overlay.querySelectorAll('.ps-opt').forEach(btn=>{
      btn.addEventListener('click',()=>{
        const key=btn.dataset.key;
        const dd=DB.dishes[key];
        if(!dd)return;
        const rawTypes=(dd.types||[]).map(t=>typeof t==='string'?{name:t,price:dd.price}:t).filter(t=>t&&t.name);
        const hasTypes=rawTypes.length>0;
        const isCustom=dd.customizable&&(dd.ingredients||[]).length>0;

        const addToSlot=(itemName,typeName,excluded=[])=>{
          const baseName=typeName?`${dd.name} (${typeName})`:dd.name;
          let displayName=baseName;
          if(excluded.length>0)displayName+=` sin: ${excluded.join(', ')}`;
          const slotKey=key+(typeName?`|${typeName}`:'')+(!excluded.length?'':`|SIN:${excluded.join(',')}`);
          const existing=sel.chosen.find(c=>c.key===slotKey);
          if(existing){existing.qty++;}
          else{sel.chosen.push({key:slotKey,name:displayName,baseName,excluded,qty:1});}
          render();
        };

        if(hasTypes){
          // Show inline type picker in a sub-overlay
          const typeOverlay=document.createElement('div');
          typeOverlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:4000;display:flex;align-items:flex-end;justify-content:center';
          typeOverlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;padding:18px;padding-bottom:calc(18px + env(safe-area-inset-bottom))">
            <div style="font-size:14px;font-weight:700;margin-bottom:12px">Elegí la variante de ${dd.name}</div>
            <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px">
              ${rawTypes.map(t=>`<button class="type-pick-btn" data-type="${t.name.replace(/"/g,'&quot;')}" style="display:flex;justify-content:space-between;padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:var(--card);cursor:pointer;font-size:14px;font-family:inherit"><span>${t.name}</span><span style="color:var(--accent)">$${(Number(t.price)||Number(dd.price)||0).toLocaleString()}</span></button>`).join('')}
            </div>
            <button id="type-pick-cancel" style="width:100%;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;cursor:pointer;font-family:inherit;color:var(--muted)">Cancelar</button>
          </div>`;
          document.body.appendChild(typeOverlay);
          typeOverlay.querySelector('#type-pick-cancel').onclick=()=>typeOverlay.remove();
          typeOverlay.addEventListener('click',e=>{if(e.target===typeOverlay)typeOverlay.remove();});
          typeOverlay.querySelectorAll('.type-pick-btn').forEach(tb=>{
            tb.onclick=()=>{typeOverlay.remove();addToSlot(dd.name,tb.dataset.type,[]);};
          });
        } else if(isCustom){
          // Show customizer sub-overlay
          const ings=(dd.ingredients||[]).map(i=>typeof i==='string'?i:(i.name||String(i))).filter(Boolean);
          let excluded=new Set();
          const custOverlay=document.createElement('div');
          custOverlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:4000;display:flex;align-items:flex-end;justify-content:center';
          const renderCust=()=>{
            custOverlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;padding:18px;padding-bottom:calc(18px + env(safe-area-inset-bottom))">
              <div style="font-size:14px;font-weight:700;margin-bottom:4px">Personalizar ${dd.name}</div>
              <div style="font-size:12px;color:var(--muted);margin-bottom:12px">Destildá lo que no querés</div>
              <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px">
                ${ings.map(ing=>{const ex=excluded.has(ing);return `<button class="cust-ing2" data-ing="${ing.replace(/"/g,'&quot;')}" style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-radius:8px;border:1.5px solid ${ex?'#dc2626':'var(--border)'};background:${ex?'#fef2f2':'var(--card)'};cursor:pointer;font-size:14px;font-family:inherit"><span style="color:${ex?'#dc2626':'var(--text)'}">${ex?'✗ SIN ':''} ${ing}</span><span>${ex?'❌':'✓'}</span></button>`;}).join('')}
              </div>
              <div style="display:flex;gap:8px">
                <button id="cust2-confirm" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Agregar</button>
                <button id="cust2-cancel" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;cursor:pointer;font-family:inherit">Cancelar</button>
              </div>
            </div>`;
            custOverlay.querySelectorAll('.cust-ing2').forEach(b=>{b.onclick=()=>{const ing=b.dataset.ing;if(excluded.has(ing))excluded.delete(ing);else excluded.add(ing);renderCust();};});
            custOverlay.querySelector('#cust2-confirm').onclick=()=>{custOverlay.remove();addToSlot(dd.name,null,[...excluded]);};
            custOverlay.querySelector('#cust2-cancel').onclick=()=>custOverlay.remove();
          };
          document.body.appendChild(custOverlay);
          custOverlay.addEventListener('click',e=>{if(e.target===custOverlay)custOverlay.remove();});
          renderCust();
        } else {
          addToSlot(dd.name,null,[]);
        }
      });
    });
    overlay.querySelectorAll('[data-rm]').forEach(btn=>{
      btn.addEventListener('click',()=>{
        const ci=+btn.dataset.rm;
        if(sel.chosen[ci].qty>1){sel.chosen[ci].qty--;}
        else{sel.chosen.splice(ci,1);}
        render();
      });
    });
  };

  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  render();
}
function openMitadModal(d, onConfirm){
  const opts=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(dd=>dd.cat===d.mitadMitadCat&&!dd.unavailable).sort((a,b)=>a.name.localeCompare(b.name,'es'));
  let mitad1=null,mitad2=null,step=1;
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:3000;display:flex;align-items:flex-end;justify-content:center';
  const render=()=>{
    const m1=opts.find(dd=>dd._key===mitad1);
    const m2=opts.find(dd=>dd._key===mitad2);
    overlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;max-height:80vh;display:flex;flex-direction:column;padding-bottom:env(safe-area-inset-bottom)">
      <div style="padding:14px 18px;border-bottom:0.5px solid var(--border);display:flex;align-items:center;justify-content:space-between;flex-shrink:0">
        <div style="font-size:15px;font-weight:700">🍕 ${d.name} — Mitad y mitad</div>
        <button id="mm-cancel" style="border:none;background:var(--bg);border-radius:50%;width:30px;height:30px;font-size:16px;cursor:pointer;color:var(--muted)">✕</button>
      </div>
      <div style="display:flex;gap:10px;padding:12px 18px;background:#f8f7f4;border-bottom:0.5px solid var(--border);flex-shrink:0">
        <div style="flex:1;padding:8px 12px;border-radius:8px;border:1.5px solid ${mitad1?'var(--brand)':'var(--border)'};background:${mitad1?'#f0f7ff':'var(--card)'}">
          <div style="font-size:10px;color:var(--muted);font-weight:600;text-transform:uppercase">1° mitad</div>
          <div style="font-size:13px;font-weight:600;margin-top:2px">${m1?m1.name:'—'}</div>
        </div>
        <div style="flex:1;padding:8px 12px;border-radius:8px;border:1.5px solid ${mitad2?'var(--brand)':'var(--border)'};background:${mitad2?'#f0f7ff':'var(--card)'}">
          <div style="font-size:10px;color:var(--muted);font-weight:600;text-transform:uppercase">2° mitad</div>
          <div style="font-size:13px;font-weight:600;margin-top:2px">${m2?m2.name:'—'}</div>
        </div>
      </div>
      <div style="font-size:12px;font-weight:600;color:var(--muted);padding:10px 18px 6px;flex-shrink:0">Elegí la ${step===1?'primera':'segunda'} mitad:</div>
      <div style="overflow-y:auto;flex:1;padding:0 18px 12px;display:flex;flex-direction:column;gap:6px">
        ${opts.map(dd=>{
          const sel=(step===1&&mitad1===dd._key)||(step===2&&mitad2===dd._key);
          return `<button class="mm-opt" data-key="${dd._key}" style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-radius:8px;border:1.5px solid ${sel?'var(--accent)':'var(--border)'};background:${sel?'#fff5f7':'var(--card)'};cursor:pointer;font-size:14px;font-family:inherit"><span style="font-weight:${sel?600:400}">${dd.name}</span><span style="color:var(--accent);font-weight:600">$${Number(dd.price).toLocaleString()}</span></button>`;
        }).join('')}
      </div>
      <div style="padding:12px 18px;border-top:0.5px solid var(--border);flex-shrink:0">
        <button id="mm-confirm" ${mitad1&&mitad2?'':'disabled'} style="width:100%;padding:12px;border-radius:10px;border:none;background:${mitad1&&mitad2?'var(--brand)':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${mitad1&&mitad2?'pointer':'not-allowed'};font-family:inherit;opacity:${mitad1&&mitad2?1:.6}">
          Agregar${mitad1&&mitad2?` · $${Math.max(Number(opts.find(dd=>dd._key===mitad1)?.price||0),Number(opts.find(dd=>dd._key===mitad2)?.price||0)).toLocaleString()}`:''}
        </button>
      </div>
    </div>`;
    overlay.querySelector('#mm-cancel').onclick=()=>overlay.remove();
    overlay.querySelectorAll('.mm-opt').forEach(btn=>{
      btn.onclick=()=>{
        const k=btn.dataset.key;
        if(step===1){mitad1=k;step=2;}
        else{mitad2=k;}
        render();
      };
    });
    overlay.querySelector('#mm-confirm')?.addEventListener('click',()=>{
      if(!mitad1||!mitad2){alert('Elegí las dos mitades');return;}
      const d1=opts.find(dd=>dd._key===mitad1);
      const d2=opts.find(dd=>dd._key===mitad2);
      const price=Math.max(Number(d1.price),Number(d2.price));
      const name=`${d.name} — ${d1.name} / ${d2.name}`;
      const mitadKey=`mitad|${d._key}|${mitad1}|${mitad2}`;
      overlay.remove();
      onConfirm(name,price,mitadKey);
    });
  };
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  render();
}
window.selectManualItem=(key,src,scannedBarcode)=>{
  const d=src==='cafeteria'?DB.cafeteriaItems[key]:src==='kiosko'?DB.kioskItems[key]:DB.dishes[key];
  if(!d)return;
  // Promo con slots
  if(d.isPromoSlots&&(d.promoSlots||[]).length>0){
    openPromoSlotsModal(d,(name,price,promoKey)=>{
      if(!C.manualOrder)return;
      const existing=C.manualOrder.items.find(i=>i._promoKey===promoKey);
      if(existing){existing.qty++;}
      else{C.manualOrder.items.push({_key:key,_promoKey:promoKey,name,price,qty:1,isCafeteria:false,isKiosko:false,emoji:'🎁',selectedType:null,excluded:[]});}
      C.manualOrderSearch='';render();
    });
    return;
  }
  // Mitad y mitad
  if(d.isMitadMitad&&d.mitadMitadCat){
    openMitadModal(d,(name,price,mitadKey)=>{
      if(!C.manualOrder)return;
      const existing=C.manualOrder.items.find(i=>i._mitadKey===mitadKey);
      if(existing){existing.qty++;}
      else{C.manualOrder.items.push({_key:key,_mitadKey:mitadKey,name,price,qty:1,isCafeteria:false,isKiosko:false,emoji:'🍕',selectedType:null,excluded:[]});}
      C.manualOrderSearch='';render();
    });
    return;
  }
  // Si se escaneó un barcode, buscar si coincide con una variante específica
  if(scannedBarcode&&d.hasTypes&&(d.types||[]).length>0){
    const bc=String(scannedBarcode);
    const matchType=d.types.find(t=>t.barcodes&&t.barcodes.some(b=>String(b)===bc));
    if(matchType){
      addItemToManualOrder(key,src,matchType.name,new Set());
      const inp=document.getElementById('manual-search');
      const list=document.getElementById('manual-search-results');
      if(inp){inp.value='';C.manualOrderSearch='';}
      if(list){list.style.display='none';list.innerHTML='';}
      return;
    }
  }
  const needsPicker=(d.hasTypes&&(d.types||[]).length>0)||(d.customizable&&(d.ingredients||[]).length>0);
  if(needsPicker){
    C.manualOrderPicker={key,src,selectedType:null,excluded:new Set()};
    C.manualOrderSearch='';
    render();
  } else {
    addItemToManualOrder(key,src,null,new Set());
  }
};

window.setManualPickerType=t=>{if(C.manualOrderPicker)C.manualOrderPicker.selectedType=t;render();};
window.toggleManualPickerIng=ing=>{
  if(!C.manualOrderPicker)return;
  const ex=C.manualOrderPicker.excluded;
  if(ex.has(ing))ex.delete(ing);else ex.add(ing);
  render();
};
window.confirmManualPicker=()=>{
  if(!C.manualOrderPicker)return;
  const {key,src,selectedType,excluded}=C.manualOrderPicker;
  addItemToManualOrder(key,src,selectedType,excluded);
  C.manualOrderPicker=null;render();
};
window.cancelManualPicker=()=>{C.manualOrderPicker=null;render();};

window.addItemToManualOrder=(key,src,selectedType,excluded)=>{
  if(!C.manualOrder)return;
  const d=src==='cafeteria'?DB.cafeteriaItems[key]:src==='kiosko'?DB.kioskItems[key]:DB.dishes[key];
  if(!d)return;
  const excArr=excluded?[...excluded]:[];
  const existing=C.manualOrder.items.find(i=>i._key===key&&(i.selectedType||null)===(selectedType||null)&&JSON.stringify(i.excluded||[])==JSON.stringify(excArr));
  if(existing){existing.qty+=1;}
  else{C.manualOrder.items.push({_key:key,name:d.name,price:Number(d.price),qty:1,isCafeteria:src==='cafeteria',isKiosko:src==='kiosko',emoji:d.emoji||null,selectedType:selectedType||null,excluded:excArr});}
  C.manualOrderSearch='';render();
};
window.manualOrderQty=(idx,delta)=>{
  if(!C.manualOrder)return;
  C.manualOrder.items[idx].qty=Math.max(1,C.manualOrder.items[idx].qty+delta);
  render();
};
window.manualOrderRemoveItem=idx=>{
  if(!C.manualOrder)return;
  C.manualOrder.items.splice(idx,1);render();
};
window.submitManualOrder=async(modo='pending')=>{
  const mo=C.manualOrder;
  if(!mo)return;
  const nombreInp=document.getElementById('manual-nombre');
  if(nombreInp)mo.personName=nombreInp.value;
  if(!mo.items.length){alert('Agregá al menos un item');return;}
  if(mo.orderMode==='individual'&&!mo.personName?.trim()){
    if(nombreInp){nombreInp.focus();nombreInp.style.borderColor='var(--danger)';}
    alert('Ingresá el nombre de la persona');return;
  }
  const total=mo.items.reduce((s,i)=>s+i.price*i.qty,0);
  const items=mo.items.map(i=>({name:i.name,qty:i.qty,price:i.price,finalPrice:i.price,excluded:i.excluded||[],selectedType:i.selectedType||null,isCafeteria:i.isCafeteria||false,isKiosko:i.isKiosko||false,emoji:i.emoji||null,manualEntry:true}));
  const tableId=mo.tableId||'sinmesa';
  const table=DB.tables[tableId];
  const tableLabel=table?table.label:'Sin Mesa';
  const personName=mo.orderMode==='individual'&&mo.personName?mo.personName.trim():null;
  const orderBase={tableId,items,billRequested:false,orderMode:mo.orderMode,personName,createdAt:Date.now(),manualEntry:true,time:nowStr()};

  if(modo==='pending'){
    await push(ref(db,'orders'),{...orderBase,status:'pending'});
    clearManualOrder();
  } else if(modo==='cobrado'){
    if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
    // Check deudas pendientes del cliente
    const deudaPersonaMO=personName?Object.values(DB.orders||{}).filter(o=>
      o.status==='deudor'&&
      ((o.deudorNombre||'').toLowerCase().trim()===personName.toLowerCase().trim()||
       (o.personName||'').toLowerCase().trim()===personName.toLowerCase().trim())
    ):[];
    const deudaTotalMO=(()=>{const nom=(personName||"").toLowerCase().trim();return (window._deudorSaldoByNombre&&window._deudorSaldoByNombre[nom]!=null?window._deudorSaldoByNombre[nom]:[...Object.values(DB.orders||{}),...Object.values(DB.deudoresDB||{})].filter(o=>o.status==="deudor"&&((o.deudorNombre||"").toLowerCase().trim()===nom||(o.personName||"").toLowerCase().trim()===nom)).reduce((s,o)=>s+(o.saldoPendiente!=null?Number(o.saldoPendiente):0),0));})();
    if(deudaTotalMO>0){
      const irDeudores=await new Promise(res=>{
        const ov=document.createElement('div');
        ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
        ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
          <div style="font-size:16px;font-weight:700;margin-bottom:8px">💳 Cobrar</div>
          <div style="padding:12px 14px;background:#fef2f2;border:0.5px solid #fca5a5;border-radius:10px;margin-bottom:14px">
            <div style="font-size:13px;font-weight:600;color:#dc2626;margin-bottom:2px">⚠️ ${personName} tiene deudas pendientes</div>
            <div style="font-size:11px;color:#b91c1c;margin-bottom:8px">¿Querés ir a cobrarla desde Deudores?</div>
            <button id="mo-ir-deudores" style="width:100%;padding:8px;border-radius:7px;border:none;background:#dc2626;color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">→ Ir a Deudores</button>
          </div>
          <div style="display:flex;gap:8px">
            <button id="mo-continuar" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Continuar igual</button>
            <button id="mo-cancel" style="padding:10px 14px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
          </div>
        </div>`;
        document.body.appendChild(ov);
        ov.querySelector('#mo-ir-deudores').onclick=()=>{ov.remove();res('deudores');};
        ov.querySelector('#mo-continuar').onclick=()=>{ov.remove();res('continuar');};
        ov.querySelector('#mo-cancel').onclick=()=>{ov.remove();res(null);};
      });
      if(!irDeudores)return;
      if(irDeudores==='deudores'){adminMainTab('deudores');return;}
    }
    // Check credit
    const creditoCli=personName?findClienteByName(personName):null;
    const creditoDisp=creditoCli?creditoCli.credito||0:0;
    let creditoUsado=0;
    if(creditoDisp>0){
      const confirmar=await new Promise(res=>{
        const ov=document.createElement('div');
        ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
        const usado=Math.min(creditoDisp,total);
        const resto=Math.max(0,total-usado);
        ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
          <div style="font-size:16px;font-weight:700;margin-bottom:4px">💚 Crédito a favor</div>
          <div style="font-size:13px;color:var(--muted);margin-bottom:14px">👤 ${personName} tiene crédito disponible</div>
          <div style="background:#f0fdf4;border-radius:10px;padding:12px 14px;margin-bottom:14px;border:0.5px solid #bbf7d0">
            <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:13px;color:#6b7280">Total pedido</span><span style="font-size:14px;font-weight:600">$${total.toLocaleString()}</span></div>
            <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:13px;color:#059669">Crédito disponible</span><span style="font-size:14px;font-weight:600;color:#059669">-$${creditoDisp.toLocaleString()}</span></div>
            <div style="border-top:0.5px solid #bbf7d0;margin:8px 0"></div>
            <div style="display:flex;justify-content:space-between"><span style="font-size:13px;font-weight:600">A cobrar</span><span style="font-size:18px;font-weight:700;color:${resto===0?'#059669':'var(--accent)'}">$${resto.toLocaleString()}</span></div>
            ${creditoDisp>total?`<div style="font-size:11px;color:#059669;margin-top:4px">Quedan $${(creditoDisp-total).toLocaleString()} de crédito</div>`:''}
          </div>
          <div style="display:flex;gap:8px">
            <button id="crc-si" style="flex:1;padding:10px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">✓ Aplicar crédito</button>
            <button id="crc-no" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">No aplicar</button>
          </div>
          <button id="crc-cancel" style="width:100%;margin-top:8px;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
        </div>`;
        document.body.appendChild(ov);
        ov.querySelector('#crc-si').onclick=()=>{ov.remove();res('si');};
        ov.querySelector('#crc-no').onclick=()=>{ov.remove();res('no');};
        ov.querySelector('#crc-cancel').onclick=()=>{ov.remove();res(null);};
      });
      if(confirmar===null)return;
      if(confirmar==='si')creditoUsado=Math.min(creditoDisp,total);
    }
    const totalParaPagar=Math.max(0,total-creditoUsado);
    const res=totalParaPagar>0?await showPaymentChoiceModal(null,totalParaPagar):null;
    if(totalParaPagar>0&&!res)return;
    const pm=res?.pm||'credito_cliente';const pmDetail=res?.pmDetail||null;
    const descuento=(res?.descuento||0)+creditoUsado;const pct=res?.pct||0;
    const totalFinal=totalParaPagar-(res?.descuento||0);
    await push(ref(db,'orders'),{...orderBase,status:'cobrado',paymentMethod:pm,cobradoAt:Date.now(),descuento,pct});
    const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
    const hoy=new Date().toISOString().slice(0,10);
    if(creditoUsado>0){
      await update(ref(db,`clientes/${creditoCli.key}`),{credito:Math.max(0,creditoDisp-creditoUsado)});
    }
    if(totalFinal>0){
      if(pmDetail&&pmDetail.length>1){
        for(const p of pmDetail){
          const montoP=Number(p.monto)||0;if(!montoP)continue;
          const concepto=`${tableLabel}${personName?' · '+personName:''} (${pmL[p.pm]||p.pm})${pct>0?` -${pct}%`:''}`;
          await push(ref(db,'caja'),{tipo:'venta',concepto,monto:montoP,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:p.pm,descuento:0,pct:0});
        }
      } else {
        const concepto=`${tableLabel}${personName?' · '+personName:''} (${pmL[pm]||pm})${pct>0?` -${pct}%`:''}`;
        await push(ref(db,'caja'),{tipo:'venta',concepto,monto:totalFinal,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm,descuento,pct});
      }
    }
    clearManualOrder();
  } else if(modo==='deudor'){
    // Mostrar modal para confirmar nombre y descuento
    const nombreExistente=personName||'';
    const clientesList=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
    const desc10=Math.round(total*0.1);
    const overlay=document.createElement('div');
    overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
    overlay.innerHTML=`<div style="background:#fff;border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
      <div style="font-size:16px;font-weight:600;margin-bottom:4px">💳 Registrar deudor</div>
      <div style="font-size:13px;color:#6b7280;margin-bottom:14px">Total: <strong style="color:#dc2626">$${total.toLocaleString()}</strong></div>
      <div id="mn-credito-info" style="display:none;padding:8px 12px;background:#f0fdf4;border-radius:8px;margin-bottom:10px;font-size:12px;color:#065f46;font-weight:600;border:0.5px solid #bbf7d0">💚 Tiene crédito a favor</div>
      <div class="form-group" style="margin-bottom:12px;position:relative">
        <label>Nombre del deudor <span style="color:var(--danger)">*</span></label>
        <input id="mn-deudor-nombre" placeholder="Nombre" value="${nombreExistente}"
          style="width:100%;padding:10px 12px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:16px;font-family:inherit;box-sizing:border-box">
        <div id="mn-deudor-dd" style="display:none;position:absolute;left:0;right:0;top:100%;background:#fff;border:0.5px solid #e5e7eb;border-radius:8px;z-index:10;max-height:160px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,.1)"></div>
      </div>
      <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:#f8f7f4;border-radius:10px;cursor:pointer;margin-bottom:4px">
        <input type="checkbox" id="mn-deudor-disc" style="width:16px;height:16px;accent-color:#dc2626">
        <span style="font-size:13px;font-weight:600;flex:1">Descuento</span>
        <input type="number" id="mn-deudor-pct" min="1" max="100" value="10" style="width:50px;padding:3px 6px;border:0.5px solid #d1d5db;border-radius:6px;font-family:inherit;font-size:14px;font-weight:700;text-align:center">
        <span style="font-size:13px;font-weight:600">%</span>
      </label>
      <div id="mn-deudor-disc-detail" style="display:none;justify-content:space-between;align-items:center;padding:8px 14px;background:#f0fdf4;border-radius:0 0 10px 10px;margin-bottom:12px;border-top:0.5px solid #bbf7d0">
        <div><div style="font-size:11px;color:#9ca3af">Total original</div><div style="font-size:13px;color:#6b7280;text-decoration:line-through" id="mn-deudor-orig">$${total.toLocaleString()}</div></div>
        <div id="mn-deudor-pct-label" style="font-size:12px;color:#dc2626;font-weight:600">-10%</div>
        <div><div style="font-size:11px;color:#9ca3af;text-align:right">Deuda a registrar</div><div id="mn-deudor-total" style="font-size:18px;font-weight:700;color:#059669">$${(total-Math.round(total*0.1)).toLocaleString()}</div></div>
      </div>
      <div style="display:flex;gap:8px">
        <button id="mn-deudor-ok" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Registrar deuda</button>
        <button id="mn-deudor-cancel" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid #e5e7eb;background:transparent;font-size:14px;cursor:pointer;font-family:inherit;color:#6b7280">Cancelar</button>
      </div>
    </div>`;
    document.body.appendChild(overlay);
    // Autocomplete con DOM puro
    const mnInp=overlay.querySelector('#mn-deudor-nombre');
    const mnDd=overlay.querySelector('#mn-deudor-dd');
    const mnShowDD=filtered=>{
      mnDd.innerHTML='';
      filtered.forEach(n=>{
        const div=document.createElement('div');
        div.textContent=n;
        div.style.cssText='padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid #f3f4f6';
        div.onmouseover=()=>div.style.background='#f9fafb';
        div.onmouseout=()=>div.style.background='';
        div.onclick=()=>{mnInp.value=n;mnDd.style.display='none';};
        mnDd.appendChild(div);
      });
      mnDd.style.display=filtered.length?'block':'none';
    };
    const updateCreditoInfo=(nombre)=>{
      const cli=findClienteByName(nombre);
      const infoDiv=overlay.querySelector('#mn-credito-info');
      if(infoDiv){if(cli&&cli.credito>0){infoDiv.textContent=`💚 Tiene $${cli.credito.toLocaleString()} de crédito a favor`;infoDiv.style.display='block';}else{infoDiv.style.display='none';}}
    };
    mnInp.addEventListener('input',()=>{const q=mnInp.value.toLowerCase();mnShowDD(q?clientesList.filter(n=>n.toLowerCase().includes(q)):clientesList);updateCreditoInfo(mnInp.value);});
    mnInp.addEventListener('focus',()=>{if(!mnInp.value)mnShowDD(clientesList);});
    setTimeout(()=>{updateCreditoInfo(nombreExistente);},50);
    document.addEventListener('mousedown',e=>{if(!overlay.contains(e.target))mnDd.style.display='none';});
    overlay.querySelector('#mn-deudor-cancel').onclick=()=>document.body.removeChild(overlay);
    overlay.addEventListener('click',e=>{if(e.target===overlay)document.body.removeChild(overlay);});
    // Discount toggle
    const mnDiscCheck=overlay.querySelector('#mn-deudor-disc');
    const mnDiscDetail=overlay.querySelector('#mn-deudor-disc-detail');
    const mnPctInp=overlay.querySelector('#mn-deudor-pct');
    const updateDiscDetail=()=>{
      const active=mnDiscCheck.checked;
      const montoBase=Math.max(0,Number(mnMontoInp?.value)||total);
      const p=Math.min(100,Math.max(1,Number(mnPctInp.value)||10));
      mnDiscDetail.style.display=active?'flex':'none';
      if(active){
        overlay.querySelector('#mn-deudor-pct-label').textContent=`-${p}%`;
        overlay.querySelector('#mn-deudor-orig').textContent=`$${montoBase.toLocaleString()}`;
        overlay.querySelector('#mn-deudor-total').textContent=`$${(montoBase-Math.round(montoBase*(p/100))).toLocaleString()}`;
      }
    };
    mnDiscCheck.addEventListener('change',updateDiscDetail);
    mnPctInp.addEventListener('input',updateDiscDetail);
    setTimeout(()=>{if(!nombreExistente)mnInp.focus();},50);
    overlay.querySelector('#mn-deudor-ok').onclick=async()=>{
      const nombre=(mnInp.value||'').trim();
      if(!nombre){mnInp.focus();return;}
      // Tomar el monto editable en vez del total de ítems
      const montoBase=total;
      const conDesc=mnDiscCheck.checked;
      const pct=conDesc?Math.min(100,Math.max(1,Number(mnPctInp.value)||10)):0;
      const descuento=conDesc?Math.round(montoBase*(pct/100)):0;
      let saldoPendiente=montoBase-descuento;
      // Aplicar crédito
      const creditoCli=findClienteByName(nombre);
      const creditoDisp=creditoCli?creditoCli.credito||0:0;
      let creditoAplicado=0;
      if(creditoDisp>0){
        if(creditoDisp>=saldoPendiente){
          // Crédito cubre todo — cobrar directo, no va a deuda
          document.body.removeChild(overlay);
          await push(ref(db,'orders'),{...orderBase,status:'cobrado',paymentMethod:'credito_cliente',cobradoAt:Date.now(),descuento,pct,saldoPendiente:0,personName:nombre,orderMode:'individual'});
          await update(ref(db,`clientes/${creditoCli.key}`),{credito:Math.max(0,creditoDisp-saldoPendiente)});
          showNotif('order','💚 Cobrado con crédito',`$${saldoPendiente.toLocaleString()} descontados del crédito de ${nombre}`);
          clearManualOrder();return;
        }
        const aplicar=confirm(`💚 ${nombre} tiene $${creditoDisp.toLocaleString()} de crédito a favor.\n¿Aplicarlo a esta deuda?\n\nDeuda: $${saldoPendiente.toLocaleString()}\nCon crédito: $${Math.max(0,saldoPendiente-creditoDisp).toLocaleString()}`);
        if(aplicar){creditoAplicado=Math.min(creditoDisp,saldoPendiente);saldoPendiente=Math.max(0,saldoPendiente-creditoAplicado);}
      }
      overlay.remove();
      const newDeudorRef=await push(ref(db,'orders'),{
        ...orderBase,status:'deudor',
        deudorNombre:nombre,deudorApellido:'',
        personName:nombre,orderMode:'individual',
        deudorRegistradoAt:Date.now(),saldoPendiente,descuento,pct,_noArchivar:true
      });
      // También guardar en /deudores para que no se archive
      if(newDeudorRef?.key){
        await set(ref(db,`deudores/${newDeudorRef.key}`),{
          ...orderBase,status:'deudor',
          deudorNombre:nombre,deudorApellido:'',
          personName:nombre,orderMode:'individual',
          deudorRegistradoAt:Date.now(),saldoPendiente,descuento,pct
        });
      }
      if(creditoAplicado>0&&creditoCli){
        await update(ref(db,`clientes/${creditoCli.key}`),{credito:Math.max(0,creditoDisp-creditoAplicado)});
      }
      await descontarStockOrders([newDeudorRef?.key].filter(Boolean));
      C.adminTab='orders';
      C.manualOrder=null;C.manualOrderSearch='';C.manualOrderPicker=null;
      render();
    };
  }
};

// ── KIOSKO ORDER ──────────────────────────────────
window.startKioskoOrder=()=>{
  if(C.kioskoOrder){C.kioskoOrder=null;C.kioskoSearch='';render();return;}
  C.kioskoOrder={personName:'',items:[]};C.kioskoSearch='';
  if(C.manualOrder){C.manualOrder=null;C.manualOrderSearch='';}
  render();
};
window.cancelKioskoOrder=()=>{C.kioskoOrder=null;C.kioskoSearch='';render();};
window.kioskoQty=(idx,delta)=>{
  if(!C.kioskoOrder)return;
  C.kioskoOrder.items[idx].qty=Math.max(1,C.kioskoOrder.items[idx].qty+delta);render();
};
window.kioskoRemoveItem=idx=>{if(!C.kioskoOrder)return;C.kioskoOrder.items.splice(idx,1);render();};
window.updateKioskoSearch=()=>{
  const raw=document.getElementById('kiosko-search')?.value||'';
  C.kioskoSearch=raw;
  const q=raw.toLowerCase().trim();
  const res=document.getElementById('kiosko-search-results');if(!res)return;
  if(!q){res.style.display='none';return;}

  const results=[];

  // ── Kiosko items ──
  Object.entries(DB.kioskItems||{}).forEach(([k,v])=>{
    const barcodes=[v.barcode,...(v.barcodes||[])].filter(Boolean);
    const matchName=v.name.toLowerCase().includes(q);
    const matchBarcode=barcodes.some(b=>b.toLowerCase().includes(q));
    if((matchName||matchBarcode)&&(v.stock==null||v.stock>0))
      results.push({_key:k,name:v.name,price:Number(v.price),stock:v.stock,_src:'kiosko',icon:'🏪'});
  });

  // ── Platos de categorías con directStock (Bebidas, etc.) ──
  const directStockCatIds=new Set(Object.entries(DB.categories||{}).filter(([,c])=>c.directStock).map(([k])=>k));
  Object.entries(DB.dishes||{}).forEach(([k,v])=>{
    if(!directStockCatIds.has(v.cat)||v.unavailable)return;
    const cat=DB.categories?.[v.cat];
    // Buscar en barcodes del plato
    const barcodes=[v.barcode,...(v.barcodes||[])].filter(Boolean);
    const matchName=v.name.toLowerCase().includes(q);
    const matchBarcode=barcodes.some(b=>b.toLowerCase().includes(q));
    if(matchName||matchBarcode){
      results.push({_key:k,name:v.name,price:Number(v.price),stock:v.stock,_src:'dish',icon:cat?.icon||'🍽',catLabel:cat?.label||''});
      return;
    }
    // Buscar en barcodes de tipos
    (v.types||[]).forEach(t=>{
      if(typeof t!=='object')return;
      const tname=t.name;
      if(t.stock===0)return; // sin stock, no mostrar
      const tbcs=[t.barcode,...(t.barcodes||[])].filter(Boolean);
      const matchType=tname.toLowerCase().includes(q)||tbcs.some(b=>b.toLowerCase().includes(q));
      if(matchType){
        const fp=dishFinalPrice(v,1,tname);
        results.push({_key:k,name:`${v.name} — ${tname}`,price:fp,stock:t.stock,_src:'dish',_typeName:tname,icon:cat?.icon||'🍽',catLabel:cat?.label||''});
      }
    });
  });

  if(results.length===0){res.innerHTML='<div style="padding:10px;font-size:13px;color:var(--muted)">Sin resultados</div>';res.style.display='block';return;}
  res.style.display='block';
  res.innerHTML=results.map(d=>{
    const sc=d.stock!=null?`<span style="font-size:11px;color:var(--muted)"> · 📦 ${d.stock}</span>`:'';
    const srcLabel=d._src==='dish'?`<span style="font-size:10px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px;margin-left:4px">${d.catLabel}</span>`:'';
    const typeParam=d._typeName?`,\`${d._typeName.replace(/`/g,"'")}\``:'';
    return `<div onclick="kioskoAddItem('${d._key}','${d._src}'${typeParam})" style="padding:10px 14px;cursor:pointer;border-bottom:0.5px solid var(--border);display:flex;justify-content:space-between;align-items:center;font-size:13px" onmouseover="this.style.background='#f8f7f4'" onmouseout="this.style.background=''">
      <span>${d.icon} ${d.name}${srcLabel}${sc}</span>
      <span style="font-weight:600;color:var(--accent)">$${d.price.toLocaleString()}</span>
    </div>`;
  }).join('');
};
window.kioskoSearchEnter=()=>{
  // Si hay un solo resultado, agregarlo directo
  const rows=document.querySelectorAll('#kiosko-search-results [onclick]');
  if(rows.length===1)rows[0].click();
};
window.kioskoAddItem=(key,src,typeName)=>{
  src=src||'kiosko';
  const d=src==='dish'?DB.dishes[key]:DB.kioskItems[key];
  if(!d||!C.kioskoOrder)return;
  // Si es un plato con tipos y no se eligió tipo, mostrar picker
  if(src==='dish'&&d.hasTypes&&availableTypes(d).length>0&&!typeName){
    C._kioskoTypePicker={key,src};
    const inp=document.getElementById('kiosko-search');if(inp)inp.value='';
    const res=document.getElementById('kiosko-search-results');if(res)res.style.display='none';
    C.kioskoSearch='';
    render();
    return;
  }
  const nombreInp=document.getElementById('kiosko-nombre');
  if(nombreInp) C.kioskoOrder.personName=nombreInp.value;
  const itemKey=src+':'+key+(typeName?':'+typeName:'');
  const existing=C.kioskoOrder.items.find(i=>i._itemKey===itemKey);
  const itemName=typeName?`${d.name} — ${typeName}`:d.name;
  const itemPrice=typeName?dishFinalPrice(d,1,typeName):Number(d.price);
  if(existing){existing.qty++;}
  else{C.kioskoOrder.items.push({_itemKey:itemKey,kioskKey:src==='kiosko'?key:null,dishKey:src==='dish'?key:null,typeName:typeName||null,name:itemName,price:itemPrice,qty:1,_src:src});}
  C.kioskoSearch='';
  C._kioskoTypePicker=null;
  const inp=document.getElementById('kiosko-search');if(inp)inp.value='';
  const res=document.getElementById('kiosko-search-results');if(res)res.style.display='none';
  render();
};
window.submitKioskoOrder=async(modo)=>{
  const ko=C.kioskoOrder;if(!ko)return;
  if(!ko.items.length){alert('Agregá al menos un producto');return;}
  const nombreInp=document.getElementById('kiosko-nombre');
  if(nombreInp)ko.personName=nombreInp.value.trim();
  const total=ko.items.reduce((s,i)=>s+i.price*i.qty,0);
  const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};

  if(modo==='cobrado'){
    if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
    const res=await showPaymentChoiceModal(null,total);
    if(!res)return;
    const pm=res.pm;const descuento=res.descuento||0;const pct=res.pct||0;
    const totalFinal=total-descuento;
    // Descontar stock (kiosko y dishes con stock)
    for(const item of ko.items){
      if(item._src==='dish'){
        const d=DB.dishes[item.dishKey];
        if(!d)continue;
        if(item.typeName){
          const updatedTypes=(d.types||[]).map(t=>{
            if((typeof t==='string'?t:t.name)!==item.typeName)return t;
            const cur=typeof t==='object'&&t.stock!=null?t.stock:0;
            const ns=Math.max(0,cur-item.qty);
            if(ns===0)showNotif('alert','Sin stock: '+item.name,'Quedan 0 unidades');
            return{...(typeof t==='object'?t:{name:t,priceMode:'base'}),stock:ns};
          });
          await update(ref(db,`dishes/${item.dishKey}`),{types:updatedTypes});
        } else if(d.stock!=null){
          const newStock=Math.max(0,(d.stock||0)-item.qty);
          await update(ref(db,`dishes/${item.dishKey}`),{stock:newStock});
          if(newStock===0)showNotif('alert','Sin stock: '+d.name,'Quedan 0 unidades');
        }
      } else {
        const d=DB.kioskItems[item.kioskKey];
        if(d&&d.stock!=null){
          const newStock=Math.max(0,(d.stock||0)-item.qty);
          await update(ref(db,`kioskItems/${item.kioskKey}`),{stock:newStock});
          if(newStock===0)showNotif('alert','Sin stock: '+d.name,'Quedan 0 unidades');
        }
      }
    }
    // Registrar en caja
    const concepto=`Kiosko${ko.personName?' · '+ko.personName:''} (${pmL[pm]||pm})${pct>0?` -${pct}%`:''}`;
    const hoy=new Date().toISOString().slice(0,10);
    await push(ref(db,'caja'),{tipo:'venta',concepto,monto:totalFinal,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm,descuento,pct});
    // Crear pedido en historial
    const itemsOrder=ko.items.map(i=>({name:i.name,qty:i.qty,price:i.price,finalPrice:i.price,isKiosko:true}));
    await push(ref(db,'orders'),{tableId:'kiosko',items:itemsOrder,status:'cobrado',time:nowStr(),createdAt:Date.now(),orderMode:'individual',personName:ko.personName||null,paymentMethod:pm,descuento,pct,isKiosko:true});
    C.kioskoOrder=null;C.kioskoSearch='';
    showNotif('order','Venta Kiosko cobrada',`$${totalFinal.toLocaleString()}${pct>0?` (-${pct}%)`:''} · ${pmL[pm]}`);

  } else if(modo==='deudor'){
    if(!ko.personName){alert('Ingresá el nombre del deudor (obligatorio)');if(nombreInp)nombreInp.focus();return;}
    // Descontar stock (kiosko y dishes con stock)
    for(const item of ko.items){
      if(item._src==='dish'){
        const d=DB.dishes[item.dishKey];
        if(!d)continue;
        if(item.typeName){
          const updatedTypes=(d.types||[]).map(t=>{
            if((typeof t==='string'?t:t.name)!==item.typeName)return t;
            const cur=typeof t==='object'&&t.stock!=null?t.stock:0;
            const ns=Math.max(0,cur-item.qty);
            if(ns===0)showNotif('alert','Sin stock: '+item.name,'Quedan 0 unidades');
            return{...(typeof t==='object'?t:{name:t,priceMode:'base'}),stock:ns};
          });
          await update(ref(db,`dishes/${item.dishKey}`),{types:updatedTypes});
        } else if(d.stock!=null){
          const newStock=Math.max(0,(d.stock||0)-item.qty);
          await update(ref(db,`dishes/${item.dishKey}`),{stock:newStock});
          if(newStock===0)showNotif('alert','Sin stock: '+d.name,'Quedan 0 unidades');
        }
      } else {
        const d=DB.kioskItems[item.kioskKey];
        if(d&&d.stock!=null){
          const newStock=Math.max(0,(d.stock||0)-item.qty);
          await update(ref(db,`kioskItems/${item.kioskKey}`),{stock:newStock});
          if(newStock===0)showNotif('alert','Sin stock: '+d.name,'Quedan 0 unidades');
        }
      }
    }
    // Crear pedido en orders con status deudor
    const items=ko.items.map(i=>({name:i.name,qty:i.qty,price:i.price,finalPrice:i.price,isKiosko:true}));
    const saldoInicial=ko.items.reduce((s,i)=>s+i.price*i.qty,0);
    const nombre=ko.personName.split(' ')[0]||ko.personName;
    const apellido=ko.personName.split(' ').slice(1).join(' ')||'';
    const kioskoDeudorData={
      tableId:'kiosko',items,status:'deudor',
      time:nowStr(),createdAt:Date.now(),
      orderMode:'individual',personName:ko.personName,
      deudorNombre:nombre,deudorApellido:apellido,
      deudorRegistradoAt:Date.now(),
      saldoPendiente:saldoInicial,
      isKiosko:true
    };
    const kdRef=await push(ref(db,'deudores'),kioskoDeudorData);
    // Ya no se guarda en /orders
    C.kioskoOrder=null;C.kioskoSearch='';
    showNotif('order','Deuda Kiosko registrada',ko.personName);
    C.adminTab='deudores';
  }
  render();
};

window.toggleMesaExpand=tableId=>{
  if(!C._expandedMesa) C._expandedMesa={};
  C._expandedMesa[tableId]=!C._expandedMesa[tableId];
  render();
};
window.toggleOrderExpand=tableId=>{
  if(!C._ordersExpanded) C._ordersExpanded={};
  C._ordersExpanded[tableId]=!C._ordersExpanded[tableId];
  render();
};
window.setGrupoDescuento=async(keys)=>{
  const orders=keys.map(k=>DB.orders[k]).filter(Boolean);
  const total=orders.reduce((s,o)=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
  const existing=orders.find(o=>o._grupoDescuento!=null);
  const preDisc=existing?{descuento:existing._grupoDescuento,pct:existing._grupoPct}:null;
  const disc=await showDiscountModal(total,preDisc);
  if(!disc)return;
  for(const k of keys){
    await update(ref(db,`orders/${k}`),{_grupoDescuento:disc.descuento,_grupoPct:disc.pct});
  }
};
window.adminPrintGroup=async keys=>{
  const orders=keys.map(k=>DB.orders[k]).filter(Boolean);
  if(!orders.length)return;
  const first=orders[0];
  const table=DB.tables[first.tableId];
  const tLabel=table?table.label:(first.tableId||'Mesa');
  const itemMap={};
  orders.forEach(o=>{
    (o.items||[]).forEach(i=>{
      const key=i.name+(i.selectedType?'|'+i.selectedType:'');
      if(!itemMap[key])itemMap[key]={name:i.name,selectedType:i.selectedType||null,price:i.finalPrice||i.price,qty:0};
      itemMap[key].qty+=i.qty;
    });
  });
  const items=Object.values(itemMap);
  const totalBase=items.reduce((s,i)=>s+i.price*i.qty,0);
  const grupoDisc=orders.find(o=>o._grupoDescuento!=null);
  const descuento=grupoDisc?grupoDisc._grupoDescuento:0;
  const pct=grupoDisc?grupoDisc._grupoPct:0;
  const totalFinal=totalBase-descuento;
  const syntheticOrder={
    tableId:first.tableId,
    personName:first.orderMode==='individual'?first.personName:null,
    takenBy:first.takenBy||null,
    createdAt:Date.now(),
    items:items.map(i=>({name:i.name,selectedType:i.selectedType,qty:i.qty,finalPrice:i.price,price:i.price})),
    descuento,pct,totalFinal,
  };
  await push(ref(db,'reprints'),{orderKey:'__summary__',order:syntheticOrder,tableLabel:tLabel,total:totalFinal,ts:Date.now()});
  showNotif('order','🖨️ Enviado a imprimir',`${tLabel}${descuento>0?` · -${pct}%`:''} · $${totalFinal.toLocaleString()}`);
};
window.adminGroupCobrado=async keys=>{
  if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
  let total=0;let tableLabel3='';let personName3='';
  for(const k of keys){
    const o=DB.orders[k];if(!o)continue;
    total+=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
    if(!tableLabel3){const t=DB.tables[o.tableId];tableLabel3=t?t.label:(o.tableId||'Mesa');}
    if(!personName3&&o.personName)personName3=o.personName;
  }
  const grupoDisc=keys.map(k=>DB.orders[k]).find(o=>o&&o._grupoDescuento!=null);
  const preDisc=grupoDisc?{descuento:grupoDisc._grupoDescuento||0,pct:grupoDisc._grupoPct||0}:null;
  const existingPm=keys.map(k=>DB.orders[k]?.paymentMethod).find(Boolean)||null;
  const yaPagado=keys.reduce((s,k)=>{const o=DB.orders[k];return s+(o?o._pagosParciales||0:0);},0);
  const totalConDesc=preDisc?total-preDisc.descuento:total;
  const saldoRestante=Math.max(0,totalConDesc-yaPagado);
  const creditoInfo=personName3?findClienteByName(personName3):null;
  const creditoDisp=creditoInfo?creditoInfo.credito||0:0;

  // Verificar si la persona tiene deudas pendientes
  const deudaPersona=personName3?Object.values(DB.orders||{}).filter(o=>
    o.status==='deudor'&&
    ((o.deudorNombre||'').toLowerCase().trim()===personName3.toLowerCase().trim()||
     (o.personName||'').toLowerCase().trim()===personName3.toLowerCase().trim())
  ):[];
  const deudaTotal=(()=>{const nom=(personName3||"").toLowerCase().trim();return (window._deudorSaldoByNombre&&window._deudorSaldoByNombre[nom]!=null?window._deudorSaldoByNombre[nom]:[...Object.values(DB.orders||{}),...Object.values(DB.deudoresDB||{})].filter(o=>o.status==="deudor"&&((o.deudorNombre||"").toLowerCase().trim()===nom||(o.personName||"").toLowerCase().trim()===nom)).reduce((s,o)=>s+(o.saldoPendiente!=null?Number(o.saldoPendiente):0),0));})();

  const eleccion=await new Promise(res=>{
    const ov=document.createElement('div');
    ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
    ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
      <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Cobrar</div>
      <div style="font-size:13px;color:var(--muted);margin-bottom:12px">${tableLabel3}${personName3?' · '+personName3:''}</div>
      ${deudaTotal>0?`<div style="padding:10px 14px;background:#fef2f2;border:0.5px solid #fca5a5;border-radius:10px;margin-bottom:12px">
        <div style="font-size:13px;font-weight:600;color:#dc2626;margin-bottom:2px">⚠️ Este cliente tiene deudas pendientes</div>
        <div style="font-size:11px;color:#b91c1c">¿Desea cobrarla junto con este pedido?</div>
        <button id="ch-cobrar-deuda" style="margin-top:8px;width:100%;padding:7px;border-radius:7px;border:none;background:#dc2626;color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">→ Ir a Deudores</button>
      </div>`:''}
      <div style="background:var(--bg);border-radius:10px;padding:10px 14px;margin-bottom:12px">
        ${yaPagado>0?`<div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:12px;color:#059669">Ya pagado</span><span style="font-size:13px;font-weight:600;color:#059669">$${yaPagado.toLocaleString()}</span></div>`:''}
        <div style="display:flex;justify-content:space-between"><span style="font-size:13px;font-weight:600">Saldo</span><span style="font-size:18px;font-weight:700;color:var(--accent)">$${saldoRestante.toLocaleString()}</span></div>
        ${creditoDisp>0?`<div style="font-size:11px;color:#059669;margin-top:4px">💚 Crédito: $${creditoDisp.toLocaleString()}</div>`:''}
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <button id="ch-total" style="padding:11px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💵 Cobrar total ($${saldoRestante.toLocaleString()})</button>
        <button id="ch-parcial" style="padding:11px;border-radius:8px;border:0.5px solid #d97706;background:#fef3c7;color:#92400e;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💳 Pago parcial</button>
        ${yaPagado>0?'<button id="ch-deudor" style="padding:11px;border-radius:8px;border:0.5px solid #dc2626;background:#fef2f2;color:#dc2626;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">💳 Mandar resto a deudor</button>':''}
        <button id="ch-cancel" style="padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
      </div>
    </div>`;
    document.body.appendChild(ov);
    ov.querySelector('#ch-cobrar-deuda')?.addEventListener('click',()=>{ov.remove();res('ir-deudores');});
    ov.querySelector('#ch-total').onclick=()=>{ov.remove();res('total');};
    ov.querySelector('#ch-parcial').onclick=()=>{ov.remove();res('parcial');};
    ov.querySelector('#ch-deudor')?.addEventListener('click',()=>{ov.remove();res('deudor');});
    ov.querySelector('#ch-cancel').onclick=()=>{ov.remove();res(null);};
  });
  if(!eleccion)return;
  if(eleccion==='ir-deudores'){adminMainTab('deudores');return;}
  if(eleccion==='deudor'){adminGroupDeudor(keys,saldoRestante);return;}

  if(eleccion==='parcial'){
    const resultado=await new Promise(res=>{
      const ov=document.createElement('div');
      ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
      const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];
      let montoParcial=saldoRestante;let pmSel=null;
      const renderOv=()=>{
        ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
          <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Pago parcial</div>
          <div style="font-size:13px;color:var(--muted);margin-bottom:12px">Saldo total: <strong>$${saldoRestante.toLocaleString()}</strong></div>
          <div class="form-group" style="margin-bottom:12px"><label>Monto a cobrar ahora</label>
            <input id="pp-monto" type="number" min="1" max="${saldoRestante}" value="${montoParcial}" style="font-size:20px;font-weight:700;text-align:center;padding:10px;width:100%;border:1.5px solid var(--brand);border-radius:8px;font-family:inherit;box-sizing:border-box">
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">
            ${pms.map(p=>`<button data-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:1.5px solid ${pmSel===p.v?'var(--accent)':'var(--border)'};background:${pmSel===p.v?'#fff5f7':'var(--card)'};color:${pmSel===p.v?'var(--accent)':'var(--text)'};font-size:12px;font-weight:${pmSel===p.v?600:400};cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
          </div>
          <button id="pp-ok" ${pmSel?'':' disabled'} style="width:100%;padding:11px;border-radius:8px;border:none;background:${pmSel?'#059669':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${pmSel?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${pmSel?1:.6}">Registrar pago</button>
          <button id="pp-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:13px;color:var(--muted);cursor:pointer;font-family:inherit">Cancelar</button>
        </div>`;
        ov.querySelector('#pp-monto').addEventListener('input',e=>{montoParcial=Math.min(saldoRestante,Math.max(0,Number(e.target.value)||0));});
        ov.querySelectorAll('[data-pm]').forEach(btn=>{btn.onclick=()=>{pmSel=btn.dataset.pm;renderOv();};});
        ov.querySelector('#pp-ok')?.addEventListener('click',()=>{const m=Math.max(0,Number(ov.querySelector('#pp-monto').value)||0);if(!m||!pmSel)return;ov.remove();res({monto:m,pm:pmSel});});
        ov.querySelector('#pp-cancel').onclick=()=>{ov.remove();res(null);};
      };
      document.body.appendChild(ov);renderOv();
    });
    if(!resultado)return;
    const {monto:montoCobrado,pm}=resultado;
    const pmL2={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
    const hoy=new Date().toISOString().slice(0,10);
    await push(ref(db,'caja'),{tipo:'venta',concepto:`Pago parcial: ${tableLabel3}${personName3?' · '+personName3:''} (${pmL2[pm]||pm}) — quedan $${(saldoRestante-montoCobrado).toLocaleString()}`,monto:montoCobrado,fecha:hoy,ts:Date.now(),paymentMethod:pm,parcial:true});
    const nuevoYaPagado=yaPagado+montoCobrado;
    const cubierto=nuevoYaPagado>=totalConDesc;
    const nuevoPago2={monto:montoCobrado,pm,fecha:new Date().toISOString().slice(0,10),ts:Date.now()};
    let isFirst2=true;for(const k of keys){const o=DB.orders[k];if(!o)continue;const histData2=isFirst2?[...(Array.isArray(o._historialPagos)?o._historialPagos:Object.values(o._historialPagos||{})),nuevoPago2]:undefined;isFirst2=false;const upd2={...(histData2!==undefined?{_pagosParciales:nuevoYaPagado,_yaPago:nuevoYaPagado}:{}),_ultimoPm:pm,...(histData2!==undefined?{_historialPagos:histData2}:{}),...(cubierto?{status:'cobrado',paymentMethod:pm,cobradoAt:Date.now()}:{})};await update(ref(db,`orders/${k}`),upd2);}
    if(cubierto){const _pd=splitPrevDesc(keys);if(_pd)await update(ref(db,`orders/${keys[0]}`),{descuento:_pd});await descontarStockOrders(keys);}
    render();return;
  }

  // Pago total + crédito
  let creditoUsado=0;
  if(creditoDisp>0){
    const confirmar=await new Promise(res=>{
      const ov=document.createElement('div');
      ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
      const resto=Math.max(0,saldoRestante-Math.min(creditoDisp,saldoRestante));
      ov.innerHTML=`<div style="background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
        <div style="font-size:16px;font-weight:700;margin-bottom:8px">💚 Crédito a favor</div>
        <div style="background:#f0fdf4;border-radius:10px;padding:12px 14px;margin-bottom:14px;border:0.5px solid #bbf7d0">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span>Saldo</span><span style="font-weight:600">$${saldoRestante.toLocaleString()}</span></div>
          <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="color:#059669">Crédito</span><span style="font-weight:600;color:#059669">-$${creditoDisp.toLocaleString()}</span></div>
          <div style="border-top:0.5px solid #bbf7d0;margin:8px 0"></div>
          <div style="display:flex;justify-content:space-between"><span style="font-weight:600">A cobrar</span><span style="font-size:18px;font-weight:700;color:${resto===0?'#059669':'var(--accent)'}>$${resto.toLocaleString()}</span></div>
        </div>
        <div style="display:flex;gap:8px">
          <button id="cr-si" style="flex:1;padding:10px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">✓ Aplicar</button>
          <button id="cr-no" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">No</button>
        </div>
      </div>`;
      document.body.appendChild(ov);
      ov.querySelector('#cr-si').onclick=()=>{ov.remove();res('si');};
      ov.querySelector('#cr-no').onclick=()=>{ov.remove();res('no');};
    });
    if(confirmar==='si')creditoUsado=Math.min(creditoDisp,saldoRestante);
  }
  const totalParaPagar=Math.max(0,saldoRestante-creditoUsado);
  const res=totalParaPagar>0?await showPaymentChoiceModal(null,totalParaPagar,null,existingPm):null;
  if(totalParaPagar>0&&!res)return;
  const pm=res?.pm||'credito_cliente';const pmDetail=res?.pmDetail||null;
  const descuento=(res?.descuento||0)+creditoUsado+(preDisc?.descuento||0)+splitPrevDesc(keys);const pct=preDisc?.pct||res?.pct||0;
  const totalFinal=totalParaPagar-(res?.descuento||0);
  const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  for(const k of keys){await update(ref(db,`orders/${k}`),{status:'cobrado',paymentMethod:pm,cobradoAt:Date.now(),descuento:k===keys[0]?descuento:0,pct});}
  if(creditoUsado>0)await update(ref(db,`clientes/${creditoInfo.key}`),{credito:Math.max(0,creditoDisp-creditoUsado)});
  const hoy=new Date().toISOString().slice(0,10);
  await descontarStockOrders(keys);
  if(totalFinal>0&&getCajaAbierta()){
    if(pmDetail&&pmDetail.length>1){
      for(const p of pmDetail){const montoP=Number(p.monto)||0;if(!montoP)continue;await push(ref(db,'caja'),{tipo:'venta',concepto:`Venta: ${tableLabel3}${personName3?' · '+personName3:''} (${pmL[p.pm]||p.pm})${pct>0?` -${pct}%`:''}`,monto:montoP,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:p.pm,descuento:0,pct:0});}
    } else {
      await push(ref(db,'caja'),{tipo:'venta',concepto:`Venta: ${tableLabel3}${personName3?' · '+personName3:''} (${pmL[pm]||pm})${pct>0?` -${pct}%`:''}`,monto:totalFinal,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm,descuento,pct});
    }
  }
  render();
};

window.adminGroupDeudor=async(keys,saldoOverride)=>{
  let totalBase=0;let existingName='';
  for(const k of keys){
    const o=DB.orders[k];if(!o)continue;
    totalBase+=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
    if(!existingName&&o.personName)existingName=o.personName;
  }
  // Si viene de pago parcial, usar el saldo restante como base
  const yaPagadoDeudor=keys.reduce((s,k)=>{const o=DB.orders[k];return s+(o?o._pagosParciales||0:0);},0);
  const baseDeudor=saldoOverride!=null?saldoOverride:Math.max(0,totalBase-yaPagadoDeudor);
  // Leer descuento guardado del grupo
  const grupoDisc=keys.map(k=>DB.orders[k]).find(o=>o&&o._grupoDescuento!=null);
  const preDescuento=grupoDisc?grupoDisc._grupoDescuento:0;
  const prePct=grupoDisc?grupoDisc._grupoPct:10;
  const preActive=preDescuento>0;
  const clientesList=Object.values(DB.clientes||{}).map(c=>c.nombre).filter(Boolean).sort();
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  overlay.innerHTML=`<div style="background:#fff;border-radius:16px;padding:1.5rem;max-width:360px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
    <div style="font-size:16px;font-weight:600;margin-bottom:4px">💳 Registrar deudor</div>
    <div style="font-size:13px;color:#6b7280;margin-bottom:14px">Total: <strong style="color:#dc2626">$${baseDeudor.toLocaleString()}</strong>${yaPagadoDeudor>0?` <span style="font-size:11px;color:#059669">(ya pagado: $${yaPagadoDeudor.toLocaleString()})</span>`:''}</div>
    <div id="deudor-credito-info" style="display:none;padding:8px 12px;background:#f0fdf4;border-radius:8px;margin-bottom:10px;font-size:12px;color:#065f46;font-weight:600;border:0.5px solid #bbf7d0">💚 Tiene crédito a favor</div>
    <div class="form-group" style="margin-bottom:12px;position:relative">
      <label>Nombre del deudor <span style="color:var(--danger)">*</span></label>
      <input id="deudor-nombre-g" placeholder="Nombre" value="${existingName}"
        style="width:100%;padding:10px 12px;border:0.5px solid #e5e7eb;border-radius:8px;font-size:16px;font-family:inherit;box-sizing:border-box">
      <div id="deudor-dd-g" style="display:none;position:absolute;left:0;right:0;top:100%;background:#fff;border:0.5px solid #e5e7eb;border-radius:8px;z-index:10;max-height:160px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,.1)"></div>
    </div>
    <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:#f8f7f4;border-radius:10px;cursor:pointer;margin-bottom:4px">
      <input type="checkbox" id="deudor-disc-check" ${preActive?'checked':''} style="width:16px;height:16px;accent-color:#dc2626">
      <span style="font-size:13px;font-weight:600;flex:1">Descuento</span>
      <input type="number" id="deudor-disc-pct" min="1" max="100" value="${prePct}" style="width:50px;padding:3px 6px;border:0.5px solid #d1d5db;border-radius:6px;font-family:inherit;font-size:14px;font-weight:700;text-align:center">
      <span style="font-size:13px;font-weight:600">%</span>
    </label>
    <div id="deudor-disc-detail" style="display:${preActive?'flex':'none'};justify-content:space-between;align-items:center;padding:8px 14px;background:#f0fdf4;border-radius:0 0 10px 10px;margin-bottom:12px;border-top:0.5px solid #bbf7d0">
      <div><div style="font-size:11px;color:#9ca3af">Total original</div><div style="font-size:13px;color:#6b7280;text-decoration:line-through">$${totalBase.toLocaleString()}</div></div>
      <div id="deudor-disc-pct-label" style="font-size:12px;color:#dc2626;font-weight:600">-${prePct}%</div>
      <div><div style="font-size:11px;color:#9ca3af;text-align:right">Deuda a registrar</div><div id="deudor-disc-total" style="font-size:18px;font-weight:700;color:#059669">$${(totalBase-preDescuento).toLocaleString()}</div></div>
    </div>
    <div style="display:flex;gap:8px">
      <button id="deudor-ok-g" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Registrar deuda</button>
      <button id="deudor-cancel-g" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid #e5e7eb;background:transparent;font-size:14px;cursor:pointer;font-family:inherit;color:#6b7280">Cancelar</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  // Autocomplete
  const inp=overlay.querySelector('#deudor-nombre-g');
  const dd=overlay.querySelector('#deudor-dd-g');
  const showDD=filtered=>{
    dd.innerHTML='';
    filtered.forEach(n=>{
      const div=document.createElement('div');
      div.textContent=n;
      div.style.cssText='padding:10px 14px;cursor:pointer;font-size:14px;border-bottom:0.5px solid #f3f4f6';
      div.onmouseover=()=>div.style.background='#f9fafb';
      div.onmouseout=()=>div.style.background='';
      div.onclick=()=>{inp.value=n;dd.style.display='none';};
      dd.appendChild(div);
    });
    dd.style.display=filtered.length?'block':'none';
  };
  inp.addEventListener('input',()=>{
    const q=inp.value.toLowerCase();
    showDD(q?clientesList.filter(n=>n.toLowerCase().includes(q)):clientesList);
    const cli=findClienteByName(inp.value);
    const infoDiv=overlay.querySelector('#deudor-credito-info');
    if(infoDiv){if(cli&&cli.credito>0){infoDiv.textContent=`💚 Tiene $${cli.credito.toLocaleString()} de crédito a favor`;infoDiv.style.display='block';}else{infoDiv.style.display='none';}}
  });
  inp.addEventListener('focus',()=>{if(!inp.value)showDD(clientesList);});
  document.addEventListener('mousedown',e=>{if(!overlay.contains(e.target))dd.style.display='none';});
  setTimeout(()=>{if(!existingName)inp.focus();const cli=findClienteByName(existingName);const infoDiv=overlay.querySelector('#deudor-credito-info');if(infoDiv&&cli&&cli.credito>0){infoDiv.textContent=`💚 Tiene $${cli.credito.toLocaleString()} de crédito a favor`;infoDiv.style.display='block';}},50);
  const cleanup=()=>document.body.removeChild(overlay);
  overlay.querySelector('#deudor-cancel-g').onclick=cleanup;
  overlay.addEventListener('click',e=>{if(e.target===overlay)cleanup();});
  const discCheck=overlay.querySelector('#deudor-disc-check');
  const discPct=overlay.querySelector('#deudor-disc-pct');
  const discDetail=overlay.querySelector('#deudor-disc-detail');
  const updateDisc=()=>{
    const active=discCheck.checked;
    const p=Math.min(100,Math.max(1,Number(discPct.value)||10));
    discDetail.style.display=active?'flex':'none';
    if(active){
      overlay.querySelector('#deudor-disc-pct-label').textContent=`-${p}%`;
      overlay.querySelector('#deudor-disc-total').textContent=`$${(totalBase-Math.round(totalBase*(p/100))).toLocaleString()}`;
    }
  };
  discCheck.addEventListener('change',updateDisc);
  discPct.addEventListener('input',updateDisc);
  overlay.querySelector('#deudor-ok-g').onclick=async()=>{
    const nombre=(inp.value||'').trim();
    if(!nombre){inp.focus();return;}
    const conDesc=discCheck.checked;
    const pct=conDesc?Math.min(100,Math.max(1,Number(discPct.value)||10)):0;
    const descuento=conDesc?Math.round(baseDeudor*(pct/100)):0;
    let saldoPendiente=baseDeudor-descuento;

    // Aplicar crédito a favor si tiene
    const creditoCli=findClienteByName(nombre);
    const creditoDisp=creditoCli?creditoCli.credito||0:0;
    let creditoAplicado=0;
    if(creditoDisp>0){
      if(creditoDisp>=saldoPendiente){
        // El crédito cubre todo — no puede ir a deuda, cobrar directo
        cleanup();
        creditoAplicado=saldoPendiente;
        for(const k of keys){
          await update(ref(db,`orders/${k}`),{status:'cobrado',paymentMethod:'credito_cliente',cobradoAt:Date.now(),saldoPendiente:0});
        }
        await update(ref(db,`clientes/${creditoCli.key}`),{credito:Math.max(0,creditoDisp-creditoAplicado)});
        showNotif('order','💚 Cobrado con crédito',`$${creditoAplicado.toLocaleString()} descontados del crédito de ${nombre}`);
        render();return;
      }
      // El crédito cubre parcialmente — preguntar si aplicar
      const aplicar=confirm(`💚 ${nombre} tiene $${creditoDisp.toLocaleString()} de crédito a favor.\n¿Aplicarlo a esta deuda?\n\nDeuda: $${saldoPendiente.toLocaleString()}\nCon crédito: $${Math.max(0,saldoPendiente-creditoDisp).toLocaleString()}`);
      if(aplicar){
        creditoAplicado=Math.min(creditoDisp,saldoPendiente);
        saldoPendiente=Math.max(0,saldoPendiente-creditoAplicado);
      }
    }

    cleanup();
    // Calcular descuento real basado en diferencia con total original
    for(const k of keys){
      const o=DB.orders[k];
      const oTotal=o?(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0):0;
      const oDesc=conDesc?Math.round(oTotal*(pct/100)):0;
      const oSaldoBruto=Math.max(0,oTotal-oDesc);
      const proporcion=totalBase>0?oTotal/totalBase:1;
      const oSaldo=Math.max(0,Math.round(saldoPendiente*proporcion));
      const deudorUpdate={
        status:'deudor',deudorNombre:nombre,deudorApellido:'',
        deudorRegistradoAt:Date.now(),saldoPendiente:oSaldo,
        descuento:oDesc,pct,
        personName:nombre,orderMode:'individual',_noArchivar:true
      };
      await update(ref(db,`orders/${k}`),deudorUpdate);
      // También guardar en /deudores
      const oFull=DB.orders[k];
      if(oFull)await set(ref(db,`deudores/${k}`),{...oFull,...deudorUpdate});
    }
    // Actualizar crédito del cliente
    if(creditoAplicado>0&&creditoCli){
      await update(ref(db,`clientes/${creditoCli.key}`),{credito:Math.max(0,creditoDisp-creditoAplicado)});
      if(saldoPendiente===0){
        for(const k of keys) await update(ref(db,`orders/${k}`),{status:'cobrado',paymentMethod:'credito_cliente',cobradoAt:Date.now(),saldoPendiente:0});
        await descontarStockOrders(keys);
        render();return;
      }
    }
    await descontarStockOrders(keys);
    C.adminTab='deudores';render();
  };
};
window.adminGroupConfirmEntrega=async keys=>{
  for(const k of keys) await update(ref(db,`orders/${k}`),{readyAt:null});
};
window.reprintOrder=async key=>{
  const o=DB.orders[key];if(!o)return;
  // Escribe en Firebase/reprints — el script de Node lo escucha y reimprime
  await set(ref(db,`reprints/${key}`),{orderKey:key,requestedAt:Date.now()});
  showNotif('info','🖨️ Enviando a impresora...','La comanda se va a reimprimir en segundos');
};
window.adminMarkPreparing=async key=>{ await update(ref(db,`orders/${key}`),{status:'preparing'}); };
window.adminConfirmEntrega=async key=>{ await update(ref(db,`orders/${key}`),{readyAt:null}); };
window.markDelivered=async key=>{
  await update(ref(db,`orders/${key}`),{status:'delivered'});
  // Stock ya no se descuenta aquí — se descuenta al cobrar o mandar a deuda
};

async function descontarStockOrders(keys){
  for(const key of keys){
    const o=DB.orders[key];
    if(!o||o._stockDescontado)continue; // evitar doble descuento
    if(o&&o.items){
      for(const item of o.items){
        const dishEntry=Object.entries(DB.dishes).find(([,d])=>d.name===item.name);
        const cafEntry=Object.entries(DB.cafeteriaItems||{}).find(([,d])=>d.name===item.name);
        const d=dishEntry?dishEntry[1]:cafEntry?cafEntry[1]:null;
        const dKey=dishEntry?dishEntry[0]:cafEntry?cafEntry[0]:null;
        const dbPath=dishEntry?'dishes':cafEntry?'cafeteriaItems':null;
        if(!d||!dKey||!dbPath)continue;
        const recipe=d.recipe||[];
        if(recipe.length>0){
          for(const r of recipe){
            const ing=DB.ingredients[r.ingredientId];
            if(ing==null)continue;
            const newStock=Math.max(0,(ing.stock||0)-r.qty*item.qty);
            await update(ref(db,`ingredients/${r.ingredientId}`),{stock:newStock});
          }
        } else if(d.stock!=null){
          const newStock=Math.max(0,(d.stock||0)-item.qty);
          await update(ref(db,`${dbPath}/${dKey}`),{stock:newStock});
          if(newStock===0) showNotif('alert','Sin stock: '+d.name,'Quedan 0 unidades');
          else if(d.alertAt!=null&&newStock<=d.alertAt) showNotif('alert','⚠️ Stock bajo: '+d.name,'Quedan '+newStock);
        }
      }
    }
    await update(ref(db,`orders/${key}`),{_stockDescontado:true});
  }
}

// ── EDICIÓN DE PEDIDOS PENDIENTES (ADMIN) ─────────
window.adminEditOrder=key=>{
  const o=DB.orders[key];if(!o)return;
  window._adminEditKey=key;
  window._adminEditItems=JSON.parse(JSON.stringify(o.items||[]));
  C.adminEditOrderKey=key;
  render();
};
window.adminCancelEdit=()=>{
  C.adminEditOrderKey=null;
  window._adminEditKey=null;
  window._adminEditItems=null;
  render();
};

// Búsqueda de items para agregar al pedido en edición
window.updateEditOrderSearch=()=>{
  const inp=document.getElementById('edit-order-search');
  const list=document.getElementById('edit-order-results');
  if(!list)return;
  const val=inp?inp.value:'';
  const search=val.toLowerCase().trim();
  if(search.length<1){list.style.display='none';list.innerHTML='';return;}
  const allItems=[
    ...Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k,_src:'dishes'})),
    ...Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k,_src:'cafeteria',emoji:v.emoji||'☕'})),
    ...Object.entries(DB.kioskItems||{}).map(([k,v])=>({...v,_key:k,_src:'kiosko',emoji:'🏪'}))
  ].filter(d=>!d.unavailable&&d.name.toLowerCase().includes(search));
  const seen=new Set();
  const unique=allItems.filter(d=>{const k=d.name+'|'+d._src;if(seen.has(k))return false;seen.add(k);return true;});
  list.style.display='block';
  if(unique.length===0){list.innerHTML='<div style="padding:8px 12px;font-size:13px;color:var(--muted)">Sin resultados</div>';return;}
  list.innerHTML=unique.map(d=>'<div onclick="addItemToEditOrder(\''+d._key+'\',\''+d._src+'\')" style="display:flex;align-items:center;gap:10px;padding:8px 12px;cursor:pointer;border-bottom:0.5px solid var(--border)" onmouseover="this.style.background=\'var(--bg)\'" onmouseout="this.style.background=\'\'">'+
    '<span style="font-size:16px">'+(d.emoji||'🍽️')+'</span>'+
    '<div style="flex:1"><div style="font-size:13px;font-weight:500">'+d.name+'</div><div style="font-size:11px;color:var(--muted)">'+(d._src==='cafeteria'?'☕ Cafetería':d._src==='kiosko'?'🏪 Kiosko':'🍽 Restaurant')+(d.hasTypes&&(d.types||[]).length>0?' · variantes':'')+'</div></div>'+
    '<span style="font-size:13px;font-weight:600;color:var(--accent)">$'+Number(d.price).toLocaleString()+'</span>'+
    '</div>').join('');
};
window.addItemToEditOrder=(key,src)=>{
  if(!window._adminEditItems)return;
  const d=src==='cafeteria'?DB.cafeteriaItems[key]:src==='kiosko'?DB.kioskItems[key]:DB.dishes[key];
  if(!d)return;
  // Si el plato tiene variantes, no podemos elegirlas aquí — agregar sin variante
  const existing=window._adminEditItems.find(i=>i.name===d.name&&!i.selectedType);
  if(existing){existing.qty+=1;}
  else{
    window._adminEditItems.push({
      name:d.name,qty:1,price:Number(d.price),
      finalPrice:Number(d.price),excluded:[],selectedType:null,
      isCafeteria:src==='cafeteria',emoji:d.emoji||null
    });
  }
  // Limpiar búsqueda y re-render
  const inp=document.getElementById('edit-order-search');
  if(inp)inp.value='';
  render();
};
window.adminOrderQty=(idx,delta)=>{
  if(!window._adminEditItems)return;
  window._adminEditItems[idx].qty=Math.max(1,window._adminEditItems[idx].qty+delta);
  render();
};
window.adminOrderRemoveItem=idx=>{
  if(!window._adminEditItems)return;
  if(window._adminEditItems.length===1){alert('El pedido debe tener al menos un ítem. Si querés cancelarlo usá "Cancelar pedido".');return;}
  window._adminEditItems.splice(idx,1);
  render();
};
window.adminSaveOrderEdit=async()=>{
  const key=window._adminEditKey;
  if(!key||!window._adminEditItems||!window._adminEditItems.length)return;
  await update(ref(db,`orders/${key}`),{items:window._adminEditItems});
  C.adminEditOrderKey=null;
  window._adminEditKey=null;
  window._adminEditItems=null;
  render();
};
window.adminDeleteOrder=async()=>{
  const key=window._adminEditKey;
  if(!key)return;
  if(!confirm('¿Cancelar este pedido? Se eliminará definitivamente y el comensal verá un aviso.'))return;
  const o=DB.orders[key];
  // Escribir aviso de cancelación en Firebase para que el comensal lo vea
  if(o&&o.tableId){
    await set(ref(db,`cancellations/${o.tableId}`),{
      tableId:o.tableId,
      personName:o.personName||null,
      orderMode:o.orderMode||null,
      cancelledAt:Date.now()
    });
  }
  await remove(ref(db,`orders/${key}`));
  C.adminEditOrderKey=null;
  window._adminEditKey=null;
  window._adminEditItems=null;
  render();
};
window.dismissCancellation=async()=>{
  if(C.customerTableId){
    await remove(ref(db,`cancellations/${C.customerTableId}`));
  }
  // Resetear el comensal a la pantalla del menú
  C.cart={};
  C.customerStep='menu';
  render();
};
window.markCobrado=async key=>{
  if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
  const o=DB.orders[key];
  // Verificar método de pago
  if(!o||!o.paymentMethod){
    const pmChoice=await showPaymentChoiceModal(key);
    if(!pmChoice)return;
    await update(ref(db,`orders/${key}`),{paymentMethod:pmChoice});
  }
  await update(ref(db,`orders/${key}`),{status:'cobrado'});
  // Si la caja está abierta hoy, registrar ingreso automáticamente
  if(getCajaAbierta()){
    const o=DB.orders[key];
    if(o&&o.items){
      const total=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
      if(total>0){
        const table=DB.tables[o.tableId];
        const tLabel=table?table.label:o.tableId;
        const pm=o.paymentMethod;
        const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
        const concepto=`${tLabel}${o.personName?' · '+o.personName:''}${pm?' ('+pmL[pm]+')':''}`;
        const hoy=new Date().toISOString().slice(0,10);
        await push(ref(db,'caja'),{tipo:'venta',concepto,monto:total,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:pm||null});
      }
    }
  }
};
window.clearHistory=async()=>{
  const cobradoKeys=Object.entries(DB.orders).filter(([,o])=>o.status==='cobrado').map(([k])=>k);
  if(!cobradoKeys.length)return;
  if(!confirm(`¿Eliminar ${cobradoKeys.length} pedido${cobradoKeys.length!==1?'s':''} cobrado${cobradoKeys.length!==1?'s':''}? Esta acción no se puede deshacer.`))return;
  await Promise.all(cobradoKeys.map(k=>remove(ref(db,`orders/${k}`))));
};
// Modal para elegir medio de pago (retorna Promise<string|null>)
function showDiscountModal(totalBase, preDiscount){
  return new Promise(resolve=>{
    const overlay=document.createElement('div');
    overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
    let discActive=preDiscount&&preDiscount.descuento>0;
    let pct=preDiscount?preDiscount.pct:10;
    const render=()=>{
      const descuento=discActive?Math.round(totalBase*(pct/100)):0;
      overlay.querySelector('#disc-body').innerHTML=`
        <div style="display:flex;align-items:center;gap:10px;padding:12px 14px;background:#f8f7f4;border-radius:${discActive?'10px 10px 0 0':'10px'};cursor:pointer;margin-bottom:${discActive?'0':'16px'}">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;flex:1">
            <input type="checkbox" id="disc-check" ${discActive?'checked':''} style="width:18px;height:18px;cursor:pointer;accent-color:var(--brand)">
            <span style="font-size:14px;font-weight:600">Descuento</span>
          </label>
          <div style="display:flex;align-items:center;gap:4px">
            <input type="number" id="disc-pct" min="1" max="100" value="${pct}" ${!discActive?'disabled':''} style="width:54px;padding:4px 6px;border:0.5px solid ${discActive?'var(--brand)':'#d1d5db'};border-radius:6px;font-family:inherit;font-size:15px;font-weight:700;text-align:center;color:${discActive?'var(--brand)':'#9ca3af'};background:${discActive?'#fff':'#f3f4f6'}">
            <span style="font-size:14px;font-weight:700;color:${discActive?'var(--brand)':'#9ca3af'}">%</span>
          </div>
          ${discActive?`<span style="font-size:13px;color:#dc2626;font-weight:600">-$${descuento.toLocaleString()}</span>`:''}
        </div>
        ${discActive?`<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;background:#f0fdf4;border-radius:0 0 10px 10px;margin-bottom:16px;border-top:0.5px solid #bbf7d0">
          <div><div style="font-size:11px;color:#9ca3af">Original</div><div style="font-size:13px;color:#6b7280;text-decoration:line-through">$${totalBase.toLocaleString()}</div></div>
          <div style="font-size:13px;color:#dc2626;font-weight:600">-${pct}%</div>
          <div><div style="font-size:11px;color:#9ca3af;text-align:right">A cobrar</div><div style="font-size:20px;font-weight:700;color:#059669">$${(totalBase-descuento).toLocaleString()}</div></div>
        </div>`:''}
        <div style="display:flex;gap:8px">
          <button id="disc-cancel" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid #e5e7eb;background:transparent;font-size:14px;cursor:pointer;font-family:inherit;color:#6b7280">Cancelar</button>
          <button id="disc-ok" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">Confirmar</button>
        </div>`;
      overlay.querySelector('#disc-check')?.addEventListener('change',e=>{discActive=e.target.checked;const p=overlay.querySelector('#disc-pct');if(p)pct=Number(p.value)||10;render();});
      overlay.querySelector('#disc-pct')?.addEventListener('change',e=>{pct=Math.min(100,Math.max(1,Number(e.target.value)||10));render();});
      overlay.querySelector('#disc-ok').onclick=()=>{
        const descuento=discActive?Math.round(totalBase*(pct/100)):0;
        document.body.removeChild(overlay);resolve({descuento,pct:discActive?pct:0});
      };
      overlay.querySelector('#disc-cancel').onclick=()=>{document.body.removeChild(overlay);resolve(null);};
    };
    overlay.innerHTML=`<div style="background:#fff;border-radius:16px;padding:1.5rem;max-width:320px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3)">
      <div style="font-size:16px;font-weight:600;margin-bottom:16px">¿Aplicar descuento?</div>
      <div id="disc-body"></div>
    </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click',e=>{if(e.target===overlay){document.body.removeChild(overlay);resolve(null);}});
    render();
  });
}
function showPaymentChoiceModal(orderKey, totalBase, preDiscount, existingPm){
  return new Promise(resolve=>{
    const overlay=document.createElement('div');
    overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
    const pms=[{v:'efectivo',l:'💵 Efectivo'},{v:'debito',l:'💳 Débito'},{v:'credito',l:'💳 Crédito'},{v:'transferencia',l:'📱 Transferencia'},{v:'mercadopago',l:'📱 Mercado Pago'}];
    const showTotal=totalBase!=null&&totalBase>0;
    const _desc10=showTotal?Math.round(totalBase*0.1):0;

    // State — pre-cargar descuento y medio de pago si vienen
    let descuento=preDiscount?preDiscount.descuento:0;
    let pct=preDiscount?preDiscount.pct:10;
    let discActive=preDiscount&&preDiscount.descuento>0;
    // Pre-cargar el medio de pago existente si lo hay
    let payments=existingPm&&existingPm!=='mixto'?[{pm:existingPm,monto:showTotal?(totalBase-descuento):0}]:[];

    const render=()=>{
      const totalPagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
      const descMonto=showTotal&&discActive?Math.round(totalBase*(pct/100)):0;
      descuento=descMonto;
      const totalCobrar=showTotal?(totalBase-descuento):0;
      const restante=showTotal?Math.max(0,totalCobrar-totalPagado):0;
      const pctVal=pct||10;

      overlay.querySelector('#pm-body').innerHTML=`
        ${showTotal?`<div style="margin-bottom:14px">
          <div style="display:flex;align-items:center;gap:10px;padding:12px 14px;background:#f8f7f4;border-radius:${discActive?'10px 10px 0 0':'10px'}">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;flex:1">
              <input type="checkbox" id="pm-disc-check" ${discActive?'checked':''} style="width:18px;height:18px;cursor:pointer;accent-color:var(--brand)">
              <span style="font-size:14px;font-weight:600">Descuento</span>
            </label>
            <div style="display:flex;align-items:center;gap:4px">
              <input type="number" id="pm-disc-pct" min="1" max="100" value="${pctVal}" ${!discActive?'disabled':''} style="width:54px;padding:4px 6px;border:0.5px solid ${discActive?'var(--brand)':'#d1d5db'};border-radius:6px;font-family:inherit;font-size:15px;font-weight:700;text-align:center;color:${discActive?'var(--brand)':'#9ca3af'};background:${discActive?'#fff':'#f3f4f6'}">
              <span style="font-size:14px;font-weight:600;color:${discActive?'var(--brand)':'#9ca3af'}">%</span>
            </div>
            ${discActive?`<span style="font-size:13px;color:#dc2626;font-weight:600">-$${descMonto.toLocaleString()}</span>`:''}
          </div>
          ${discActive?`<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;background:#f0fdf4;border-radius:0 0 10px 10px;border-top:0.5px solid #bbf7d0">
            <div><div style="font-size:11px;color:#9ca3af">Original</div><div style="font-size:13px;color:#6b7280;text-decoration:line-through">$${totalBase.toLocaleString()}</div></div>
            <div style="font-size:13px;color:#dc2626;font-weight:600">-${pctVal}%</div>
            <div><div style="font-size:11px;color:#9ca3af;text-align:right">A cobrar</div><div style="font-size:18px;font-weight:700;color:#059669">$${totalCobrar.toLocaleString()}</div></div>
          </div>`:''}
        </div>`:''}

        <div style="font-size:12px;font-weight:600;color:#6b7280;margin-bottom:8px">MEDIOS DE PAGO</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">
          ${pms.map(p=>`<button data-add-pm="${p.v}" style="padding:7px 10px;border-radius:8px;border:0.5px solid #e5e7eb;background:#fff;font-size:13px;cursor:pointer;font-family:inherit">${p.l}</button>`).join('')}
        </div>

        ${payments.length>0?`<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px">
          ${payments.map((p,i)=>{
            const pm=pms.find(x=>x.v===p.pm);
            return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:#f8f7f4;border-radius:8px;border:0.5px solid #e5e7eb">
              <span style="font-size:13px;flex:1;font-weight:500">${pm?pm.l:p.pm}</span>
              <span style="font-size:12px;color:#6b7280">$</span>
              <input type="number" min="0" value="${p.monto||''}" placeholder="${restante>0&&i===payments.length-1?restante:''}" data-pm-idx="${i}"
                style="width:90px;padding:4px 8px;border:0.5px solid #d1d5db;border-radius:6px;font-family:inherit;font-size:14px;font-weight:600;text-align:right">
              <button data-rm-pm="${i}" style="width:22px;height:22px;border-radius:50%;border:none;background:#fee2e2;color:#b91c1c;font-size:14px;cursor:pointer;line-height:1">×</button>
            </div>`;
          }).join('')}
        </div>`:''}

        ${showTotal?`<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;background:${restante===0&&payments.length>0?'#f0fdf4':'#fff7ed'};border-radius:8px;margin-bottom:14px;border:0.5px solid ${restante===0&&payments.length>0?'#bbf7d0':'#fed7aa'}">
          <span style="font-size:13px;font-weight:600;color:#6b7280">Total a cobrar: <strong style="color:#111">$${totalCobrar.toLocaleString()}</strong></span>
          <span style="font-size:13px;font-weight:600;color:${restante===0&&payments.length>0?'#059669':'#d97706'}">
            ${restante===0&&payments.length>0?'✓ Completo':`Falta: $${restante.toLocaleString()}`}
          </span>
        </div>`:''}

        ${(()=>{const canConfirm=payments.length>0&&(!showTotal||restante===0);return `<button id="pm-confirm" ${!canConfirm?'disabled':''} style="width:100%;padding:11px;border-radius:8px;border:none;background:${canConfirm?'var(--brand)':'#d1d5db'};color:#fff;font-size:15px;font-weight:600;cursor:${canConfirm?'pointer':'not-allowed'};font-family:inherit;margin-bottom:8px;opacity:${canConfirm?1:0.6}">
          ${payments.length===0?'Elegí al menos un medio':restante>0?`Falta $${restante.toLocaleString()}`:'Confirmar cobro'}
        </button>`;})()}
        <button id="pm-cancel" style="width:100%;padding:8px;border-radius:8px;border:0.5px solid #e5e7eb;background:transparent;font-size:13px;color:#6b7280;cursor:pointer;font-family:inherit">Cancelar</button>
      `;

      // Bind events
      overlay.querySelector('#pm-disc-check')?.addEventListener('change',e=>{
        discActive=e.target.checked;
        const pctInp=overlay.querySelector('#pm-disc-pct');
        if(pctInp)pct=Number(pctInp.value)||10;
        render();
      });
      overlay.querySelector('#pm-disc-pct')?.addEventListener('change',e=>{
        pct=Math.min(100,Math.max(1,Number(e.target.value)||10));
        render();
      });
      overlay.querySelector('#pm-disc-pct')?.addEventListener('input',e=>{
        pct=Math.min(100,Math.max(1,Number(e.target.value)||10));
        // Actualizar descuento sin re-render completo
        descuento=showTotal&&discActive?Math.round(totalBase*(pct/100)):0;
      });
      overlay.querySelectorAll('[data-add-pm]').forEach(btn=>{
        btn.addEventListener('click',()=>{
          const pm=btn.dataset.addPm;
          // Si ya existe ese medio, no duplicar
          if(!payments.find(p=>p.pm===pm)){
            // Pre-cargar con el restante si es el primero
            const totalCobrar2=showTotal?(totalBase-descuento):0;
            const totalPagado2=payments.reduce((s,p)=>s+Number(p.monto||0),0);
            const restante2=showTotal?Math.max(0,totalCobrar2-totalPagado2):0;
            payments.push({pm,monto:restante2>0?restante2:''});
            render();
          }
        });
      });
      overlay.querySelectorAll('[data-pm-idx]').forEach(inp=>{
        inp.addEventListener('input',e=>{
          payments[parseInt(inp.dataset.pmIdx)].monto=e.target.value;
          // No re-render para no perder foco, solo actualizar restante label
        });
        inp.addEventListener('change',()=>render());
      });
      overlay.querySelectorAll('[data-rm-pm]').forEach(btn=>{
        btn.addEventListener('click',()=>{payments.splice(parseInt(btn.dataset.rmPm),1);render();});
      });
      overlay.querySelector('#pm-confirm')?.addEventListener('click',()=>{
        if(!payments.length)return;
        if(payments.length>1&&showTotal){
          const totalCobrar2=totalBase-descuento;
          const totalPagado=payments.reduce((s,p)=>s+Number(p.monto||0),0);
          if(Math.abs(totalPagado-totalCobrar2)>1){
            alert(`La suma de los medios de pago ($${totalPagado.toLocaleString()}) no coincide con el total a cobrar ($${totalCobrar2.toLocaleString()}). Ajustá los montos.`);
            return;
          }
        }
        const pm=payments.length===1?payments[0].pm:'mixto';
        const pmDetail=payments.map(p=>({pm:p.pm,monto:Number(p.monto)||0}));
        document.body.removeChild(overlay);
        resolve(showTotal
          ?{pm,pmDetail,descuento,pct:discActive?pct:0,totalFinal:totalBase-descuento}
          :{pm,pmDetail});
      });
      overlay.querySelector('#pm-cancel')?.addEventListener('click',()=>{document.body.removeChild(overlay);resolve(null);});
    };

    overlay.innerHTML=`<div style="background:#fff;border-radius:16px;padding:1.5rem;max-width:380px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.3);max-height:90vh;overflow-y:auto">
      <div style="font-size:16px;font-weight:600;margin-bottom:4px">Medio de pago</div>
      <div style="font-size:13px;color:#6b7280;margin-bottom:14px">Podés elegir más de uno</div>
      <div id="pm-body"></div>
    </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click',e=>{if(e.target===overlay){document.body.removeChild(overlay);resolve(null);}});
    render();
  });
}
window.markGroupCobrado=async gi=>{
  const g=window._billedGroups&&window._billedGroups[gi];if(!g)return;
  if(!getCajaAbierta()){alert('La caja está cerrada. Abrí la caja antes de cobrar.');return;}
  const totalBase=g.orders.reduce((s,o)=>(o.items||[]).reduce((si,i)=>si+(i.finalPrice||i.price)*i.qty,s),0);
  const pm=g.paymentMethod||g.orders.find(o=>o.paymentMethod)?.paymentMethod||null;
  let finalPm=pm;let descuento=0;let pct=0;
  if(finalPm){
    // Medio de pago ya elegido por la moza — solo pedir descuento
    const disc=await showDiscountModal(totalBase);
    descuento=disc.descuento;pct=disc.pct;
  } else {
    const res=await showPaymentChoiceModal(null,totalBase);
    if(!res)return;
    finalPm=res.pm;descuento=res.descuento||0;pct=res.pct||0;
  }
  const totalFinal=totalBase-descuento;
  for(const o of g.orders){await update(ref(db,`orders/${o._key}`),{status:'cobrado',paymentMethod:finalPm,descuento,pct});}
  if(getCajaAbierta()&&totalFinal>0){
    const table=DB.tables[g.tableId];const tLabel=table?table.label:g.tableId;
    const pmL={efectivo:'Efectivo',debito:'Débito',credito:'Crédito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
    const concepto=`${tLabel}${g.personName?' · '+g.personName:''} (${pmL[finalPm]||finalPm})${pct>0?` -${pct}%`:''}`;
    const hoy=new Date().toISOString().slice(0,10);
    await push(ref(db,'caja'),{tipo:'venta',concepto,monto:totalFinal,fecha:hoy,ts:Date.now(),desc:'',paymentMethod:finalPm,descuento,pct});
  }
};
window.printGroupPDF=gi=>{
  const g=window._billedGroups&&window._billedGroups[gi];if(!g)return;
  const pmLabels={efectivo:'Efectivo',credito:'Tarjeta de crédito',debito:'Tarjeta de débito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  const tbl=tableLabel(g.tableId);
  const chip=g.orderMode==='individual'&&g.personName?` · 👤 ${g.personName}`:'';
  const seen={};g.orders.forEach(o=>(o.items||[]).forEach(i=>{if(seen[i.name])seen[i.name].qty+=i.qty;else seen[i.name]={...i};}));
  const allItems=Object.values(seen);
  const total=allItems.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
  const pm=g.paymentMethod||g.orders.find(o=>o.paymentMethod)?.paymentMethod||null;
  const rows=allItems.map(i=>`<tr><td>${i.qty}×</td><td><strong>${i.name}</strong>${i.selectedType?` <em>(${i.selectedType})</em>`:''}</td><td style="text-align:right">$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</td></tr>`).join('');
  const pmLine=pm?`<p style="margin:6px 0;color:#166534;font-size:14px">✓ <strong>Medio de pago:</strong> ${pmLabels[pm]||pm}</p>`:'';
  const w=window.open('','_blank','width=400,height=600');
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Resumen cuenta</title><style>body{font-family:sans-serif;padding:20px;max-width:340px;margin:0 auto}h2{font-size:18px;margin:0 0 4px}p{margin:4px 0;font-size:13px;color:#555}table{width:100%;border-collapse:collapse;margin:12px 0}td{padding:4px 2px;font-size:14px;vertical-align:top}tr:not(:last-child) td{border-bottom:1px solid #eee}.total-row td{font-weight:700;font-size:15px;border-top:2px solid #111;padding-top:8px}.footer{margin-top:14px;font-size:12px;color:#888;text-align:center}@media print{body{padding:8px}}</style></head><body><h2>TTR Bar Club</h2><p>${tbl}${chip}</p><hr style="margin:10px 0"><table>${rows}<tr class="total-row"><td colspan="2">Total</td><td style="text-align:right">$${total.toLocaleString()}</td></tr></table>${pmLine}<div class="footer">¡Gracias por su visita!</div><script>window.onload=function(){window.print();}<\/script></body></html>`);
  w.document.close();
};
window.printOrderPDF=key=>{
  const o=DB.orders[key];if(!o)return;
  const pmLabels={efectivo:'Efectivo',credito:'Tarjeta de crédito',debito:'Tarjeta de débito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  const tbl=tableLabel(o.tableId);
  const chip=o.orderMode==='individual'&&o.personName?` · 👤 ${o.personName}`:'';
  const total=(o.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
  const rows=(o.items||[]).map(i=>`<tr><td>${i.qty}×</td><td><strong>${i.name}</strong>${i.selectedType?` <em>(${i.selectedType})</em>`:''}<br>${i.excluded&&i.excluded.length?`<small style="color:#888">sin: ${i.excluded.join(', ')}</small>`:''}</td><td style="text-align:right">$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</td></tr>`).join('');
  const pm=o.paymentMethod?`<p style="margin:6px 0;color:#166534;font-size:14px">✓ <strong>Medio de pago:</strong> ${pmLabels[o.paymentMethod]||o.paymentMethod}</p>`:'';
  const w=window.open('','_blank','width=400,height=600');
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Resumen pedido</title><style>body{font-family:sans-serif;padding:20px;max-width:340px;margin:0 auto}h2{font-size:18px;margin:0 0 4px}p{margin:4px 0;font-size:13px;color:#555}table{width:100%;border-collapse:collapse;margin:12px 0}td{padding:4px 2px;font-size:14px;vertical-align:top}tr:not(:last-child) td{border-bottom:1px solid #eee}.total-row td{font-weight:700;font-size:15px;border-top:2px solid #111;padding-top:8px}.footer{margin-top:14px;font-size:12px;color:#888;text-align:center}@media print{body{padding:8px}}</style></head><body><h2>TTR Bar Club</h2><p>${tbl}${chip}</p><p>${o.time}</p><hr style="margin:10px 0"><table>${rows}<tr class="total-row"><td colspan="2">Total</td><td style="text-align:right">$${total.toLocaleString()}</td></tr></table>${pm}<div class="footer">¡Gracias por su visita!</div><script>window.onload=function(){window.print();}<\/script></body></html>`);
  w.document.close();
};
window.setHistFilter=f=>{C.historyFilter=f;render();};

// ── AVAILABILITY TOGGLE ───────────────────────────
window.toggleAvailability=(key,currentlyUnavail)=>{
  update(ref(db,`dishes/${key}`),{unavailable:!currentlyUnavail});
};

// ── CATEGORY CRUD ─────────────────────────────────
window.uCat=(field,val)=>{
  const o=C.editingCat||C.newCat;
  o[field]=val;
  // only re-render for boolean toggle, not for text typing
  if(typeof val==='boolean') render();
};
window.addCat=()=>{
  const c=C.newCat;
  if(!c.label.trim()){alert('Ingresá un nombre para la categoría');return;}
  const order=Object.keys(DB.categories||{}).length;
  push(ref(db,'categories'),{label:c.label.trim(),icon:c.icon||'🍽️',isPromo:c.isPromo||false,order});
  C.newCat={label:'',icon:'🍽️',isPromo:false};
  render();
};
window.editCat=key=>{C.editingCat={...DB.categories[key],_key:key};render();};
window.saveEditCat=()=>{
  const {_key,...data}=C.editingCat;
  set(ref(db,`categories/${_key}`),data);
  C.editingCat=null;render();
};
window.cancelEditCat=()=>{C.editingCat=null;render();};
window.deleteCat=(key,dishCount)=>{
  if(dishCount>0){
    alert(`No se puede eliminar: la categoría tiene ${dishCount} plato${dishCount!==1?'s':''} asignado${dishCount!==1?'s':''}. Primero mové o eliminá los platos.`);
    return;
  }
  if(confirm('¿Eliminar esta categoría?'))remove(ref(db,`categories/${key}`));
};

window.moveCat=(key,direction)=>{
  const cats=getCats();
  const idx=cats.findIndex(c=>c._key===key);
  if(idx===-1)return;
  const swapIdx=idx+direction;
  if(swapIdx<0||swapIdx>=cats.length)return;
  // swap order values between the two categories
  const a=cats[idx];
  const b=cats[swapIdx];
  const aOrder=a.order!==undefined?a.order:idx;
  const bOrder=b.order!==undefined?b.order:swapIdx;
  update(ref(db,`categories/${a._key}`),{order:bOrder});
  update(ref(db,`categories/${b._key}`),{order:aOrder});
};

// ══════════════════════════════════════════════════
// CUSTOMER
// ══════════════════════════════════════════════════
function renderCustomer(){
  const mc=document.getElementById('main-content');
  const step=C.customerStep;
  // Detectar si el admin canceló un pedido de esta mesa
  if(C.customerTableId && DB.cancellations && DB.cancellations[C.customerTableId]){
    const info=DB.cancellations[C.customerTableId];
    const name=info.personName;
    // Solo mostrar si aplica al comensal actual (modo individual: mismo nombre, o modo general)
    const relevant=!name||(C.orderMode==='individual'&&C.customerName===name)||C.orderMode!=='individual';
    if(relevant){
      mc.innerHTML=`<div class="content"><div class="thanks-screen" style="gap:1.25rem">
        <div style="font-size:56px">❌</div>
        <div style="font-family:'Playfair Display',serif;font-size:22px;color:var(--text);text-align:center">Tu pedido fue cancelado</div>
        <div style="font-size:15px;color:var(--muted);max-width:280px;text-align:center;line-height:1.6">El pedido fue cancelado por el local. Si tenés alguna duda consultá con el mozo.</div>
        <button class="btn btn-primary" onclick="dismissCancellation()" style="margin-top:.5rem">Entendido</button>
      </div></div>`;
      return;
    }
  }
  if(step==='mesa')renderMesaScreen(mc);
  else if(step==='modeChoice')renderModeChoice(mc);
  else if(step==='nameInput')renderNameInput(mc);
  else if(step==='confirm')renderConfirmScreen(mc);
  else if(step==='payment')renderPaymentScreen(mc);
  else if(step==='bill')renderBillScreen(mc);
  else if(step==='thanks')renderThanksScreen(mc);
  else renderMenuWithCart(mc);
}

function renderMesaScreen(mc){
  const tables=Object.entries(DB.tables).map(([k,v])=>({...v,_key:k}));
  if(!tablesLoaded){mc.innerHTML=`<div class="content"><div style="text-align:center;padding:4rem 1rem"><div class="spinner" style="margin:0 auto 1rem"></div><div style="font-size:14px;color:var(--muted)">Iniciando TTR Bar Club...</div></div></div>`;return;}
  if(tables.length===0){mc.innerHTML=`<div class="content"><div style="text-align:center;padding:4rem 1rem"><div style="font-size:40px;margin-bottom:1rem">🪑</div><div style="font-family:'Playfair Display',serif;font-size:22px">No hay mesas configuradas</div></div></div>`;return;}
  let h=`<div class="content"><div class="mesa-screen"><div style="width:100%;max-width:480px"><div class="mesa-title" style="margin-bottom:1.5rem">¿En qué mesa<br>estás sentado?</div><div class="mesa-grid">`;
  tables.forEach(t=>{const occ=tableOccupied(t._key);h+=`<button class="mesa-btn" onclick="selectMesa('${t._key}')" style="${occ?'border-color:#f59e0b;':''}"><div>${t.label}</div>${t.capacity?`<div class="mesa-btn-label">${t.capacity} personas</div>`:''}</button>`;});
  h+=`</div></div><div style="margin-top:2rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div></div></div>`;mc.innerHTML=h;
}
window.selectMesa=id=>{C.customerTableId=id;C.orderMode='individual';initCustomerCat();C.customerNameInput='';C.customerStep='nameInput';render();};

function renderModeChoice(mc){
  const table=DB.tables[C.customerTableId];
  mc.innerHTML=`<div class="content"><div class="mode-screen"><div style="font-family:'Playfair Display',serif;font-size:26px;text-align:center">¿Cómo van a pedir?</div><div style="font-size:14px;color:var(--muted)">${table?table.label:''}</div><div class="mode-cards"><div class="mode-card" onclick="chooseMode('general')"><div class="mode-card-icon">👥</div><div class="mode-card-title">Pedido general</div><div class="mode-card-desc">Un solo pedido compartido para toda la mesa</div></div><div class="mode-card" onclick="chooseMode('individual')"><div class="mode-card-icon">👤</div><div class="mode-card-title">Pedido individual</div><div class="mode-card-desc">Cada persona hace su propio pedido con su nombre</div></div></div><button class="btn btn-ghost btn-sm" onclick="backToMesas()">← Cambiar mesa</button><div style="margin-top:2rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div></div></div>`;
}
window.chooseMode=mode=>{C.orderMode=mode;initCustomerCat();if(mode==='individual')C.customerStep='nameInput';else{C.customerName='';C.customerStep='menu';}render();};

function renderNameInput(mc){
  const table=DB.tables[C.customerTableId];
  mc.innerHTML=`<div class="content"><div class="name-screen"><div style="font-size:26px;font-family:'Playfair Display',serif">¿Cuál es tu nombre?</div><div style="font-size:14px;color:var(--muted)">${table?table.label:''} · Pedido individual</div><input class="name-input" id="name-inp" placeholder="Tu nombre..." value="${C.customerNameInput}" oninput="setCustomerNameInput(this.value)" onkeydown="if(event.key==='Enter')confirmName()"><button class="btn btn-primary" style="min-width:200px;padding:12px" onclick="confirmName()">Continuar →</button><button class="btn btn-ghost btn-sm" onclick="goToModeChoice()">← Volver</button></div></div>`;
  setTimeout(()=>{const el=document.getElementById('name-inp');if(el)el.focus();},50);
}
window.confirmName=()=>{const name=C.customerNameInput.trim();if(!name){alert('Ingresá tu nombre');return;}C.customerName=name;initCustomerCat();C.customerStep='menu';render();};
window.backToMesas=()=>{C.customerTableId=null;C.orderMode=null;C.customerName='';C.customerStep='mesa';render();};

function cartCount(){return Object.values(C.cart).reduce((s,v)=>s+v.qty,0);}
function exclArr(excl){return excl instanceof Set?[...excl]:Array.isArray(excl)?excl:[];}
function exclNote(excl){const a=exclArr(excl);return a.length>0?'<div style="font-size:11px;color:#b45309">Sin: '+a.join(", ")+'</div>':"";} 
// Stock por tipo
function typeStockOf(d,typeName){if(!d||!d.types)return null;const t=d.types.find(t=>(typeof t==='string'?t:t.name)===typeName);if(!t||typeof t==='string')return null;return t.stock!=null?t.stock:null;}
function availableTypes(d){if(!d||!d.types)return[];return d.types.filter(t=>{const s=typeof t==='object'?t.stock:null;return s==null||s>0;});}
// Descuenta stock de tipos al confirmar pedido
async function deductTypeStock(items){
  for(const item of items){
    if(!item.selectedType)continue;
    // Buscar el plato por nombre en DB.dishes
    const dishEntry=Object.entries(DB.dishes).find(([,d])=>d.name===item.name);
    if(!dishEntry)continue;
    const [dishId,dish]=dishEntry;
    if(!dish.types)continue;
    const typeIdx=dish.types.findIndex(t=>(typeof t==='string'?t:t.name)===item.selectedType);
    if(typeIdx<0)continue;
    const t=dish.types[typeIdx];
    if(typeof t==='string'||t.stock==null)continue;
    const newStock=Math.max(0,t.stock-item.qty);
    const updatedTypes=[...dish.types];
    updatedTypes[typeIdx]={...t,stock:newStock};
    await update(ref(db,`dishes/${dishId}`),{types:updatedTypes});
  }
}


function cartTotal(){
  return Object.entries(C.cart).reduce((s,[id,v])=>{
    if(id.startsWith('mitad|'))return s+(v._mitadPrice||0)*v.qty;
    if(id.startsWith('promo|'))return s+(v._promoPrice||0)*v.qty;
    if(id.startsWith('kiosk|')){const d=DB.kioskItems[v._kioskKey];return s+(d?Number(d.price)*v.qty:0);}
    if(id.startsWith('restk|')){const d=DB.dishes[v._kioskKey];return s+(d?dishFinalPrice(d,v.qty,v._typeName||null)*v.qty:0);}
    // key puede ser dishId o dishId|tipo
    const baseId=id.includes('|')?id.split('|')[0]:id;
    const d=DB.dishes[baseId]||DB.cafeteriaItems[baseId];
    if(!d)return s;
    const selType=v.selectedType||null;
    const isCaf=!!DB.cafeteriaItems[baseId];
    return s+(isCaf?Number(d.price)*v.qty:dishFinalPrice(d,v.qty,selType)*v.qty);
  },0);
}

function renderMenuWelcome(mc){
  // La bienvenida no necesita datos — se muestra de inmediato sin esperar Firebase
  mc.innerHTML=`<div style="min-height:100vh;background:var(--bg);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:2rem;text-align:center">
    <img src="/img/logo.jpg" alt="TTR Bar Club" style="width:100px;height:100px;border-radius:50%;object-fit:cover;margin-bottom:1.5rem;box-shadow:0 6px 30px rgba(0,0,0,0.15)">
    <div style="font-family:'Playfair Display',serif;font-size:28px;font-weight:700;color:var(--text);margin-bottom:.5rem">TTR Bar Club</div>
    <div style="font-size:16px;color:var(--muted);margin-bottom:.5rem">¡Bienvenido/a!</div>
    <div style="font-size:14px;color:var(--muted);margin-bottom:2rem;max-width:280px">Explorá nuestra carta y descubrí lo que tenemos para vos.</div>
    <button onclick="window.enterMenu()" style="padding:14px 40px;border-radius:50px;border:none;background:var(--brand);color:#fff;font-size:16px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:0 4px 16px rgba(233,69,96,0.35);transition:transform .15s" onmousedown="this.style.transform='scale(.97)'" onmouseup="this.style.transform='scale(1)'">
      Ver la carta →
    </button>
    <div style="margin-top:2.5rem;font-size:11px;color:#9ca3af">© 2026 SolDougan</div>
  </div>`;
}
window.enterMenu=()=>{ menuShowWelcome=false; render(); };

function renderMenuOnly(mc){
  const cats=getCats();
  const allDishes=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(d=>!d.unavailable&&!d.oculto);
  const allCafItems=Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k})).filter(d=>!d.unavailable&&!d.oculto);

  // Mostrar spinner mientras Firebase no cargó
  if(firstLoad||allDishes.length===0&&Object.keys(DB.dishes).length===0){
    mc.innerHTML=`<div class="content"><div style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:60vh;gap:16px">
      <div class="spinner"></div>
      <div style="font-size:14px;color:var(--muted)">Cargando carta...</div>
    </div></div>`;
    return;
  }
  const hasCaf=allCafItems.length>0;
  const section=C.customerMenuSection||'platos';

  // Auto-seleccionar primera categoría siempre
  if(section==='platos'){
    const firstCat=cats.find(c=>!c.isPromo&&allDishes.some(d=>d.cat===c._key));
    if(!C.customerCat||C.customerCat==='todos'||!cats.find(c=>c._key===C.customerCat))
      if(firstCat)C.customerCat=firstCat._key;
  }

  let h='<div class="content"><div style="max-width:600px;margin:0 auto">';

  // Header
  h+=`<div style="padding:1rem 0 .5rem;text-align:center"><div style="font-family:'Playfair Display',serif;font-size:22px;color:var(--text)">TTR Bar Club</div><div style="font-size:13px;color:var(--muted);margin-top:2px">Carta</div></div>`;

  // Tabs Restaurant / Cafetería
  if(hasCaf){
    h+=`<div style="display:flex;background:#f3f4f6;border-radius:10px;padding:3px;gap:2px;margin:10px 0;width:fit-content">`;
    h+=`<button onclick="setMenuSection('platos')" style="padding:6px 16px;border-radius:8px;border:none;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;background:${section==='platos'?'#fff':'transparent'};color:${section==='platos'?'var(--text)':'var(--muted)'}">🍽 Restaurant</button>`;
    h+=`<button onclick="setMenuSection('cafeteria')" style="padding:6px 16px;border-radius:8px;border:none;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;background:${section==='cafeteria'?'#fff':'transparent'};color:${section==='cafeteria'?'var(--text)':'var(--muted)'}">☕ Cafetería</button>`;
    h+=`</div>`;
  }

  if(section==='cafeteria'){
    const cafCats=getCafCats().filter(c=>allCafItems.some(d=>d.cat===c._key));
    if(!C.cafCat||C.cafCat==='todos'||!cafCats.find(c=>c._key===C.cafCat))
      if(cafCats.length)C.cafCat=cafCats[0]._key;
    h+=`<div class="cat-tabs">`;
    cafCats.forEach(c=>{h+=`<button class="cat-tab${C.cafCat===c._key?' active':''}" onclick="setCafCat('${c._key}')"><span class="cat-emoji">${c.icon}</span>${c.label}</button>`;});
    h+=`</div><div class="menu-grid">`;
    const filtered=C.cafCat?allCafItems.filter(d=>d.cat===C.cafCat):allCafItems;
    filtered.forEach(d=>{
      h+=`<div class="menu-card">`;
      h+=`<div class="menu-card-name">${d.emoji||'☕'} ${d.name}</div>`;
      if(d.desc)h+=`<div class="menu-card-desc">${d.desc}</div>`;
      h+=`<div class="menu-card-footer"><span class="menu-card-price">$${Number(d.price).toLocaleString()}</span></div>`;
      h+=`</div>`;
    });
    h+=`</div>`;
  } else {
    const allCatIds=cats.map(c=>c._key).filter(id=>allDishes.some(d=>d.cat===id));
    h+=`<div class="cat-tabs">`;
    allCatIds.forEach(cid=>{
      const cat=cats.find(c=>c._key===cid);
      const isP=cat&&cat.isPromo;
      h+=`<button class="cat-tab${C.customerCat===cid?' active':''}${isP?' promo-tab':''}" onclick="setMenuOnlyCat('${cid}')"><span class="cat-emoji">${cat?cat.icon:'🍽'}</span>${cat?cat.label:cid}</button>`;
    });
    h+=`</div><div class="menu-grid">`;
    const filtered=(C.customerCat?allDishes.filter(d=>d.cat===C.customerCat):allDishes).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));    filtered.forEach(d=>{
      const dishCat=cats.find(c=>c._key===d.cat);
      const isP=dishCat&&dishCat.isPromo&&(d.promoDiscount>0||d.is2x1);
      const fp=dishFinalPrice(d,1);
      h+=`<div class="menu-card${isP?' promo-card':''}">`;
      if(isP)h+=`<div style="margin-bottom:6px"><span style="font-size:10px;font-weight:600;padding:2px 7px;border-radius:4px;background:#fff7ed;color:#c2410c;border:0.5px solid #fed7aa">🔥 PROMO DEL DÍA</span></div>`;
      h+=`<div class="menu-card-name">${d.name}</div>`;
      if(d.desc)h+=`<div class="menu-card-desc">${d.desc}</div>`;
      if(d.is2x1)h+=`<div style="font-size:11px;color:#92400e;background:#fff7ed;border-radius:5px;padding:2px 8px;display:inline-block;margin-bottom:6px;border:0.5px solid #fed7aa">🎁 Llevá 2, pagá 1</div>`;
      if(d.hasTypes&&(d.types||[]).length>0){
        h+=`<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px">`;
        (d.types||[]).forEach(t=>{const tn=typeof t==='string'?t:t.name;h+=`<span style="font-size:11px;padding:2px 8px;border-radius:12px;background:#f3f4f6;color:#374151;border:0.5px solid #e5e7eb">${tn}</span>`;});
        h+=`</div>`;
      }
      if(d.customizable&&(d.ingredients||[]).length>0)h+=`<div style="font-size:11px;color:#5b21b6;background:#ede9fe;border-radius:5px;padding:2px 7px;display:inline-block;margin-bottom:6px">🧩 Personalizable</div>`;
      h+=`<div class="menu-card-footer">`;
      h+=`<div>${d.isMitadMitad?'<span style="font-size:11px;color:var(--muted)">A definir</span>':(isP&&!d.is2x1?`<span class="menu-card-price-original">$${d.price.toLocaleString()}</span> `:'')+`<span class="menu-card-price">$${fp.toLocaleString()}</span>`}</div>`;
      h+=`</div></div>`;
    });
    h+=`</div>`;
  }

  h+=`<div style="text-align:center;padding:2rem 0 1rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div>`;
  h+=`</div></div>`;
  mc.innerHTML=h;
}

function renderMenuWithCart(mc){
  const table=DB.tables[C.customerTableId];
  const isIndividual=C.orderMode==='individual';
  const section=C.customerMenuSection||'platos'; // 'platos', 'cafeteria' o 'kiosko'
  const ct=cartCount();

  // ── Selector de sección ──
  const hasCafItems=Object.values(DB.cafeteriaItems||{}).some(d=>!d.unavailable&&!d.oculto);
  const hasCafCats=Object.keys(DB.cafeteriaCategories||{}).length>0;
  const showCafSwitch=hasCafCats||hasCafItems;
  const tableData=DB.tables[C.customerTableId]||{};
  const showKiosko=tableData.showKiosko&&Object.keys(DB.kioskItems||{}).length>0;
  const showSwitch=showCafSwitch||showKiosko;

  let menuH=`<div style="display:flex;align-items:center;gap:8px;margin-bottom:1rem;flex-wrap:wrap"><div style="font-size:14px;color:var(--muted)"><strong style="color:var(--text)">${table?table.label:''}</strong>${isIndividual?`<span class="order-type-chip ot-individual" style="margin-left:6px">👤 ${C.customerName}</span>`:`<span class="order-type-chip ot-general" style="margin-left:6px">👥 General</span>`}</div></div>`;

  // Selector Restaurant / Cafetería / Kiosko
  if(showSwitch){
    const btnStyle=(active)=>`padding:7px 14px;border-radius:8px;border:none;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;background:${active?'#fff':'transparent'};color:${active?'var(--text)':'var(--muted)'};box-shadow:${active?'0 1px 4px rgba(0,0,0,0.1)':'none'};transition:all 0.15s`;
    menuH+=`<div style="display:flex;background:#f3f4f6;border-radius:10px;padding:3px;gap:2px;margin-bottom:1rem;width:fit-content">
      <button onclick="setMenuSection('platos')" style="${btnStyle(section==='platos')}">🍽 Restaurant</button>
      ${showCafSwitch?`<button onclick="setMenuSection('cafeteria')" style="${btnStyle(section==='cafeteria')}">☕ Cafetería</button>`:''}
      ${showKiosko?`<button onclick="setMenuSection('kiosko')" style="${btnStyle(section==='kiosko')}">🏪 Kiosko</button>`:''}
    </div>`;
  }

  if(section==='cafeteria'){
    renderCafeteriaMenu(mc, menuH, ct, isIndividual);
    return;
  }

  if(section==='kiosko'){
    renderKioskoMenuCust(mc, menuH, ct, isIndividual);
    return;
  }

  // ── Sección Platos (Restaurant) ──
  const allDishes=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k}));
  const dishes=allDishes.filter(d=>!d.unavailable&&!d.oculto);
  const cats=getCats();
  const allCatIds=[...cats.map(c=>c._key)].filter(id=>dishes.some(d=>d.cat===id));
  // Auto-seleccionar primera categoría siempre
  if(!C.customerCat||C.customerCat==='todos'||!allCatIds.includes(C.customerCat)){
    const firstCat=cats.find(c=>!c.isPromo&&allCatIds.includes(c._key));
    if(firstCat)C.customerCat=firstCat._key;
  }
  const filtered=dishes.filter(d=>d.cat===C.customerCat).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
  const tabLabel=id=>{
    const cat=cats.find(c=>c._key===id);if(!cat)return id;
    const cnt=dishes.filter(d=>d.cat===id).length;
    return cat.isPromo?`${cat.icon} ${cat.label}`:cat.icon+' '+cat.label;
  };
  menuH+=`<div class="cat-tabs">`;
  allCatIds.forEach(c=>{
    const cat=cats.find(x=>x._key===c);
    const isP=cat&&cat.isPromo;
    const _tabParts=tabLabel(c).split(' ');const _tabEmoji=_tabParts[0];const _tabName=_tabParts.slice(1).join(' ')||_tabParts[0];
    menuH+=`<button class="cat-tab${C.customerCat===c?' active':''}${isP?' promo-tab':''}" onclick="setCat('${c}')"><span class="cat-emoji">${_tabEmoji}</span>${_tabName}</button>`;
  });
  menuH+=`</div>`;

  menuH+=`<div class="menu-grid">`;
  filtered.forEach(d=>{
    const entry=C.cart[d._key];const q=entry?entry.qty:0;const excl=entry?entry.excluded:new Set();
    const fp=d.isMitadMitad?null:dishFinalPrice(d,q||1);const dishCat=cats.find(c=>c._key===d.cat);
    const isPromoCat=dishCat&&dishCat.isPromo;
    const is2x1=isPromoCat&&d.is2x1;
    const isP=isPromoCat&&(d.promoDiscount>0||is2x1);
    const promoChip=is2x1?`<span style="font-size:10px;font-weight:600;color:#c2410c;margin-left:4px;background:#fff7ed;border:0.5px solid #fed7aa;border-radius:4px;padding:1px 6px">2x1</span>`:(d.promoDiscount>0?`<span style="font-size:10px;font-weight:600;color:#c2410c;margin-left:4px">-${d.promoDiscount}%</span>`:'');
    const r=DB.ratings[d.name];const avg=r&&r.count>0?r.total/r.count:null;
    const typePickerOpen=C.typePickerDishId===d._key;

    if(d.isMitadMitad&&d.mitadMitadCat){
      // Mitad y mitad card
      const _isOpen=C.custMitadDishId===d._key;
      const _mmEntries=Object.entries(C.cart).filter(([k])=>k.startsWith('mitad|'+d._key+'|'));
      menuH+=`<div class="menu-card">`;
      menuH+=`<div class="menu-card-name">${d.name}</div>`;
      if(d.desc)menuH+=`<div class="menu-card-desc">${d.desc}</div>`;
      _mmEntries.forEach(([k,v])=>{menuH+=`<div style="font-size:11px;color:var(--muted);margin-top:2px">🍕 ${v._mitadName||''}</div>`;});
      menuH+=`<div class="menu-card-footer"><span style="font-size:11px;color:var(--muted)">A definir</span><button class="add-btn" onclick="custOpenMitad('${d._key}')">+</button></div>`;
      if(_isOpen){
        const _opts=Object.entries(DB.dishes).map(([k,v])=>({...v,_key:k})).filter(dd=>dd.cat===d.mitadMitadCat&&!dd.unavailable&&!dd.oculto).sort((a,b)=>a.name.localeCompare(b.name,'es'));
        const _s=C.custMitadStep||1;
        const _m1=C.custMitad1?_opts.find(dd=>dd._key===C.custMitad1):null;
        const _m2=C.custMitad2?_opts.find(dd=>dd._key===C.custMitad2):null;
        const _price=_m1&&_m2?Math.max(Number(_m1.price),Number(_m2.price)):null;
        menuH+=`<div style="margin-top:10px;padding-top:10px;border-top:0.5px solid var(--border)">
          <div style="display:flex;gap:8px;margin-bottom:10px">
            <div style="flex:1;padding:7px 10px;border-radius:8px;border:1.5px solid ${_m1?'var(--accent)':'var(--border)'};background:${_m1?'#fff5f7':'var(--bg)'};font-size:12px;text-align:center">
              <div style="font-size:10px;color:var(--muted)">1° mitad</div>
              <div style="font-weight:600">${_m1?_m1.name:'—'}</div>
            </div>
            <div style="flex:1;padding:7px 10px;border-radius:8px;border:1.5px solid ${_m2?'var(--accent)':'var(--border)'};background:${_m2?'#fff5f7':'var(--bg)'};font-size:12px;text-align:center">
              <div style="font-size:10px;color:var(--muted)">2° mitad</div>
              <div style="font-weight:600">${_m2?_m2.name:'—'}</div>
            </div>
          </div>
          <div style="font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px">Elegí la ${_s===1?'primera':'segunda'} mitad:</div>
          <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:10px">
            ${_opts.map(dd=>{const _sel=(_s===1&&C.custMitad1===dd._key)||(_s===2&&C.custMitad2===dd._key);return `<button onclick="custMitadPick('${dd._key}')" style="padding:8px 12px;border-radius:8px;border:1.5px solid ${_sel?'var(--accent)':'var(--border)'};background:${_sel?'#fff5f7':'var(--card)'};font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;display:flex;justify-content:space-between;align-items:center"><span>${dd.name}</span><span style="color:var(--accent)">$${Number(dd.price).toLocaleString()}</span></button>`;}).join('')}
          </div>
          ${_price!==null?`<div style="text-align:center;font-size:14px;font-weight:700;color:var(--accent);margin-bottom:8px">Total: $${_price.toLocaleString()}</div>`:''}
          <div style="display:flex;gap:8px">
            <button class="btn btn-primary" style="flex:1;font-size:13px" ${_m1&&_m2?'':'disabled'} onclick="custConfirmMitad('${d._key}')">Agregar al pedido</button>
            <button class="btn btn-ghost" style="font-size:13px" onclick="custCancelMitad()">Cancelar</button>
          </div>
        </div>`;
      }
      menuH+=`</div>`;
    } else {
      const avTypes=d.hasTypes?availableTypes(d):[];
      menuH+=`<div class="menu-card${isP?' promo-card':''}">`;
      if(isP)menuH+=`<div style="margin-bottom:6px"><span style="font-size:10px;font-weight:600;padding:2px 7px;border-radius:4px;background:#fff7ed;color:#c2410c;border:0.5px solid #fed7aa">🔥 PROMO DEL DÍA</span></div>`;
      menuH+=`<div class="menu-card-name">${d.name}</div>`;
      if(avg)menuH+=`<div style="display:flex;align-items:center;gap:3px;margin-bottom:4px">${starsHtml(avg,11)}<span style="font-size:11px;color:var(--muted);margin-left:2px">${avg.toFixed(1)}</span></div>`;
      if(d.desc)menuH+=`<div class="menu-card-desc">${d.desc}</div>`;
      if(is2x1)menuH+=`<div style="font-size:11px;color:#92400e;background:#fff7ed;border-radius:5px;padding:2px 8px;display:inline-block;margin-bottom:6px;border:0.5px solid #fed7aa">🎁 Llevá 2, pagá 1</div>`;
      if(d.customizable&&(d.ingredients||[]).length>0)menuH+=`<div style="font-size:11px;color:#5b21b6;background:#ede9fe;border-radius:5px;padding:2px 7px;display:inline-block;margin-bottom:6px">🧩 Personalizable</div>`;
      if(excl&&excl.size>0)menuH+=`<div class="excl-note">Sin: ${[...excl].join(', ')}</div>`;
      if(typePickerOpen&&avTypes.length>0){
        menuH+=`<div style="margin:8px 0;padding:10px;background:var(--bg);border-radius:10px;border:0.5px solid var(--border)">`;
        menuH+=`<div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px">Elegí el tipo:</div>`;
        menuH+=`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">`;
        avTypes.forEach(t=>{
          const tname=typeof t==='string'?t:t.name;
          const tp=typeof t==='object'&&t.priceMode!=='base'?(t.priceMode==='extra'?'+$'+(t.priceExtra||0).toLocaleString():'$'+(t.priceVal||0).toLocaleString()):null;
          menuH+=`<button onclick="pickTypeByName('${tname.replace(/'/g,"\\'")}') " style="padding:8px 16px;border-radius:20px;border:0.5px solid var(--border);background:var(--card);color:var(--text);font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">${tname}${tp?`<span style="font-size:11px;opacity:.75;margin-left:4px">${tp}</span>`:''}</button>`;
        });
        menuH+=`</div>`;
        menuH+=`<button class="btn btn-ghost btn-sm" onclick="closeTypePicker()">Cancelar</button>`;
        menuH+=`</div>`;
      } else if(typePickerOpen){
        menuH+=`<div style="font-size:13px;color:var(--muted);padding:8px 0">Sin stock disponible</div><button class="btn btn-ghost btn-sm" onclick="closeTypePicker()">Cerrar</button>`;
      }
      // Para platos con tipos, buscar entries en carrito por este plato
      const typeEntries=d.hasTypes?Object.entries(C.cart).filter(([k])=>k===d._key||k.startsWith(d._key+'|')):[];
      const totalTypeQty=typeEntries.reduce((s,[,v])=>s+v.qty,0);

      menuH+=`<div class="menu-card-footer">`;
      menuH+=`<div>${isP&&!is2x1?`<span class="menu-card-price-original">$${d.price.toLocaleString()}</span> `:''}<span class="menu-card-price">$${d.price.toLocaleString()}</span>${promoChip}</div>`;
      if(!typePickerOpen){
        if(d.hasTypes&&avTypes.length>0){
          // Mostrar qty total + siempre abrir picker para agregar más
          if(totalTypeQty>0){
            menuH+=`<div style="display:flex;align-items:center;gap:6px"><span style="font-size:13px;font-weight:600;color:var(--accent)">${totalTypeQty}</span><button class="add-btn" onclick="openTypePicker('${d._key}')">+</button></div>`;
          } else {
            menuH+=`<button class="add-btn" onclick="openTypePicker('${d._key}')">+</button>`;
          }
        } else {
          let addOnclick;
          if(d.isPromoSlots&&(d.promoSlots||[]).length>0){
            addOnclick=`custOpenPromoSlots('${d._key}')`;
          } else if(d.customizable&&(d.ingredients||[]).length>0){
            addOnclick=`openCust('${d._key}')`;
          } else {
            addOnclick=`quickAdd('${d._key}')`;
          }
          menuH+=q===0?`<button class="add-btn" onclick="${addOnclick}">+</button>`:`<div class="qty-ctrl"><button class="qty-btn" onclick="removeFromCart('${d._key}')">−</button><span class="qty-val">${q}</span><button class="qty-btn" onclick="${addOnclick}">+</button></div>`;
        }
      }
      menuH+=`</div></div>`;
    }
  });
  menuH+=`</div>`;

  // Usar renderCartPanel para el carrito unificado (incluye items de cafetería)
  renderCartPanel(mc, menuH, ct, isIndividual, cats);
  updateTopbarCart();
}

// Preserva el scroll del cat-tabs y scroll vertical al re-renderizar el menú
function refreshMenuWithScroll(){
  const _sl=document.querySelector('.cat-tabs')?.scrollLeft||0;
  const _sy=window.scrollY;
  renderMenuWithCart(document.getElementById('main-content'));
  updateTopbarCart();
  requestAnimationFrame(()=>{
    const el=document.querySelector('.cat-tabs');if(el)el.scrollLeft=_sl;
    window.scrollTo({top:_sy,behavior:'instant'});
  });
}
function refreshMenuRenderWithScroll(){
  const _sl=document.querySelector('.cat-tabs')?.scrollLeft||0;
  render();
  requestAnimationFrame(()=>{const el=document.querySelector('.cat-tabs');if(el)el.scrollLeft=_sl;});
}
function scrollActiveCat(){
  requestAnimationFrame(()=>{
    const tabs=document.querySelector('.cat-tabs');
    const active=tabs&&tabs.querySelector('.cat-tab.active');
    if(!tabs||!active)return;
    // Scroll solo horizontal — sin tocar el scroll vertical de la página
    const tabsRect=tabs.getBoundingClientRect();
    const activeRect=active.getBoundingClientRect();
    const center=active.offsetLeft-(tabs.offsetWidth/2)+(active.offsetWidth/2);
    tabs.scrollLeft=center;
  });
}


window.custOpenPromoSlots=id=>{
  const d=DB.dishes[id];if(!d)return;
  openPromoSlotsModal(d,(name,price,promoKey)=>{
    if(!C.cart[promoKey])C.cart[promoKey]={qty:0,_promoName:name,_promoPrice:price};
    C.cart[promoKey].qty+=1;
    refreshMenuWithScroll();
    if(document.getElementById('cart-sheet'))showCartSheet();
  });
};
window.openCust=id=>{
  const d=DB.dishes[id];if(!d)return;
  const ings=(d.ingredients||[]).map(i=>typeof i==='string'?i:(i.name||String(i))).filter(Boolean);
  if(!C.cart[id])C.cart[id]={qty:0,excluded:new Set()};
  const excluded=new Set(C.cart[id].excluded||[]);
  document.getElementById('cust-overlay-cust')?.remove();
  const overlay=document.createElement('div');
  overlay.id='cust-overlay-cust';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:2000;display:flex;align-items:flex-end;justify-content:center';
  const renderO=()=>{
    overlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;padding:20px;padding-bottom:calc(20px + env(safe-area-inset-bottom));max-height:80vh;display:flex;flex-direction:column">
      <div style="flex-shrink:0;margin-bottom:14px">
        <div style="font-size:16px;font-weight:700">${d.name}</div>
        <div style="font-size:13px;color:var(--muted);margin-top:2px">Destildá lo que no querés</div>
      </div>
      <div style="overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
        ${ings.map(ing=>{const ex=excluded.has(ing);return `<button class="cust-ing-btn" data-ing="${ing.replace(/"/g,'&quot;')}" style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-radius:10px;border:1.5px solid ${ex?'#dc2626':'var(--border)'};background:${ex?'#fef2f2':'var(--card)'};cursor:pointer;font-size:14px;font-family:inherit;width:100%;text-align:left"><span style="color:${ex?'#dc2626':'var(--text)'};${ex?'text-decoration:line-through':''}">${ing}</span><span style="font-size:18px;flex-shrink:0">${ex?'❌':'✓'}</span></button>`;}).join('')}
      </div>
      ${excluded.size>0?`<div style="flex-shrink:0;margin-bottom:10px;padding:8px 12px;background:#fef3c7;border-radius:8px;font-size:12px;color:#92400e;font-weight:600">⚠️ SIN: ${[...excluded].join(', ')}</div>`:''}
      <div style="display:flex;gap:8px;flex-shrink:0">
        <button id="cust-confirm-btn" style="flex:1;padding:12px;border-radius:10px;border:none;background:var(--accent);color:#fff;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit">Agregar al pedido</button>
        <button id="cust-cancel-btn" style="padding:12px 16px;border-radius:10px;border:0.5px solid var(--border);background:transparent;font-size:14px;cursor:pointer;font-family:inherit">Cancelar</button>
      </div>
    </div>`;
    overlay.querySelectorAll('.cust-ing-btn').forEach(btn=>{btn.onclick=()=>{const ing=btn.dataset.ing;if(excluded.has(ing))excluded.delete(ing);else excluded.add(ing);renderO();};});
    overlay.querySelector('#cust-confirm-btn').onclick=()=>{
      if(!C.cart[id])C.cart[id]={qty:0,excluded:new Set()};
      C.cart[id].excluded=excluded;C.cart[id].qty+=1;
      overlay.remove();refreshMenuWithScroll();
      if(document.getElementById('cart-sheet'))showCartSheet();
    };
    overlay.querySelector('#cust-cancel-btn').onclick=()=>overlay.remove();
  };
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
  renderO();
};
window.cancelCust=()=>{C.custDishId=null;refreshMenuWithScroll();};
window.openTypePicker=id=>{C.typePickerDishId=id;C.custDishId=null;refreshMenuWithScroll();};

window.custOpenMitad=id=>{C.custMitadDishId=id;C.custMitad1=null;C.custMitad2=null;C.custMitadStep=1;refreshMenuWithScroll();};
window.custMitadPick=id=>{
  if(C.custMitadStep===1){C.custMitad1=id;C.custMitadStep=2;}
  else{C.custMitad2=id;}
  renderMenuWithCart(document.getElementById('main-content'));
};
window.custConfirmMitad=dishId=>{
  const mm=DB.dishes[dishId];if(!mm)return;
  const d1=DB.dishes[C.custMitad1];const d2=DB.dishes[C.custMitad2];
  if(!d1||!d2){alert('Elegí las dos mitades');return;}
  const price=Math.max(Number(d1.price),Number(d2.price));
  const name=`${mm.name} — ${d1.name} / ${d2.name}`;
  const key=`mitad|${dishId}|${C.custMitad1}|${C.custMitad2}`;
  if(!C.cart[key])C.cart[key]={qty:0,_mitadName:name,_mitadPrice:price};
  C.cart[key].qty++;
  C.custMitadDishId=null;C.custMitad1=null;C.custMitad2=null;C.custMitadStep=1;
  renderMenuWithCart(document.getElementById('main-content'));
};
window.custCancelMitad=()=>{C.custMitadDishId=null;C.custMitad1=null;C.custMitad2=null;C.custMitadStep=1;refreshMenuWithScroll();};
window.pickType=idx=>{
  const d=DB.dishes[C.typePickerDishId];
  if(!d)return;
  const avTypes=availableTypes(d);
  if(!avTypes[idx])return;
  const typeName=typeof avTypes[idx]==='string'?avTypes[idx]:avTypes[idx].name;
  window.selectType(C.typePickerDishId,typeName);
};
window.pickTypeByName=typeName=>{
  window.selectType(C.typePickerDishId,typeName);
};
window.closeTypePicker=()=>{C.typePickerDishId=null;renderMenuWithCart(document.getElementById('main-content'));};
window.selectType=(dishId,typeName)=>{
  const d=DB.dishes[dishId];
  C.typePickerDishId=null;
  // Key compuesta por tipo — igual que mozas
  const cartKey=typeName?`${dishId}|${typeName}`:dishId;
  if(!C.cart[cartKey])C.cart[cartKey]={qty:0,excluded:new Set(),selectedType:typeName||null,_dishId:dishId};
  if(d&&d.customizable&&(d.ingredients||[]).length>0){
    openCust(cartKey);
  } else {
    C.cart[cartKey].qty+=1;
  }
  refreshMenuWithScroll();
  if(document.getElementById('cart-sheet'))showCartSheet();
};
window.toggleIng=(dishId,ing)=>{if(!C.cart[dishId])C.cart[dishId]={qty:0,excluded:new Set()};if(!C.cart[dishId].excluded)C.cart[dishId].excluded=new Set();if(C.cart[dishId].excluded.has(ing))C.cart[dishId].excluded.delete(ing);else C.cart[dishId].excluded.add(ing);renderMenuWithCart(document.getElementById('main-content'));};
window.confirmCust=id=>{if(!C.cart[id])C.cart[id]={qty:0,excluded:new Set()};C.cart[id].qty+=1;C.custDishId=null;refreshMenuWithScroll();};
window.quickAdd=id=>{if(!C.cart[id])C.cart[id]={qty:0,excluded:new Set()};C.cart[id].qty+=1;refreshMenuWithScroll();if(document.getElementById('cart-sheet'))showCartSheet();};
window.quickAddTyped=id=>{if(C.cart[id])C.cart[id].qty+=1;refreshMenuWithScroll();if(document.getElementById('cart-sheet'))showCartSheet();};
window.removeFromCart=id=>{if(C.cart[id]){if(C.cart[id].qty>1)C.cart[id].qty--;else delete C.cart[id];}refreshMenuWithScroll();if(document.getElementById('cart-sheet'))showCartSheet();};
window.custAddMitad=key=>{if(C.cart[key])C.cart[key].qty++;refreshMenuWithScroll();};
window.setCat=c=>{C.customerCat=c;C.custDishId=null;C.typePickerDishId=null;const _sy=window.scrollY;renderMenuWithCart(document.getElementById('main-content'));updateTopbarCart();requestAnimationFrame(()=>{window.scrollTo({top:_sy,behavior:'instant'});scrollActiveCat();});};
window.setMenuOnlyCat=c=>{C.customerCat=c;const _sy=window.scrollY;renderMenuOnly(document.getElementById('main-content'));requestAnimationFrame(()=>{window.scrollTo({top:_sy,behavior:'instant'});scrollActiveCat();});};
window.setCafCat=c=>{C.cafCat=c;render();scrollActiveCat();};
window.setMenuSection=section=>{C.customerMenuSection=section;C.cafCat='todos';if(section!=='kiosko')C.kioskCat=null;C.custDishId=null;C._catScrollReset=true;render();scrollActiveCat();};
window.initCustomerCat=()=>{
  const cats=getCats();
  const allDishes=Object.values(DB.dishes);
  const availDishes=allDishes.filter(d=>!d.unavailable&&!d.oculto);
  const firstCatWithDishes=cats.find(c=>availDishes.some(d=>d.cat===c._key));
  if(C.customerCat==='todos'&&firstCatWithDishes) C.customerCat=firstCatWithDishes._key;
};
window.callWaiter=()=>{showWaiterModal();};
window.showWaiterModal=()=>{
  document.getElementById('waiter-modal')?.remove();
  const overlay=document.createElement('div');
  overlay.id='waiter-modal';
  // position:fixed no afecta el layout de la página
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:9999;display:flex;align-items:flex-end;justify-content:center;padding:0';
  overlay.innerHTML=`<div style="background:var(--card);border-radius:16px 16px 0 0;padding:1.5rem 1.5rem calc(1.5rem + env(safe-area-inset-bottom));width:100%;max-width:480px;box-shadow:0 -4px 24px rgba(0,0,0,0.15)">
    <div style="width:40px;height:4px;background:var(--border);border-radius:2px;margin:0 auto 16px"></div>
    <div style="font-size:22px;text-align:center;margin-bottom:4px">🛎</div>
    <div style="font-size:16px;font-weight:600;text-align:center;margin-bottom:4px">Llamar al mozo</div>
    <div style="font-size:13px;color:var(--muted);text-align:center;margin-bottom:14px">¿Necesitás algo en particular?</div>
    <textarea id="waiter-msg" placeholder="Ej: Traeme la cuenta, necesito servilletas... (opcional)" style="width:100%;min-height:72px;padding:10px;border:0.5px solid var(--border);border-radius:10px;font-family:inherit;font-size:16px;resize:none;box-sizing:border-box;outline:none;background:var(--bg)"></textarea>
    <div style="display:flex;gap:8px;margin-top:12px">
      <button onclick="document.getElementById('waiter-modal').remove()" style="flex:1;padding:13px;border-radius:10px;border:0.5px solid var(--border);background:transparent;font-family:inherit;font-size:14px;cursor:pointer;color:var(--muted)">Cancelar</button>
      <button onclick="confirmCallWaiter()" style="flex:2;padding:13px;border-radius:10px;border:none;background:var(--brand);color:#fff;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer">Llamar al mozo</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
};
window.confirmCallWaiter=()=>{
  const msg=(document.getElementById('waiter-msg')?.value||'').trim();
  const tableObj=DB.tables[C.customerTableId];
  const label=tableObj?tableObj.label:'Mesa';
  const n=new Date();
  const time=n.getHours().toString().padStart(2,'0')+':'+n.getMinutes().toString().padStart(2,'0');
  const personName=C.orderMode==='individual'&&C.customerName?C.customerName:null;
  push(ref(db,'alerts'),{tableId:C.customerTableId,tableLabel:label,time,status:'pending',createdAt:Date.now(),...(personName?{personName}:{}),...(msg?{message:msg}:{})});
  document.getElementById('waiter-modal')?.remove();
  // Visual feedback
  document.querySelectorAll('button[onclick="callWaiter()"]').forEach(btn=>{
    const orig=btn.innerHTML;
    btn.innerHTML='✅ Mozo avisado';btn.style.background='#d1fae5';btn.style.borderColor='#10b981';btn.style.color='#065f46';btn.disabled=true;
    setTimeout(()=>{btn.innerHTML=orig;btn.style.background='#fef3c7';btn.style.borderColor='#f59e0b';btn.style.color='#92400e';btn.disabled=false;},4000);
  });
};
window.cancelCart=()=>{
  if(confirm('¿Cancelar el pedido? Se van a borrar todos los ítems del carrito.')){
    C.cart={};
    C.custDishId=null;
    C.typePickerDishId=null;
    renderMenuWithCart(document.getElementById('main-content'));
  }
};


// ── CAFETERÍA MENÚ COMENSAL ───────────────────────
function renderCafeteriaMenu(mc, menuH, ct, isIndividual){
  const allItems=Object.entries(DB.cafeteriaItems||{}).map(([k,v])=>({...v,_key:k,isCafeteria:true}));
  const items=allItems.filter(d=>!d.unavailable&&!d.oculto);
  const cats=getCafCats();
  const allCatIds=cats.map(c=>c._key).filter(id=>items.some(d=>d.cat===id));
  // Auto-seleccionar primera categoría siempre
  if(!C.cafCat||C.cafCat==='todos'||!allCatIds.includes(C.cafCat)){
    if(allCatIds.length)C.cafCat=allCatIds[0];
  }
  const filtered=C.cafCat?items.filter(d=>d.cat===C.cafCat):items;

  menuH+=`<div class="cat-tabs">`;
  allCatIds.forEach(cid=>{
    const cat=cats.find(x=>x._key===cid);
    if(!cat)return;
    menuH+=`<button class="cat-tab${C.cafCat===cid?' active':''}" onclick="setCafMenuCat('${cid}')"><span class="cat-emoji">${cat.icon}</span>${cat.label}</button>`;
  });
  menuH+=`</div><div class="menu-grid">`;

  filtered.forEach(d=>{
    const entry=C.cart[d._key];const q=entry?entry.qty:0;
    const excl=entry?entry.excluded:new Set();
    menuH+=`<div class="menu-card"><div class="menu-card-name">${d.emoji||'☕'} ${d.name}</div><div class="menu-card-desc">${d.desc||''}</div>
      ${excl&&excl.size>0?`<div class="excl-note">Sin: ${[...excl].join(', ')}</div>`:''}
      <div class="menu-card-footer"><div><span class="menu-card-price">$${Number(d.price).toLocaleString()}</span></div>
      ${q===0?`<button class="add-btn" onclick="${d.customizable&&(d.ingredients||[]).length>0?`openCafCust('${d._key}')`:`quickAddCaf('${d._key}')`}">+</button>`
        :`<div class="qty-ctrl"><button class="qty-btn" onclick="removeFromCartCaf('${d._key}')">−</button><span class="qty-val">${q}</span><button class="qty-btn" onclick="${d.customizable&&(d.ingredients||[]).length>0?`openCafCust('${d._key}')`:`quickAddCaf('${d._key}')`}">+</button></div>`}
      </div></div>`;
  });
  if(items.length===0)menuH+=`<div class="empty-state" style="grid-column:1/-1">No hay items disponibles en cafetería</div>`;
  menuH+=`</div>`;

  // Modal personalización cafetería
  if(C.cafCustId!==null){
    const d=DB.cafeteriaItems[C.cafCustId];
    if(d){
      const excl=(C.cart[C.cafCustId]&&C.cart[C.cafCustId].excluded)||new Set();
      menuH+=`<div class="cust-modal"><div style="display:flex;align-items:center;gap:8px;margin-bottom:12px"><span style="font-size:20px">${d.emoji||'☕'}</span><div><div style="font-size:16px;font-weight:500">${d.name}</div><div style="font-size:12px;color:var(--muted)">Destildá lo que no querés</div></div></div><div class="cust-ing-list">`;
      (d.ingredients||[]).forEach(ing=>{const ex=excl.has(ing);menuH+=`<div class="cust-ing-row${ex?' excluded':''}" onclick="toggleCafIng('${C.cafCustId}','${ing.replace(/'/g,"\\'")}')"><div style="display:flex;align-items:center;gap:8px"><div class="cust-check ${ex?'unchecked':'checked'}">${ex?'':'✓'}</div><span class="${ex?'strikethrough':''}">${ing}</span></div>${ex?`<span style="font-size:11px;color:#b45309">Sin esto</span>`:''}</div>`;});
      menuH+=`</div><div style="display:flex;gap:8px"><button class="btn btn-primary" style="flex:1" onclick="confirmCafCust('${C.cafCustId}')">Agregar al pedido</button><button class="btn btn-ghost" onclick="cancelCafCust()">Cancelar</button></div></div>`;
    }
  }

  // Carrito (reutiliza el bloque del carrito normal)
  renderCartPanel(mc, menuH, ct, isIndividual, cats);
}

function renderKioskoMenuCust(mc, menuH, ct, isIndividual){
  const kioskCats=getKioskCats();

  // Items de kiosko con stock
  const kioskItems=Object.entries(DB.kioskItems||{}).map(([k,v])=>({...v,_key:k,_src:'kiosk'})).filter(d=>d.stock==null||d.stock>0);

  // Platos de restaurant con directStock (ej: Bebidas) — se muestran como extra
  const directStockCats=new Set(getCats().filter(c=>c.directStock).map(c=>c._key));
  const restaurantExtras=Object.entries(DB.dishes||{})
    .map(([k,v])=>({...v,_key:k,_src:'dish'}))
    .filter(d=>!d.unavailable&&directStockCats.has(d.cat)&&(d.stock==null||d.stock>0));

  const allItems=[...kioskItems,...restaurantExtras];

  // Categorías de kiosko que tienen items
  const catsWithItems=kioskCats.filter(c=>allItems.some(d=>d._src==='kiosk'&&d.cat===c._key));

  // Categorías de restaurant extra que aparecen en kiosko
  const extraRestCats=[...new Set(restaurantExtras.map(d=>d.cat))].map(catId=>{
    const cat=DB.categories?.[catId];
    return cat?{_key:catId,label:cat.label,icon:cat.icon||'🍽',_isRest:true}:null;
  }).filter(Boolean);

  // Total de tabs = kiosk cats + rest extra cats
  const allTabs=[...catsWithItems,...extraRestCats];

  // Si no hay tab con categorías, mostrar todo sin tabs
  const hasTabs=allTabs.length>0;

  // Auto-select first tab
  if(hasTabs&&(!C.kioskCat||!allTabs.find(c=>c._key===C.kioskCat)))
    C.kioskCat=allTabs[0]._key;

  if(hasTabs){
    menuH+=`<div class="cat-tabs">`;
    allTabs.forEach(c=>{menuH+=`<button class="cat-tab${C.kioskCat===c._key?' active':''}" onclick="setKioskCat('${c._key}')"><span class="cat-emoji">${c.icon}</span>${c.label}</button>`;});
    menuH+=`</div>`;
  }

  // Filtrar items según tab seleccionada
  let items;
  if(hasTabs&&C.kioskCat){
    const isRestCat=extraRestCats.find(c=>c._key===C.kioskCat);
    if(isRestCat){
      items=restaurantExtras.filter(d=>d.cat===C.kioskCat);
    } else {
      items=kioskItems.filter(d=>d.cat===C.kioskCat);
    }
  } else {
    items=allItems;
  }
  items=items.sort((a,b)=>(a.name||'').localeCompare(b.name||'','es'));

  menuH+=`<div class="menu-grid" id="kiosk-menu-grid">`;
  items.forEach(d=>{
    const isRest=d._src==='dish';
    const cartKey=isRest?`restk|${d._key}`:`kiosk|${d._key}`;
    const avTypes=isRest&&d.hasTypes?availableTypes(d):[];
    // Para platos con tipos, sumar qty por dishId|tipo (igual que sección Platos)
    const q=avTypes.length>0
      ? Object.entries(C.cart).filter(([k])=>k===d._key||k.startsWith(d._key+'|')).reduce((s,[,v])=>s+v.qty,0)
      : (C.cart[cartKey]?C.cart[cartKey].qty:0);
    const fp=isRest?dishFinalPrice(d,1):Number(d.price);
    const typePickerOpen=isRest&&C.typePickerDishId===d._key;

    menuH+=`<div class="menu-card">`;
    menuH+=`<div class="menu-card-name">🏪 ${d.name}</div>`;
    if(d.desc)menuH+=`<div class="menu-card-desc">${d.desc}</div>`;
    // Mostrar variantes disponibles como chips
    if(avTypes.length>0){
      menuH+=`<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px">`;
      avTypes.forEach(t=>{const tn=typeof t==='string'?t:t.name;menuH+=`<span style="font-size:11px;padding:2px 8px;border-radius:12px;background:#f3f4f6;color:#374151;border:0.5px solid #e5e7eb">${tn}</span>`;});
      menuH+=`</div>`;
    }
    // Inline type picker
    if(typePickerOpen&&avTypes.length>0){
      menuH+=`<div style="margin:8px 0;padding:10px;background:var(--bg);border-radius:10px;border:0.5px solid var(--border)">`;
      menuH+=`<div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px">Elegí el tipo:</div>`;
      menuH+=`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">`;
      avTypes.forEach(t=>{
        const tname=typeof t==='string'?t:t.name;
        const tp=typeof t==='object'&&t.priceMode!=='base'?(t.priceMode==='extra'?'+$'+(t.priceExtra||0).toLocaleString():'$'+(t.priceVal||0).toLocaleString()):null;
        menuH+=`<button onclick="pickKioskType('${d._key}','${tname.replace(/'/g,"\\'")}')"
         style="padding:8px 16px;border-radius:20px;border:0.5px solid var(--border);background:var(--card);color:var(--text);font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">
         ${tname}${tp?`<span style="font-size:11px;opacity:.75;margin-left:4px">${tp}</span>`:""}</button>`;
      });
      menuH+=`</div>`;
      menuH+=`<button class="btn btn-ghost btn-sm" onclick="closeKioskTypePicker()">Cancelar</button>`;
      menuH+=`</div>`;
    }
    menuH+=`<div class="menu-card-footer">`;
    menuH+=`<span class="menu-card-price">$${fp.toLocaleString()}</span>`;
    if(!typePickerOpen){
      if(avTypes.length>0){
        // Igual que sección Platos: mostrar qty total + siempre abrir picker
        if(q>0){
          menuH+=`<div style="display:flex;align-items:center;gap:6px"><span style="font-size:13px;font-weight:600;color:var(--accent)">${q}</span><button class="add-btn" onclick="openKioskTypePicker('${d._key}')">+</button></div>`;
        } else {
          menuH+=`<button class="add-btn" onclick="openKioskTypePicker('${d._key}')">+</button>`;
        }
      } else {
        const addOnclick=`quickAddKioskItem('${d._key}','${d._src}')`;
        menuH+=q===0
          ?`<button class="add-btn" onclick="${addOnclick}">+</button>`
          :`<div class="qty-ctrl"><button class="qty-btn" onclick="removeKioskItem('${d._key}','${d._src}')">−</button><span class="qty-val">${q}</span><button class="qty-btn" onclick="${addOnclick}">+</button></div>`;
      }
    }
    menuH+=`</div></div>`;
  });
  if(items.length===0)menuH+=`<div class="empty-state" style="grid-column:1/-1">Sin items disponibles</div>`;
  menuH+=`</div>`;
  renderCartPanel(mc, menuH, cartCount(), isIndividual, []);
}
function refreshKioskoMenu(){
  const _sl=document.querySelector('.cat-tabs')?.scrollLeft||0;
  renderMenuWithCart(document.getElementById('main-content'));
  updateTopbarCart();
  requestAnimationFrame(()=>{
    const el=document.querySelector('.cat-tabs');if(el)el.scrollLeft=_sl;
    scrollActiveCat();
  });
}
window.setKioskSubTab=tab=>{C.kioskSubTab=tab;render();};
window.openKioskTypePicker=id=>{C.typePickerDishId=id;refreshKioskoMenu();};
window.closeKioskTypePicker=()=>{C.typePickerDishId=null;refreshKioskoMenu();};
window.pickKioskType=(dishId,typeName)=>{
  // Usa el mismo selectType que la sección Platos — key dishId|tipo en C.cart
  window.selectType(dishId,typeName);
  C.typePickerDishId=null;
  refreshKioskoMenu();
};
window.toggleKioskCatOpen=id=>{if(!C._kioskCatOpen)C._kioskCatOpen={};C._kioskCatOpen[id]=C._kioskCatOpen[id]===false?true:false;render();};
window.setKioskCat=c=>{C.kioskCat=c;C._catScrollReset=false;refreshKioskoMenu();scrollActiveCat();};
window.quickAddKioskItem=(id,src)=>{
  const k=(src==='dish'?'restk|':'kiosk|')+id;
  if(!C.cart[k])C.cart[k]={qty:0,_kioskKey:id,_src:src};
  C.cart[k].qty++;refreshKioskoMenu();if(document.getElementById('cart-sheet'))showCartSheet();
};
window.removeKioskItem=(id,src)=>{
  const k=(src==='dish'?'restk|':'kiosk|')+id;
  if(C.cart[k]){if(C.cart[k].qty>1)C.cart[k].qty--;else delete C.cart[k];}refreshKioskoMenu();if(document.getElementById('cart-sheet'))showCartSheet();
};
// Legacy — keep for existing refs
window.quickAddKiosk=id=>quickAddKioskItem(id,'kiosk');
window.removeFromCartKiosk=id=>removeKioskItem(id,'kiosk');

function renderCartPanel(mc, menuH, ct, isIndividual, cats){
  // Recalcular ct siempre para que refleje el estado actual del carrito
  ct=cartCount();
  // Carrito unificado
  const cartEntries=Object.entries(C.cart).filter(([,v])=>v.qty>0);
  const total=cartTotal();
  let cartH=`<div class="cart-header"><span>${isIndividual?C.customerName:'Pedido mesa'}</span>${ct>0?`<span class="cart-tag">${ct} ítem${ct>1?'s':''}</span>`:''}</div><div class="cart-body">`;
  if(cartEntries.length===0)cartH+=`<div class="cart-empty">Todavía no agregaste ningún plato.</div>`;
  else cartEntries.forEach(([id,v])=>{
    // Kiosko puro (no restaurant)
    if(id.startsWith('kiosk|')){
      const kd=DB.kioskItems[v._kioskKey];if(!kd)return;
      const kp=Number(kd.price);
      cartH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🏪</div><div class="cart-item-info"><div class="cart-item-name">${kd.name}</div></div><div class="cart-qty"><button class="cqbtn" onclick="removeKioskItem('${v._kioskKey}','kiosk')">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="quickAddKioskItem('${v._kioskKey}','kiosk')">+</button></div><div class="cart-item-price">$${(kp*v.qty).toLocaleString()}</div></div>`;
      return;
    }
    // Mitad y mitad
    if(id.startsWith('mitad|')){
      cartH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🍕</div><div class="cart-item-info"><div class="cart-item-name">${v._mitadName||'Pizza M&M'}</div></div><div class="cart-qty"><button class="cqbtn" onclick="removeFromCart('${id}')">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="custAddMitad('${id}')">+</button></div><div class="cart-item-price">$${((v._mitadPrice||0)*v.qty).toLocaleString()}</div></div>`;
      return;
    }
    if(id.startsWith('promo|')){
      cartH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🎁</div><div class="cart-item-info"><div class="cart-item-name">${v._promoName||id}</div></div><div class="cart-qty"><button class="cqbtn" onclick="removeFromCart('${id}')">−</button><span class="cqval">${v.qty}</span></div><div class="cart-item-price">$${((v._promoPrice||0)*v.qty).toLocaleString()}</div></div>`;
      return;
    }
    // key puede ser dishId o dishId|tipo (igual que mozas)
    const baseId=id.includes('|')?id.split('|')[0]:id;
    const d=DB.dishes[baseId]||DB.cafeteriaItems[baseId];if(!d)return;
    const isCaf=!!DB.cafeteriaItems[baseId];
    const selType=v.selectedType||null;
    const fp=isCaf?Number(d.price):dishFinalPrice(d,v.qty,selType);
    const is2x1=!isCaf&&d.is2x1;
    const dishCat=!isCaf?(cats||getCats()).find(c=>c._key===d.cat):null;
    const is2x1Active=is2x1&&dishCat&&dishCat.isPromo&&v.qty>=2;
    const priceNote=is2x1Active?`<div style="font-size:11px;color:#c2410c">🎁 2x1 aplicado</div>`:'';
    const icon=isCaf?(d.emoji||'☕'):(((cats||getCats()).find(c=>c._key===d.cat)||{}).icon||'🍽');
    cartH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0;color:var(--muted)">${icon}</div><div class="cart-item-info"><div class="cart-item-name">${d.name}${selType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:4px">${selType}</span>`:''}</div>${exclNote(v.excluded)} ${priceNote}</div><div class="cart-qty"><button class="cqbtn" onclick="${isCaf?`removeFromCartCaf('${baseId}')`:`removeFromCart('${id}')`}">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="${isCaf?`quickAddCaf('${baseId}')`:`quickAddTyped('${id}')`}">+</button></div><div class="cart-item-price">$${(fp*v.qty).toLocaleString()}</div></div>`;
  });
  cartH+=`</div><div class="cart-footer">`;
  if(cartEntries.length>0){
    cartH+=`<div class="cart-total-row big"><span>Total</span><span>$${total.toLocaleString()}</span></div>
    <button class="btn btn-primary btn-block" style="margin-top:10px" onclick="placeOrder()">Confirmar pedido</button>
    <button class="btn btn-ghost btn-block" style="margin-top:6px;color:var(--danger);border-color:var(--danger)" onclick="cancelCart()">Cancelar pedido</button>`;
  }
  const recentCutoff=Date.now()-18*60*60*1000;
  const hasOrders=Object.values(DB.orders).some(o=>o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=recentCutoff);
  if(hasOrders&&!C.billRequested)cartH+=`<button class="btn btn-outline btn-block" style="margin-top:8px" onclick="goToBill()">Solicitar la cuenta</button>`;
  else if(C.billRequested)cartH+=`<div style="margin-top:8px;padding:10px 14px;border-radius:8px;background:#f0fdf4;border:0.5px solid #86efac;color:#166534;font-size:13px;text-align:center">✓ Cuenta solicitada</div>`;
  cartH+=`<button onclick="callWaiter()" style="margin-top:8px;width:100%;padding:10px;border-radius:8px;border:0.5px solid #f59e0b;background:#fef3c7;color:#92400e;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">🛎 Llamar al mozo</button>`;
  cartH+=`</div>`;
  mc.innerHTML=`<div class="content" style="padding:0;max-width:none"><div class="menu-layout"><div class="menu-col">${menuH}<div style="text-align:center;padding:1.5rem 0 .5rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div></div><div class="cart-col"><div class="cart-widget">${cartH}</div></div></div></div>${ct>0?`<div class="mobile-cart-bar"><div class="mobile-cart-bar-left"><span class="mobile-cart-badge">${ct}</span><span style="font-size:14px;font-weight:500">$${total.toLocaleString()}</span></div><button onclick="showCartSheet()" style="padding:10px 20px;border-radius:10px;border:none;background:#fff;color:var(--brand);font-family:inherit;font-size:14px;font-weight:700;cursor:pointer;flex-shrink:0">Ver carrito</button></div>`:''}`;
}

window.setCafMenuCat=c=>{C.cafCat=c;C.cafCustId=null;render();scrollActiveCat();};

window.showCartSheet=()=>{
  document.getElementById('cart-sheet')?.remove();
  const ct=cartCount();
  const total=cartTotal();
  const isIndividual=C.orderMode==='individual';
  const cartEntries=Object.entries(C.cart).filter(([,v])=>v.qty>0);
  const cats=getCats();
  const recentCutoff=Date.now()-18*60*60*1000;
  const hasOrders=Object.values(DB.orders).some(o=>o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=recentCutoff);

  // Build items HTML
  let itemsH='';
  cartEntries.forEach(([id,v])=>{
    if(id.startsWith('kiosk|')){
      const kd=DB.kioskItems[v._kioskKey];if(!kd)return;
      const kp=Number(kd.price);
      itemsH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🏪</div><div class="cart-item-info"><div class="cart-item-name">${kd.name}</div></div><div class="cart-qty"><button class="cqbtn" onclick="removeKioskItem('${v._kioskKey}','kiosk')">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="quickAddKioskItem('${v._kioskKey}','kiosk')">+</button></div><div class="cart-item-price">$${(kp*v.qty).toLocaleString()}</div></div>`;
      return;
    }
    if(id.startsWith('mitad|')){
      itemsH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🍕</div><div class="cart-item-info"><div class="cart-item-name">${v._mitadName||'Pizza M&M'}</div></div><div class="cart-qty"><button class="cqbtn" onclick="removeFromCart('${id}')">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="custAddMitad('${id}')">+</button></div><div class="cart-item-price">$${((v._mitadPrice||0)*v.qty).toLocaleString()}</div></div>`;
      return;
    }
    if(id.startsWith('promo|')){
      itemsH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">🎁</div><div class="cart-item-info"><div class="cart-item-name">${v._promoName||id}</div></div><div class="cart-qty"><button class="cqbtn" onclick="removeFromCart('${id}')">−</button><span class="cqval">${v.qty}</span></div><div class="cart-item-price">$${((v._promoPrice||0)*v.qty).toLocaleString()}</div></div>`;
      return;
    }
    const baseId=id.includes('|')?id.split('|')[0]:id;
    const d=DB.dishes[baseId]||DB.cafeteriaItems[baseId];if(!d)return;
    const isCaf=!!DB.cafeteriaItems[baseId];
    const selType=v.selectedType||null;
    const fp=isCaf?Number(d.price):dishFinalPrice(d,v.qty,selType);
    const icon=isCaf?(d.emoji||'☕'):((cats.find(c=>c._key===d.cat)||{}).icon||'🍽');
    const is2x1=!isCaf&&d.is2x1;
    const dishCat=!isCaf?cats.find(c=>c._key===d.cat):null;
    const is2x1Active=is2x1&&dishCat&&dishCat.isPromo&&v.qty>=2;
    itemsH+=`<div class="cart-item"><div style="font-size:16px;flex-shrink:0">${icon}</div><div class="cart-item-info"><div class="cart-item-name">${d.name}${selType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:4px">${selType}</span>`:''}</div>${exclNote(v.excluded)}${is2x1Active?`<div style="font-size:11px;color:#c2410c">🎁 2x1 aplicado</div>`:''}</div><div class="cart-qty"><button class="cqbtn" onclick="${isCaf?`removeFromCartCaf('${baseId}')`:`removeFromCart('${id}')`}">−</button><span class="cqval">${v.qty}</span><button class="cqbtn" onclick="${isCaf?`quickAddCaf('${baseId}')`:`quickAddTyped('${id}')`}">+</button></div><div class="cart-item-price">$${(fp*v.qty).toLocaleString()}</div></div>`;
  });

  const overlay=document.createElement('div');
  overlay.id='cart-sheet';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:600;display:flex;align-items:flex-end;justify-content:center';
  overlay.innerHTML=`<div style="background:var(--card);border-radius:20px 20px 0 0;width:100%;max-width:480px;max-height:85vh;display:flex;flex-direction:column;padding-bottom:env(safe-area-inset-bottom)">
    <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px 12px;border-bottom:0.5px solid var(--border)">
      <div style="font-size:15px;font-weight:600">${isIndividual?C.customerName:'Pedido mesa'} <span style="font-size:13px;font-weight:400;color:var(--muted);margin-left:4px">${ct} ítem${ct!==1?'s':''}</span></div>
      <button onclick="document.getElementById('cart-sheet').remove();const f=document.getElementById('fab-waiter');if(f)f.style.display='flex'" style="border:none;background:var(--bg);border-radius:50%;width:30px;height:30px;font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;color:var(--muted)">✕</button>
    </div>
    <div style="overflow-y:auto;flex:1;padding:4px 0">${itemsH}</div>
    <div style="padding:14px 18px;border-top:0.5px solid var(--border)">
      <div class="cart-total-row big" style="margin-bottom:12px"><span>Total</span><span>$${total.toLocaleString()}</span></div>
      <button class="btn btn-primary btn-block" onclick="document.getElementById('cart-sheet').remove();placeOrder()">Confirmar pedido</button>
      <button class="btn btn-ghost btn-block" style="margin-top:6px;color:var(--danger);border-color:var(--danger)" onclick="document.getElementById('cart-sheet').remove();cancelCart()">Cancelar pedido</button>
      ${!C.billRequested&&hasOrders?`<button class="btn btn-outline btn-block" style="margin-top:6px" onclick="document.getElementById('cart-sheet').remove();goToBill()">Solicitar la cuenta</button>`:''}
      ${C.billRequested?`<div style="margin-top:8px;padding:10px 14px;border-radius:8px;background:#f0fdf4;border:0.5px solid #86efac;color:#166534;font-size:13px;text-align:center">✓ Cuenta solicitada</div>`:''}
      <button onclick="document.getElementById('cart-sheet').remove();callWaiter()" style="margin-top:8px;width:100%;padding:10px;border-radius:8px;border:0.5px solid #f59e0b;background:#fef3c7;color:#92400e;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">🛎 Llamar al mozo</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click',e=>{if(e.target===overlay){overlay.remove();const f=document.getElementById('fab-waiter');if(f)f.style.display='flex';}});
  // Hide FAB while cart sheet is open
  const fabEl=document.getElementById('fab-waiter');if(fabEl)fabEl.style.display='none';
};
window.quickAddCaf=id=>{if(!C.cart[id])C.cart[id]={qty:0,excluded:new Set()};C.cart[id].qty+=1;refreshMenuRenderWithScroll();if(document.getElementById('cart-sheet'))showCartSheet();};
window.removeFromCartCaf=id=>{if(C.cart[id]){if(C.cart[id].qty>1)C.cart[id].qty--;else delete C.cart[id];}refreshMenuRenderWithScroll();if(document.getElementById('cart-sheet'))showCartSheet();};
window.openCafCust=id=>{C.cafCustId=id;render();};
window.cancelCafCust=()=>{C.cafCustId=null;render();};
window.confirmCafCust=id=>{if(!C.cart[id])C.cart[id]={qty:0,excluded:new Set()};C.cart[id].qty+=1;C.cafCustId=null;refreshMenuRenderWithScroll();};
window.toggleCafIng=(id,ing)=>{if(!C.cart[id])C.cart[id]={qty:0,excluded:new Set()};const ex=C.cart[id].excluded;if(ex.has(ing))ex.delete(ing);else ex.add(ing);renderMenuWithCart(document.getElementById('main-content'));};

window.placeOrder=()=>{
  if(cartCount()===0)return;
  const items=Object.entries(C.cart).map(([id,v])=>{
    if(id.startsWith('kiosk|')||id.startsWith('restk|')){const isRest=id.startsWith('restk|');const kd=isRest?DB.dishes[v._kioskKey]:DB.kioskItems[v._kioskKey];if(!kd)return null;const kp=isRest&&v._typeName?dishFinalPrice(kd,v.qty,v._typeName):isRest?dishFinalPrice(kd,v.qty):Number(kd.price);const kname=v._typeName?kd.name+' — '+v._typeName:kd.name;return{name:kname,qty:v.qty,price:kp,finalPrice:kp,excluded:[],selectedType:v._typeName||null,isCafeteria:false,isKiosko:true,emoji:'🏪'};}
    if(id.startsWith('mitad|'))return{name:v._mitadName||id,qty:v.qty,price:v._mitadPrice||0,finalPrice:v._mitadPrice||0,excluded:[],selectedType:null,isCafeteria:false,emoji:'🍕'};
    if(id.startsWith('promo|'))return{name:v._promoName||id,qty:v.qty,price:v._promoPrice||0,finalPrice:v._promoPrice||0,excluded:[],selectedType:null,isCafeteria:false,emoji:'🎁'};
    const baseId2=id.includes('|')?id.split('|')[0]:id;
    const dPlato=DB.dishes[baseId2];
    const dCaf=DB.cafeteriaItems[baseId2];
    const d=dPlato||dCaf;
    if(!d)return null;
    const isCaf=!!dCaf;
    const selType=v.selectedType||null;
    return{name:d.name,qty:v.qty,price:d.price,finalPrice:isCaf?Number(d.price):dishFinalPrice(d,v.qty,selType),excluded:v.excluded?[...v.excluded]:[],selectedType:selType,is2x1:(!isCaf&&d.is2x1)||false,isCafeteria:isCaf||false,emoji:d.emoji||null};
  }).filter(Boolean);
  push(ref(db,'orders'),{tableId:C.customerTableId,items,status:'pending',time:nowStr(),billRequested:false,orderMode:C.orderMode,personName:C.orderMode==='individual'?C.customerName:null,createdAt:Date.now()});
  deductTypeStock(items);
  C.cart={};C.custDishId=null;C.cafCustId=null;C.custMitadDishId=null;C.customerStep='confirm';render();
};

function renderConfirmScreen(mc){
  // find last order for this table
  const myOrders=Object.values(DB.orders).filter(o=>o.tableId===C.customerTableId).sort((a,b)=>b.createdAt-a.createdAt);
  const last=myOrders[0];if(!last){C.customerStep='menu';render();return;}
  const total=(last.items||[]).reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
  const isInd=last.orderMode==='individual';

  // Calcular resumen total de consumos de la mesa/persona
  const cutoff=Date.now()-18*60*60*1000;
  const allOrders=Object.values(DB.orders).filter(o=>o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=cutoff);
  const myAllOrders=isInd&&C.customerName?allOrders.filter(o=>o.personName===C.customerName):allOrders;
  const seen={};myAllOrders.forEach(o=>(o.items||[]).forEach(i=>{const k=i.name+(i.selectedType?'|'+i.selectedType:'');if(seen[k])seen[k].qty+=i.qty;else seen[k]={...i};}));
  const allItems=Object.values(seen);
  const grandTotal=allItems.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);

  const showResumen=C._showResumen||false;

  let h=`<div class="content"><div class="confirm-screen"><div class="confirm-icon">✅</div><div class="confirm-title">¡Pedido enviado!</div><div style="font-size:14px;color:var(--muted)">${isInd?`Pedido de <strong>${last.personName}</strong> · `:''} ${tableLabel(C.customerTableId)}</div>`;

  // Último pedido
  h+=`<div class="order-review"><div style="font-weight:500;margin-bottom:10px;font-size:14px">${isInd?last.personName:'Pedido'} — ${tableLabel(C.customerTableId)}</div>`;
  (last.items||[]).forEach(i=>{h+=`<div class="review-row"><span>${i.qty}× ${i.name}${i.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${i.selectedType}</span>`:""}${i.excluded&&i.excluded.length>0?` <span class="removed-ing">sin: ${i.excluded.join(', ')}</span>`:''}</span><span>$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</span></div>`;});
  h+=`<div class="review-row"><span>Total este pedido</span><span>$${total.toLocaleString()}</span></div></div>`;

  // Botón resumen
  if(allItems.length>0){
    h+=`<button onclick="toggleResumen()" style="margin-top:10px;width:100%;max-width:320px;padding:10px;border-radius:8px;border:0.5px solid var(--border);background:var(--card);color:var(--text);font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">📋 ${showResumen?'Ocultar consumos':'Ver mis consumos'}</button>`;
    if(showResumen){
      h+=`<div class="order-review" style="margin-top:8px;width:100%;max-width:320px"><div style="font-weight:600;font-size:13px;margin-bottom:8px">Todos mis consumos</div>`;
      allItems.forEach(i=>{h+=`<div class="review-row"><span>${i.qty}× ${i.name}${i.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${i.selectedType}</span>`:''}</span><span>$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</span></div>`;});
      h+=`<div class="review-row"><span style="font-weight:600">Total</span><span style="font-weight:600;color:var(--accent)">$${grandTotal.toLocaleString()}</span></div></div>`;
    }
  }

  h+=`<div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:12px"><button class="btn btn-primary" onclick="backToMenu()">Seguir pidiendo</button>${!C.billRequested?`<button class="btn btn-outline" onclick="goToBill()">Solicitar la cuenta</button>`:`<div style="padding:10px 14px;border-radius:8px;background:#f0fdf4;border:0.5px solid #86efac;color:#166534;font-size:13px">✓ Cuenta solicitada</div>`}</div><button onclick="callWaiter()" style="margin-top:10px;width:100%;max-width:320px;padding:10px;border-radius:8px;border:0.5px solid #f59e0b;background:#fef3c7;color:#92400e;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit">🛎 Llamar al mozo</button></div></div>`;
  h+=`<div style="text-align:center;padding:1.5rem 0 .5rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div>`;
  mc.innerHTML=h;
}
window.backToMenu=()=>{C.cart={};C.custDishId=null;C.typePickerDishId=null;C._showResumen=false;C.customerStep='menu';render();};
window.toggleResumen=()=>{C._showResumen=!C._showResumen;renderConfirmScreen(document.getElementById('main-content'));};
window.backFromPayment=()=>{C.customerStep='menu';C.billRequested=false;render();};

window.goToBill=()=>{
  C.survey={items:[],ratings:{},paymentMethod:null};
  C.billRequested=true;
  C.customerStep='payment';
  render();
};

window.confirmBill=()=>{
  if(!C.survey.paymentMethod){alert('Seleccioná el medio de pago');return;}
  const pm=C.survey.paymentMethod==='mixto'?'mixto':C.survey.paymentMethod;
  const billCutoff=Date.now()-18*60*60*1000;
  Object.entries(DB.orders).forEach(([k,o])=>{
    if(o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=billCutoff)
      update(ref(db,`orders/${k}`),{status:'billed',billRequested:true,paymentMethod:pm});
  });
  const cats=getCats();
  const noRatingCatKeys=new Set(cats.filter(c=>c.noRating).map(c=>c._key));
  const seen={};
  Object.values(DB.orders).filter(o=>o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=billCutoff).forEach(o=>(o.items||[]).forEach(i=>{
    const dish=Object.values(DB.dishes).find(d=>d.name===i.name);
    if(dish&&noRatingCatKeys.has(dish.cat))return;
    seen[i.name]=true;
  }));
  C.survey.items=Object.keys(seen);
  C.customerStep='bill';
  render();
};

// ── PAYMENT SCREEN ───────────────────────────────
function renderPaymentScreen(mc){
  const payMethods=[
    {id:'efectivo',label:'Efectivo',icon:'💵'},
    {id:'credito',label:'Tarjeta de crédito',icon:'💳'},
    {id:'debito',label:'Tarjeta de débito',icon:'💳'},
    {id:'transferencia',label:'Transferencia',icon:'📲'},
    {id:'mercadopago',label:'Mercado Pago',icon:'🔵'},
    {id:'mixto',label:'Más de un medio',icon:'🔀'},
  ];
  const selPay=C.survey.paymentMethod||null;
  // Resumen de la cuenta
  const cutoff=Date.now()-18*60*60*1000;
  const isIndividual=C.orderMode==='individual';
  const allTableOrders=Object.values(DB.orders).filter(o=>o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=cutoff);
  const tableOrders=isIndividual&&C.customerName?allTableOrders.filter(o=>o.personName===C.customerName):allTableOrders;
  const seen={};tableOrders.forEach(o=>(o.items||[]).forEach(i=>{if(seen[i.name])seen[i.name].qty+=i.qty;else seen[i.name]={...i};}));
  const allItems=Object.values(seen);
  const total=allItems.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
  let h=`<div class="content"><div class="bill-screen">
    <div class="bill-title">¿Cómo vas a pagar?</div>`;
  if(allItems.length>0){
    h+=`<div class="card" style="width:100%;max-width:400px;margin-bottom:1.25rem">`;
    allItems.forEach(i=>{h+=`<div class="bill-row"><span>${i.qty}× ${i.name}${i.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${i.selectedType}</span>`:''}</span><span>$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</span></div>`;});
    h+=`<div class="bill-row"><span style="font-weight:600">Total</span><span style="font-weight:600;color:var(--accent)">$${total.toLocaleString()}</span></div></div>`;
  }
  h+=`<div style="font-size:14px;color:var(--muted);margin-bottom:1rem">Elegí el medio de pago</div>
    <div style="display:flex;flex-direction:column;gap:10px;width:100%;max-width:400px">
      ${payMethods.map(pm=>`<button onclick="selectPayment('${pm.id}')" style="display:flex;align-items:center;gap:12px;padding:14px 16px;border-radius:10px;border:${selPay===pm.id?'2px solid var(--accent)':'0.5px solid var(--border)'};background:${selPay===pm.id?'#fff5f7':'var(--card)'};cursor:pointer;font-size:15px;font-family:inherit;text-align:left;transition:all 0.15s;width:100%"><span style="font-size:22px">${pm.icon}</span><span style="${selPay===pm.id?'font-weight:600;color:var(--accent)':'font-weight:500'}">${pm.label}</span>${selPay===pm.id?'<span style="margin-left:auto;color:var(--accent);font-size:18px">✓</span>':''}</button>`).join('')}
    </div>
    <button class="btn btn-primary btn-block" style="margin-top:1.5rem;padding:14px;font-size:15px;max-width:400px;${!selPay?'opacity:0.55':''}" onclick="confirmBill()">Continuar →</button>
    <button class="btn btn-ghost btn-block" style="margin-top:8px;max-width:400px" onclick="backFromPayment()">← Volver al menú</button>
  </div></div>`;
  h+=`<div style="text-align:center;padding:1.5rem 0 .5rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div>`;
  mc.innerHTML=h;
}

function renderBillScreen(mc){
  const cutoff=Date.now()-18*60*60*1000;
  const allTableOrders=Object.values(DB.orders).filter(o=>o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=cutoff);
  const isIndividual=C.orderMode==='individual';
  const tableOrders=isIndividual&&C.customerName
    ? allTableOrders.filter(o=>o.personName===C.customerName)
    : allTableOrders;
  // get payment method from orders or survey
  const pm=C.survey.paymentMethod||tableOrders.find(o=>o.paymentMethod)?.paymentMethod||null;
  const pmLabels={efectivo:'Efectivo',credito:'Tarjeta de crédito',debito:'Tarjeta de débito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  let h=`<div class="content"><div class="bill-screen"><div class="bill-title">Tu cuenta${isIndividual&&C.customerName?` · ${C.customerName}`:''}</div>`;
  // Detalle
  const seen={};tableOrders.forEach(o=>(o.items||[]).forEach(i=>{if(seen[i.name])seen[i.name].qty+=i.qty;else seen[i.name]={...i};}));
  const allItems=Object.values(seen);const total=allItems.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
  if(allItems.length===0){
    h+=`<div class="card" style="text-align:center;padding:2rem;color:var(--muted)">No hay pedidos para mostrar</div>`;
  } else {
    h+=`<div class="card">`;
    allItems.forEach(i=>{h+=`<div class="bill-row"><span>${i.qty}× ${i.name}${i.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${i.selectedType}</span>`:''}</span><span>$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</span></div>`;});
    h+=`<div class="bill-row"><span style="font-weight:600">Total</span><span style="font-weight:600;color:var(--accent)">$${total.toLocaleString()}</span></div></div>`;
  }
  // Medio de pago (leyenda pequeña)
  if(pm){
    h+=`<div style="margin-top:10px;padding:8px 14px;border-radius:8px;background:#f0fdf4;border:0.5px solid #86efac;color:#166534;font-size:13px;display:flex;align-items:center;gap:6px"><span>✓</span><span><strong>Medio de pago:</strong> ${pmLabels[pm]||pm}</span></div>`;
  }
  // Encuesta
  if(C.survey.items&&C.survey.items.length>0){
    h+=`<div class="survey-card" style="margin-top:1.25rem"><div class="survey-title">¿Cómo estuvo tu experiencia?</div><div class="survey-sub">Calificá los platos — opcional</div>`;
    C.survey.items.forEach(name=>{const r=C.survey.ratings[name]||0;h+=`<div class="survey-dish"><div class="survey-dish-name">${name}</div><div class="stars">`;for(let s=1;s<=5;s++)h+=`<span class="star${s<=r?' lit':''}" onclick="rateDish('${name.replace(/'/g,"\\'")}',${s})">${s<=r?'★':'☆'}</span>`;h+=`</div></div>`;});
    h+=`</div>`;
  }
  // Botón enviar
  const hasItems=C.survey.items&&C.survey.items.length>0;
  const ratedCount=Object.keys(C.survey.ratings||{}).length;
  h+=`<button class="btn btn-primary btn-block" style="margin-top:1.25rem" onclick="submitBillValidated()">Enviar encuesta</button>`;
  if(hasItems)h+=`<div style="text-align:center;margin-top:8px"><button class="btn btn-ghost btn-sm" onclick="submitBill()">Omitir encuesta</button></div>`;
  h+=`</div></div>`;
  h+=`<div style="text-align:center;padding:1.5rem 0 .5rem;font-size:11px;color:#9ca3af;letter-spacing:.03em">© 2026 SolDougan</div>`;
  mc.innerHTML=h;
}
window.rateDish=(name,stars)=>{C.survey.ratings[name]=stars;renderBillScreen(document.getElementById('main-content'));};
window.selectPayment=method=>{
  C.survey.paymentMethod=method;
  if(C.customerStep==='payment') renderPaymentScreen(document.getElementById('main-content'));
  else renderBillScreen(document.getElementById('main-content'));
};
window.submitBillValidated=()=>{
  const items=C.survey.items||[];
  const rated=Object.keys(C.survey.ratings||{}).length;
  if(items.length>0&&rated===0){
    alert('Por favor calificá al menos un plato antes de enviar 🌟');
    return;
  }
  submitBill();
};
window.submitBill=async()=>{
  // save ratings
  for(const[name,stars] of Object.entries(C.survey.ratings||{})){
    const safeName=name.replace(/[.#$\/\[\]]/g,'_');
    const cur=DB.ratings[safeName]||{total:0,count:0};
    await set(ref(db,`ratings/${safeName}`),{total:cur.total+stars,count:cur.count+1,name});
  }
  C.customerStep='thanks';render();
};
function renderThanksScreen(mc){
  const rated=Object.keys(C.survey.ratings||{}).length;
  const cutoff=Date.now()-18*60*60*1000;
  const isIndividual=C.orderMode==='individual';
  const allTableOrders=Object.values(DB.orders).filter(o=>o.tableId===C.customerTableId&&o.status!=='cobrado'&&(o.createdAt||0)>=cutoff);
  const tableOrders=isIndividual&&C.customerName?allTableOrders.filter(o=>o.personName===C.customerName):allTableOrders;
  const seen={};tableOrders.forEach(o=>(o.items||[]).forEach(i=>{if(seen[i.name])seen[i.name].qty+=i.qty;else seen[i.name]={...i};}));
  const allItems=Object.values(seen);
  const total=allItems.reduce((s,i)=>s+(i.finalPrice||i.price)*i.qty,0);
  const pm=C.survey.paymentMethod||tableOrders.find(o=>o.paymentMethod)?.paymentMethod||null;
  const pmLabels={efectivo:'Efectivo',credito:'Tarjeta de crédito',debito:'Tarjeta de débito',transferencia:'Transferencia',mercadopago:'Mercado Pago'};
  let h=`<div class="content"><div class="thanks-screen">`;
  h+=`<img src="/img/logo.jpg" alt="TTR Bar Club" style="width:80px;height:80px;border-radius:50%;object-fit:cover;margin-bottom:.75rem;box-shadow:0 4px 20px rgba(0,0,0,0.15)">`;
  h+=`<div class="thanks-title">¡Hasta la próxima!</div>`;
  h+=`<div style="font-size:14px;color:var(--muted);margin-top:4px;margin-bottom:1.25rem">Gracias por visitarnos.${rated>0?` Tu opinión sobre ${rated} plato${rated>1?'s':''} fue registrada.`:''}</div>`;
  if(allItems.length>0){
    h+=`<div class="card" style="width:100%;max-width:380px;text-align:left">`;
    if(isIndividual&&C.customerName)h+=`<div style="font-size:13px;font-weight:600;color:var(--muted);margin-bottom:8px">👤 ${C.customerName}</div>`;
    allItems.forEach(i=>{h+=`<div class="bill-row"><span>${i.qty}× ${i.name}${i.selectedType?` <span style="font-size:11px;background:#dbeafe;color:#1e40af;padding:1px 5px;border-radius:4px">${i.selectedType}</span>`:''}</span><span>$${((i.finalPrice||i.price)*i.qty).toLocaleString()}</span></div>`;});
    h+=`<div class="bill-row"><span style="font-weight:600">Total</span><span style="font-weight:600;color:var(--accent)">$${total.toLocaleString()}</span></div>`;
    h+=`</div>`;
    if(pm)h+=`<div style="margin-top:10px;padding:8px 14px;border-radius:8px;background:#f0fdf4;border:0.5px solid #86efac;color:#166534;font-size:13px;width:100%;max-width:380px;box-sizing:border-box">✓ <strong>Medio de pago:</strong> ${pmLabels[pm]||pm}</div>`;
  }

  h+=`</div></div>`;
  mc.innerHTML=h;
}
// ── COCINA ────────────────────────────────────────────────────────────────────
function renderCocina(mc){
  if(firstLoad){
    mc.innerHTML=`<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:16px"><div class="spinner"></div><div style="font-size:14px;color:var(--muted)">Cargando pedidos...</div></div>`;
    return;
  }

  // Solo pedidos pendientes o en preparación, solo platos de restaurant (no caf, no kiosko)
  const orders = Object.entries(DB.orders||{})
    .map(([k,v])=>({...v,_key:k}))
    .filter(o=>
      (o.status==='pending'||o.status==='preparing') &&
      !o.isKiosko &&
      o.tableId !== 'kiosko' &&
      (o.items||[]).some(i=>!i.isCafeteria)
    )
    .sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));

  // Items solo restaurant (excluir cafetería)
  const restaurantItems = o => (o.items||[]).filter(i=>!i.isCafeteria);

  const now = Date.now();
  const elapsed = o => {
    const ms = now - (o.createdAt||now);
    const m = Math.floor(ms/60000);
    return m < 1 ? 'ahora' : m === 1 ? 'hace 1 min' : `hace ${m} min`;
  };

  let h = `<div style="background:#111;min-height:100vh;color:#fff;font-family:inherit">`;
  // Header
  h += `<div style="background:#1a1a1a;padding:14px 20px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #333;position:sticky;top:0;z-index:100">
    <div style="font-size:18px;font-weight:700">👨‍🍳 Cocina</div>
    <div style="font-size:13px;color:#888">${orders.length} pedido${orders.length!==1?'s':''} pendiente${orders.length!==1?'s':''}</div>
  </div>`;

  if(orders.length === 0){
    h += `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:70vh;gap:12px;color:#666">
      <div style="font-size:48px">✅</div>
      <div style="font-size:18px;font-weight:600;color:#888">Todo al día</div>
      <div style="font-size:14px">No hay pedidos pendientes</div>
    </div>`;
  } else {
    h += `<div style="padding:14px;display:flex;flex-direction:column;gap:12px">`;
    orders.forEach(o=>{
      const table = DB.tables[o.tableId];
      const tableLabel = table ? table.label : (o.tableId||'Mesa');
      const items = restaurantItems(o);
      const isPreparing = o.status === 'preparing';
      const isListo = o.status === 'listo';
      const borderColor = isPreparing ? '#f59e0b' : '#333';
      const timeSince = elapsed(o);
      const minsAgo = Math.floor((now-(o.createdAt||now))/60000);
      const urgentColor = minsAgo >= 15 ? '#ef4444' : minsAgo >= 8 ? '#f59e0b' : '#888';

      h += `<div style="background:#1a1a1a;border:1.5px solid ${borderColor};border-radius:12px;overflow:hidden">`;
      // Card header
      h += `<div style="padding:12px 14px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #2a2a2a">
        <div style="display:flex;align-items:center;gap:10px">
          <div style="background:var(--brand);color:#fff;padding:4px 12px;border-radius:6px;font-size:15px;font-weight:700">${tableLabel}</div>
          ${o.orderMode==='individual'&&o.personName?`<span style="font-size:13px;color:#aaa">👤 ${o.personName}</span>`:''}
          ${isPreparing?`<span style="font-size:11px;background:#f59e0b22;color:#f59e0b;padding:2px 8px;border-radius:4px;font-weight:600">EN PREPARACIÓN</span>`:''}
        </div>
        <span style="font-size:12px;color:${urgentColor};font-weight:500">${timeSince}</span>
      </div>`;
      // Items
      h += `<div style="padding:12px 14px">`;
      items.forEach(item=>{
        h += `<div style="display:flex;align-items:baseline;gap:10px;padding:6px 0;border-bottom:0.5px solid #2a2a2a">
          <span style="font-size:22px;font-weight:800;color:#fff;min-width:28px">${item.qty}x</span>
          <div style="flex:1">
            <div style="font-size:16px;font-weight:600;color:#fff">${item.name}${item.selectedType?` <span style="font-size:12px;background:#1e40af33;color:#93c5fd;padding:1px 6px;border-radius:4px">${item.selectedType}</span>`:''}</div>
            ${item.excluded&&item.excluded.length>0?`<div style="font-size:12px;color:#ef4444;margin-top:2px">⚠️ SIN: ${item.excluded.join(', ')}</div>`:''}
          </div>
        </div>`;
      });
      h += `</div>`;
      // Actions
      h += `<div style="padding:10px 14px;display:flex;gap:8px">`;
      if(!isPreparing){
        h += `<button onclick="cocinaPreparando('${o._key}')" style="flex:1;padding:10px;border-radius:8px;border:0.5px solid #f59e0b;background:#f59e0b22;color:#f59e0b;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit">🔥 Preparando</button>`;
      }
      h += `<button onclick="cocinaListo('${o._key}')" style="flex:1;padding:10px;border-radius:8px;border:none;background:#10b981;color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit">✓ Listo para entregar</button>`;
      h += `</div></div>`;
    });
    h += `</div>`;
  }
  h += `</div>`;
  mc.innerHTML = h;
}

window.cocinaPreparando=async key=>{
  await update(ref(db,`orders/${key}`),{status:'preparing'});
};
window.cocinaListo=async key=>{
  await update(ref(db,`orders/${key}`),{status:'delivered',readyAt:Date.now()});
};

window.doLogout=async()=>{
  await signOut(auth);
  currentUser=null;
  const lb=document.getElementById('logout-btn');
  if(lb) lb.style.display='none';
  document.getElementById('modetabs').style.display='none';
  render();
};

// Show logout button when admin is logged in
function showLogoutBtn(show){
  const lb=document.getElementById('logout-btn');
  if(lb) lb.style.display=show?'block':'none';
}

// Seed default categories if Firebase has none
async function seedCategoriesIfEmpty(){
  const snap=await new Promise(res=>onValue(ref(db,'categories'),res,{onlyOnce:true}));
  if(!snap.val()){
    DEFAULT_CATS.forEach((c,i)=>{
      push(ref(db,'categories'),{label:c.label,icon:c.icon,isPromo:c.isPromo||false,order:i});
    });
  }
}
// seedCategoriesIfEmpty() se invoca al entrar el admin (ver onAuthStateChanged)

// ── TOPBAR CART BADGE ─────────────────────────────
function updateTopbarCart(){
  const cartEl=document.getElementById('topbar-cart');
  const countEl=document.getElementById('topbar-cart-count');
  if(!cartEl||!countEl)return;
  const isCustomer=C.mode==='customer'&&C.customerStep==='menu';
  const isWaiter=C.mode==='waiter'&&C.waiterStep==='menu';
  const show=isCustomer||isWaiter;
  cartEl.style.display=show?'block':'none';
  const waiterBtn=document.getElementById('topbar-waiter-btn');
  if(waiterBtn)waiterBtn.style.display='none'; // replaced by floating button

  // Botón flotante para llamar al mozo
  let fab=document.getElementById('fab-waiter');
  if(isCustomer&&!isMenuRoute){
    if(!fab){
      fab=document.createElement('button');
      fab.id='fab-waiter';
      fab.onclick=()=>callWaiter();
      fab.innerHTML=`<span style="font-size:28px;line-height:1">🛎</span><span style="font-size:11px;font-weight:700;letter-spacing:.02em;margin-top:2px">MOZO</span>`;
      fab.style.cssText=`position:fixed;bottom:88px;left:18px;z-index:1000;width:64px;height:64px;border-radius:50%;border:none;background:#f59e0b;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0;cursor:pointer;box-shadow:0 4px 16px rgba(245,158,11,.5);font-family:inherit;padding:0;animation:fab-pulse 2.5s ease-in-out infinite`;
      // Add pulse animation if not already present
      if(!document.getElementById('fab-style')){
        const style=document.createElement('style');
        style.id='fab-style';
        style.textContent=`@keyframes fab-pulse{0%,100%{box-shadow:0 4px 16px rgba(245,158,11,.5),0 0 0 0 rgba(245,158,11,.3)}50%{box-shadow:0 4px 16px rgba(245,158,11,.5),0 0 0 10px rgba(245,158,11,0)}}`;
        document.head.appendChild(style);
      }
      document.body.appendChild(fab);
    }
    fab.style.display='flex';
  } else {
    if(fab)fab.style.display='none';
  }
  if(show){
    const ct=isWaiter?waiterCartCount():cartCount();
    countEl.textContent=ct;
    countEl.style.display=ct>0?'flex':'none';
  }
}
window.scrollToCart=()=>{
  const cartCol=document.querySelector('.cart-col');
  if(cartCol) cartCol.scrollIntoView({behavior:'smooth',block:'nearest'});
  // on mobile flash the cart
  if(cartCol){cartCol.style.outline='2px solid var(--accent)';setTimeout(()=>cartCol.style.outline='',1000);}
};

// Start
setInterval(updateClock,60000);
// ── LIMPIEZA DE ALERTS VIEJAS ─────────────────────
// Borra alerts con más de 4 horas de Firebase
async function limpiarAlertsViejas(){
  const HORAS=4;
  const limite=Date.now()-HORAS*60*60*1000;
  const viejas=Object.entries(DB.alerts||{}).filter(([,a])=>{
    const ts=a.createdAt||0;
    return ts>0&&ts<limite;
  });
  for(const [k] of viejas){
    try{ await remove(ref(db,`alerts/${k}`)); }
    catch(e){ console.warn('Error borrando alert',k,e); }
  }
  if(viejas.length>0)console.log(`Borradas ${viejas.length} alert${viejas.length!==1?'s':''} con más de ${HORAS} horas.`);
}

// ── ARCHIVADO AUTOMÁTICO DE PEDIDOS ──────────────
// Mueve pedidos con más de 60 días a /archivo/YYYY-MM y los elimina de /orders
async function archivarPedidosViejos(){
  // v2-fix-deudores
  const DIAS=60;
  const limite=Date.now()-DIAS*24*60*60*1000;
  const viejos=Object.entries(DB.orders).filter(([,o])=>{
    const ts=o.createdAt||0;
    // Nunca archivar deudores pendientes ni orders marcados explícitamente
    if(o.status==='deudor'||o._noArchivar)return false;
    return ts>0&&ts<limite;
  });
  if(viejos.length===0)return;
  // Agrupar por mes para organizar el archivo
  const porMes={};
  viejos.forEach(([k,o])=>{
    const d=new Date(o.createdAt);
    const mes=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    if(!porMes[mes])porMes[mes]={};
    porMes[mes][k]=o;
  });
  // Guardar en /archivo/YYYY-MM y borrar de /orders
  for(const [mes,pedidos] of Object.entries(porMes)){
    for(const [k,o] of Object.entries(pedidos)){
      try{
        await set(ref(db,`archivo/${mes}/${k}`),o);
        await remove(ref(db,`orders/${k}`));
      }catch(e){
        console.warn('Error archivando pedido',k,e);
      }
    }
  }
  const total=viejos.length;
  console.log(`Archivados ${total} pedido${total!==1?'s':''} con más de ${DIAS} días.`);
}

// PWA: service worker (instalable; sin conexión muestra aviso, ver /sw.js)
if('serviceWorker' in navigator){
  window.addEventListener('load',()=>{ navigator.serviceWorker.register('/sw.js').catch(e=>console.warn('SW no registrado',e)); });
}

initRoute();
