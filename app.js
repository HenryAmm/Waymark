/* Waymark — app logic */
{
'use strict';
const G = window.Geo;
const $ = id => document.getElementById(id);
const OTM = 'https://tile.opentopomap.org/{z}/{x}/{y}.png';
const ATTR = 'Map © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA) · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM';

/* ---------------- settings ---------------- */
const DEF = { units: 'km', turnAlerts: true, voice: true, vibrate: true, offRoute: true, offRouteM: '50', wake: true, pace: '5', tileUrl: OTM };
let S = { ...DEF };
try { Object.assign(S, JSON.parse(localStorage.getItem('waymark.settings') || '{}')); } catch (e) {}
const saveS = () => { try { localStorage.setItem('waymark.settings', JSON.stringify(S)); } catch (e) {} };

/* ---------------- storage (IndexedDB) ---------------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const q = indexedDB.open('waymark', 1);
    q.onupgradeneeded = () => {
      const d = q.result;
      d.createObjectStore('routes', { keyPath: 'id' });
      d.createObjectStore('hikes', { keyPath: 'id' });
      d.createObjectStore('kv');
    };
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
const all = s => tx(s, 'readonly', o => o.getAll());
const put = (s, v, k) => tx(s, 'readwrite', o => k === undefined ? o.put(v) : o.put(v, k));
const del = (s, k) => tx(s, 'readwrite', o => o.delete(k));
const getKV = k => tx('kv', 'readonly', o => o.get(k));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------------- formatting ---------------- */
const mi = () => S.units === 'mi';
function dParts(m) {
  m = Math.max(0, m || 0);
  if (mi()) {
    const yd = m * 1.09361;
    if (yd < 440) return [String(Math.round(yd / 10) * 10), 'yd'];
    return [(m / 1609.344).toFixed(1), 'mi'];
  }
  if (m < 1000) return [String(Math.round(m / 10) * 10), 'm'];
  return [(m / 1000).toFixed(m < 100000 ? 1 : 0), 'km'];
}
const fDist = m => dParts(m).join(' ');
const eParts = m => m == null ? ['–', ''] : mi() ? [String(Math.round(m * 3.28084)), 'ft'] : [String(Math.round(m)), 'm'];
const fEle = m => eParts(m).join(' ');
function fDur(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`;
}
function fClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
const fSpeed = ms => mi() ? (ms * 2.23694).toFixed(1) + ' mph' : (ms * 3.6).toFixed(1) + ' km/h';
const hhmm = d => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const compass = b => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(b / 45) % 8];

/* ---------------- small UI helpers ---------------- */
let toastT;
function toast(msg, ms = 2800) {
  const t = $('toast'); t.textContent = msg; t.hidden = false; t.classList.toggle('up', !!mode);
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms);
}
function ask(title, text, yes = 'OK', no = 'Cancel') {
  return new Promise(res => {
    $('mTitle').textContent = title; $('mText').textContent = text;
    $('mYes').textContent = yes; $('mNo').textContent = no; $('mNo').hidden = !no;
    $('modal').hidden = false;
    const done = v => { $('modal').hidden = true; $('mYes').onclick = $('mNo').onclick = null; res(v); };
    $('mYes').onclick = () => done(true); $('mNo').onclick = () => done(false);
  });
}

/* ---------------- data ---------------- */
let routes = [], hikes = [];
const cache = new Map(); // route id -> analysis
function an(route) {
  let a = cache.get(route.id);
  if (!a) { a = G.analyse(route.pts, +S.pace); cache.set(route.id, a); }
  return a;
}
async function loadAll() {
  routes = (await all('routes')).sort((a, b) => b.created - a.created);
  hikes = (await all('hikes')).sort((a, b) => b.startedAt - a.startedAt);
}

/* ---------------- tabs & views ---------------- */
let tab = 'routes';
function showTab(t) {
  tab = t;
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === t);
  $('v-routes').hidden = t !== 'routes'; $('v-history').hidden = t !== 'history'; $('v-settings').hidden = t !== 'settings';
  if (t === 'routes') renderRoutes();
  if (t === 'history') renderHistory();
  if (t === 'settings') renderSettings();
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });

function thumb(route) {
  const p = route.pts, n = p.length, step = Math.max(1, Math.floor(n / 120));
  const k = Math.cos(p[0][0] * Math.PI / 180);
  let xs = [], ys = [];
  for (let i = 0; i < n; i += step) { xs.push(p[i][1] * k); ys.push(-p[i][0]); }
  xs.push(p[n - 1][1] * k); ys.push(-p[n - 1][0]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const s = 48 / Math.max(x1 - x0, y1 - y0, 1e-9), ox = (64 - (x1 - x0) * s) / 2, oy = (64 - (y1 - y0) * s) / 2;
  const pts = xs.map((x, i) => ((x - x0) * s + ox).toFixed(1) + ',' + ((ys[i] - y0) * s + oy).toFixed(1));
  const [sx, sy] = pts[0].split(','), [ex, ey] = pts[pts.length - 1].split(',');
  return `<svg viewBox="0 0 64 64"><polyline points="${pts.join(' ')}" stroke="#c8177a" stroke-width="3"/><circle cx="${sx}" cy="${sy}" r="3.5" fill="#1e4d36" stroke="#fff" stroke-width="1.5"/><circle cx="${ex}" cy="${ey}" r="3" fill="#15201a" stroke="#fff" stroke-width="1.5"/></svg>`;
}
function renderRoutes() {
  $('routesEmpty').hidden = routes.length > 0;
  $('routeList').innerHTML = routes.map(rt => {
    const a = an(rt), saved = rt.offline && rt.offline.url === S.tileUrl;
    return `<button class="rcard" data-id="${esc(rt.id)}" type="button"><div class="thumb">${thumb(rt)}</div>
      <div><h3>${esc(rt.name)}</h3><div class="meta"><b>${fDist(a.total)}</b> · ↑ ${fEle(a.ascent)} · ${fDur(a.nais[a.n - 1])}</div></div>
      <span class="pill ${saved ? '' : 'no'}">${saved ? 'Offline' : 'Online only'}</span></button>`;
  }).join('');
  renderResume();
}
$('routeList').addEventListener('click', e => { const c = e.target.closest('.rcard'); if (c) openPreview(c.dataset.id); });

function renderHistory() {
  $('histEmpty').hidden = hikes.length > 0;
  $('histList').innerHTML = hikes.map(h => {
    const d = new Date(h.startedAt);
    return `<button class="rcard" data-id="${esc(h.id)}" type="button"><div class="thumb">${h.track.length > 1 ? thumb({ pts: h.track }) : ''}</div>
      <div><h3>${esc(h.name)}</h3><div class="meta">${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })} · <b>${fDist(h.walked)}</b> · ${fDur(h.movingMs / 1000)}</div></div><span></span></button>`;
  }).join('');
}
$('histList').addEventListener('click', e => { const c = e.target.closest('.rcard'); if (c) openTrack(c.dataset.id); });

/* ---------------- import ---------------- */
$('importBtn').onclick = () => $('fileIn').click();
$('fileIn').onchange = async e => {
  const files = Array.from(e.target.files || []); e.target.value = '';
  const added = [];
  for (const f of files) {
    try {
      const { name, pts } = G.parseGPX(await f.text(), f.name.replace(/\.gpx$/i, ''));
      const rt = { id: uid(), name, pts, created: Date.now() + added.length };
      await put('routes', rt); added.push(rt);
    } catch (err) { toast(`${f.name}: ${err.message}`, 4000); }
  }
  if (!added.length) return;
  await loadAll(); renderRoutes();
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (err) {}
  if (added.length === 1) { await openPreview(added[0].id); if (navigator.onLine) saveOffline(added[0]); }
  else toast(`Imported ${added.length} routes`);
};

/* ---------------- map ---------------- */
let map, tiles, lyr = {};
function initMap() {
  if (map) return;
  map = L.map('map', { zoomControl: false, attributionControl: true, maxZoom: 18, minZoom: 3 });
  map.attributionControl.setPrefix('');
  tiles = L.tileLayer(S.tileUrl, { maxZoom: 18, maxNativeZoom: 16, minZoom: 3, attribution: ATTR, errorTileUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==' }).addTo(map);
  lyr.casing = L.polyline([], { color: '#fff', weight: 10, opacity: .75, interactive: false }).addTo(map);
  lyr.route = L.polyline([], { color: '#c8177a', weight: 5, opacity: .95, interactive: false }).addTo(map);
  lyr.track = L.polyline([], { color: '#1a73e8', weight: 4, opacity: .9, interactive: false }).addTo(map);
  lyr.turns = L.layerGroup().addTo(map);
  lyr.pins = L.layerGroup().addTo(map);
  lyr.acc = L.circle([0, 0], { radius: 1, color: '#1a73e8', weight: 1, fillOpacity: .12, interactive: false });
  lyr.me = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="me"><s></s><i></i></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), interactive: false, zIndexOffset: 1000 });
  map.on('dragstart', () => { follow = false; setFollowBtn(); });
  map.on('zoomend', () => { const z = map.getZoom(); if (z < 14) map.removeLayer(lyr.turns); else if (mode !== 'track') lyr.turns.addTo(map); });
}
function drawRoute(a) {
  const ll = Array.from(a.lat, (v, i) => [v, a.lon[i]]);
  lyr.casing.setLatLngs(ll); lyr.route.setLatLngs(ll);
  lyr.pins.clearLayers(); lyr.turns.clearLayers();
  L.marker(ll[0], { icon: L.divIcon({ className: '', html: '<div class="pin s"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false }).addTo(lyr.pins);
  L.marker(ll[ll.length - 1], { icon: L.divIcon({ className: '', html: '<div class="pin e"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false }).addTo(lyr.pins);
  for (const t of a.turns) L.marker([t.lat, t.lon], { icon: L.divIcon({ className: '', html: '<div class="tdot"></div>', iconSize: [10, 10], iconAnchor: [5, 5] }), interactive: false }).addTo(lyr.turns);
}
function fit(bounds) {
  const sh = $('sheet').offsetHeight;
  map.fitBounds(bounds, { paddingTopLeft: [24, 70], paddingBottomRight: [24, sh + 16], maxZoom: 16 });
}

let mode = null, cur = null, follow = true;
function showMap(m) {
  initMap(); mode = m;
  $('v-map').hidden = false;
  for (const s of ['preview', 'nav', 'track']) $('s-' + s).hidden = s !== m;
  $('turnCard').hidden = m !== 'nav'; $('offBanner').hidden = true;
  $('muteBtn').hidden = m !== 'nav'; $('followBtn').hidden = m !== 'nav';
  $('sheet').classList.toggle('collapsed', m === 'nav' && !sheetOpen);
  lyr.track.setLatLngs([]);
  if (m !== 'nav') { map.removeLayer(lyr.me); map.removeLayer(lyr.acc); }
  map.invalidateSize();
  sheetH();
}
$('backBtn').onclick = () => {
  $('v-map').hidden = true; mode = null;
  showTab(tab);
};
const sheetRO = new ResizeObserver(sheetH);
sheetRO.observe($('sheet'));
function sheetH() { document.documentElement.style.setProperty('--sheetH', $('sheet').offsetHeight + 'px'); }

/* ---------------- elevation profile ---------------- */
const dark = () => document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
function profile(cv, a, at, from) { cv._p = { a, at, from }; paint(cv); }
function paint(cv) {
  const p = cv._p, W = cv.clientWidth, H = cv.clientHeight;
  if (!p || !W || !H) return;
  const dpr = window.devicePixelRatio || 1;
  cv.width = W * dpr; cv.height = H * dpr;
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
  const ink = dark() ? '#e8eee9' : '#15201a', mute = dark() ? '#9aaba1' : '#5b6a61';
  c.font = '12px system-ui,sans-serif'; c.fillStyle = mute;
  const a = p.a;
  if (!a || !a.ele) { c.fillText('No elevation data in this file', 4, H / 2); return; }
  const L = 40, T = 8, B = 18, w = W - L - 4, h = H - T - B;
  let lo = a.minEle, hi = a.maxEle;
  const span = Math.max(40, hi - lo); lo = Math.floor((lo - span * .1) / 10) * 10; hi = Math.ceil((hi + span * .05) / 10) * 10;
  const X = d => L + d / a.total * w, Y = e => T + (1 - (e - lo) / (hi - lo)) * h;
  const pts = [];
  for (let px = 0; px <= w; px += 2) { const d = px / w * a.total; pts.push([L + px, Y(G.interp(a, a.ele, d))]); }
  const area = (x0, x1, fill) => {
    c.beginPath(); c.moveTo(x0, T + h);
    for (const [x, y] of pts) if (x >= x0 && x <= x1) c.lineTo(x, y);
    c.lineTo(x1, T + h); c.closePath(); c.fillStyle = fill; c.fill();
  };
  area(L, L + w, dark() ? 'rgba(63,154,108,.28)' : 'rgba(30,77,54,.16)');
  if (p.at != null) area(X(p.from || 0), X(p.at), 'rgba(200,23,122,.30)');
  c.beginPath(); pts.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y));
  c.strokeStyle = dark() ? '#7fd0a4' : '#1e4d36'; c.lineWidth = 2; c.stroke();
  c.fillStyle = mute; c.textAlign = 'right'; c.textBaseline = 'middle';
  c.fillText(fEle(hi), L - 6, T + 4); c.fillText(fEle(lo), L - 6, T + h - 4);
  c.textBaseline = 'alphabetic'; c.textAlign = 'left'; c.fillText('0', L, H - 3);
  c.textAlign = 'right'; c.fillText(fDist(a.total), L + w, H - 3);
  if (p.at != null) {
    const x = X(p.at), y = Y(G.interp(a, a.ele, p.at));
    c.strokeStyle = ink; c.lineWidth = 1; c.beginPath(); c.moveTo(x, T); c.lineTo(x, T + h); c.stroke();
    c.beginPath(); c.arc(x, y, 5, 0, 7); c.fillStyle = '#1a73e8'; c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
  }
}
const profRO = new ResizeObserver(es => es.forEach(e => paint(e.target)));
['pvProf', 'navProf', 'tkProf'].forEach(id => profRO.observe($(id)));

/* ---------------- route preview ---------------- */
async function openPreview(id) {
  const rt = routes.find(r => r.id === id); if (!rt) return;
  cur = { route: rt, a: an(rt) };
  showMap('preview');
  const a = cur.a;
  $('pvName').textContent = rt.name;
  $('pvKpis').innerHTML = [
    [fDist(a.total), 'Distance'], [fEle(a.ascent), 'Ascent'], [fDur(a.nais[a.n - 1]), 'Est. time'], [fEle(a.maxEle), 'High point']
  ].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  profile($('pvProf'), a, null);
  drawRoute(a);
  renderOffline();
  requestAnimationFrame(() => fit(a.bounds));
}
$('startBtn').onclick = () => startWalk();
$('reverseBtn').onclick = async () => {
  const rt = cur.route; rt.pts = rt.pts.slice().reverse(); cache.delete(rt.id);
  await put('routes', rt); await openPreview(rt.id); toast('Route reversed');
};
$('delRouteBtn').onclick = async () => {
  if (active && active.routeId === cur.route.id) return toast('Finish the walk on this route first');
  if (!await ask('Delete route?', `“${cur.route.name}” will be removed. Recorded walks are kept.`, 'Delete')) return;
  await del('routes', cur.route.id); cache.delete(cur.route.id); await loadAll();
  $('backBtn').onclick();
};

/* ---------------- offline tiles ---------------- */
const saving = {}; // route id -> {done,total}
function tileURL(z, x, y) { return S.tileUrl.replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{s}', 'a').replace('{r}', ''); }
function plan(a) {
  let t = G.corridorTiles(a, 11, 16, 500);
  if (t.length > 2500) t = G.corridorTiles(a, 11, 16, 250);
  if (t.length > 2500) t = G.corridorTiles(a, 11, 15, 250);
  return t;
}
function renderOffline() {
  if (!cur || mode !== 'preview') return;
  const rt = cur.route, s = saving[rt.id], box = $('offlineBox');
  if (!('caches' in window)) { box.innerHTML = '<div class="txt"><b>Offline maps unavailable</b><span>This browser does not support offline storage.</span></div>'; return; }
  if (s) {
    box.innerHTML = `<div class="txt"><b>Saving offline map…</b><span>${s.done} of ${s.total} tiles</span><div class="bar"><i style="width:${(s.done / s.total * 100).toFixed(1)}%"></i></div></div>`;
    return;
  }
  const ok = rt.offline && rt.offline.url === S.tileUrl;
  const n = plan(cur.a).length;
  box.innerHTML = ok
    ? `<div class="txt"><b>Offline map saved</b><span>${rt.offline.count} tiles · ${new Date(rt.offline.at).toLocaleDateString()}${rt.offline.failed ? ` · ${rt.offline.failed} missing` : ''}</span></div><button class="btn ghost" id="offBtn" type="button">Update</button>`
    : `<div class="txt"><b>Not saved for offline use</b><span>About ${n} map tiles along the route</span></div><button class="btn primary" id="offBtn" type="button">Save</button>`;
  $('offBtn').onclick = () => saveOffline(rt);
}
async function fetchTile(url) {
  try { const r = await fetch(url, { mode: 'cors', credentials: 'omit' }); if (r.ok) return r; } catch (e) {}
  const r = await fetch(url, { mode: 'no-cors', credentials: 'omit' });
  if (r.type === 'opaque' || r.ok) return r;
  throw new Error('tile ' + r.status);
}
async function saveOffline(rt) {
  if (saving[rt.id]) return;
  if (!navigator.onLine) return toast('You need a connection to save the map');
  const list = plan(an(rt));
  const st = saving[rt.id] = { done: 0, total: list.length, failed: 0 };
  renderOffline();
  const c = await caches.open('tiles-saved');
  let i = 0, last = 0;
  const worker = async () => {
    while (i < list.length) {
      const url = tileURL(...list[i++]);
      try {
        if (!(await caches.match(url))) await c.put(url, await fetchTile(url + (url.includes('?') ? '&' : '?') + 'wmsave=1'));
      } catch (e) { st.failed++; }
      st.done++;
      if (Date.now() - last > 250) { last = Date.now(); renderOffline(); }
    }
  };
  await Promise.all([worker(), worker()]); // two at a time, as tile servers ask
  delete saving[rt.id];
  rt = routes.find(x => x.id === rt.id) || rt;
  rt.offline = { url: S.tileUrl, count: st.total - st.failed, failed: st.failed, at: Date.now() };
  await put('routes', rt);
  renderOffline(); if (tab === 'routes') renderRoutes();
  toast(st.failed ? `Offline map saved, ${st.failed} tiles failed. Try Update later.` : `Offline map saved for “${rt.name}”`);
}

/* ---------------- navigation ---------------- */
let active = null, watchId = null, tickT = null, saveT = null, wakeLock = null, sheetOpen = false;

async function startWalk() {
  const rt = cur.route;
  if (active && active.routeId !== rt.id) {
    if (!await ask('Walk in progress', `You're already walking “${active.name}”. Finish it and start this one?`, 'Finish & start')) return;
    await finishWalk(true);
  }
  if (!active) {
    active = { routeId: rt.id, name: rt.name, startedAt: Date.now(), pausedMs: 0, pausedAt: null, track: [], walked: 0, movingMs: 0,
      along: null, startAlong: null, alerted: {}, offRoute: false, offCount: 0, arrived: false, lastPt: null };
    await put('kv', active, 'active');
  }
  speak(''); // unlock speech on iOS from this tap
  enterNav();
}
function enterNav() {
  const rt = routes.find(r => r.id === active.routeId);
  if (!rt) { toast('That route was deleted'); return; }
  cur = { route: rt, a: an(rt) };
  showMap('nav');
  drawRoute(cur.a);
  lyr.track.setLatLngs(active.track.map(p => [p[0], p[1]]));
  lyr.acc.addTo(map); lyr.me.addTo(map);
  follow = true; setFollowBtn(); setMuteBtn();
  $('pauseBtn').textContent = active.pausedAt ? 'Resume' : 'Pause';
  if (active.lastFix) { map.setView([active.lastFix[0], active.lastFix[1]], 16); } else fit(cur.a.bounds);
  renderNav();
  if (!('geolocation' in navigator)) { toast('This device has no GPS access'); return; }
  if (watchId == null) watchId = navigator.geolocation.watchPosition(onFix, onGeoErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  clearInterval(tickT); tickT = setInterval(renderNav, 1000);
  clearInterval(saveT); saveT = setInterval(saveActive, 15000);
  keepAwake();
}
function onGeoErr(e) {
  if (e.code === 1) toast('Location permission denied. Allow location for this site in your browser settings.', 6000);
  else if (e.code === 3) toast('Waiting for GPS…');
}
const saveActive = () => active && put('kv', active, 'active').catch(() => {});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveActive(); else if (active && watchId != null) keepAwake();
});
async function keepAwake() {
  if (!S.wake || !('wakeLock' in navigator) || (wakeLock && !wakeLock.released)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
}

let fixN = 0;
function onFix(pos) {
  if (!active) return;
  const c = pos.coords, t = pos.timestamp || Date.now();
  const fix = { lat: c.latitude, lon: c.longitude, acc: c.accuracy || 999, alt: c.altitude, t };
  active.lastFix = [fix.lat, fix.lon, fix.acc, fix.alt];
  // marker
  lyr.me.setLatLng([fix.lat, fix.lon]); lyr.acc.setLatLng([fix.lat, fix.lon]).setRadius(fix.acc);
  let hd = c.heading != null && !isNaN(c.heading) && (c.speed || 0) > 0.5 ? c.heading : null;
  const lp = active.lastPt;
  if (hd == null && lp && G.dist(lp[0], lp[1], fix.lat, fix.lon) > 8) hd = G.bearing(lp[0], lp[1], fix.lat, fix.lon);
  const el = lyr.me.getElement();
  if (el && hd != null) { const me = el.firstChild; me.classList.add('hd'); me.firstChild.style.transform = `rotate(${hd}deg)`; }
  if (follow) map.setView([fix.lat, fix.lon], Math.max(map.getZoom(), 15), { animate: true });

  if (active.pausedAt || fix.acc > 80) { renderNav(fix); return; }
  // record & distance (jitter filter)
  if (!lp) { active.track.push([fix.lat, fix.lon, fix.alt, t]); active.lastPt = [fix.lat, fix.lon, t]; }
  else {
    const d = G.dist(lp[0], lp[1], fix.lat, fix.lon), dt = (t - lp[2]) / 1000;
    if (d >= Math.max(5, Math.min(fix.acc, 25) * 0.6) && dt > 0 && d / dt < 8) {
      active.walked += d; active.movingMs += Math.min(dt, 60) * 1000;
      active.track.push([fix.lat, fix.lon, fix.alt, t]); active.lastPt = [fix.lat, fix.lon, t];
      lyr.track.addLatLng([fix.lat, fix.lon]);
      if (++fixN % 20 === 0) saveActive();
    }
  }
  // position on route
  const a = cur.a, sn = G.snap(a, fix.lat, fix.lon, active.along);
  active.off = sn.d;
  const thr = +S.offRouteM;
  if (sn.d < Math.max(thr, 60) || active.along == null) {
    active.along = sn.along;
    if (active.startAlong == null) active.startAlong = sn.along;
  }
  // off-route
  if (sn.d > thr && fix.acc <= Math.max(thr, 40)) {
    if (++active.offCount >= 2 && !active.offRoute) {
      active.offRoute = true;
      if (S.offRoute) alertUser('You are off route', 'off');
    }
  } else if (sn.d < thr * 0.7) {
    if (active.offRoute && S.offRoute) toast('Back on route');
    active.offRoute = false; active.offCount = 0;
  }
  active.snapPt = G.posAt(a, sn.along);
  // turn alerts
  const nx = nextTurn();
  if (nx && S.turnAlerts && !active.offRoute) {
    const dTo = nx.at - active.along;
    if (dTo <= 60 && dTo > 4 && !active.alerted[nx.at]) {
      active.alerted[nx.at] = 1;
      const [n, u] = dParts(Math.max(10, dTo));
      alertUser(`In ${n} ${u === 'yd' ? 'yards' : 'metres'}, ${nx.short}`, nx.angle < 0 ? 'left' : 'right');
    }
  }
  // arrival
  if (!active.arrived && active.along >= a.total - 25 && sn.d < 50) {
    active.arrived = true; alertUser('You have reached the end of the route', 'off');
  }
  renderNav(fix);
}
function nextTurn() {
  if (!active || active.along == null) return null;
  return cur.a.turns.find(t => t.at > active.along + 4) || null;
}
function speak(text) {
  if (!S.voice || !('speechSynthesis' in window)) return;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'en-GB'; speechSynthesis.speak(u); } catch (e) {}
}
function alertUser(text, kind) {
  speak(text);
  if (S.vibrate && navigator.vibrate) try { navigator.vibrate(kind === 'left' ? [150, 100, 150] : kind === 'right' ? [450] : [500, 200, 500, 200, 500]); } catch (e) {}
}
function elapsedSec() {
  if (!active) return 0;
  const now = Date.now();
  return (now - active.startedAt - active.pausedMs - (active.pausedAt ? now - active.pausedAt : 0)) / 1000;
}
function stat(v, label) { const [n, u] = Array.isArray(v) ? v : [v, '']; return `<div class="st"><b>${esc(n)}${u ? `<small>${esc(u)}</small>` : ''}</b><span>${label}</span></div>`; }
function renderNav(fix) {
  if (!active || mode !== 'nav' || !cur) return;
  const a = cur.a, along = active.along;
  const has = along != null;
  const toGo = has ? a.total - along : a.total;
  const tl = has ? G.timeLeft(a, along, active.startAlong, active.movingMs / 1000) : { sec: a.nais[a.n - 1], factor: 1, weight: 0 };
  const eta = new Date(Date.now() + tl.sec * 1000);
  let eleNow = null, eleSrc = '';
  if (a.ele && has && (active.off || 0) < 80) eleNow = G.interp(a, a.ele, along);
  else if (active.lastFix && active.lastFix[3] != null) { eleNow = active.lastFix[3]; eleSrc = ' (GPS)'; }
  const upLeft = a.up ? a.ascent - G.interp(a, a.up, has ? along : 0) : null;
  const dnLeft = a.down ? a.descent - G.interp(a, a.down, has ? along : 0) : null;
  const tlH = Math.floor(tl.sec / 3600), tlM = Math.round(tl.sec % 3600 / 60);
  const tlParts = tlH ? [`${tlH}h ${String(tlM).padStart(2, '0')}`, 'm'] : [String(tlM), 'min'];
  $('navStats').innerHTML =
    stat(dParts(toGo), 'To go') + stat(dParts(active.walked), 'Walked') + stat(fClock(elapsedSec()), active.pausedAt ? 'Paused' : 'Time') +
    stat(tlParts, 'Left · ' + hhmm(eta)) +
    stat(eParts(eleNow), 'Elevation' + eleSrc) +
    stat(upLeft == null ? ['–', ''] : ['↑' + eParts(upLeft)[0], eParts(upLeft)[1]], 'Climb left');
  const ms = active.movingMs / 1000, done = has ? along - active.startAlong : 0;
  $('navSub').innerHTML = [
    ['Avg speed', ms > 30 ? fSpeed(active.walked / ms) : '–'],
    ['Moving', fDur(ms)],
    ['Progress', has ? Math.round(along / a.total * 100) + '%' : '–'],
    ['Descent left', dnLeft != null ? '↓' + fEle(dnLeft) : '–'],
    ['Climbed', a.up && has ? '↑' + fEle(G.interp(a, a.up, along) - G.interp(a, a.up, active.startAlong)) : '–'],
    ['Your pace', tl.weight > 0 ? tl.factor.toFixed(2) + '× Naismith' : 'learning…'],
    ['GPS', active.lastFix ? '±' + Math.round(active.lastFix[2]) + ' m' : 'searching…']
  ].map(([k, v]) => `<span>${k} <b>${esc(v)}</b></span>`).join('');
  if (sheetOpen) profile($('navProf'), a, has ? along : null, active.startAlong || 0);

  // turn card
  const card = $('turnCard'), nx = nextTurn();
  card.classList.toggle('done', !!active.arrived);
  let ang = 0;
  if (!active.lastFix) { $('turnDist').textContent = 'GPS…'; $('turnLabel').textContent = 'Waiting for your position'; }
  else if (active.arrived) { $('turnDist').textContent = 'Finish'; $('turnLabel').textContent = 'You have reached the end of the route'; }
  else if (!has) { $('turnDist').textContent = fDist(active.off || 0); $('turnLabel').textContent = 'to the route'; }
  else if (nx) { $('turnDist').textContent = fDist(nx.at - along); $('turnLabel').textContent = nx.label; ang = nx.icon; }
  else { $('turnDist').textContent = fDist(toGo); $('turnLabel').textContent = 'Follow the route to the finish'; }
  const icon = active.arrived ? FLAG : ARROW;
  if ($('turnIcon').innerHTML !== icon) $('turnIcon').innerHTML = icon;
  $('turnIcon').style.transform = `rotate(${ang}deg)`;
  // off-route banner
  const off = active.offRoute;
  $('offBanner').hidden = !off;
  if (off && active.lastFix && active.snapPt) {
    const b = G.bearing(active.lastFix[0], active.lastFix[1], active.snapPt[0], active.snapPt[1]);
    $('offText').textContent = `The route is ${fDist(active.off)} to the ${compass(b)}`;
  }
}
$('grab').onclick = () => {
  if (mode !== 'nav') return;
  sheetOpen = !sheetOpen; $('sheet').classList.toggle('collapsed', !sheetOpen); renderNav();
};
$('navStats').onclick = () => $('grab').onclick();
const ARROW = '<path d="M24 40V12m0 0l-11 11M24 12l11 11"></path>';
const FLAG = '<path d="M14 42V8m0 2h20l-5 7 5 7H14"></path>';
function setFollowBtn() { $('followBtn').classList.toggle('on', follow); }
$('followBtn').onclick = () => {
  follow = true; setFollowBtn();
  if (active && active.lastFix) map.setView([active.lastFix[0], active.lastFix[1]], Math.max(map.getZoom(), 16));
};
const BELL = '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4"/></svg>';
const BELL_OFF = '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4M3 3l18 18"/></svg>';
function setMuteBtn() {
  const b = $('muteBtn'); b.innerHTML = S.turnAlerts ? BELL : BELL_OFF; b.classList.toggle('off', !S.turnAlerts);
  b.setAttribute('aria-label', S.turnAlerts ? 'Turn alerts on' : 'Turn alerts off');
}
$('muteBtn').onclick = () => { S.turnAlerts = !S.turnAlerts; saveS(); setMuteBtn(); toast(S.turnAlerts ? 'Turn alerts on' : 'Turn alerts off'); };
$('pauseBtn').onclick = () => {
  if (!active) return;
  if (active.pausedAt) { active.pausedMs += Date.now() - active.pausedAt; active.pausedAt = null; active.lastPt = null; }
  else active.pausedAt = Date.now();
  $('pauseBtn').textContent = active.pausedAt ? 'Resume' : 'Pause';
  saveActive(); renderNav();
};
$('finishBtn').onclick = async () => {
  if (!await ask('Finish walk?', 'Your track will be saved to History.', 'Finish')) return;
  const h = await finishWalk();
  if (h) openTrack(h.id); else { $('backBtn').onclick(); }
};
async function finishWalk(silent) {
  if (!active) return null;
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; clearInterval(tickT); clearInterval(saveT);
  try { wakeLock && wakeLock.release(); } catch (e) {} wakeLock = null;
  if (active.pausedAt) { active.pausedMs += Date.now() - active.pausedAt; active.pausedAt = null; }
  const h = { id: uid(), routeId: active.routeId, name: active.name, startedAt: active.startedAt, endedAt: Date.now(),
    elapsedMs: elapsedSec() * 1000, movingMs: active.movingMs, walked: active.walked, track: active.track };
  active = null; await del('kv', 'active');
  if (h.track.length < 2) { if (!silent) toast('No track was recorded, so nothing was saved'); await loadAll(); return null; }
  await put('hikes', h); await loadAll();
  if (!silent) toast('Walk saved');
  return h;
}
function renderResume() {
  $('resume').hidden = !active;
  if (active) $('resumeName').textContent = active.name;
}
$('resumeBtn').onclick = () => { if (active) enterNav(); };

