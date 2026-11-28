/* Fonctions géographiques pures : import GeoJSON / KML / GPX, Lambert-93, point dans polygone, tuiles. */
(function (root) {
  'use strict';
  var G = {};

  // ---------- Lambert-93 (EPSG:2154) -> WGS84 ----------
  var a = 6378137, e = 0.0818191910428158, R = Math.PI / 180;
  var p1 = 44 * R, p2 = 49 * R, p0 = 46.5 * R, l0 = 3 * R, X0 = 700000, Y0 = 6600000;
  function mm(p) { var s = Math.sin(p); return Math.cos(p) / Math.sqrt(1 - e * e * s * s); }
  function tt(p) { var s = Math.sin(p); return Math.tan(Math.PI / 4 - p / 2) / Math.pow((1 - e * s) / (1 + e * s), e / 2); }
  var n = (Math.log(mm(p1)) - Math.log(mm(p2))) / (Math.log(tt(p1)) - Math.log(tt(p2)));
  var F = mm(p1) / (n * Math.pow(tt(p1), n));
  var r0 = a * F * Math.pow(tt(p0), n);
  G.l93 = function (x, y) {
    var dx = x - X0, dy = r0 - (y - Y0);
    var r = Math.sqrt(dx * dx + dy * dy);
    var th = Math.atan2(dx, dy);
    var t = Math.pow(r / (a * F), 1 / n);
    var lon = th / n + l0, lat = Math.PI / 2 - 2 * Math.atan(t);
    for (var i = 0; i < 8; i++) {
      var s = Math.sin(lat);
      lat = Math.PI / 2 - 2 * Math.atan(t * Math.pow((1 - e * s) / (1 + e * s), e / 2));
    }
    return [lon / R, lat / R];
  };

  // ---------- normalisation des géométries ----------
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function firstPos(c) { while (Array.isArray(c) && Array.isArray(c[0])) c = c[0]; return c; }
  function conv(c, f) { return isNum(c[0]) ? f(c) : c.map(function (x) { return conv(x, f); }); }
  function closeRing(r) {
    var f = r[0], l = r[r.length - 1];
    if (f[0] !== l[0] || f[1] !== l[1]) r = r.concat([[f[0], f[1]]]);
    return r;
  }
  function lineToGeom(line) {
    if (line.length >= 3) return { type: 'Polygon', coordinates: [closeRing(line)] };
    if (line.length) return { type: 'Point', coordinates: line[0] };
    return null;
  }
  // renvoie une liste de géométries simples (Polygon | MultiPolygon | Point) en lon/lat WGS84
  function simplify(g, out) {
    if (!g) return;
    switch (g.type) {
      case 'Polygon': case 'MultiPolygon': case 'Point': out.push(g); break;
      case 'MultiPoint': g.coordinates.forEach(function (c) { out.push({ type: 'Point', coordinates: c }); }); break;
      case 'LineString': var x = lineToGeom(g.coordinates); if (x) out.push(x); break;
      case 'MultiLineString':
        var polys = [];
        g.coordinates.forEach(function (l) { var y = lineToGeom(l); if (y && y.type === 'Polygon') polys.push(y.coordinates); else if (y) out.push(y); });
        if (polys.length) out.push({ type: 'MultiPolygon', coordinates: polys });
        break;
      case 'GeometryCollection': (g.geometries || []).forEach(function (s) { simplify(s, out); }); break;
    }
  }
  function strip(c) { return conv(c, function (p) { return [p[0], p[1]]; }); }
  function bboxOf(g) {
    var b = [1e9, 1e9, -1e9, -1e9];
    (function walk(c) {
      if (isNum(c[0])) { if (c[0] < b[0]) b[0] = c[0]; if (c[1] < b[1]) b[1] = c[1]; if (c[0] > b[2]) b[2] = c[0]; if (c[1] > b[3]) b[3] = c[1]; }
      else c.forEach(walk);
    })(g.coordinates);
    return b;
  }
  G.bbox = bboxOf;

  var NAME_KEYS = ['nom', 'name', 'parcelle', 'libelle', 'id_parcel', 'numero', 'num_parcel', 'ilot', 'num_ilot', 'ref', 'id'];
  var CLIENT_KEYS = ['client', 'exploitant', 'agriculteur', 'proprietaire', 'exploitation', 'beneficiaire', 'adherent'];
  var LOC_KEYS = ['commune', 'localite', 'localité', 'ville', 'village', 'lieu_dit', 'lieudit', 'nom_com', 'city', 'town', 'lieu'];
  function pick(props, keys) {
    if (!props) return '';
    var low = {};
    Object.keys(props).forEach(function (k) { low[k.toLowerCase()] = props[k]; });
    for (var i = 0; i < keys.length; i++) {
      var v = low[keys[i]];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    return '';
  }

  // items: [{props, geometry, client?, name?}] -> [{nom, client, geom, bbox}]
  G.build = function (items) {
    var warnings = [], res = [], lambert = false, ignored = 0;
    // détection projection : coordonnées hors [-180;180]
    for (var i = 0; i < items.length && !lambert; i++) {
      var g = items[i].geometry;
      var fp = g && g.coordinates !== undefined ? firstPos(g.coordinates) : (g && g.geometries && g.geometries[0] ? firstPos(g.geometries[0].coordinates) : null);
      if (fp && isNum(fp[0]) && (Math.abs(fp[0]) > 180 || Math.abs(fp[1]) > 90)) lambert = true;
    }
    if (lambert) warnings.push('Coordonnées détectées en Lambert-93 : converties en WGS84.');
    items.forEach(function (it) {
      var simples = [];
      simplify(it.geometry, simples);
      if (!simples.length) { ignored++; return; }
      var base = it.name || pick(it.props, NAME_KEYS);
      var client = it.client || pick(it.props, CLIENT_KEYS);
      var loc = it.loc || pick(it.props, LOC_KEYS);
      simples.forEach(function (g, k) {
        var coords = strip(g.coordinates);
        if (lambert) coords = conv(coords, function (p) { return G.l93(p[0], p[1]); });
        var geom = { type: g.type, coordinates: coords };
        var bb = bboxOf(geom);
        if (!(bb[0] >= -180 && bb[2] <= 180 && bb[1] >= -90 && bb[3] <= 90)) { ignored++; return; }
        res.push({ nom: base ? (simples.length > 1 ? base + ' (' + (k + 1) + ')' : base) : '', client: client, loc: loc, geom: geom, bbox: bb });
      });
    });
    res.forEach(function (r, i) { if (!r.nom) r.nom = 'Parcelle ' + (i + 1); });
    if (ignored) warnings.push(ignored + ' élément(s) ignoré(s) (géométrie inexploitable).');
    return { parcelles: res, warnings: warnings };
  };

  // ---------- GeoJSON ----------
  G.parseGeoJSON = function (text) {
    var o = JSON.parse(text), items = [];
    function add(f) {
      if (!f) return;
      if (f.type === 'FeatureCollection') (f.features || []).forEach(add);
      else if (f.type === 'Feature') items.push({ props: f.properties || {}, geometry: f.geometry });
      else if (f.type) items.push({ props: {}, geometry: f });
    }
    add(o);
    return G.build(items);
  };

  // ---------- KML ----------
  function kids(el, name) {
    var out = [];
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (c.localName || c.nodeName) === name) out.push(c);
    return out;
  }
  function txt(el) { return el ? (el.textContent || '').trim() : ''; }
  function desc(el, name) { var l = el.getElementsByTagName(name); return l.length ? l : []; }
  function kmlCoords(el) {
    return txt(el).split(/\s+/).filter(Boolean).map(function (s) {
      var p = s.split(',').map(Number); return [p[0], p[1]];
    }).filter(function (p) { return isNum(p[0]) && isNum(p[1]); });
  }
  G.parseKML = function (text, DP) {
    var doc = new DP().parseFromString(text, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('KML illisible');
    var items = [], pms = doc.getElementsByTagName('Placemark');
    for (var i = 0; i < pms.length; i++) {
      var pm = pms[i], props = {};
      var nm = txt(kids(pm, 'name')[0]);
      var client = '';
      for (var par = pm.parentNode; par && par.nodeType === 1; par = par.parentNode) {
        if ((par.localName || par.nodeName) === 'Folder') { client = txt(kids(par, 'name')[0]); break; }
      }
      var ed = desc(pm, 'Data'), j;
      for (j = 0; j < ed.length; j++) props[ed[j].getAttribute('name')] = txt(ed[j]);
      var sd = desc(pm, 'SimpleData');
      for (j = 0; j < sd.length; j++) props[sd[j].getAttribute('name')] = txt(sd[j]);
      var geoms = [];
      var polys = desc(pm, 'Polygon');
      for (j = 0; j < polys.length; j++) {
        var rings = [];
        var ob = desc(polys[j], 'outerBoundaryIs')[0];
        if (ob) { var oc = desc(ob, 'coordinates')[0]; if (oc) rings.push(closeRing(kmlCoords(oc))); }
        var ibs = desc(polys[j], 'innerBoundaryIs');
        for (var k = 0; k < ibs.length; k++) { var ic = desc(ibs[k], 'coordinates')[0]; if (ic) rings.push(closeRing(kmlCoords(ic))); }
        if (rings.length && rings[0].length >= 4) geoms.push({ type: 'Polygon', coordinates: rings });
      }
      var lines = desc(pm, 'LineString');
      for (j = 0; j < lines.length; j++) { var lc = desc(lines[j], 'coordinates')[0]; if (lc) geoms.push({ type: 'LineString', coordinates: kmlCoords(lc) }); }
      var pts = desc(pm, 'Point');
      for (j = 0; j < pts.length; j++) { var pc = desc(pts[j], 'coordinates')[0]; var pp = pc ? kmlCoords(pc)[0] : null; if (pp) geoms.push({ type: 'Point', coordinates: pp }); }
      if (!geoms.length) continue;
      var geometry = geoms.length === 1 ? geoms[0] : { type: 'GeometryCollection', geometries: geoms };
      items.push({ props: props, geometry: geometry, name: nm, client: client });
    }
    return G.build(items);
  };

  // ---------- GPX ----------
  G.parseGPX = function (text, DP) {
    var doc = new DP().parseFromString(text, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('GPX illisible');
    var items = [], i, j;
    var w = doc.getElementsByTagName('wpt');
    for (i = 0; i < w.length; i++) {
      var la = parseFloat(w[i].getAttribute('lat')), lo = parseFloat(w[i].getAttribute('lon'));
      if (isNum(la) && isNum(lo)) items.push({ props: {}, name: txt(kids(w[i], 'name')[0]), geometry: { type: 'Point', coordinates: [lo, la] } });
    }
    function line(el, tag) {
      var pts = el.getElementsByTagName(tag), c = [];
      for (var k = 0; k < pts.length; k++) {
        var a1 = parseFloat(pts[k].getAttribute('lat')), o1 = parseFloat(pts[k].getAttribute('lon'));
        if (isNum(a1) && isNum(o1)) c.push([o1, a1]);
      }
      return c;
    }
    var trks = doc.getElementsByTagName('trk');
    for (i = 0; i < trks.length; i++) items.push({ props: {}, name: txt(kids(trks[i], 'name')[0]), geometry: { type: 'LineString', coordinates: line(trks[i], 'trkpt') } });
    var rtes = doc.getElementsByTagName('rte');
    for (j = 0; j < rtes.length; j++) items.push({ props: {}, name: txt(kids(rtes[j], 'name')[0]), geometry: { type: 'LineString', coordinates: line(rtes[j], 'rtept') } });
    return G.build(items);
  };

  G.parse = function (text, filename, DP) {
    var f = (filename || '').toLowerCase(), t = text.replace(/^﻿/, '').trim();
    if (/\.(geojson|json)$/.test(f) || t.charAt(0) === '{') return G.parseGeoJSON(t);
    if (/\.kml$/.test(f) || /<kml[\s>]/i.test(t.slice(0, 2000))) return G.parseKML(t, DP);
    if (/\.gpx$/.test(f) || /<gpx[\s>]/i.test(t.slice(0, 2000))) return G.parseGPX(t, DP);
    throw new Error('Format non reconnu (GeoJSON, KML ou GPX attendus)');
  };

  // ---------- point dans parcelle ----------
  function inRing(ring, x, y) {
    var ins = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  }
  function inPoly(rings, x, y) {
    if (!inRing(rings[0], x, y)) return false;
    for (var i = 1; i < rings.length; i++) if (inRing(rings[i], x, y)) return false;
    return true;
  }
  G.dist = function (lat1, lon1, lat2, lon2) {
    var dLat = (lat2 - lat1) * R, dLon = (lon2 - lon1) * R;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * R) * Math.cos(lat2 * R) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * 6371000 * Math.asin(Math.sqrt(s));
  };
  G.POINT_RADIUS = 100;
  G.contains = function (p, lon, lat) {
    var b = p.bbox, g = p.geom;
    if (g.type === 'Point') return G.dist(lat, lon, g.coordinates[1], g.coordinates[0]) <= G.POINT_RADIUS;
    if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
    if (g.type === 'Polygon') return inPoly(g.coordinates, lon, lat);
    for (var i = 0; i < g.coordinates.length; i++) if (inPoly(g.coordinates[i], lon, lat)) return true;
    return false;
  };

  // ---------- distance au bord / rattachement à la parcelle ----------
  function segDist(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
    t = Math.max(0, Math.min(1, t));
    var cx = ax + t * dx, cy = ay + t * dy;
    return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
  }
  // distance (m) du point au bord de la parcelle (dedans ou dehors)
  G.edgeDist = function (p, lon, lat) {
    var g = p.geom;
    if (g.type === 'Point') return Math.abs(G.dist(lat, lon, g.coordinates[1], g.coordinates[0]) - G.POINT_RADIUS);
    var kx = 111320 * Math.cos(lat * R), ky = 110540, best = Infinity;
    var polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    polys.forEach(function (rings) {
      rings.forEach(function (r) {
        for (var i = 1; i < r.length; i++) {
          var d = segDist(0, 0, (r[i - 1][0] - lon) * kx, (r[i - 1][1] - lat) * ky, (r[i][0] - lon) * kx, (r[i][1] - lat) * ky);
          if (d < best) best = d;
        }
      });
    });
    return best;
  };
  // Trouve la parcelle correspondant à la position exacte.
  // -> {p, how:'dedans'|'proche', edge} ou null (nearM = tolérance en mètres pour « proche »)
  G.locate = function (list, lon, lat, nearM) {
    var inside = null, insideEdge = -1, i, d;
    for (i = 0; i < list.length; i++) {
      if (G.contains(list[i], lon, lat)) {
        d = G.edgeDist(list[i], lon, lat);
        if (d > insideEdge) { inside = list[i]; insideEdge = d; }   // en cas de chevauchement : la plus « profonde »
      }
    }
    if (inside) return { p: inside, how: 'dedans', edge: insideEdge };
    var best = null, bd = Infinity, mLat = nearM / 110540, mLon = nearM / (111320 * Math.cos(lat * R));
    for (i = 0; i < list.length; i++) {
      var b = list[i].bbox;
      if (lon < b[0] - mLon || lon > b[2] + mLon || lat < b[1] - mLat || lat > b[3] + mLat) continue;
      d = G.edgeDist(list[i], lon, lat);
      if (d < bd) { bd = d; best = list[i]; }
    }
    if (best && bd <= nearM) return { p: best, how: 'proche', edge: bd };
    return null;
  };

  // ---------- surface (hectares, approximation plane locale) ----------
  function ringArea(r) {
    var lat0 = r[0][1], kx = 111320 * Math.cos(lat0 * R), ky = 110540, s = 0;
    for (var i = 0, j = r.length - 1; i < r.length; j = i++) {
      s += (r[j][0] * kx) * (r[i][1] * ky) - (r[i][0] * kx) * (r[j][1] * ky);
    }
    return Math.abs(s) / 2;
  }
  function polyArea(rings) {
    var s = ringArea(rings[0]);
    for (var i = 1; i < rings.length; i++) s -= ringArea(rings[i]);
    return s;
  }
  G.areaHa = function (g) {
    if (g.type === 'Polygon') return polyArea(g.coordinates) / 10000;
    if (g.type === 'MultiPolygon') return g.coordinates.reduce(function (s, p) { return s + polyArea(p); }, 0) / 10000;
    return 0;
  };

  // ---------- tuiles ----------
  G.tileX = function (lon, z) { return Math.floor((lon + 180) / 360 * Math.pow(2, z)); };
  G.tileY = function (lat, z) {
    var l = lat * R;
    return Math.floor((1 - Math.log(Math.tan(l) + 1 / Math.cos(l)) / Math.PI) / 2 * Math.pow(2, z));
  };
  // b = [minLon, minLat, maxLon, maxLat]
  G.tileRange = function (b, z) {
    var max = Math.pow(2, z) - 1;
    var x0 = Math.max(0, G.tileX(b[0], z)), x1 = Math.min(max, G.tileX(b[2], z));
    var y0 = Math.max(0, G.tileY(b[3], z)), y1 = Math.min(max, G.tileY(b[1], z));
    return { x0: x0, x1: x1, y0: y0, y1: y1, count: Math.max(0, (x1 - x0 + 1) * (y1 - y0 + 1)) };
  };
  // Choisit le zoom max (≤ zMaxWanted) tel que le total de tuiles z=zMin..z reste ≤ cap
  G.planTiles = function (b, zMin, zMaxWanted, cap) {
    var best = null;
    for (var zm = zMin; zm <= zMaxWanted; zm++) {
      var total = 0;
      for (var z = zMin; z <= zm; z++) total += G.tileRange(b, z).count;
      if (total <= cap) best = { zMin: zMin, zMax: zm, total: total }; else break;
    }
    return best;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = G;
  root.Geo = G;
})(typeof window !== 'undefined' ? window : (typeof self !== 'undefined' ? self : globalThis));
