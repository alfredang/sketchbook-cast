// Sketchbook Cast — the Mac / PC side.
//
// This screen opens a session ("room") in Firebase Realtime Database and
// shows its QR code. Sketchbook Studio on an iPad, iPhone or Android tablet
// scans it and then streams what is drawn:
//
//   cast/<CODE>/meta      { created, v }               written here; rooms end after 48 hours
//   cast/<CODE>/tablet    { name, on, t }              the tablet's heartbeat (t = server time)
//   cast/<CODE>/page      { img, w, h, n, of, seq, upto }
//                         img: base64 JPEG of the whole page exactly as the tablet
//                         renders it (layers, brushes, effects, photos, template);
//                         w × h: canvas size in points; n / of: page number;
//                         upto: the last live stroke already included in img
//   cast/<CODE>/live      { seq, c, a, w, e, p: { k00000: "x,y,f;x,y,f", … } }
//                         the stroke being drawn right now, in canvas points:
//                         colour, alpha, width, eraser flag, and points in
//                         chunks (f = pressure width factor 0…1)
//   cast/<CODE>/viewers/<id>  true while a screen is watching
//
// The live stroke is a quick preview; the exact page image replaces it.

const FIREBASE_VERSION = '12.12.1';
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAoDxBDRC6AOvQ_vfZBVPwSso4iE1kyfFM',
  authDomain: 'edtools-whiteboard-asia.firebaseapp.com',
  databaseURL: 'https://edtools-whiteboard-asia-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'edtools-whiteboard-asia',
  storageBucket: 'edtools-whiteboard-asia.firebasestorage.app',
  messagingSenderId: '495817066410',
  appId: '1:495817066410:web:781b3a669cdd4af0bc0dd3',
};
/** Where the QR code points. The apps only read its `room` parameter. */
const PUBLIC_URL = 'https://alfredang.github.io/sketchbook-cast/';
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1
const CODE_RE = /^[A-Z2-9]{6}$/;
const TABLET_TIMEOUT_MS = 20000;
const ROOM_LIFETIME_MS = 48 * 3600 * 1000;

const $ = id => document.getElementById(id);
const canvas = $('board');
const ctx = canvas.getContext('2d');

let fb = null, db = null;
let room = null;            // { code, host, ref, unsubs: [] }
let serverOffset = 0;
let tablet = null;          // last tablet record
let page = null;            // { img: Image, w, h, n, of, seq, upto }
let live = null;            // { seq, c, a, w, e, pts: [[x,y,f]…] }
const pending = new Map();  // finished live strokes waiting for the page image that includes them
const clientId = Math.random().toString(36).slice(2, 10);

// ─── Firebase ───