/* ---------------- recorded track ---------------- */
let curHike = null;
function openTrack(id) {
  const h = hikes.find(x => x.id === id); if (!h) return;
  curHike = h;
  showMap('track');
  const ll = h.track.map(p => [p[0], p[1]]);
  lyr.casing.setLatLngs(ll); lyr.route.setLatLngs([]); lyr.track.setLatLngs(ll);
  lyr.pins.clearLayers(); lyr.turns.clearLayers();
  let a = null;
  if (h.track.length > 1) {
    a = G.analyse(h.track.map(p => [p[0], p[1], p[2]]), +S.pace);
    if (a.ele) {
      const sm = G.smoothEle(a.cum, Array.from(a.ele), 60), cl = G.climbArrays(sm, 5);
      a.up = cl.up; a.down = cl.down; a.ascent = cl.up[a.n - 1];
    }
  }
  $('tkName').textContent = h.name;
  const d = new Date(h.startedAt);
  $('tkDate').textContent = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' · ' + hhmm(d) + '–' + hhmm(new Date(h.endedAt));
  $('tkKpis').innerHTML = [
    [fDist(h.walked), 'Distance'], [fDur(h.movingMs / 1000), 'Moving time'], [h.movingMs > 30000 ? fSpeed(h.walked / (h.movingMs / 1000)) : '–', 'Avg speed'],
    [a && a.ele ? '≈' + fEle(a.ascent) : '–', 'Ascent (GPS)']
  ].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  profile($('tkProf'), a, null);
  if (ll.length > 1) requestAnimationFrame(() => fit(L.latLngBounds(ll)));
}
$('exportBtn').onclick = async () => {
  const h = curHike; if (!h) return;
  const name = (h.name + ' ' + new Date(h.startedAt).toISOString().slice(0, 10)).replace(/[^\p{L}\p{N} ._-]/gu, '').trim() + '.gpx';
  const blob = new Blob([G.toGPX(h.name, h.track)], { type: 'application/gpx+xml' });
  try {
    const file = new File([blob], name, { type: 'application/gpx+xml' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: h.name }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const u = URL.createObjectURL(blob), lnk = document.createElement('a');
  lnk.href = u; lnk.download = name; document.body.appendChild(lnk); lnk.click(); lnk.remove();
  setTimeout(() => URL.revokeObjectURL(u), 5000);
};
$('delHikeBtn').onclick = async () => {
  if (!await ask('Delete walk?', 'This recorded walk will be removed.', 'Delete')) return;
  await del('hikes', curHike.id); await loadAll(); $('backBtn').onclick();
};

/* ---------------- settings ---------------- */
function renderSettings() {
  for (const el of document.querySelectorAll('.sw')) el.checked = !!S[el.dataset.key];
  for (const sg of document.querySelectorAll('.seg')) for (const b of sg.children) b.classList.toggle('on', String(S[sg.dataset.key]) === b.dataset.v);
  $('paceSel').value = String(S.pace);
  $('tileUrl').value = S.tileUrl;
  storeInfo();
}
async function storeInfo() {
  let txt = '';
  try {
    let n = 0;
    for (const k of ['tiles-saved', 'tiles-seen']) if (await caches.has(k)) n += (await (await caches.open(k)).keys()).length;
    txt = `${n.toLocaleString()} map tiles stored`;
    if (navigator.storage && navigator.storage.persisted) txt += (await navigator.storage.persisted()) ? ' · protected from clean-up' : '';
  } catch (e) { txt = 'Unavailable in this browser'; }
  $('storeInfo').textContent = txt;
}
document.querySelector('.settings').addEventListener('change', e => {
  const k = e.target.dataset.key;
  if (!k) return;
  S[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  saveS();
  if (k === 'pace') cache.clear();
});
document.querySelector('.settings').addEventListener('click', e => {
  const b = e.target.closest('.seg button'); if (!b) return;
  S[b.parentNode.dataset.key] = b.dataset.v; saveS(); renderSettings();
});
$('tileUrl').addEventListener('change', e => {
  const v = e.target.value.trim();
  if (!/^https:\/\/.+\{z\}.+\{x\}.+\{y\}/.test(v)) { toast('Use an https URL containing {z}, {x} and {y}'); e.target.value = S.tileUrl; return; }
  S.tileUrl = v; saveS(); if (tiles) tiles.setUrl(v); toast('Map source changed. Save offline maps again.');
});
$('tileReset').onclick = () => { S.tileUrl = OTM; saveS(); if (tiles) tiles.setUrl(OTM); renderSettings(); };
$('clearTiles').onclick = async () => {
  if (!await ask('Clear offline maps?', 'All stored map tiles will be deleted. Routes and walks are kept.', 'Clear')) return;
  await caches.delete('tiles-saved'); await caches.delete('tiles-seen');
  for (const r of routes) if (r.offline) { delete r.offline; await put('routes', r); }
  storeInfo(); toast('Offline maps cleared');
};

/* ---------------- boot ---------------- */
(async () => {
  try {
    await loadAll();
    active = (await getKV('active')) || null;
  } catch (e) { toast('Storage is unavailable, so routes cannot be saved'); }
  showTab('routes');
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
window.addEventListener('offline', () => toast('Offline. Saved maps still work.'));
}
