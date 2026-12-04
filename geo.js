/* Waymark — geometry, GPX parsing and route analysis (no DOM except DOMParser for GPX). */
(function (root) {
  'use strict';
  const R = 6371008.8, RAD = Math.PI / 180;

  function dist(aLat, aLon, bLat, bLon) {
    const dLat = (bLat - aLat) * RAD, dLon = (bLon - aLon) * RAD;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(aLat, aLon, bLat, bLon) {
    const y = Math.sin((bLon - aLon) * RAD) * Math.cos(bLat * RAD);
    const x = Math.cos(aLat * RAD) * Math.sin(bLat * RAD) - Math.sin(aLat * RAD) * Math.cos(bLat * RAD) * Math.cos((bLon - aLon) * RAD);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }
  const norm180 = a => ((a + 540) % 360) - 180;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ---------- GPX ---------- */
  function parseGPX(text, fallbackName) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Not a valid GPX/XML file');
    const byTag = (el, t) => el.getElementsByTagNameNS('*', t);
    const txt = (el, t) => { const n = el && byTag(el, t)[0]; return n ? n.textContent.trim() : ''; };
    const read = nodes => Array.from(nodes).map(n => {
      const e = txt(n, 'ele');
      return [+n.getAttribute('lat'), +n.getAttribute('lon'), e === '' || isNaN(+e) ? null : +e];
    }).filter(p => isFinite(p[0]) && isFinite(p[1]));
    let pts = read(byTag(doc, 'trkpt'));
    if (pts.length < 2) pts = read(byTag(doc, 'rtept'));
    if (pts.length < 2) throw new Error('No track or route points found');
    // drop consecutive duplicates
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i], q = out[out.length - 1];
      if (dist(p[0], p[1], q[0], q[1]) > 0.5) out.push(p);
    }
    const trk = byTag(doc, 'trk')[0] || byTag(doc, 'rte')[0];
    const meta = byTag(doc, 'metadata')[0];
    let name = (trk && Array.from(trk.children).find(c => c.localName === 'name') || {}).textContent
      || txt(meta, 'name') || fallbackName || 'Route';
    return { name: name.trim().slice(0, 120), pts: out };
  }

  function toGPX(name, track) { // track: [[lat,lon,alt,t]]
    const esc = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
    const seg = track.map(p => `<trkpt lat="${p[0].toFixed(7)}" lon="${p[1].toFixed(7)}">` +
      (p[2] != null ? `<ele>${p[2].toFixed(1)}</ele>` : '') + (p[3] ? `<time>${new Date(p[3]).toISOString()}</time>` : '') + '</trkpt>').join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Waymark" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${esc(name)}</name></metadata>\n<trk><name>${esc(name)}</name><trkseg>\n${seg}\n</trkseg></trk>\n</gpx>\n`;
  }

  /* ---------- elevation helpers ---------- */
  function smoothEle(cum, ele, win) {
    const n = ele.length, out = new Array(n);
    let a = 0, b = 0, sum = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      while (b < n && cum[b] <= cum[i] + win) { sum += ele[b]; cnt++; b++; }
      while (cum[a] < cum[i] - win) { sum -= ele[a]; cnt--; a++; }
      out[i] = sum / cnt;
    }
    return out;
  }
  function climbArrays(ele, thr) {
    const n = ele.length, up = new Float64Array(n), down = new Float64Array(n);
    let ref = ele[0], u = 0, d = 0;
    for (let i = 1; i < n; i++) {
      const df = ele[i] - ref;
      if (df >= thr) { u += df; ref = ele[i]; } else if (df <= -thr) { d -= df; ref = ele[i]; }
      up[i] = u; down[i] = d;
    }
    return { up, down };
  }

  /* ---------- route analysis ---------- */
  function analyse(pts, paceKmh) {
    const n = pts.length, lat = new Float64Array(n), lon = new Float64Array(n), cum = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      lat[i] = pts[i][0]; lon[i] = pts[i][1];
      if (i) cum[i] = cum[i - 1] + dist(lat[i - 1], lon[i - 1], lat[i], lon[i]);
    }
    const total = cum[n - 1];
    // elevation: interpolate gaps, then smooth over ±40 m
    const raw = pts.map(p => p[2]);
    const known = raw.filter(v => v != null).length;
    let ele = null, up = null, down = null;
    if (known >= Math.max(2, n * 0.5)) {
      const filled = raw.slice();
      let last = -1;
      for (let i = 0; i < n; i++) {
        if (filled[i] != null) {
          if (last === -1) for (let k = 0; k < i; k++) filled[k] = filled[i];
          else for (let k = last + 1; k < i; k++) {
            const t = (cum[k] - cum[last]) / ((cum[i] - cum[last]) || 1);
            filled[k] = filled[last] + t * (filled[i] - filled[last]);
          }
          last = i;
        }
      }
      for (let k = last + 1; k < n; k++) filled[k] = filled[last];
      ele = Float64Array.from(smoothEle(cum, filled, 40));
      ({ up, down } = climbArrays(ele, 2));
    }
    const r = { n, lat, lon, cum, total, ele, up, down, bounds: bbox(lat, lon) };
    r.ascent = up ? up[n - 1] : 0;
    r.descent = down ? down[n - 1] : 0;
    r.maxEle = ele ? Math.max(...ele) : null;
    r.minEle = ele ? Math.min(...ele) : null;
    setPace(r, paceKmh || 5);
    r.turns = findTurns(r);
    return r;
  }
  // Naismith: flat pace + 1 minute per 10 m of ascent
  function setPace(r, paceKmh) {
    const v = paceKmh / 3.6, nais = new Float64Array(r.n);
    for (let i = 0; i < r.n; i++) nais[i] = r.cum[i] / v + (r.up ? r.up[i] * 6 : 0);
    r.nais = nais; r.pace = paceKmh;
  }
  function bbox(lat, lon) {
    let a = 90, b = 180, c = -90, d = -180;
    for (let i = 0; i < lat.length; i++) { a = Math.min(a, lat[i]); c = Math.max(c, lat[i]); b = Math.min(b, lon[i]); d = Math.max(d, lon[i]); }
    return [[a, b], [c, d]];
  }

  // index of segment containing along-distance x
  function seg(r, x) {
    let lo = 0, hi = r.n - 1;
    if (x <= 0) return 0;
    if (x >= r.total) return r.n - 2;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.cum[m] <= x) lo = m; else hi = m; }
    return lo;
  }
  function interp(r, arr, x) {
    if (!arr) return null;
    const i = seg(r, x), L = r.cum[i + 1] - r.cum[i], t = L > 0 ? clamp((x - r.cum[i]) / L, 0, 1) : 0;
    return arr[i] + t * (arr[i + 1] - arr[i]);
  }
  const posAt = (r, x) => [interp(r, r.lat, x), interp(r, r.lon, x)];

  /* Turns: compare bearing over the 20 m before and after each 5 m sample. */
  function findTurns(r) {
    const step = 5, look = 20, cand = [];
    if (r.total < 80) return [];
    for (let x = 30; x <= r.total - 30; x += step) {
      const a = posAt(r, x - look), p = posAt(r, x), b = posAt(r, x + look);
      const d = norm180(bearing(p[0], p[1], b[0], b[1]) - bearing(a[0], a[1], p[0], p[1]));
      cand.push({ x, d });
    }
    const peaks = [];
    let run = null;
    const flush = () => { if (run) { peaks.push(run.best); run = null; } };
    for (const c of cand) {
      if (Math.abs(c.d) >= 35) {
        if (run && Math.sign(c.d) === Math.sign(run.best.d)) { if (Math.abs(c.d) > Math.abs(run.best.d)) run.best = c; }
        else { flush(); run = { best: c }; }
      } else flush();
    }
    flush();
    // re-measure each peak over a wider window and enforce spacing
    const turns = [];
    for (const pk of peaks) {
      const a = posAt(r, Math.max(0, pk.x - 35)), p = posAt(r, pk.x), b = posAt(r, Math.min(r.total, pk.x + 35));
      let d = norm180(bearing(p[0], p[1], b[0], b[1]) - bearing(a[0], a[1], p[0], p[1]));
      if (Math.abs(d) < 30) d = pk.d; // tight bend: keep short-window angle
      const prev = turns[turns.length - 1];
      if (prev && pk.x - prev.at < 30) { if (Math.abs(d) > Math.abs(prev.angle)) { prev.at = pk.x; prev.angle = d; } continue; }
      turns.push({ at: pk.x, angle: d });
    }
    turns.forEach(t => Object.assign(t, describeTurn(t.angle), { lat: posAt(r, t.at)[0], lon: posAt(r, t.at)[1] }));
    return turns;
  }
  function describeTurn(a) {
    const s = a < 0 ? 'left' : 'right', m = Math.abs(a);
    if (m >= 155) return { label: 'Turn back ' + (a < 0 ? '(left)' : '(right)'), short: 'turn sharply back', icon: a < 0 ? -180 : 180 };
    if (m >= 115) return { label: 'Sharp ' + s, short: 'sharp ' + s, icon: a < 0 ? -135 : 135 };
    if (m >= 60) return { label: 'Turn ' + s, short: 'turn ' + s, icon: a < 0 ? -90 : 90 };
    return { label: 'Bear ' + s, short: 'bear ' + s, icon: a < 0 ? -45 : 45 };
  }

  /* Snap a position to the route. Searches a window around the previous along-distance first. */
  function snap(r, lat, lon, prevAlong) {
    const kx = 111320 * Math.cos(lat * RAD), ky = 110574;
    const test = (i0, i1) => {
      let best = { d: Infinity, along: 0, i: 0 };
      for (let i = i0; i < i1; i++) {
        const ax = (r.lon[i] - lon) * kx, ay = (r.lat[i] - lat) * ky;
        const bx = (r.lon[i + 1] - lon) * kx, by = (r.lat[i + 1] - lat) * ky;
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        const t = L2 > 0 ? clamp(-(ax * dx + ay * dy) / L2, 0, 1) : 0;
        const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(px, py);
        if (d < best.d) best = { d, along: r.cum[i] + t * (r.cum[i + 1] - r.cum[i]), i };
      }
      return best;
    };
    if (prevAlong != null) {
      const w = test(seg(r, prevAlong - 150), Math.min(r.n - 1, seg(r, prevAlong + 800) + 1));
      if (w.d < 60) return w;
    }
    // global search; among near-equal candidates prefer the one closest to where we were
    const all = test(0, r.n - 1);
    if (prevAlong == null) return all;
    let pick = all;
    const kx2 = kx, ky2 = ky;
    for (let i = 0; i < r.n - 1; i++) {
      const ax = (r.lon[i] - lon) * kx2, ay = (r.lat[i] - lat) * ky2;
      const bx = (r.lon[i + 1] - lon) * kx2, by = (r.lat[i + 1] - lat) * ky2;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const t = L2 > 0 ? clamp(-(ax * dx + ay * dy) / L2, 0, 1) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d <= all.d + 15) {
        const along = r.cum[i] + t * (r.cum[i + 1] - r.cum[i]);
        if (Math.abs(along - prevAlong) < Math.abs(pick.along - prevAlong)) pick = { d, along, i };
      }
    }
    return pick;
  }

  /* Blend Naismith with the walker's own pace. */
  function timeLeft(r, along, startAlong, movingSec) {
    const rem = r.nais[r.n - 1] - interp(r, r.nais, along);
    const doneN = interp(r, r.nais, along) - interp(r, r.nais, startAlong);
    const prog = along - startAlong;
    let factor = 1, w = 0;
    if (doneN > 120 && movingSec > 120) {
      factor = clamp(movingSec / doneN, 0.4, 3);
      w = clamp((prog - 300) / 3700, 0, 0.85);
    }
    return { sec: Math.max(0, rem * ((1 - w) + w * factor)), factor, weight: w };
  }

  /* ---------- tiles ---------- */
  const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
  const lat2y = (lat, z) => Math.floor((1 - Math.log(Math.tan(lat * RAD) + 1 / Math.cos(lat * RAD)) / Math.PI) / 2 * 2 ** z);
  // Tiles covering a corridor of `buf` metres around the route at zooms z0..z1, plus whole bbox at low zooms.
  function corridorTiles(r, zLow, zHigh, buf) {
    const set = new Set(), out = [];
    const add = (z, x, y) => { const k = z + '/' + x + '/' + y; if (!set.has(k)) { set.add(k); out.push([z, x, y]); } };
    const [[s, w], [n, e]] = r.bounds;
    const padLat = buf / 110574, padLon = buf / (111320 * Math.cos((s + n) / 2 * RAD));
    for (let z = zLow; z <= zHigh; z++) {
      if (z <= 13) {
        for (let x = lon2x(w - padLon, z); x <= lon2x(e + padLon, z); x++)
          for (let y = lat2y(n + padLat, z); y <= lat2y(s - padLat, z); y++) add(z, x, y);
      } else {
        const step = Math.max(10, buf / 2);
        for (let d = 0; d <= r.total + step; d += step) {
          const [la, lo] = posAt(r, Math.min(d, r.total));
          for (let x = lon2x(lo - padLon, z); x <= lon2x(lo + padLon, z); x++)
            for (let y = lat2y(la + padLat, z); y <= lat2y(la - padLat, z); y++) add(z, x, y);
        }
      }
    }
    return out;
  }

  root.Geo = { dist, bearing, norm180, clamp, parseGPX, toGPX, analyse, setPace, interp, posAt, seg, snap, timeLeft, corridorTiles, smoothEle, climbArrays };
})(typeof window !== 'undefined' ? window : globalThis);
