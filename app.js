(function () {
  'use strict';

  // ================= Constantes =================
  var KT = 'suivi-tournee-v2', KP = 'suivi-tournee-parcelles-v2', KC = 'suivi-tournee-cfg-v2';
  var WMTS = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&STYLE=normal&TILEMATRIXSET=PM' +
    '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
  var TPL = {
    sat: WMTS + '&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&FORMAT=image/jpeg',
    plan: WMTS + '&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&FORMAT=image/png',
    labels: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'   // noms de villes et villages (transparent, sans clé)
  };
  var LABEL_MAXZ = 17;                                      // zoom max des noms de lieux pré-téléchargés
  var BFC_BOUNDS = [2.85, 46.15, 7.15, 48.4];              // Bourgogne-Franche-Comté (approx.)
  var BFC_VIEW = [47.2, 5.0, 8];
  var NEAR_M = 30;                                          // tolérance « proche d'une parcelle »
  var SPP = '00001101-0000-1000-8000-00805f9b34fb';
  var TILE_CACHE = 'tiles-v1';

  var $ = function (id) { return document.getElementById(id); };
  var T = { tournees: [], current: null, clients: [] };
  var P = { parcelles: [], activeManual: '', importedAt: 0 };
  var C = {
    v: 2, layer: 'satlab', labels: true, beep: true, voice: true, vib: true, media: true,
    source: 'phone', labSrc: 'esri', sort: 'near', prox: true, bind: {}, addStarts: false, voiceDepth: true, depthDef: 'd90', voiceWait: 8, depthMode: 'field', link: 'bt', baud: 115200, fallback: true, fold: {}, filt: { loc: '', cli: '', stat: '', q: '' }
  };
  var viewId = '', follow = true, learn = '', editRef = null, editPid = '', openHist = {};
  var watchId = null, lastPos = null, lastFixAt = 0, wakeLock = null, actx = null, sil = null;
  var here = null, autoPid = '', candPid = '', candN = 0;
  var fnLast = {}, lastToggle = 0, stopArm = 0, lastSortAt = 0, lastListAt = 0, lastOrder = '', dists = {}, saveTimer = null, dlAbort = false, deferredInstall = null;
  // module GNSS
  var serialPort = null, serialReader = null, nmeaFeed = Nmea.createFeed(), gst = null, modLast = 0, modSince = 0, lastModProc = 0, lastModInfo = 0, autoTrying = false;
  var modStats = { n: 0, bad: 0 };

  // ================= Utilitaires =================
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtDur(ms) { var s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h > 0 ? h + ':' + pad(m) : pad(m) + ':' + pad(s % 60); }
  function fmtKm(m) { return (m / 1000).toFixed(2).replace('.', ','); }
  function fmtDate(t) { return new Date(t).toLocaleString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function fmtM(m) { return m < 1 ? Math.round(m * 100) + ' cm' : m < 10 ? m.toFixed(1).replace('.', ',') + ' m' : Math.round(m) + ' m'; }
  function cur() { for (var i = 0; i < T.tournees.length; i++) if (T.tournees[i].id === T.current) return T.tournees[i]; return null; }
  function byId(id) { for (var i = 0; i < T.tournees.length; i++) if (T.tournees[i].id === id) return T.tournees[i]; return null; }
  function parcelle(id) { for (var i = 0; i < P.parcelles.length; i++) if (P.parcelles[i].id === id) return P.parcelles[i]; return null; }
  function toast(msg, ms) {
    var el = document.createElement('div'); el.className = 'toast'; el.textContent = msg; document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, ms || 2200);
  }
  function showWarn(t) { var w = $('warn'); w.textContent = t; w.classList.remove('hide'); }
  $('warn').onclick = function () { this.classList.add('hide'); };

  // ================= Stockage =================
  var storeFail = false;
  function jget(k) { try { var r = localStorage.getItem(k); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function jset(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) {
      if (!storeFail) { storeFail = true; showWarn("Stockage local indisponible ou plein : les données risquent d'être perdues. Exportez régulièrement."); }
      return false;
    }
  }
  function saveT() { clearTimeout(saveTimer); saveTimer = null; jset(KT, T); }
  function saveTSoon() { if (!saveTimer) saveTimer = setTimeout(saveT, 3000); }
  function saveP() { jset(KP, P); }
  function saveC() { jset(KC, C); }
  function load() {
    var t = jget(KT), old = jget('suivi-tournee-v1');
    if (t && t.tournees) T = t; else if (old && old.tournees) T = { tournees: old.tournees, current: old.current || null, clients: old.clients || [] };
    if (!T.clients) T.clients = [];
    var p = jget(KP); if (p && p.parcelles) P = p;
    if (!P.importedAt) P.importedAt = 0;
    var c = jget(KC);
    if (c) { for (var k in c) C[k] = c[k]; if (!c.v) { C.layer = 'satlab'; C.v = 2; } }
    if (!C.fold) C.fold = {};
    if (!C.filt) C.filt = { loc: '', cli: '', stat: '', q: '' };
    if (T.current && !cur()) T.current = null;
  }

  // ================= Retours (bip, voix, vibration) =================
  function unlockAudio() {
    try {
      if (!actx) { var AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC(); }
      if (actx && actx.state === 'suspended') actx.resume();
    } catch (e) {}
  }
  function beep(freq, dur, delay) {
    if (!C.beep || !actx) return;
    try {
      var o = actx.createOscillator(), g = actx.createGain(), t0 = actx.currentTime + (delay || 0);
      o.frequency.value = freq; g.gain.value = 0.25; o.connect(g); g.connect(actx.destination); o.start(t0); o.stop(t0 + dur);
    } catch (e) {}
  }
  function vib(p) { if (C.vib && navigator.vibrate) { try { navigator.vibrate(p); } catch (e) {} } }
  function say(text, onEnd) {
    if (!C.voice || !('speechSynthesis' in window)) { if (onEnd) setTimeout(onEnd, 250); return; }
    try {
      var u = new SpeechSynthesisUtterance(text), done = false, fin = function () { if (!done) { done = true; if (onEnd) onEnd(); } };
      u.lang = 'fr-FR'; u.onend = fin; u.onerror = fin; setTimeout(fin, 4000);
      speechSynthesis.cancel(); speechSynthesis.speak(u);
    } catch (e) { if (onEnd) setTimeout(onEnd, 250); }
  }
  function feedback(kind) {
    if (kind === 'ok') { beep(880, 0.12); vib(80); }
    else if (kind === 'warn') { beep(880, 0.1); beep(660, 0.1, 0.14); beep(880, 0.1, 0.28); vib([80, 50, 80]); }
    else if (kind === 'undo') { beep(440, 0.1); beep(330, 0.15, 0.14); vib([60, 40, 60]); }
    else { beep(180, 0.35); vib(300); }
  }

  // ================= Écran allumé =================
  function wake() {
    try { if (navigator.wakeLock && !wakeLock) navigator.wakeLock.request('screen').then(function (l) { wakeLock = l; l.addEventListener('release', function () { wakeLock = null; }); }).catch(function () {}); } catch (e) {}
  }
  function unwake() { try { if (wakeLock) wakeLock.release(); } catch (e) {} wakeLock = null; }

  // ================= Carte =================
  var map = L.map('map', { zoomControl: true, maxZoom: 20 }).setView([BFC_VIEW[0], BFC_VIEW[1]], BFC_VIEW[2]);
  map.createPane('labels'); map.getPane('labels').style.zIndex = 450; map.getPane('labels').style.pointerEvents = 'none';
  var base = {
    sat: L.tileLayer(TPL.sat, { maxZoom: 20, maxNativeZoom: 19, attribution: 'Orthophotos © IGN' }),
    plan: L.tileLayer(TPL.plan, { maxZoom: 20, maxNativeZoom: 18, attribution: 'Plan © IGN' }),
    labels: null
  };
  var labSrcActive = '';
  function labTpl() { return C.labSrc === 'ign' ? TPL.plan : TPL.labels; }
  function makeLabels() {
    return C.labSrc === 'ign'
      ? L.tileLayer(TPL.plan, { pane: 'labels', opacity: 0.55, maxZoom: 20, maxNativeZoom: 18, attribution: 'Plan © IGN' })
      : L.tileLayer(TPL.labels, { pane: 'labels', maxZoom: 20, maxNativeZoom: 17, attribution: 'Esri, HERE, Garmin, © OpenStreetMap contributors' });
  }
  var gParc = L.layerGroup().addTo(map), gPts = L.layerGroup().addTo(map);
  var trackLine = L.polyline([], { color: '#4da3ff', weight: 4, opacity: 0.95 }).addTo(map);
  var posDot = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2e9e4a', fillOpacity: 1 });
  var posAcc = L.circle([0, 0], { radius: 10, color: '#2e9e4a', weight: 1, fillOpacity: 0.15 });
  var pLayers = {};

  function setLayer(mode) {
    C.layer = (mode === 'sat' || mode === 'plan') ? mode : 'satlab';
    if (labSrcActive !== C.labSrc || !base.labels) { if (base.labels && map.hasLayer(base.labels)) map.removeLayer(base.labels); base.labels = makeLabels(); labSrcActive = C.labSrc; }
    function toggle(l, on) { if (on) { if (!map.hasLayer(l)) l.addTo(map); } else if (map.hasLayer(l)) map.removeLayer(l); }
    toggle(base.sat, C.layer !== 'plan'); toggle(base.plan, C.layer === 'plan'); toggle(base.labels, C.layer === 'satlab');
    if (map.hasLayer(base.sat)) base.sat.bringToBack();
    $('lySatLab').classList.toggle('on', C.layer === 'satlab'); $('lySat').classList.toggle('on', C.layer === 'sat'); $('lyPlan').classList.toggle('on', C.layer === 'plan');
    saveC();
  }
  function applyLabels() { $('map').classList.toggle('hidelabels', !C.labels); $('btnLabels').classList.toggle('on', C.labels); }
  map.on('zoomend', function () { $('map').classList.toggle('nolabels', map.getZoom() < 14); });
  map.on('dragstart', function () { if (follow) { follow = false; $('btnFollow').classList.remove('on'); } });

  function labelOf(p) { return esc(p.nom) + (p.client ? ' · ' + esc(p.client) : ''); }
  function infoOf(p) {
    var ha = Geo.areaHa(p.geom);
    return '<b>' + esc(p.nom) + '</b>' + (p.client ? '<br>' + esc(p.client) : '') + (p.loc ? '<br>' + esc(p.loc) : '') + (ha ? '<br>' + ha.toFixed(2).replace('.', ',') + ' ha' : '');
  }
  function drawParcelles() {
    gParc.clearLayers(); pLayers = {};
    P.parcelles.forEach(function (p) {
      var lyr;
      if (p.geom.type === 'Point') {
        lyr = L.circle([p.geom.coordinates[1], p.geom.coordinates[0]], { radius: Geo.POINT_RADIUS });
        lyr.bindTooltip(labelOf(p), { permanent: true, direction: 'center', className: 'plabel' });
        lyr.bindPopup(infoOf(p));
      } else {
        lyr = L.geoJSON({ type: 'Feature', properties: {}, geometry: p.geom }, {
          onEachFeature: function (f, l) {
            l.bindTooltip(labelOf(p), { permanent: true, direction: 'center', className: 'plabel' });
            l.bindPopup(infoOf(p));
          }
        });
      }
      lyr.addTo(gParc); pLayers[p.id] = lyr;
    });
    restyle();
    $('map').classList.toggle('nolabels', map.getZoom() < 14);
  }
  // nombre de prélèvements faits sur la parcelle depuis l'import de la liste du jour
  function doneCount(pid) {
    var n = 0;
    T.tournees.forEach(function (t) { if (t.start >= (P.importedAt || 0)) t.points.forEach(function (x) { if (x.pid === pid) n++; }); });
    return n;
  }
  function activeId() { if (P.activeManual) return P.activeManual; return here && here.how === 'dedans' ? here.p.id : ''; }
  function passes(p) {
    var F = C.filt;
    if (F.loc && p.loc !== F.loc) return false;
    if (F.cli && p.client !== F.cli) return false;
    var n = F.stat ? doneCount(p.id) : 0;
    if (F.stat === 'todo' && n > 0) return false;
    if (F.stat === 'done' && n === 0) return false;
    if (F.q) { var q = F.q.toLowerCase(); if ((p.nom + ' ' + p.client + ' ' + (p.loc || '')).toLowerCase().indexOf(q) < 0) return false; }
    return true;
  }
  function setTip(p, on) {
    var l = pLayers[p.id]; if (!l) return;
    function apply(ch) {
      if (on) { if (!ch.getTooltip()) ch.bindTooltip(labelOf(p), { permanent: true, direction: 'center', className: 'plabel' }); }
      else if (ch.getTooltip()) ch.unbindTooltip();
    }
    if (l.eachLayer) l.eachLayer(apply); else apply(l);
  }
  function restyle() {
    var act = activeId();
    P.parcelles.forEach(function (p) {
      var l = pLayers[p.id]; if (!l || !l.setStyle) return;
      var ok = passes(p), st;
      if (!ok) st = { color: '#aaaaaa', weight: 1, opacity: 0.35, fillOpacity: 0 };
      else if (p.id === act) st = { color: '#ff9800', weight: 4, opacity: 1, fillColor: '#ff9800', fillOpacity: 0.25 };
      else if (doneCount(p.id) > 0) st = { color: '#4caf50', weight: 3, opacity: 1, fillColor: '#4caf50', fillOpacity: 0.15 };
      else st = { color: '#ffd400', weight: 3, opacity: 1, fillColor: '#ffd400', fillOpacity: 0.06 };
      l.setStyle(st); setTip(p, ok);
    });
  }
  function viewT() { return cur() || (viewId ? byId(viewId) : null); }
  function drawPoints(t) {
    gPts.clearLayers(); if (!t) return;
    t.points.forEach(function (p, i) {
      var m = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'pinwrap', html: '<div class="pin">' + (i + 1) + '</div>', iconSize: [24, 24], iconAnchor: [12, 12] }) });
      m.bindPopup('<b>' + (i + 1) + '. ' + esc(p.client || '—') + '</b><br>' + esc(p.parcelle) + (p.loc ? ' · ' + esc(p.loc) : '') + (p.ref ? '<br>réf. ' + esc(p.ref) : '') + (p.notes ? '<br>' + esc(p.notes) : '') + '<br><button class="small" data-medit="1" style="margin-top:6px">✎ Modifier</button>');
      m.on('popupopen', function (ev) {
        var el = ev.popup.getElement(), b = el && el.querySelector('[data-medit]');
        if (b) b.onclick = function () { m.closePopup(); openEdit(i, t.id); };
      });
      m.addTo(gPts);
    });
  }
  function refreshMap() {
    var t = viewT();
    trackLine.setLatLngs(t ? t.track.map(function (p) { return [p.lat, p.lon]; }) : []);
    drawPoints(t); restyle();
    var vb = !cur() && viewId && byId(viewId);
    $('viewBanner').classList.toggle('hide', !vb);
    if (vb) $('viewTxt').textContent = 'Affichage : champ du ' + fmtDate(vb.start);
  }
  function fitBoundsOf(list) {
    var b = []; list.forEach(function (p) { b.push([p.bbox[1], p.bbox[0]], [p.bbox[3], p.bbox[2]]); });
    if (b.length) { try { map.fitBounds(b, { padding: [30, 30], maxZoom: 18 }); } catch (e) {} return true; }
    return false;
  }
  function fitAll() {
    var b = [], t = viewT();
    P.parcelles.forEach(function (p) { b.push([p.bbox[1], p.bbox[0]], [p.bbox[3], p.bbox[2]]); });
    if (t) { t.track.forEach(function (p) { b.push([p.lat, p.lon]); }); t.points.forEach(function (p) { b.push([p.lat, p.lon]); }); }
    if (lastPos && cur()) b.push([lastPos.lat, lastPos.lon]);
    if (b.length) { try { map.fitBounds(b, { padding: [30, 30], maxZoom: 18 }); } catch (e) {} }
    else map.setView([BFC_VIEW[0], BFC_VIEW[1]], BFC_VIEW[2]);
  }
  function fitFiltered() {
    follow = false; $('btnFollow').classList.remove('on');
    var list = P.parcelles.filter(passes);
    if (list.length) fitBoundsOf(list);
  }

  // ================= Position (téléphone / module) =================
  function setGps(state, txt) { $('gpsDot').className = 'dot ' + state; $('gpsTxt').textContent = txt; }
  function startWatch() {
    if (!('geolocation' in navigator)) { showWarn("La géolocalisation n'est pas disponible sur ce navigateur."); return false; }
    if (watchId != null) return true;
    setGps('mid', 'Recherche du signal…');
    watchId = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    return true;
  }
  function stopPhoneWatch() { if (watchId != null) { try { navigator.geolocation.clearWatch(watchId); } catch (e) {} watchId = null; } }
  function resetPos() {
    lastPos = null; here = null; dists = {}; setGps('', 'GPS inactif'); if (typeof renderPList === 'function') renderPList();
    if (map.hasLayer(posDot)) { map.removeLayer(posDot); map.removeLayer(posAcc); }
    renderActiveText(); restyle();
  }
  function onPosErr(e) {
    if (C.source === 'module' && modFresh()) return;
    setGps('bad', e.code === 3 ? 'Signal faible' : 'GPS en erreur');
    if (e.code === 1) showWarn("Autorisation de localisation refusée. Autorisez-la dans les réglages du navigateur.");
  }
  function modFresh() { return Date.now() - modLast < 5000; }
  function onPos(p) {
    if (C.source === 'module' && modFresh()) return;               // le module a la priorité tant qu'il répond
    var c = p.coords;
    onFix({ t: p.timestamp || Date.now(), lat: c.latitude, lon: c.longitude, acc: c.accuracy || 999, src: 'phone', q: 0, label: '', sats: 0 });
  }
  function onFix(f) {
    var first = !lastPos;
    lastPos = f; lastFixAt = Date.now();
    var state, txt;
    if (f.src === 'module') {
      state = (f.q === 4) ? 'ok' : (f.q === 5 || f.q === 2) ? 'mid' : (f.acc <= 5 ? 'mid' : 'bad');
      txt = 'Module · ' + (f.label || 'fix') + ' · ± ' + fmtM(f.acc);
    } else {
      state = f.acc <= 10 ? 'ok' : f.acc <= 30 ? 'mid' : 'bad';
      txt = (C.source === 'module' ? 'Téléphone (repli) · ± ' : '± ') + fmtM(f.acc);
    }
    setGps(state, txt);
    var t = cur(), ll = [f.lat, f.lon];
    if (t && f.acc <= 40) {
      var tr = t.track, prev = tr.length ? tr[tr.length - 1] : null, add = false;
      if (!prev) add = true;
      else {
        var d = Geo.dist(prev.lat, prev.lon, f.lat, f.lon);
        if (d >= 500) add = true;                                         // saut : tracé mais distance non comptée
        else if (d >= Math.max(4, Math.min(prev.acc, f.acc) * 0.5)) { t.dist += d; add = true; }
      }
      if (add) { var q = trk(f); tr.push(q); if (cur()) trackLine.addLatLng([q.lat, q.lon]); saveTSoon(); }
    }
    if (!map.hasLayer(posDot)) { posDot.addTo(map); posAcc.addTo(map); }
    posDot.setLatLng(ll); posAcc.setLatLng(ll); posAcc.setRadius(Math.max(0.5, f.acc));
    if (t && follow) { if (first && map.getZoom() < 16) map.setView(ll, 17); else map.panTo(ll, { animate: true, duration: 0.5 }); }
    // parcelle à la position exacte, en temps réel
    here = P.parcelles.length ? Geo.locate(P.parcelles, f.lon, f.lat, NEAR_M) : null;
    trackHere();
    renderActiveText();
    var nowMs = Date.now();
    if (P.parcelles.length && C.sort === 'near' && nowMs - lastSortAt > 2000) {
      lastSortAt = nowMs; computeDists();
      var ord = orderedList(P.parcelles.filter(passes)).map(function (p) { return p.id; }).join(',');
      if (ord !== lastOrder || nowMs - lastListAt > 5000) renderPList();
    }
    updateStats();
  }
  function trk(p) { return { t: p.t, lat: +p.lat.toFixed(7), lon: +p.lon.toFixed(7), acc: +p.acc.toFixed(2) }; }
  // annonce vocale lors d'un changement confirmé de parcelle (2 relevés consécutifs)
  function trackHere() {
    var id = here && here.how === 'dedans' ? here.p.id : '';
    if (id === autoPid) { candN = 0; candPid = id; return; }
    if (id === candPid) candN++; else { candPid = id; candN = 1; }
    if (candN >= 2) {
      autoPid = id; candN = 0; restyle(); renderPList();
      if (id && !P.activeManual && cur()) { var p = parcelle(id); say('Parcelle ' + p.nom + (p.client ? ', ' + p.client : '')); vib([40, 40, 40]); }
    }
  }
  function positioning() {                                             // à appeler quand la tournée est en cours
    if (C.source === 'module') { tryAutoConnect(); modSince = Date.now(); if (C.fallback) { /* le chien de garde basculera si besoin */ } }
    else startWatch();
  }
  // chien de garde : repli sur le téléphone si le module se tait, retour au module dès qu'il répond
  function modWatchdog() {
    if (C.source !== 'module') return;
    var silent = Date.now() - Math.max(modLast, modSince) > 8000;
    if (silent && C.fallback && cur() && watchId == null) { if (startWatch()) toast('Module GNSS muet : GPS du téléphone activé', 3500); }
    else if (!silent && watchId != null) { stopPhoneWatch(); toast('Module GNSS de retour', 2000); }
    if (silent && !C.fallback && modSince && (serialPort || cur())) setGps('bad', serialPort ? 'Module : pas de position' : 'Module non connecté');
  }

  // ================= Module GNSS (Web Serial) =================
  function setModInfo(t) { $('modInfo').textContent = t; }
  function renderModUI() {
    var mod = C.source === 'module';
    $('btnModule').classList.toggle('hide', !mod); $('modBox').classList.toggle('hide', !mod);
    $('btnModule').textContent = serialPort ? 'Déconnecter' : 'Connecter';
    $('srcSel').value = C.source; $('labSel').value = C.labSrc; $('linkSel').value = C.link; $('baudSel').value = String(C.baud); $('cfgFallback').checked = !!C.fallback;
  }
  async function connectModule() {
    if (!('serial' in navigator)) { showWarn("Ce navigateur ne gère pas la liaison série (Web Serial). Utilisez Chrome récent sur Android, ou un ordinateur."); return; }
    try {
      var opts = C.link === 'bt' ? { allowedBluetoothServiceClassIds: [SPP], filters: [{ bluetoothServiceClassId: SPP }] } : {};
      var p = await navigator.serial.requestPort(opts);
      await openPort(p);
    } catch (e) { if (e && e.name !== 'NotFoundError') showWarn('Connexion au module impossible : ' + (e.message || e)); }
  }
  async function openPort(p) {
    await closeModule();
    await p.open({ baudRate: parseInt(C.baud, 10) || 115200 });
    serialPort = p; modSince = Date.now(); nmeaFeed = Nmea.createFeed(); gst = null; modStats = { n: 0, bad: 0 };
    setModInfo('Connecté, en attente de trames NMEA…'); renderModUI();
    readLoop(p);
  }
  async function readLoop(p) {
    var dec = new TextDecoder();
    try {
      while (serialPort === p && p.readable) {
        var rd = p.readable.getReader(); serialReader = rd;
        try { for (;;) { var r = await rd.read(); if (r.done) break; if (r.value) handleModule(dec.decode(r.value, { stream: true })); } }
        catch (e) { /* erreur de lecture : on retente tant que le port est lisible */ }
        finally { try { rd.releaseLock(); } catch (e) {} serialReader = null; }
      }
    } catch (e) {}
    if (serialPort === p) { serialPort = null; try { await p.close(); } catch (e) {} setModInfo('Module déconnecté.'); renderModUI(); }
  }
  async function closeModule() {
    var p = serialPort; serialPort = null;
    try { if (serialReader) await serialReader.cancel(); } catch (e) {}
    try { if (p) await p.close(); } catch (e) {}
    renderModUI();
  }
  async function tryAutoConnect() {
    if (!('serial' in navigator) || serialPort || autoTrying) return;
    autoTrying = true;
    try { var ports = await navigator.serial.getPorts(); if (ports.length) await openPort(ports[0]); } catch (e) {}
    autoTrying = false;
  }
  function handleModule(txt) {
    var list = nmeaFeed.push(txt), now = Date.now();
    list.forEach(function (m) {
      modStats.n++;
      if (m.type === 'BAD') { modStats.bad++; return; }
      if (m.type === 'GST') { m.at = now; gst = m; return; }
      if (m.type !== 'GGA' || C.source !== 'module') return;
      if (!m.valid) { setGps('bad', 'Module : pas de fix'); if (now - lastModInfo > 1000) { lastModInfo = now; setModInfo('Connecté, pas encore de fix (' + m.sats + ' sat.).'); } return; }
      if (now - lastModProc < 400) return;                             // 2 positions/s au maximum
      lastModProc = now; modLast = now;
      var a = Nmea.accuracy(m, gst, now), label = Nmea.qLabel[m.q] || 'fix';
      if (now - lastModInfo > 1000) {
        lastModInfo = now;
        setModInfo(label + ' · ' + m.sats + ' sat. · HDOP ' + (isFinite(m.hdop) ? m.hdop : '?') + ' · ± ' + fmtM(a.acc) + (a.est ? ' (estimé)' : '') +
          (isFinite(m.age) ? ' · corrections ' + Math.round(m.age) + ' s' : '') + ' · ' + modStats.n + ' trames' + (modStats.bad ? ', ' + modStats.bad + ' invalides' : ''));
      }
      onFix({ t: now, lat: m.lat, lon: m.lon, acc: a.acc, src: 'module', q: m.q, label: label, sats: m.sats });
    });
  }

  // ================= Champ (une session = un champ) =================
  function needPhoneWatch() { return !!cur() || (C.source === 'phone' && C.prox && C.sort === 'near' && P.parcelles.length > 0); }
  function applyProx() {                                              // GPS du téléphone actif entre deux champs pour trier par proximité
    if (C.source !== 'phone') return;
    if (needPhoneWatch()) startWatch(); else if (!cur()) { stopPhoneWatch(); resetPos(); }
  }
  function startTournee() {
    unlockAudio();
    if (C.source === 'phone' && !startWatch()) return;
    var inside = here && here.how === 'dedans' ? here.p : null;
    var t = { id: 't' + Date.now(), start: Date.now(), end: null, track: [], points: [], dist: 0, pname: inside ? inside.nom : '', pclient: inside ? inside.client : '' };
    T.tournees.unshift(t); T.current = t.id; viewId = ''; follow = true; stopArm = 0; $('btnFollow').classList.add('on');
    saveT(); wake(); startMedia(); positioning();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    ui();
  }
  function fieldMode() { return C.depthMode !== 'point'; }
  function awaiting(t) { return !!(t && (t.pend || t.closing)); }
  function applyDepth(t, depth) { t.points.forEach(function (p) { if (!p.prof) p.prof = depth; }); t.depth = depth; }
  function endField(t) {
    if (t.pend) pushSample(t, t.pend, '', null, null);
    if (!t.pname && here && here.how === 'dedans') { t.pname = here.p.nom; t.pclient = here.p.client; }
    delete t.closing; t.end = Date.now(); T.current = null; stopArm = 0; saveT();
    sleepOff(); unwake(); autoPid = ''; candPid = '';
    if (!needPhoneWatch()) stopPhoneWatch();
    if (!(C.source === 'module' && serialPort) && !needPhoneWatch()) resetPos();
    ui(); fitAll();
  }
  function stopTournee(skipConfirm) {
    var t = cur(); if (!t || t.closing) return;
    if (!skipConfirm && !confirm('Terminer le champ ?')) return;
    if (fieldMode() && t.points.length) {
      if (t.depth) { applyDepth(t, t.depth); endField(t); return; }     // profondeur déjà annoncée pendant le champ
      t.closing = true; saveT(); armVoice(); feedback('ok');            // sinon on la demande maintenant : une seule pour tout le champ
      say('Profondeur du champ ?', function () { if (voiceActive) listenDepth(); });
      ui(); return;
    }
    endField(t);
  }
  function finishField(fn, src) {
    var t = cur(); if (!t) return false;
    var depth = DEPTHS[fn]; clearVoice(); applyDepth(t, depth); endField(t); feedback('ok');
    say('Champ terminé, ' + depth.replace(' cm', ' centimètres') + (src === 'default' ? ', par défaut' : '')); toast('Champ terminé · profondeur ' + depth + (src === 'default' ? ' (défaut)' : ''), 3000);
    return true;
  }
  // bouton / touche de télécommande : démarre le champ, ou l'arrête après un 2e appui (anti-erreur)
  function toggleField() {
    var now = Date.now(); if (now - lastToggle < 1000) return; lastToggle = now;
    unlockAudio();
    if (!cur()) {
      startTournee();
      if (cur()) { feedback('ok'); say('Champ démarré' + (here && here.how === 'dedans' ? ', ' + here.p.nom : '')); toast('Champ démarré', 1800); }
      return;
    }
    if (cur().closing) { commitDepth(C.depthDef || 'd90', 'default'); return; }          // 3e appui pendant la question : valeur par défaut tout de suite
    if (stopArm && now - stopArm < 3500) { stopTournee(true); if (!cur()) { feedback('ok'); say('Champ terminé'); toast('Champ terminé', 2000); } return; }
    stopArm = now; feedback('warn'); say('Appuyez encore pour terminer le champ'); toast('Appuyez encore pour terminer le champ', 3200);
  }

  // ================= Prélèvements =================
  // rattachement à la parcelle d'après la position exacte AU MOMENT de l'enregistrement
  function attribution() {
    if (!P.parcelles.length) return { none: true };
    if (P.activeManual) { var fp = parcelle(P.activeManual); if (fp) return { p: fp, how: 'forcée', warn: false }; }
    var loc = Geo.locate(P.parcelles, lastPos.lon, lastPos.lat, NEAR_M);
    if (!loc) return { p: null, how: 'hors parcelle', warn: true };
    if (loc.how === 'proche') return { p: loc.p, how: 'proche (' + Math.round(loc.edge) + ' m du bord)', warn: true };
    if (loc.edge < lastPos.acc) return { p: loc.p, how: 'position (bord à ' + fmtM(loc.edge) + ', ± ' + fmtM(lastPos.acc) + ')', warn: true };
    return { p: loc.p, how: 'position', warn: false };
  }
  // Prélèvement en 2 temps : « lancer » (position figée à cet instant) puis choix de la profondeur qui le clôture
  var DEPTHS = { d30: '30 cm', d60: '60 cm', d90: '90 cm' };
  function buildSample(src) {
    var t = cur(); if (!t) return null;
    if (!lastPos) { feedback('err'); toast('Pas encore de position GPS'); say('Pas de position'); return null; }
    var at = attribution(), par = at.p, last = t.points.length ? t.points[t.points.length - 1] : null, n = par ? doneCount(par.id) + 1 : t.points.length + 1;
    return { at: at, par: par, n: n, p: {
      t: Date.now(), lat: +lastPos.lat.toFixed(7), lon: +lastPos.lon.toFixed(7), acc: +lastPos.acc.toFixed(2),
      pid: par ? par.id : '', how: at.none ? '' : at.how,
      client: par ? par.client : (at.none && last ? last.client : ''), parcelle: par ? par.nom : (at.none && last ? last.parcelle : ''),
      loc: par ? (par.loc || '') : '', ref: (par ? par.nom + '-' : 'P') + n, prof: '', notes: '',
      src: src || 'btn', gnss: lastPos.src, fix: lastPos.label || '', sats: lastPos.sats || 0 } };
  }
  function pushSample(t, p, depth, at, par) {
    clearVoice(); delete p.warn; delete p.out; p.prof = depth || ''; t.points.push(p); delete t.pend;
    if (p.client && T.clients.indexOf(p.client) < 0) T.clients.push(p.client);
    saveT();
    var warn = at && at.warn, out = par ? false : (at && !at.none);
    feedback(warn ? 'warn' : 'ok');
    var tail = out ? ', hors parcelle' : warn ? ', attention limite de parcelle' : '';
    say(depth ? depth.replace(' cm', ' centimètres') + tail : 'Prélèvement ' + t.points.length + (fieldMode() ? tail : ' sans profondeur'));
    ui();
    toast('Prélèvement ' + t.points.length + ' · ' + (depth || (fieldMode() ? '' : 'sans profondeur')) + ' · ' + (p.parcelle || (out ? 'HORS PARCELLE' : '')) + (warn ? ' ⚠' : ''), warn ? 2800 : 1600);
  }
  // ----- profondeur annoncée à la voix (reconnaissance vocale du navigateur, nécessite le réseau et le micro)
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition, voiceTimer = 0, voiceRec = null, voiceActive = false, voiceTries = 0;
  function parseDepth(txt) {                                          // 'soixante', '60', 'quatre-vingt-dix centimètres' -> 'd60'
    var x = String(txt || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/\b30\b|trente/.test(x)) return 'd30';
    if (/\b60\b|soixante(?![\s-]*(dix|onze|douze|treize|quatorze|quinze|seize))/.test(x)) return 'd60';
    if (/\b90\b|nonante|quatre[\s-]*vingt[s]?[\s-]*(dix|onze|douze|treize|quatorze|quinze|seize)?/.test(x)) return 'd90';
    return '';
  }
  function clearVoice() {
    voiceActive = false; voiceTries = 0; if (voiceTimer) { clearTimeout(voiceTimer); voiceTimer = 0; }
    if (voiceRec) { var r = voiceRec; voiceRec = null; try { r.onresult = r.onerror = r.onend = null; r.abort(); } catch (e) {} }
    try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) {}
    if (typeof sil !== 'undefined' && sil && sil.paused && C.media) { try { sil.play().catch(function () {}); } catch (e) {} }
  }
  function listenDepth() {
    if (!voiceActive || !SR) return;
    var r;
    try { r = new SR(); } catch (e) { return; }
    voiceRec = r; r.lang = 'fr-FR'; r.interimResults = false; r.maxAlternatives = 5; r.continuous = false;
    r.onresult = function (ev) {
      var fn = '', heard = [];
      for (var i = 0; i < ev.results.length && !fn; i++) for (var j = 0; j < ev.results[i].length && !fn; j++) { var tx = ev.results[i][j].transcript; heard.push(tx); fn = parseDepth(tx); }
      if (fn && voiceActive) { var t = cur(); clearVoice(); if (awaiting(t)) commitDepth(fn, 'voice'); }
      else if (heard.length) toast('Pas compris : « ' + heard[0] + ' »', 1800);
    };
    r.onerror = function (ev) {
      if (ev && (ev.error === 'not-allowed' || ev.error === 'service-not-allowed')) { voiceTries = 99; toast('Micro refusé : autorisez le micro pour Prelev.IO (profondeur par défaut après le délai)', 4000); }
    };
    r.onend = function () { if (voiceActive && voiceRec === r && voiceTries++ < 6) setTimeout(listenDepth, 250); };
    try { r.start(); } catch (e) {}
  }
  function armVoice() {
    clearVoice(); if (!C.voiceDepth) return;
    voiceActive = true;
    voiceTimer = setTimeout(function () {                              // personne n'a annoncé : valeur par défaut
      voiceTimer = 0; var t = cur(); var fn = C.depthDef || 'd90'; clearVoice();
      if (awaiting(t)) { commitDepth(fn, 'default'); if (!fieldMode()) say('Par défaut, ' + DEPTHS[fn].replace(' cm', ' centimètres')); }
    }, (C.voiceWait || 8) * 1000);
  }
  function startSample(src) {                                         // bouton « lancer le prélèvement »
    var t = cur(); if (!t || t.closing) return false;
    if (fieldMode()) { var s0 = buildSample(src); if (!s0) return false; pushSample(t, s0.p, '', s0.at, s0.par); return true; }   // la profondeur sera demandée à la clôture du champ
    if (t.pend) pushSample(t, t.pend, '', null, null);                // 2e appui sans profondeur : le précédent est gardé sans profondeur
    var s = buildSample(src); if (!s) return false;
    s.p.warn = !!s.at.warn; s.p.out = !s.par && !s.at.none;
    t.pend = s.p; saveT(); feedback(s.at.warn ? 'warn' : 'ok');
    armVoice();
    say('Prélèvement ' + s.n + (s.p.out ? ', hors parcelle' : s.at.warn ? ', attention limite de parcelle' : '') + ', profondeur ?', function () { if (voiceActive) listenDepth(); });
    ui(); return true;
  }
  function commitDepth(fn, src) {                                     // bouton 30 / 60 / 90 cm : clôture le prélèvement lancé
    var t = cur(), depth = DEPTHS[fn]; if (!t) return false;
    if (fieldMode()) {
      if (t.closing) return finishField(fn, src);
      t.depth = depth; saveT(); feedback('ok'); say('Profondeur du champ, ' + depth.replace(' cm', ' centimètres')); toast('Profondeur du champ : ' + depth, 2500); ui(); renderRemote(); return true;
    }
    if (t.pend) { var p = t.pend, w = p.warn, o = p.out; delete p.warn; delete p.out; pushSample(t, p, depth, { warn: w, none: false }, o ? null : { id: 1 }); return true; }
    var s = buildSample(src); if (!s) return false;                   // pas de prélèvement lancé : on l'enregistre directement
    pushSample(t, s.p, depth, s.at, s.par); return true;
  }
  function cancelPend() {
    clearVoice(); var t = cur();
    if (t && t.closing) { delete t.closing; saveT(); feedback('undo'); say('Champ repris'); ui(); toast('Champ repris', 1500); return; }
    if (t && t.pend) { delete t.pend; saveT(); feedback('undo'); say('Prélèvement annulé'); ui(); toast('Prélèvement annulé', 1500); } }
  function undoLast() {
    var t = cur(); if (!t) return false;
    if (t.pend || t.closing) { cancelPend(); return true; }
    if (!t.points.length) { feedback('err'); return false; }
    t.points.pop(); saveT(); feedback('undo'); say('Annulé'); ui(); toast('Dernier prélèvement annulé', 1500); return true;
  }
  // modification d'un prélèvement : tournée en cours ou terminée (tid = id de la tournée)
  function openEdit(i, tid) {
    var t = tid ? byId(tid) : cur();
    if (!t || !t.points[i]) { toast('Aucun prélèvement à modifier'); return; }
    var p = t.points[i]; editRef = { tid: t.id, i: i }; editPid = '';
    $('ptTitle').textContent = 'Prélèvement n° ' + (i + 1) + (t.end ? ' · ' + fmtDate(t.start) : '');
    $('ptPos').textContent = 'Position : ' + p.lat.toFixed(6) + ', ' + p.lon.toFixed(6) + ' (± ' + fmtM(p.acc) + ')' + (p.how ? ' · ' + p.how : '') + ' · ' + new Date(p.t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    var opts = '<option value="">— saisie libre —</option>';
    P.parcelles.forEach(function (x) { opts += '<option value="' + esc(x.id) + '">' + esc(x.nom) + (x.client ? ' — ' + esc(x.client) : '') + '</option>'; });
    $('fPar').innerHTML = opts; $('fPar').value = '';
    $('fClient').value = p.client || ''; $('fParcelle').value = p.parcelle || ''; $('fLocPt').value = p.loc || ''; $('fRef').value = p.ref || '';
    var fp = $('fProf'); [].slice.call(fp.querySelectorAll('option[data-x]')).forEach(function (o) { o.remove(); });
    if (p.prof && ![].some.call(fp.options, function (o) { return o.value === p.prof; })) { var ox = document.createElement('option'); ox.value = ox.textContent = p.prof; ox.setAttribute('data-x', '1'); fp.appendChild(ox); }
    fp.value = p.prof || ''; $('fNotes').value = p.notes || '';
    var names = T.clients.slice(); P.parcelles.forEach(function (x) { if (x.client && names.indexOf(x.client) < 0) names.push(x.client); });
    $('dlClients').innerHTML = names.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('');
    $('ovPoint').classList.add('on');
  }
  function saveEdit() {
    var t = editRef && byId(editRef.tid), p = t && t.points[editRef.i];
    if (!p) { $('ovPoint').classList.remove('on'); return; }
    p.client = $('fClient').value.trim(); p.parcelle = $('fParcelle').value.trim(); p.loc = $('fLocPt').value.trim(); p.ref = $('fRef').value.trim();
    p.prof = $('fProf').value; p.notes = $('fNotes').value.trim();
    if (editPid) { p.pid = editPid; p.how = 'corrigé à la main'; }
    if (p.client && T.clients.indexOf(p.client) < 0) T.clients.push(p.client);
    saveT(); $('ovPoint').classList.remove('on'); editRef = null; ui();
    toast('Prélèvement modifié', 1500);
  }
  function delPoint(i, tid) {
    var t = tid ? byId(tid) : cur();
    if (!t || !t.points[i] || !confirm('Supprimer ce prélèvement ?')) return;
    t.points.splice(i, 1); saveT(); ui();
  }
  function sheetOpen() { return $('ovPoint').classList.contains('on'); }

  // ================= Télécommande =================
  // 6 fonctions ; chaque entrée = 'k:<touche clavier>' ou 'ms:<action média>' (boutons média, écran éteint)
  var FN = ['toggle', 'go', 'd30', 'd60', 'd90', 'undo'];
  var FN_LABEL = { toggle: 'Démarrer / arrêter le champ', go: 'Lancer le prélèvement', d30: 'Profondeur 30 cm', d60: 'Profondeur 60 cm', d90: 'Profondeur 90 cm', undo: 'Annuler' };
  var FN_SHORT = { toggle: 'Champ', go: 'Prélèvement', d30: '30 cm', d60: '60 cm', d90: '90 cm', undo: 'Annuler' };
  var DEFB = {
    toggle: ['ms:play', 'ms:pause', 'ms:stop', 'k:MediaPlayPause', 'k:MediaPlay', 'k:MediaPause', 'k:MediaStop', 'k:KeyB', 'k:Period', 'k:F5'],
    go: ['ms:nexttrack', 'k:MediaTrackNext', 'k:Enter', 'k:NumpadEnter', 'k:PageDown', 'k:ArrowRight', 'k:ArrowDown'],
    d30: ['ms:previoustrack', 'k:MediaTrackPrevious', 'k:Digit1', 'k:Numpad1'],
    d60: ['ms:seekbackward', 'k:MediaRewind', 'k:Digit2', 'k:Numpad2'],
    d90: ['ms:seekforward', 'k:MediaFastForward', 'k:Digit3', 'k:Numpad3'],
    undo: ['k:PageUp', 'k:ArrowLeft', 'k:ArrowUp']
  };
  var DEFB_TXT = { toggle: 'lecture/pause · B', go: 'média suivant · Entrée', d30: 'média précédent · 1', d60: 'retour rapide · 2', d90: 'avance rapide · 3', undo: 'Page préc. · ←' };
  (function migrate() {                                               // anciens réglages (une touche par fonction)
    if (!C.bind) C.bind = {};
    [['keyAdd', 'go'], ['keyUndo', 'undo'], ['keyToggle', 'toggle']].forEach(function (m) {
      if (C[m[0]]) { if (!C.bind[m[1]]) C.bind[m[1]] = ['k:' + C[m[0]]]; }
      delete C[m[0]];
    });
  })();
  function prettyId(id) { return id.slice(0, 2) === 'ms' ? 'bouton média ' + id.slice(3) : 'touche ' + id.slice(2); }
  function matchFn(ids) {
    var i, f, b;
    for (i = 0; i < FN.length; i++) { f = FN[i]; b = C.bind[f]; if (b && ids.some(function (x) { return b.indexOf(x) >= 0; })) return f; }
    for (i = 0; i < FN.length; i++) { f = FN[i]; if (!C.bind[f] && ids.some(function (x) { return DEFB[f].indexOf(x) >= 0; })) return f; }
    return '';
  }
  function runFn(fn, src) {
    var now = Date.now(); if (fnLast[fn] && now - fnLast[fn] < 700) return; fnLast[fn] = now;   // anti double-appui / doublon touche + média
    if (fn === 'toggle') { toggleField(); return; }
    if (!cur()) { if (fn === 'go' && C.addStarts) toggleField(); return; }
    if (fn === 'go') startSample(src); else if (fn === 'undo') undoLast(); else commitDepth(fn, src);
  }
  function learnDone(id) {
    var f = learn; learn = '';
    FN.forEach(function (g) { if (C.bind[g]) C.bind[g] = C.bind[g].filter(function (x) { return x !== id; }); if (C.bind[g] && !C.bind[g].length) delete C.bind[g]; });
    C.bind[f] = [id]; saveC(); renderKeys(); toast(FN_SHORT[f] + ' = ' + prettyId(id), 3000); feedback('ok');
  }
  function startLearn(f) {
    unlockAudio(); if (C.media) startMedia();
    learn = f; toast('Appuyez maintenant sur le bouton « ' + FN_LABEL[f] + ' » de la télécommande…', 8000);
    setTimeout(function () { if (learn === f) learn = ''; }, 12000);
  }
  function keyIds(e) { return ['k:' + e.code, 'k:' + e.key]; }
  function inField(e) { var tg = e.target && e.target.tagName; return tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT'; }
  document.addEventListener('keydown', function (e) {
    if (learn) { e.preventDefault(); learnDone('k:' + ((e.code && e.code !== 'Unidentified') ? e.code : e.key)); return; }
    if (sheetOpen() || inField(e)) return;
    var fn = matchFn(keyIds(e)); if (!fn) return;
    if (fn !== 'toggle' && !cur() && !(fn === 'go' && C.addStarts)) return;       // hors champ : les touches normales (défilement…) restent libres
    e.preventDefault(); if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (!e.repeat) runFn(fn, 'key');
  }, true);
  document.addEventListener('keyup', function (e) {
    if (sheetOpen() || inField(e)) return;
    var fn = matchFn(keyIds(e)); if (fn && (fn === 'toggle' || cur())) e.preventDefault();
  }, true);

  function silenceUrl() {
    var rate = 8000, n = rate * 15, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function s(o, str) { for (var i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); }
    s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) v.setInt16(44 + i * 2, ((i * 7919) % 5) - 2, true);   // bruit inaudible (±2/32768) : Android considère alors qu'un média joue
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  function startMedia() {
    if (!C.media) { renderRemote(); return; }
    try {
      if (!sil) { sil = new Audio(silenceUrl()); sil.loop = true; sil.volume = 1; ['playing', 'pause', 'ended'].forEach(function (ev) { sil.addEventListener(ev, renderKeys); }); }
      var pr = sil.play(); if (pr && pr.catch) pr.catch(function () {});
    } catch (e) {}
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: 'Prelev.IO', artist: 'Suivi de champ', album: 'Prélèvements' });
        navigator.mediaSession.playbackState = 'playing';
        var keep = function () { try { if (sil && sil.paused) sil.play().catch(function () {}); navigator.mediaSession.playbackState = 'playing'; } catch (e) {} };
        ['nexttrack', 'previoustrack', 'seekforward', 'seekbackward', 'play', 'pause', 'stop'].forEach(function (a) {
          try {
            navigator.mediaSession.setActionHandler(a, function () {
              var id = 'ms:' + a;
              if (learn) learnDone(id); else { var fn = matchFn([id]); if (fn) runFn(fn, 'media'); }
              keep();
            });
          } catch (e) {}
        });
      } catch (e) {}
    }
    renderRemote();
  }
  function stopMedia() {
    try { if (sil) sil.pause(); } catch (e) {}
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = 'none'; ['nexttrack', 'play', 'pause', 'previoustrack', 'stop', 'seekforward', 'seekbackward'].forEach(function (a) { navigator.mediaSession.setActionHandler(a, null); }); } catch (e) {}
    }
    renderRemote();
  }
  function renderKeys() {
    $('keyInfo').innerHTML = FN.map(function (f) {
      var b = C.bind[f];
      return '<b>' + esc(FN_SHORT[f]) + '</b> : ' + (b ? esc(b.map(prettyId).join(', ')) : 'par défaut (' + esc(DEFB_TXT[f]) + ')');
    }).join('<br>') + '<br>' + (!C.media ? '⚠ Mode média désactivé' : (sil && !sil.paused ? '✅ Média actif : les boutons média sont reçus' : '⚠ Média inactif : touchez l’écran une fois'));
  }
  function renderRemote() {
    var tc = cur();
    $('remoteState').textContent = tc ? (tc.depth ? 'Profondeur du champ : ' + tc.depth + ' · ' : '') + (C.media ? 'Mode média actif · ' : '') + 'Champ : 2 appuis sur le bouton champ pour terminer' : '';
  }

  // ================= Veille noire =================
  var sleepTimer = null;
  function sleepOn() { $('sleep').classList.add('on'); wake(); }
  function sleepOff() { $('sleep').classList.remove('on'); }
  $('sleep').addEventListener('pointerdown', function () { clearTimeout(sleepTimer); sleepTimer = setTimeout(sleepOff, 2000); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { $('sleep').addEventListener(ev, function () { clearTimeout(sleepTimer); }); });
  $('sleep').addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // ================= Import des parcelles =================
  function importFiles(files) {
    var all = [], warns = [];
    Promise.all(files.map(function (f) {
      return f.text().then(function (txt) {
        try { var r = Geo.parse(txt, f.name, DOMParser); all = all.concat(r.parcelles); r.warnings.forEach(function (w) { warns.push(f.name + ' : ' + w); }); }
        catch (e) { warns.push(f.name + ' : ' + e.message); }
      });
    })).then(function () {
      if (!all.length) { showWarn(warns.join(' ') || 'Aucune parcelle trouvée dans ce fichier.'); return; }
      var replace = true;
      if (P.parcelles.length) replace = confirm('Remplacer les ' + P.parcelles.length + ' parcelles actuelles par les ' + all.length + ' importées ?\n\nOK = remplacer · Annuler = ajouter à la liste');
      var stamp = Date.now().toString(36);
      all.forEach(function (p, i) { p.id = 'p' + stamp + '-' + i; });
      if (replace) { P.parcelles = all; P.importedAt = Date.now(); C.filt = { loc: '', cli: '', stat: '', q: '' }; saveC(); }
      else P.parcelles = P.parcelles.concat(all);
      P.activeManual = ''; autoPid = ''; candPid = ''; candN = 0; here = lastPos ? Geo.locate(P.parcelles, lastPos.lon, lastPos.lat, NEAR_M) : null;
      saveP(); drawParcelles(); renderActiveOpts(); renderActiveText(); renderFilters(); computeDists(); renderPList(); fitAll(); applyProx();
      toast(all.length + ' parcelle' + (all.length > 1 ? 's' : '') + ' importée' + (all.length > 1 ? 's' : ''), 3000);
      if (warns.length) showWarn(warns.join(' '));
    });
  }
  function uniq(arr) { var o = {}; arr.forEach(function (x) { if (x) o[x] = 1; }); return Object.keys(o).sort(function (a, b) { return a.localeCompare(b, 'fr'); }); }
  function fillSel(id, values, allLabel, sel) {
    var el = $(id), html = '<option value="">' + allLabel + '</option>';
    values.forEach(function (v) { html += '<option value="' + esc(v) + '">' + esc(v) + '</option>'; });
    el.innerHTML = html; el.value = values.indexOf(sel) >= 0 ? sel : '';
    return el.value;
  }
  function renderFilters() {
    var locs = uniq(P.parcelles.map(function (p) { return p.loc; })), clis = uniq(P.parcelles.map(function (p) { return p.client; }));
    C.filt.loc = fillSel('fLoc', locs, 'Toutes les localités (' + locs.length + ')', C.filt.loc);
    C.filt.cli = fillSel('fCli', clis, 'Tous les clients (' + clis.length + ')', C.filt.cli);
    $('fLoc').classList.toggle('hide', !locs.length);
    $('fStat').value = C.filt.stat || ''; $('fSort').value = C.sort || 'near'; $('fQ').value = C.filt.q || '';
    $('filters').classList.toggle('hide', !P.parcelles.length);
  }
  function fmtDist(d) { return d <= 0 ? 'dans la parcelle' : d < 1000 ? 'à ' + Math.round(d) + ' m' : 'à ' + (d / 1000).toFixed(1).replace('.', ',') + ' km'; }
  function computeDists() {
    dists = {}; if (!lastPos) return;
    P.parcelles.forEach(function (p) { dists[p.id] = Geo.contains(p, lastPos.lon, lastPos.lat) ? 0 : Geo.edgeDist(p, lastPos.lon, lastPos.lat); });
  }
  // « à faire » d'abord, puis les plus proches de la position GPS actuelle
  function orderedList(list) {
    if (C.sort === 'alpha') return list.slice().sort(function (a, b) { return a.nom.localeCompare(b.nom, 'fr', { numeric: true }); });
    if (C.sort === 'near' && lastPos && Object.keys(dists).length) {
      return list.map(function (p, i) { return { p: p, i: i, d: dists[p.id] === undefined ? 1e12 : dists[p.id], done: doneCount(p.id) > 0 ? 1 : 0 }; })
        .sort(function (a, b) { return a.done - b.done || a.d - b.d || a.i - b.i; }).map(function (x) { return x.p; });
    }
    return list;
  }
  function renderPList() {
    $('pEmpty').classList.toggle('hide', P.parcelles.length > 0);
    var shown = orderedList(P.parcelles.filter(passes)), act = activeId(), near = C.sort === 'near' && lastPos && Object.keys(dists).length > 0;
    lastOrder = shown.map(function (p) { return p.id; }).join(','); lastListAt = Date.now();
    $('pCount').textContent = P.parcelles.length ? '(' + (shown.length === P.parcelles.length ? shown.length : shown.length + ' / ' + P.parcelles.length) + ')' : '';
    $('pList').innerHTML = shown.map(function (p, idx) {
      var n = doneCount(p.id), ha = Geo.areaHa(p.geom), forced = P.activeManual === p.id, d = near ? dists[p.id] : undefined;
      return '<li class="item' + (p.id === act ? ' act' : '') + '"><div class="row"><div class="grow"><b>' + esc(p.nom) + '</b>' +
        (p.client ? ' · ' + esc(p.client) : '') + '<div class="muted">' + (p.loc ? esc(p.loc) + ' · ' : '') + (ha ? ha.toFixed(2).replace('.', ',') + ' ha' : 'point') + '</div>' +
        (d !== undefined ? '<span class="tag' + (d === 0 ? ' ok' : '') + '">📍 ' + (idx === 0 && !n ? 'plus proche · ' : '') + fmtDist(d) + '</span> ' : '') +
        (n ? '<span class="tag ok">' + n + ' prélèvement' + (n > 1 ? 's' : '') + '</span> ' : '') + (forced ? '<span class="tag">forcée</span>' : '') + '</div>' +
        '<button class="sec small" data-pz="' + esc(p.id) + '" aria-label="Zoom">🎯</button>' +
        '<button class="' + (forced ? 'on ' : 'sec ') + 'small" data-pf="' + esc(p.id) + '" aria-label="Forcer">📌</button>' +
        '<button class="sec small" data-pe="' + esc(p.id) + '" aria-label="Modifier">✎</button>' +
        '<button class="sec small" data-pd="' + esc(p.id) + '" aria-label="Supprimer">✕</button></div></li>';
    }).join('');
  }
  function renderActiveOpts() {
    var html = '<option value="">Auto : selon la position GPS exacte</option>';
    P.parcelles.forEach(function (p) { html += '<option value="' + esc(p.id) + '">' + esc(p.nom) + (p.client ? ' — ' + esc(p.client) : '') + '</option>'; });
    $('actSel').innerHTML = html; $('actSel').value = P.activeManual || '';
  }
  function renderActiveText() {
    var forced = P.activeManual ? parcelle(P.activeManual) : null, txt, sub = '';
    if (!P.parcelles.length) { txt = '— aucune parcelle importée'; sub = 'Les prélèvements reprendront le dernier client saisi.'; }
    else if (forced) { txt = forced.nom + (forced.client ? ' · ' + forced.client : ''); sub = 'Rattachement forcé à la main (repasser sur « Auto » pour suivre la position).'; }
    else if (!lastPos) { txt = '— position inconnue'; sub = 'Démarrez le champ ou connectez le module GNSS pour détecter la parcelle.'; }
    else if (here && here.how === 'dedans') {
      txt = here.p.nom + (here.p.client ? ' · ' + here.p.client : '');
      sub = (here.p.loc ? here.p.loc + ' · ' : '') + 'dans la parcelle, bord à ' + fmtM(here.edge) + (lastPos.acc > here.edge ? ' ⚠ précision insuffisante près du bord' : '');
    } else if (here) { txt = '≈ ' + here.p.nom + (here.p.client ? ' · ' + here.p.client : ''); sub = 'hors parcelle, à ' + fmtM(here.edge) + ' du bord'; }
    else { txt = '— hors des parcelles importées'; sub = 'Un prélèvement ici sera marqué « hors parcelle ».'; }
    $('actTxt').textContent = txt; $('actSub').textContent = sub;
  }
  function editParcelle(id) {
    var p = parcelle(id); if (!p) return;
    var nom = prompt('Nom de la parcelle', p.nom); if (nom === null) return;
    var cl = prompt('Client', p.client || ''); if (cl === null) return;
    var lo = prompt('Localité (commune, lieu-dit)', p.loc || ''); if (lo === null) return;
    p.nom = nom.trim() || p.nom; p.client = cl.trim(); p.loc = lo.trim(); saveP(); drawParcelles(); renderActiveOpts(); renderActiveText(); renderFilters(); renderPList();
  }

  // ================= Carte hors-ligne =================
  function dlBounds() {
    if (P.parcelles.length) {
      var b = [1e9, 1e9, -1e9, -1e9];
      P.parcelles.forEach(function (p) { b[0] = Math.min(b[0], p.bbox[0]); b[1] = Math.min(b[1], p.bbox[1]); b[2] = Math.max(b[2], p.bbox[2]); b[3] = Math.max(b[3], p.bbox[3]); });
      return [b[0] - 0.006, b[1] - 0.004, b[2] + 0.006, b[3] + 0.004];
    }
    var mb = map.getBounds(); return [mb.getWest(), mb.getSouth(), mb.getEast(), mb.getNorth()];
  }
  function tileList(b, plan) {
    var list = [], z, x, y, lt = labTpl();
    for (z = plan.zMin; z <= plan.zMax; z++) {
      var r = Geo.tileRange(b, z);
      for (x = r.x0; x <= r.x1; x++) for (y = r.y0; y <= r.y1; y++) { list.push([TPL.sat, z, x, y]); if (z <= LABEL_MAXZ) list.push([lt, z, x, y]); }
    }
    return list;
  }
  function askDownload(b, plan, label) {
    if (!plan) { alert('Zone trop étendue pour un téléchargement hors-ligne. Zoomez sur la zone voulue.'); return; }
    if (!('caches' in window)) { alert("Le stockage hors-ligne n'est pas disponible sur ce navigateur."); return; }
    var list = tileList(b, plan), nl = list.filter(function (x) { return x[0] !== TPL.sat; }).length;
    var mo = Math.max(1, Math.round(((list.length - nl) * 20 + nl * (C.labSrc === 'ign' ? 25 : 8)) / 1024));
    if (!confirm(label + '\n≈ ' + list.length + ' tuiles (satellite + noms de villes), ≈ ' + mo + ' Mo, zooms ' + plan.zMin + ' à ' + plan.zMax + '.\nÀ faire avec une bonne connexion. Continuer ?')) return;
    runDownload(list);
  }
  function runDownload(list) {
    var N = list.length, idx = 0, done = 0, fail = 0; dlAbort = false;
    $('dlProg').classList.remove('hide'); $('dlProg').max = N; $('dlProg').value = 0; $('btnDlStop').classList.remove('hide');
    $('btnDl').disabled = true; $('btnDlRegion').disabled = true;
    caches.open(TILE_CACHE).then(function (cache) {
      function worker() {
        if (dlAbort || idx >= N) return Promise.resolve();
        var it = list[idx++], url = it[0].replace('{z}', it[1]).replace('{x}', it[2]).replace('{y}', it[3]);
        return cache.match(url).then(function (hit) {
          if (hit) return;
          return fetch(url, { mode: 'cors' }).catch(function () { return fetch(url, { mode: 'no-cors' }); }).then(function (res) {
            if (res && (res.ok || res.type === 'opaque')) return cache.put(url, res); fail++;
          });
        }).catch(function () { fail++; }).then(function () {
          done++; $('dlProg').value = done; $('dlTxt').textContent = done + ' / ' + N + (fail ? ' · ' + fail + ' échec(s)' : '');
          return worker();
        });
      }
      var ws = []; for (var i = 0; i < 6; i++) ws.push(worker());
      return Promise.all(ws);
    }).then(function () {
      $('btnDl').disabled = false; $('btnDlRegion').disabled = false; $('btnDlStop').classList.add('hide');
      $('dlTxt').textContent = dlAbort ? 'Téléchargement interrompu (' + done + ' / ' + N + ').' : (fail > N / 2 ? 'Échec : réseau indisponible ?' : 'Carte hors-ligne prête (' + (N - fail) + ' tuiles).');
      updateCacheInfo();
    }).catch(function () { $('btnDl').disabled = false; $('btnDlRegion').disabled = false; $('dlTxt').textContent = 'Erreur de téléchargement.'; });
  }
  function updateCacheInfo() {
    try { if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(function (s) { $('cacheInfo').textContent = 'Stockage utilisé : ' + Math.round((s.usage || 0) / 1048576) + ' Mo'; }); } catch (e) {}
  }

  // ================= Interface =================
  function updateStats() {
    var t = cur();
    $('sDist').textContent = t ? fmtKm(t.dist) : '0,00';
    $('sTime').textContent = t ? fmtDur(Date.now() - t.start) : '00:00';
    $('sPts').textContent = t ? t.points.length : 0;
  }
  function applyFolds() {
    var heads = document.querySelectorAll('[data-fold]');
    for (var i = 0; i < heads.length; i++) { var card = heads[i].closest('.card'); if (card) card.classList.toggle('closed', !!C.fold[heads[i].dataset.fold]); }
  }
  function pointRow(p, i, tid) {
    var warn = /proche|bord|hors/.test(p.how || '');
    return '<li class="item"><div class="row"><div class="grow"><b>' + (i + 1) + '. ' + esc(p.client || '(client ?)') + '</b>' + (p.parcelle ? ' · ' + esc(p.parcelle) : (p.how === 'hors parcelle' ? ' · <span style="color:var(--red)">hors parcelle</span>' : '')) +
      '<div class="muted">' + new Date(p.t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + (p.loc ? ' · ' + esc(p.loc) : '') + (p.ref ? ' · réf. ' + esc(p.ref) : '') + (p.prof ? ' · ' + esc(p.prof) : '') + ' · ± ' + fmtM(p.acc) + (p.fix ? ' · ' + esc(p.fix) : '') + '</div>' +
      (warn ? '<div class="muted" style="color:var(--amber)">⚠ ' + esc(p.how) + '</div>' : '') +
      (p.notes ? '<div class="muted">' + esc(p.notes) + '</div>' : '') + '</div>' +
      '<button class="sec small" data-ed="' + tid + '|' + i + '" aria-label="Modifier">✎</button><button class="sec small" data-del="' + tid + '|' + i + '" aria-label="Supprimer">✕</button></div></li>';
  }
  function ui() {
    var t = cur(), running = !!t;
    $('btnStart').classList.toggle('hide', running);
    $('runCtrl').classList.toggle('hide', !running);
    var pend = running && (t.pend || t.closing);
    $('btnPoint').classList.toggle('hide', !!pend); $('pendBox').classList.toggle('hide', !pend);
    if (pend) {
      var hint = C.voiceDepth ? '🎤 dites 30, 60 ou 90 (sinon ' + DEPTHS[C.depthDef || 'd90'] + ') ou touchez un bouton' : 'choisissez la profondeur';
      $('pendTxt').textContent = t.closing ? 'Profondeur du champ ? ' + hint : 'Prélèvement n° ' + (t.points.length + 1) + ' lancé' + (t.pend && t.pend.parcelle ? ' · ' + t.pend.parcelle : '') + ' — ' + hint;
      $('btnPendCancel').textContent = t.closing ? '↩ Reprendre le champ' : '✕ Annuler ce prélèvement';
    }
    $('curPointsCard').classList.toggle('hide', !running || !t.points.length);
    if (running) {
      $('curPoints').innerHTML = t.points.map(function (p, i) { return pointRow(p, i, t.id); }).reverse().join('');
    }
    var done = T.tournees.filter(function (x) { return x.end; });
    $('histEmpty').classList.toggle('hide', done.length > 0);
    $('history').innerHTML = done.map(function (x) {
      var cl = {}; x.points.forEach(function (p) { var k = p.client || '(client ?)'; cl[k] = (cl[k] || 0) + 1; });
      var tags = Object.keys(cl).map(function (c) { return '<span class="tag">' + esc(c) + ' · ' + cl[c] + '</span>'; }).join(' ');
      var fn = fieldName(x), fc = (x.points.filter(function (p) { return p.client; })[0] || {}).client || x.pclient || '';
      return '<li class="item"><div><b>' + (fn ? esc(fn) + (fc ? ' · ' + esc(fc) : '') : 'Champ sans parcelle') + '</b></div><div class="muted">' + esc(fmtDate(x.start)) + ' · ' + fmtKm(x.dist) + ' km · ' + fmtDur(x.end - x.start) + ' · ' + x.points.length + ' prélèvement' + (x.points.length > 1 ? 's' : '') + '</div>' +
        (tags ? '<div style="margin:6px 0;display:flex;flex-wrap:wrap;gap:4px">' + tags + '</div>' : '') +
        '<div class="row wrap" style="margin-top:6px"><button class="sec small" data-view="' + x.id + '">Voir</button><button class="' + (openHist[x.id] ? 'on ' : 'sec ') + 'small" data-hist="' + x.id + '">✎ Prélèvements (' + x.points.length + ')</button><button class="sec small" data-gpx="' + x.id + '">GPX</button><button class="sec small" data-csv="' + x.id + '">CSV</button><button class="sec small" data-pdf="' + x.id + '">PDF</button><button class="sec small" data-rm="' + x.id + '">Supprimer</button></div>' +
        (openHist[x.id] ? '<ul style="margin-top:8px">' + (x.points.length ? x.points.map(function (p, i) { return pointRow(p, i, x.id); }).join('') : '<li class="muted">Aucun prélèvement.</li>') + '</ul>' : '') + '</li>';
    }).join('');
    updateStats(); renderPList(); renderActiveText(); renderRemote(); refreshMap();
  }

  // ================= Exports =================
  function download(name, mime, text) {
    var url = URL.createObjectURL(new Blob([text], { type: mime })), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1500);
  }
  function xml(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fieldName(t) {
    var cnt = {}, best = '', n = 0;
    t.points.forEach(function (p) { if (p.parcelle) { cnt[p.parcelle] = (cnt[p.parcelle] || 0) + 1; if (cnt[p.parcelle] > n) { n = cnt[p.parcelle]; best = p.parcelle; } } });
    return best || t.pname || '';
  }
  function slug(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); }
  function fileBase(t) {
    var d = new Date(t.start);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' + pad(d.getHours()) + 'h' + pad(d.getMinutes()) + '_' + (slug(fieldName(t)) || 'sans-parcelle');
  }
  function stamp(t) { var d = new Date(t.start); return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()); }
  function toGPX(t) {
    var s = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Prelev.IO" xmlns="http://www.topografix.com/GPX/1/1">\n';
    t.points.forEach(function (p, i) {
      s += '<wpt lat="' + p.lat + '" lon="' + p.lon + '"><time>' + new Date(p.t).toISOString() + '</time><name>' + xml((p.ref || ('P' + (i + 1))) + ' ' + (p.client || '')) + '</name><desc>' +
        xml([p.client, p.parcelle, p.loc, p.prof, p.notes].filter(Boolean).join(' | ')) + '</desc></wpt>\n';
    });
    s += '<trk><name>Champ ' + xml(fieldName(t) || 'sans parcelle') + ' ' + xml(fmtDate(t.start)) + '</name><trkseg>\n';
    t.track.forEach(function (p) { s += '<trkpt lat="' + p.lat + '" lon="' + p.lon + '"><time>' + new Date(p.t).toISOString() + '</time></trkpt>\n'; });
    return s + '</trkseg></trk>\n</gpx>\n';
  }
  function csvc(v) { v = String(v == null ? '' : v); return /[";\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function toCSV(t) {
    var rows = [['n', 'date_heure', 'client', 'parcelle', 'localite', 'reference', 'profondeur', 'latitude', 'longitude', 'precision_m', 'attribution', 'source_position', 'qualite_fix', 'satellites', 'notes']];
    t.points.forEach(function (p, i) {
      rows.push([i + 1, new Date(p.t).toISOString(), p.client, p.parcelle, p.loc, p.ref, p.prof, p.lat, p.lon, p.acc, p.how, p.gnss === 'module' ? 'module GNSS' : (p.gnss ? 'téléphone' : ''), p.fix, p.sats || '', p.notes]);
    });
    return '﻿' + rows.map(function (r) { return r.map(csvc).join(';'); }).join('\r\n');
  }

  // parcelle du champ : la plus fréquente parmi les points, sinon celle du démarrage (par nom)
  function fieldParcel(t) {
    var cnt = {}, best = '', n = 0;
    t.points.forEach(function (p) { if (p.pid) { cnt[p.pid] = (cnt[p.pid] || 0) + 1; if (cnt[p.pid] > n) { n = cnt[p.pid]; best = p.pid; } } });
    if (best && parcelle(best)) return parcelle(best);
    var nm = fieldName(t);
    for (var i = 0; i < P.parcelles.length; i++) if (nm && P.parcelles[i].nom === nm) return P.parcelles[i];
    return null;
  }
  var pdfBusy = false;
  function makePdf(t, btn) {
    if (pdfBusy) return;
    if (!window.Report || !(window.jspdf && window.jspdf.jsPDF)) { toast('Module PDF indisponible : rechargez l’appli', 3500); return; }
    pdfBusy = true; var lab = btn ? btn.textContent : ''; if (btn) { btn.disabled = true; btn.textContent = '…'; }
    toast('Création du PDF…', 2500);
    var pc = fieldParcel(t), cl = pc ? pc.client : (t.points.filter(function (p) { return p.client; })[0] || {}).client || t.pclient || '';
    var lc = pc ? pc.loc : (t.points.filter(function (p) { return p.loc; })[0] || {}).loc || '';
    Report.build({ tour: t, parcel: pc, name: fieldName(t), client: cl, loc: lc }).then(function (r) {
      var blob = r.doc.output('blob'), url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = fileBase(t) + '.pdf'; document.body.appendChild(a); a.click();
      setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1500);
      toast(r.ok ? 'PDF créé' : 'PDF créé sans fond satellite (connexion nécessaire)', 3500);
    }).catch(function (e) { toast('Échec du PDF : ' + (e && e.message || e), 4000); })
      .then(function () { pdfBusy = false; if (btn) { btn.disabled = false; btn.textContent = lab; } });
  }

  // ================= Événements =================
  $('btnStart').onclick = function () { unlockAudio(); startTournee(); };
  $('btnStop').onclick = function () { stopTournee(false); };
  $('btnPoint').onclick = function () { unlockAudio(); startSample('btn'); };
  $('btnPendCancel').onclick = cancelPend;
  $('btnUndo').onclick = undoLast;
  $('btnEditLast').onclick = function () { var t = cur(); openEdit(t ? t.points.length - 1 : -1, t && t.id); };
  $('btnSleep').onclick = sleepOn;
  $('ptCancel').onclick = function () { $('ovPoint').classList.remove('on'); editRef = null; };
  $('fPar').onchange = function () {
    var q = parcelle(this.value); editPid = q ? q.id : '';
    if (q) { $('fClient').value = q.client || ''; $('fParcelle').value = q.nom; $('fLocPt').value = q.loc || ''; }
  };
  $('ptSave').onclick = saveEdit;
  $('lySatLab').onclick = function () { setLayer('satlab'); };
  $('lySat').onclick = function () { setLayer('sat'); };
  $('lyPlan').onclick = function () { setLayer('plan'); };
  $('btnLabels').onclick = function () { C.labels = !C.labels; saveC(); applyLabels(); };
  $('btnFollow').onclick = function () { follow = !follow; this.classList.toggle('on', follow); if (follow && lastPos) map.setView([lastPos.lat, lastPos.lon], Math.max(map.getZoom(), 17)); };
  $('btnFit').onclick = function () { follow = false; $('btnFollow').classList.remove('on'); fitAll(); };
  $('viewClose').onclick = function () { viewId = ''; refreshMap(); fitAll(); };
  $('btnImport').onclick = function () { $('fileImport').click(); };
  $('fileImport').onchange = function () { var f = [].slice.call(this.files); this.value = ''; if (f.length) importFiles(f); };
  $('btnClearP').onclick = function () {
    if (!P.parcelles.length || !confirm('Effacer toutes les parcelles importées ?')) return;
    P = { parcelles: [], activeManual: '', importedAt: 0 }; autoPid = ''; here = null; saveP(); drawParcelles(); renderActiveOpts(); renderActiveText(); renderFilters(); renderPList(); applyProx();
  };
  // filtres
  function onFilter(fit) { saveC(); renderPList(); restyle(); if (fit) fitFiltered(); }
  $('fLoc').onchange = function () { C.filt.loc = this.value; onFilter(true); };
  $('fCli').onchange = function () { C.filt.cli = this.value; onFilter(true); };
  $('fSort').onchange = function () { C.sort = this.value; saveC(); lastSortAt = 0; if (C.sort === 'near') computeDists(); renderPList(); applyProx(); };
  $('fStat').onchange = function () { C.filt.stat = this.value; onFilter(false); };
  $('fQ').oninput = function () { C.filt.q = this.value.trim(); onFilter(false); };
  $('btnFiltReset').onclick = function () { C.filt = { loc: '', cli: '', stat: '', q: '' }; renderFilters(); onFilter(false); };
  // source de position
  $('srcSel').onchange = function () {
    C.source = this.value; saveC(); renderModUI();
    if (C.source === 'module') { modSince = Date.now(); tryAutoConnect(); }
    else { stopPhoneWatch(); startWatch(); applyProx(); }
  };
  $('btnModule').onclick = function () { if (serialPort) closeModule().then(function () { setModInfo('Module déconnecté.'); }); else connectModule(); };
  $('linkSel').onchange = function () { C.link = this.value; saveC(); };
  $('baudSel').onchange = function () { C.baud = parseInt(this.value, 10) || 115200; saveC(); if (serialPort) setModInfo('Vitesse modifiée : déconnectez puis reconnectez le module.'); };
  $('depthMode').value = C.depthMode || 'field'; $('depthMode').onchange = function () { C.depthMode = this.value; saveC(); };
  $('depthDef').value = C.depthDef || 'd90'; $('voiceWait').value = String(C.voiceWait || 8);
  $('depthDef').onchange = function () { C.depthDef = this.value; saveC(); };
  $('voiceWait').onchange = function () { C.voiceWait = +this.value; saveC(); };
  $('btnMicTest').onclick = function () {
    unlockAudio(); var out = $('micInfo');
    if (!SR) { out.textContent = 'Reconnaissance vocale non disponible sur ce navigateur.'; return; }
    out.textContent = '🎤 Parlez… dites par exemple « soixante »'; var r = new SR(); r.lang = 'fr-FR'; r.maxAlternatives = 3;
    r.onresult = function (ev) { var tx = ev.results[0][0].transcript, fn = parseDepth(tx); out.textContent = 'Entendu : « ' + tx + ' » → ' + (fn ? DEPTHS[fn] : 'non reconnu (dites 30, 60 ou 90)'); };
    r.onerror = function (ev) { out.textContent = 'Erreur : ' + (ev.error === 'not-allowed' ? 'micro refusé — autorisez-le dans les réglages du site' : ev.error); };
    r.onend = function () { if (/Parlez/.test(out.textContent)) out.textContent = 'Rien entendu.'; };
    try { r.start(); } catch (e) { out.textContent = 'Impossible de démarrer : ' + e.message; }
  };
  $('labSel').onchange = function () { C.labSrc = this.value; saveC(); setLayer(C.layer); };
  $('cfgFallback').onchange = function () { C.fallback = this.checked; saveC(); };
  // carte hors-ligne
  $('btnDl').onclick = function () { var b = dlBounds(); askDownload(b, Geo.planTiles(b, 10, 18, 3500), P.parcelles.length ? 'Zone des parcelles importées' : 'Zone actuellement affichée'); };
  $('btnDlRegion').onclick = function () { askDownload(BFC_BOUNDS, Geo.planTiles(BFC_BOUNDS, 8, 12, 3000), 'Vue d’ensemble Bourgogne-Franche-Comté'); };
  $('btnDlStop').onclick = function () { dlAbort = true; };
  $('btnClearTiles').onclick = function () { if (confirm('Supprimer toutes les cartes hors-ligne ?')) { caches.delete(TILE_CACHE).then(function () { toast('Cartes hors-ligne supprimées'); updateCacheInfo(); }); } };
  // télécommande
  $('btnKeyReset').onclick = function () { C.bind = {}; saveC(); renderKeys(); renderRemote(); };
  [['cfgMedia', 'media'], ['cfgBeep', 'beep'], ['cfgVoice', 'voice'], ['cfgVib', 'vib'], ['cfgAddStarts', 'addStarts'], ['cfgVoiceDepth', 'voiceDepth'], ['cfgProx', 'prox']].forEach(function (x) {
    $(x[0]).checked = !!C[x[1]];
    $(x[0]).onchange = function () { C[x[1]] = this.checked; saveC(); if (x[1] === 'media') { if (C.media) startMedia(); else stopMedia(); } if (x[1] === 'prox') applyProx(); if (this.checked) unlockAudio(); };
  });
  document.querySelector('details').addEventListener('toggle', updateCacheInfo);
  $('actSel').onchange = function () { P.activeManual = this.value; saveP(); renderActiveText(); restyle(); renderPList(); };

  document.body.addEventListener('click', function (e) {
    var b = e.target.closest('button'), d = b ? b.dataset : null;
    if (d) {
      if (d.learn) return startLearn(d.learn);
      if (d.depth) { unlockAudio(); runFn(d.depth, 'btn'); return; }
      if (d.del !== undefined) { var a = d.del.split('|'); return delPoint(+a[1], a[0]); }
      if (d.ed !== undefined) { var a2 = d.ed.split('|'); return openEdit(+a2[1], a2[0]); }
      if (d.hist) { openHist[d.hist] = !openHist[d.hist]; return ui(); }
      if (d.gpx) { var t = byId(d.gpx); if (t) download(fileBase(t) + '.gpx', 'application/gpx+xml', toGPX(t)); return; }
      if (d.csv) { var t2 = byId(d.csv); if (t2) download(fileBase(t2) + '.csv', 'text/csv;charset=utf-8', toCSV(t2)); return; }
      if (d.pdf) { var t4 = byId(d.pdf); if (t4) makePdf(t4, b); return; }
      if (d.rm) { var t3 = byId(d.rm); if (t3 && confirm('Supprimer ce champ définitivement ?')) { T.tournees = T.tournees.filter(function (x) { return x !== t3; }); if (viewId === d.rm) viewId = ''; saveT(); ui(); } return; }
      if (d.view) { viewId = d.view; follow = false; $('btnFollow').classList.remove('on'); refreshMap(); fitAll(); document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
      if (d.pz) { var pz = parcelle(d.pz); if (pz) { follow = false; $('btnFollow').classList.remove('on'); map.fitBounds([[pz.bbox[1], pz.bbox[0]], [pz.bbox[3], pz.bbox[2]]], { padding: [40, 40], maxZoom: 18 }); document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); } return; }
      if (d.pf) { P.activeManual = P.activeManual === d.pf ? '' : d.pf; saveP(); renderActiveOpts(); renderActiveText(); restyle(); renderPList(); var pf = parcelle(P.activeManual); toast(pf ? 'Rattachement forcé : ' + pf.nom : 'Rattachement automatique (position GPS)'); return; }
      if (d.pe) return editParcelle(d.pe);
      if (d.pd) { var pd = parcelle(d.pd); if (pd && confirm('Supprimer la parcelle « ' + pd.nom + ' » ?')) { P.parcelles = P.parcelles.filter(function (x) { return x !== pd; }); if (P.activeManual === d.pd) P.activeManual = ''; if (autoPid === d.pd) autoPid = ''; saveP(); drawParcelles(); renderActiveOpts(); renderActiveText(); renderFilters(); renderPList(); } return; }
    }
    var fh = e.target.closest('[data-fold]');
    if (fh && !e.target.closest('button')) { C.fold[fh.dataset.fold] = !C.fold[fh.dataset.fold]; saveC(); applyFolds(); if (!C.fold[fh.dataset.fold]) map.invalidateSize(); }
  });
  window.addEventListener('resize', function () { map.invalidateSize(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      if (cur()) wake();
      if (C.source === 'phone' && needPhoneWatch()) { stopPhoneWatch(); startWatch(); }
    } else saveT();
  });
  window.addEventListener('pagehide', saveT);
  // premier geste (tap ou touche) : active le son silencieux / les boutons média, ce qui permet de démarrer le champ à distance
  function firstGesture() {
    unlockAudio(); if (C.media && (!sil || sil.paused)) startMedia();
  }
  document.addEventListener('keydown', firstGesture, true);
  document.addEventListener('pointerdown', firstGesture, true);
  setInterval(function () {
    if (cur()) { updateStats(); if (lastPos && Date.now() - lastFixAt > 20000) setGps('bad', 'Signal perdu'); }
    modWatchdog();
  }, 1000);

  // ================= Installation (PWA) =================
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  var secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!standalone) {
    $('installCard').classList.remove('hide');
    $('installTxt').textContent = !secure ? "Hébergez l'appli en https pour pouvoir l'installer et l'utiliser hors-ligne."
      : isIOS ? 'Safari : bouton Partager, puis « Sur l’écran d’accueil ».' : 'Menu du navigateur (⋮) puis « Installer l’application ».';
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferredInstall = e;
    $('installCard').classList.remove('hide'); $('btnInstall').classList.remove('hide'); $('installTxt').textContent = 'Accès direct depuis l’écran d’accueil, fonctionne hors-ligne.';
  });
  $('btnInstall').onclick = function () { if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; $('btnInstall').classList.add('hide'); } };
  window.addEventListener('appinstalled', function () { $('installCard').classList.add('hide'); });
  if ('serviceWorker' in navigator && secure) {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(function () {});
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) { hadController = true; return; }               // première installation
      if (cur()) toast('Mise à jour installée : rechargez l’appli après le champ', 5000);
      else { toast('Mise à jour installée, rechargement…', 1500); setTimeout(function () { location.reload(); }, 1200); }
    });
  }

  // ================= Démarrage =================
  load();
  setLayer(C.layer); applyLabels(); applyFolds();
  $('btnFollow').classList.toggle('on', follow);
  $('dlBox').classList.remove('hide');
  drawParcelles(); renderActiveOpts(); renderFilters(); renderKeys(); renderModUI(); updateCacheInfo();
  if (C.source === 'module') { modSince = Date.now(); tryAutoConnect(); }
  if (cur()) { wake(); positioning(); if (C.source === 'phone') startWatch(); } else applyProx();   // reprise après fermeture / rechargement
  ui();
  fitAll();
})();
