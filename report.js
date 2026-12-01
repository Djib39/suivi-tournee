/* Rapport PDF d'un champ : image satellite + tracé + points, puis tableau des prélèvements. */
(function (root) {
  'use strict';
  var IMG_W = 1600, IMG_H = 1100, MAXZ = 19;
  var SAT = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&STYLE=normal&TILEMATRIXSET=PM' +
    '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&FORMAT=image/jpeg';

  function worldPx(lon, lat, z) {                       // pixels Web Mercator (tuiles de 256 px)
    var s = 256 * Math.pow(2, z), r = Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180;
    return { x: (lon + 180) / 360 * s, y: (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * s };
  }
  function rings(g) {                                   // tous les anneaux d'une géométrie Polygon / MultiPolygon
    if (!g) return [];
    if (g.type === 'Polygon') return g.coordinates;
    if (g.type === 'MultiPolygon') return g.coordinates.reduce(function (a, p) { return a.concat(p); }, []);
    return [];
  }
  function extent(pts) {
    var b = [180, 90, -180, -90];
    pts.forEach(function (p) { b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); });
    return b;
  }
  // zoom le plus grand qui fait tenir l'emprise (avec marge) dans l'image
  function pickView(b) {
    var cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, z;
    for (z = MAXZ; z > 5; z--) {
      var a = worldPx(b[0], b[3], z), c = worldPx(b[2], b[1], z);
      if ((c.x - a.x) * 1.25 <= IMG_W && (c.y - a.y) * 1.25 <= IMG_H) break;
    }
    var m = worldPx(cx, cy, z);
    return { z: z, ox: m.x - IMG_W / 2, oy: m.y - IMG_H / 2 };
  }
  function defaultLoadTile(z, x, y) {
    var url = SAT.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    return fetch(url, { mode: 'cors' }).then(function (r) { if (!r.ok) throw new Error('tuile'); return r.blob(); }).then(function (bl) {
      return new Promise(function (res, rej) {
        var u = URL.createObjectURL(bl), im = new Image();
        im.onload = function () { URL.revokeObjectURL(u); res(im); };
        im.onerror = function () { URL.revokeObjectURL(u); rej(new Error('image')); };
        im.src = u;
      });
    });
  }

  // dessine le plan ; renvoie { canvas, tiles, ok }
  function drawMap(o) {
    var t = o.tour, pts = [];
    (o.parcel ? rings(o.parcel.geom) : []).forEach(function (r) { r.forEach(function (p) { pts.push(p); }); });
    t.track.forEach(function (p) { pts.push([p.lon, p.lat]); });
    t.points.forEach(function (p) { pts.push([p.lon, p.lat]); });
    if (!pts.length) pts.push([2.35, 48.85]);
    var b = extent(pts), pad = 0.0003;                  // ~30 m minimum autour
    if (b[2] - b[0] < pad * 2) { b[0] -= pad; b[2] += pad; }
    if (b[3] - b[1] < pad * 2) { b[1] -= pad; b[3] += pad; }
    var v = pickView(b), canvas = o.canvas || document.createElement('canvas');
    canvas.width = IMG_W; canvas.height = IMG_H;
    var g = canvas.getContext('2d'), load = o.loadTile || defaultLoadTile;
    g.fillStyle = '#2b3a2d'; g.fillRect(0, 0, IMG_W, IMG_H);
    var x0 = Math.floor(v.ox / 256), x1 = Math.floor((v.ox + IMG_W) / 256), y0 = Math.floor(v.oy / 256), y1 = Math.floor((v.oy + IMG_H) / 256), jobs = [], n = Math.pow(2, v.z);
    for (var ty = y0; ty <= y1; ty++) for (var tx = x0; tx <= x1; tx++) {
      if (ty < 0 || ty >= n) continue;
      (function (tx, ty) {
        jobs.push(Promise.resolve().then(function () { return load(v.z, ((tx % n) + n) % n, ty); }).then(function (im) {
          g.drawImage(im, tx * 256 - v.ox, ty * 256 - v.oy, 256, 256); return 1;
        }).catch(function () { return 0; }));
      })(tx, ty);
    }
    return Promise.all(jobs).then(function (r) {
      var ok = r.reduce(function (a, c) { return a + c; }, 0);
      function xy(lon, lat) { var p = worldPx(lon, lat, v.z); return [p.x - v.ox, p.y - v.oy]; }
      g.lineJoin = 'round'; g.lineCap = 'round';
      if (o.parcel) {                                   // contour de la parcelle
        rings(o.parcel.geom).forEach(function (rg) {
          g.beginPath(); rg.forEach(function (p, i) { var q = xy(p[0], p[1]); i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); }); g.closePath();
          g.fillStyle = 'rgba(255,214,0,0.12)'; g.fill(); g.lineWidth = 5; g.strokeStyle = '#ffd600'; g.stroke();
        });
      }
      if (t.track.length > 1) {                         // tracé GPS
        g.beginPath(); t.track.forEach(function (p, i) { var q = xy(p.lon, p.lat); i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); });
        g.lineWidth = 9; g.strokeStyle = 'rgba(0,0,0,0.55)'; g.stroke(); g.lineWidth = 5; g.strokeStyle = '#00e5ff'; g.stroke();
      }
      g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      t.points.forEach(function (p, i) {                // points numérotés
        var q = xy(p.lon, p.lat);
        g.beginPath(); g.arc(q[0], q[1], 22, 0, 6.2832); g.fillStyle = '#e53935'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke();
        g.fillStyle = '#fff'; g.fillText(String(i + 1), q[0], q[1] + 1);
      });
      g.font = '22px sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillStyle = 'rgba(0,0,0,0.6)';
      var txt = ok ? '© IGN – Géoplateforme' : 'Fond satellite indisponible (hors connexion)';
      var w = g.measureText(txt).width + 20; g.fillRect(IMG_W - w, IMG_H - 34, w, 34);
      g.fillStyle = '#fff'; g.fillText(txt, IMG_W - 10, IMG_H - 6);
      return { canvas: canvas, tiles: jobs.length, ok: ok, view: v };
    });
  }

  function fmt(n) { return Number(n).toFixed(6); }
  function dist(m) { return m >= 1000 ? (m / 1000).toFixed(2).replace('.', ',') + ' km' : Math.round(m) + ' m'; }

  // o = { tour, parcel?, name, client?, loc?, jsPDF?, loadTile?, canvas? } -> Promise<{ doc, tiles, ok }>
  function build(o) {
    var JS = o.jsPDF || (root.jspdf && root.jspdf.jsPDF), t = o.tour;
    if (!JS) return Promise.reject(new Error('jsPDF absent'));
    return drawMap(o).then(function (m) {
      var doc = new JS({ unit: 'mm', format: 'a4', orientation: 'portrait' }), W = 210, M = 10, y;
      var d = new Date(t.start), pad = function (n) { return n < 10 ? '0' + n : '' + n; };
      var dstr = pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + '  ' + pad(d.getHours()) + 'h' + pad(d.getMinutes());
      doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(30, 60, 35);
      doc.text(doc.splitTextToSize(o.name || 'Parcelle non renseignée', 130)[0], M, 17);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(60, 60, 60);
      doc.text(dstr, W - M, 14, { align: 'right' });
      var sub = [o.client, o.loc].filter(Boolean).join('  -  '); if (sub) doc.text(sub, M, 24);
      doc.setFontSize(9); doc.setTextColor(110, 110, 110);
      doc.text(t.points.length + ' prélèvement' + (t.points.length > 1 ? 's' : '') + (t.dist ? '  -  parcours ' + dist(t.dist) : ''), W - M, 20, { align: 'right' });
      var iw = W - 2 * M, ih = iw * IMG_H / IMG_W;
      doc.addImage(m.canvas.toDataURL('image/jpeg', 0.85), 'JPEG', M, 30, iw, ih);
      doc.setDrawColor(150); doc.rect(M, 30, iw, ih);
      y = 30 + ih + 8;
      var cols = [['N°', 14], ['Latitude', 32], ['Longitude', 32], ['Profondeur', 28], ['Notes', iw - 106]];
      function head() {
        doc.setFillColor(47, 93, 52); doc.rect(M, y, iw, 7, 'F'); doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(255, 255, 255);
        var x = M; cols.forEach(function (c) { doc.text(c[0], x + 2, y + 5); x += c[1]; }); y += 7;
        doc.setFont('helvetica', 'normal'); doc.setTextColor(30, 30, 30);
      }
      head();
      if (!t.points.length) { doc.setFontSize(10); doc.text('Aucun prélèvement enregistré.', M + 2, y + 6); }
      t.points.forEach(function (p, i) {
        var notes = doc.splitTextToSize([p.ref ? 'Réf. ' + p.ref : '', p.notes || ''].filter(Boolean).join(' - '), cols[4][1] - 4), h = Math.max(7, notes.length * 4.4 + 2.6);
        if (y + h > 287) { doc.addPage(); y = M; head(); }
        if (i % 2) { doc.setFillColor(240, 245, 240); doc.rect(M, y, iw, h, 'F'); }
        doc.setFontSize(10); var x = M;
        [String(i + 1), fmt(p.lat), fmt(p.lon), p.prof || ''].forEach(function (v, k) { doc.text(v, x + 2, y + 5); x += cols[k][1]; });
        doc.text(notes, x + 2, y + 5); y += h;
      });
      doc.setFontSize(8); doc.setTextColor(130, 130, 130);
      doc.text('Généré avec Prelev.IO - coordonnées WGS84 (degrés décimaux)', M, 292);
      return { doc: doc, tiles: m.tiles, ok: m.ok };
    });
  }
  var api = { build: build, drawMap: drawMap, worldPx: worldPx, pickView: pickView, rings: rings, IMG_W: IMG_W, IMG_H: IMG_H };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Report = api;
})(typeof window !== 'undefined' ? window : globalThis);