async function loadFirebase() {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const [app, database] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-database.js`),
  ]);
  fb = database;
  db = database.getDatabase(app.initializeApp(FIREBASE_CONFIG));
  fb.onValue(fb.ref(db, '.info/serverTimeOffset'), s => { serverOffset = s.val() || 0; });
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** Open a new session. A code that is taken fails the rules' "new room" check. */
async function createRoom() {
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = newCode();
    const ref = fb.ref(db, `cast/${code}`);
    try {
      await fb.set(ref, { meta: { created: fb.serverTimestamp(), v: 1 } });
      sessionStorage.setItem('cast.room', code);
      return code;
    } catch (err) {
      console.warn('[cast] code taken, retrying', err);
    }
  }
  throw new Error('Could not start a session');
}

async function roomExists(code) {
  try {
    const snap = await fb.get(fb.ref(db, `cast/${code}/meta/created`));
    const created = snap.val();
    return typeof created === 'number' && Date.now() + serverOffset - created < ROOM_LIFETIME_MS;
  } catch {
    return false;
  }
}

function attach(code, host) {
  detach();
  const ref = fb.ref(db, `cast/${code}`);
  room = { code, host, ref, unsubs: [] };
  tablet = null; page = null; live = null; pending.clear();
  const me = fb.child(ref, `viewers/${clientId}`);
  fb.set(me, true).catch(() => {});
  fb.onDisconnect(me).remove();
  const onErr = err => {
    console.warn('[cast]', err);
    if (String(err).includes('permission')) ended('This session has ended');
  };
  room.unsubs.push(
    fb.onValue(fb.child(ref, 'tablet'), s => { tablet = s.val(); updateStatus(); }, onErr),
    fb.onValue(fb.child(ref, 'page'), s => onPage(s.val()), onErr),
    fb.onValue(fb.child(ref, 'live'), s => onLive(s.val()), onErr),
  );
  showPairing(code);
  updateStatus();
  draw();
}

function detach() {
  if (!room) return;
  room.unsubs.forEach(u => u());
  fb.remove(fb.child(room.ref, `viewers/${clientId}`)).catch(() => {});
  room = null;
}

async function endHostedRoom() {
  if (room && room.host) {
    const ref = room.ref;
    detach();
    await fb.remove(ref).catch(() => {});
  } else {
    detach();
  }
  sessionStorage.removeItem('cast.room');
}

function ended(message) {
  toast(message);
  endHostedRoom().then(start);
}

// ─── Incoming data ───

function onPage(v) {
  if (!v || !v.img) { page = null; draw(); return; }
  if (page && v.seq === page.seq) return;
  const img = new Image();
  img.onload = () => {
    if (page && v.seq < page.seq) return;  // an older image finished decoding late
    page = { img, w: v.w || img.width, h: v.h || img.height, n: v.n, of: v.of, seq: v.seq || 0, upto: v.upto || 0 };
    for (const seq of [...pending.keys()]) if (seq <= page.upto) pending.delete(seq);
    if (live && live.seq <= page.upto) live = null;
    updateStatus();
    draw();
  };
  img.src = 'data:image/jpeg;base64,' + v.img;
}

function onLive(v) {
  if (!v || !v.seq) {
    if (live) pending.set(live.seq, live);
    live = null;
  } else {
    if (live && live.seq !== v.seq) pending.set(live.seq, live);
    if (page && v.seq <= page.upto) { live = null; draw(); return; }
    const chunks = v.p ? Object.keys(v.p).sort().map(k => v.p[k]) : [];
    const pts = [];
    for (const chunk of chunks) {
      if (typeof chunk !== 'string' || !chunk) continue;
      for (const t of chunk.split(';')) {
        const [x, y, f] = t.split(',').map(Number);
        if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y, Number.isFinite(f) ? f : 1]);
      }
    }
    live = { seq: v.seq, c: v.c || '#000000', a: v.a ?? 1, w: v.w || 3, e: !!v.e, pts };
  }
  // Strokes the page image never covered (cancelled, undone) fade out.
  for (const [seq, s] of pending) {
    s.since = s.since || performance.now();
    if (performance.now() - s.since > 4000) pending.delete(seq);
  }
  draw();
}

// ─── Drawing ───

function resize() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  draw();
}

/** Where the page sits on screen: fitted, centred, in device pixels. */
function pageRect() {
  const w = page?.w || 1024, h = page?.h || 768;
  const margin = 16 * (window.devicePixelRatio || 1);
  const s = Math.min((canvas.width - 2 * margin) / w, (canvas.height - 2 * margin) / h);
  return { x: (canvas.width - w * s) / 2, y: (canvas.height - h * s) / 2, s, w, h };
}

let drawQueued = false;
function draw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--stage') || '#2a2a2e';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!page) return;
    const r = pageRect();
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 24;
    ctx.fillStyle = '#fff';
    ctx.fillRect(r.x, r.y, r.w * r.s, r.h * r.s);
    ctx.shadowBlur = 0;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(page.img, r.x, r.y, r.w * r.s, r.h * r.s);
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w * r.s, r.h * r.s);
    ctx.clip();
    ctx.setTransform(r.s, 0, 0, r.s, r.x, r.y);
    for (const s of pending.values()) drawStroke(s);
    if (live) drawStroke(live);
    ctx.restore();
  });
}

function drawStroke(s) {
  const pts = s.pts;
  if (!pts.length) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0.05, Math.min(1, s.a));
  ctx.strokeStyle = s.e ? '#ffffff' : s.c;
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], s.w * Math.max(pts[0][2], 0.2) / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Segment by segment so pressure can vary the width; midpoints keep
    // the joins smooth.
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      ctx.beginPath();
      ctx.lineWidth = Math.max(0.5, s.w * Math.max((a[2] + b[2]) / 2, 0.15));
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// ─── UI ───

function tabletOnline() {
  if (!tablet || !tablet.on) return false;
  const now = Date.now() + serverOffset;
  return typeof tablet.t === 'number' && now - tablet.t < TABLET_TIMEOUT_MS;
}

function updateStatus() {
  const st = $('status');
  st.classList.remove('live', 'waiting');
  const pageInfo = $('pageInfo');
  if (!room) {
    $('statusText').textContent = 'Connecting…';
  } else if (tabletOnline()) {
    st.classList.add('live');
    $('statusText').textContent = `Live from ${tablet.name || 'tablet'}`;
    hidePairing();
  } else {
    st.classList.add('waiting');
    $('statusText').textContent = page ? 'Tablet disconnected' : `Waiting for a tablet · ${room.code}`;
    if (!page) showPairing(room.code);
  }
  if (page && page.of > 1) {
    pageInfo.hidden = false;
    pageInfo.textContent = `Page ${page.n} of ${page.of}`;
  } else {
    pageInfo.hidden = true;
  }
}

let qrFor = null;
function showPairing(code) {
  $('code').textContent = code;
  if (qrFor !== code) {
    $('qr').innerHTML = '';
    // eslint-disable-next-line no-undef
    new QRCode($('qr'), { text: `${PUBLIC_URL}?room=${code}`, width: 512, height: 512,
                          correctLevel: QRCode.CorrectLevel.M });
    qrFor = code;
  }
  $('closePair').hidden = !page;
  $('pair').hidden = false;
}

function hidePairing() { $('pair').hidden = true; }

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}

// The bar hides itself while the drawing is live and the mouse rests.
let idleTimer = null;
function wake() {
  $('bar').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (page && $('pair').hidden) $('bar').classList.add('idle'); }, 3000);
}

// ─── Start ───

async function start() {
  try {
    if (!fb) await loadFirebase();
    const params = new URLSearchParams(location.search);
    const joinCode = (params.get('room') || '').toUpperCase();
    const ownCode = sessionStorage.getItem('cast.room');
    if (CODE_RE.test(joinCode) && joinCode !== ownCode && await roomExists(joinCode)) {
      attach(joinCode, false);       // a second screen watching someone else's session
      return;
    }
    if (ownCode && CODE_RE.test(ownCode) && await roomExists(ownCode)) {
      attach(ownCode, true);         // a reload keeps the same code
      return;
    }
    attach(await createRoom(), true);
  } catch (err) {
    console.error(err);
    $('statusText').textContent = 'Offline — check the internet connection';
    toast('Could not reach the Sketchbook Cast service. Retrying…');
    setTimeout(start, 5000);
  }
}

// The desktop app passes its version. The web viewer has none to show.
const appVersion = new URLSearchParams(location.search).get('version');
if (appVersion) $('appVersion').textContent = ` · Version ${appVersion}`;

$('qrButton').addEventListener('click', () => room && showPairing(room.code));
$('closePair').addEventListener('click', hidePairing);
$('fullButton').addEventListener('click', toggleFullscreen);
$('newButton').addEventListener('click', async () => {
  await endHostedRoom();
  history.replaceState(null, '', location.pathname);
  start();
});
document.addEventListener('keydown', e => {
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  if (e.key === 'Escape' && page) hidePairing();
});
['mousemove', 'mousedown', 'touchstart', 'keydown'].forEach(ev => addEventListener(ev, wake, { passive: true }));
addEventListener('resize', resize);
setInterval(updateStatus, 5000);   // notice a tablet that stopped sending heartbeats
resize();
wake();
start();
