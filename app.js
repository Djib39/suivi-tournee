(function () {
  'use strict';

  // ================= Constantes =================
  var KT = 'suivi-tournee-v2', KP = 'suivi-tournee-parcelles-v2', KC = 'suivi-tournee-cfg-v2';
  var WMTS = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&STYLE=normal&TILEMATRIXSET=PM' +
    '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
  var TPL = {
    sat: WMTS + '&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&FORMAT=image/jpeg',
    plan: WMTS + '&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&FORMAT=image/png'
  };
  var BFC_BOUNDS = [2.85, 46.15, 7.15, 48.4];             // Bourgogne-Franche-Comté (approx.)
  var BFC_VIEW = [47.2, 5.0, 8];
  var DEFAULT_ADD = ['Enter', 'NumpadEnter', 'PageDown', 'ArrowRight', 'ArrowDown', 'MediaTrackNext', 'MediaPlayPause', 'AudioVolumeUp', 'VolumeUp'];
  var DEFAULT_UNDO = ['PageUp', 'ArrowLeft', 'ArrowUp', 'MediaTrackPrevious', 'AudioVolumeDown', 'VolumeDown'];
  var TILE_CACHE = 'tiles-v1';

  var $ = function (id) { return document.getElementById(id); };
  var T = { tournees: [], current: null, clients: [] };
  var P = { parcelles: [], activeManual: '' };
  var C = { layer: 'sat', beep: true, voice: true, vib: true, media: true, keyAdd: '', keyUndo: '' };
  var viewId = '', follow = true, learn = '', editIdx = -1;
  var watchId = null, lastPos = null, lastFixAt = 0, wakeLock = null, actx = null, sil = null;
  var autoPid = '', candPid = '', candN = 0, lastAdd = 0, saveTimer = null, dlAbort = false, deferredInstall = null;

  // ================= Utilitaires =================
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtDur(ms) { var s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h > 0 ? h + ':' + pad(m) : pad(m) + ':' + pad(s % 60); }
  function fmtKm(m) { return (m / 1000).toFixed(2).replace('.', ','); }
  function fmtDate(t) { return new Date(t).toLocaleString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function cur() { for (var i = 0; i < T.tournees.length; i++) if (T.tournees[i].id === T.current) return T.tournees[i]; return null; }
  function byId(id) { for (var i = 0; i < T.tournees.length; i++) if (T.tournees[i].id === id) return T.tournees[i]; return null; }
  function parcelle(id) { for (var i = 0; i < P.parcelles.length; i++) if (P.parcelles[i].id === id) return P.parcelles[i]; return null; }
  function effective() { return P.activeManual || autoPid; }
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
    var c = jget(KC); if (c) for (var k in c) C[k] = c[k];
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
  function say(text) {
    if (!C.voice || !('speechSynthesis' in window)) return;
    try { var u = new SpeechSynthesisUtterance(text); u.lang = 'fr-FR'; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {}
  }
  function feedback(kind) {
    if (kind === 'ok') { beep(880, 0.12); vib(80); }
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
  var base = {
    sat: L.tileLayer(TPL.sat, { maxZoom: 20, maxNativeZoom: 19, attribution: 'Orthophotos © IGN' }),
    plan: L.tileLayer(TPL.plan, { maxZoom: 20, maxNativeZoom: 18, attribution: 'Plan © IGN' })
  };
  var gParc = L.layerGroup().addTo(map), gPts = L.layerGroup().addTo(map);
  var trackLine = L.polyline([], { color: '#4da3ff', weight: 4, opacity: 0.95 }).addTo(map);
  var posDot = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2e9e4a', fillOpacity: 1 });
  var posAcc = L.circle([0, 0], { radius: 10, color: '#2e9e4a', weight: 1, fillOpacity: 0.15 });
  var pLayers = {};

  function setLayer(name) {
    C.layer = name === 'plan' ? 'plan' : 'sat';
    ['sat', 'plan'].forEach(function (k) { if (k === C.layer) { if (!map.hasLayer(base[k])) base[k].addTo(map); } else if (map.hasLayer(base[k])) map.removeLayer(base[k]); });
    base[C.layer].bringToBack();
    $('lySat').classList.toggle('on', C.layer === 'sat'); $('lyPlan').classList.toggle('on', C.layer === 'plan');
    saveC();
  }
  map.on('zoomend', function () { $('map').classList.toggle('nolabels', map.getZoom() < 14); });
  map.on('dragstart', function () { if (follow) { follow = false; $('btnFollow').classList.remove('on'); } });

  function labelOf(p) { return esc(p.nom) + (p.client ? ' · ' + esc(p.client) : ''); }
  function drawParcelles() {
    gParc.clearLayers(); pLayers = {};
    P.parcelles.forEach(function (p) {
      var lyr;
      if (p.geom.type === 'Point') {
        lyr = L.circle([p.geom.coordinates[1], p.geom.coordinates[0]], { radius: Geo.POINT_RADIUS });
        lyr.bindTooltip(labelOf(p), { permanent: true, direction: 'center', className: 'plabel' });
        lyr.on('click', function () { setManual(p.id); });
      } else {
        lyr = L.geoJSON({ type: 'Feature', properties: {}, geometry: p.geom }, {
          onEachFeature: function (f, l) {
            l.bindTooltip(labelOf(p), { permanent: true, direction: 'center', className: 'plabel' });
            l.on('click', function () { setManual(p.id); });
          }
        });
      }
      lyr.addTo(gParc); pLayers[p.id] = lyr;
    });
    restyle();
    $('map').classList.toggle('nolabels', map.getZoom() < 14);
  }
  function countIn(pid) { var t = cur(); if (!t) return 0; return t.points.filter(function (x) { return x.pid === pid; }).length; }
  function restyle() {
    var act = effective();
    P.parcelles.forEach(function (p) {
      var l = pLayers[p.id]; if (!l || !l.setStyle) return;
      var st = p.id === act ? { color: '#ff9800', weight: 4, fillColor: '#ff9800', fillOpacity: 0.25 }
        : countIn(p.id) > 0 ? { color: '#4caf50', weight: 3, fillColor: '#4caf50', fillOpacity: 0.15 }
        : { color: '#ffd400', weight: 3, fillColor: '#ffd400', fillOpacity: 0.06 };
      l.setStyle(st);
    });
  }
  function viewT() { return cur() || (viewId ? byId(viewId) : null); }
  function drawPoints(t) {
    gPts.clearLayers(); if (!t) return;
    t.points.forEach(function (p, i) {
      var m = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'pinwrap', html: '<div class="pin">' + (i + 1) + '</div>', iconSize: [24, 24], iconAnchor: [12, 12] }) });
      m.bindPopup('<b>' + (i + 1) + '. ' + esc(p.client || '—') + '</b><br>' + esc(p.parcelle) + (p.ref ? '<br>réf. ' + esc(p.ref) : '') + (p.notes ? '<br>' + esc(p.notes) : ''));
      m.addTo(gPts);
    });
  }
  function refreshMap() {
    var t = viewT();
    trackLine.setLatLngs(t ? t.track.map(function (p) { return [p.lat, p.lon]; }) : []);
    drawPoints(t); restyle();
    var vb = !cur() && viewId && byId(viewId);
    $('viewBanner').classList.toggle('hide', !vb);
    if (vb) $('viewTxt').textContent = 'Affichage : tournée du ' + fmtDate(vb.start);
  }
  function fitAll() {
    var b = [], t = viewT();
    P.parcelles.forEach(function (p) { b.push([p.bbox[1], p.bbox[0]], [p.bbox[3], p.bbox[2]]); });
    if (t) { t.track.forEach(function (p) { b.push([p.lat, p.lon]); }); t.points.forEach(function (p) { b.push([p.lat, p.lon]); }); }
    if (lastPos && cur()) b.push([lastPos.lat, lastPos.lon]);
    if (b.length) { try { map.fitBounds(b, { padding: [30, 30], maxZoom: 18 }); } catch (e) {} }
    else map.setView([BFC_VIEW[0], BFC_VIEW[1]], BFC_VIEW[2]);
  }

  // ================= GPS =================
  function setGps(state, txt) { $('gpsDot').className = 'dot ' + state; $('gpsTxt').textContent = txt; }
  function startWatch() {
    if (!('geolocation' in navigator)) { showWarn("La géolocalisation n'est pas disponible sur ce navigateur."); return false; }
    if (watchId != null) return true;
    setGps('mid', 'Recherche du signal…');
    watchId = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    return true;
  }
  function stopWatch() {
    if (watchId != null) { try { navigator.geolocation.clearWatch(watchId); } catch (e) {} watchId = null; }
    lastPos = null; setGps('', 'GPS inactif');
    if (map.hasLayer(posDot)) { map.removeLayer(posDot); map.removeLayer(posAcc); }
  }
  function onPosErr(e) {
    setGps('bad', e.code === 3 ? 'Signal faible' : 'GPS en erreur');
    if (e.code === 1) showWarn("Autorisation de localisation refusée. Autorisez-la dans les réglages du navigateur.");
  }
  function onPos(p) {
    var c = p.coords, first = !lastPos;
    lastPos = { t: p.timestamp || Date.now(), lat: c.latitude, lon: c.longitude, acc: c.accuracy || 999 };
    lastFixAt = Date.now();
    setGps(lastPos.acc <= 10 ? 'ok' : lastPos.acc <= 30 ? 'mid' : 'bad', '± ' + Math.round(lastPos.acc) + ' m');
    var t = cur(), ll = [lastPos.lat, lastPos.lon];
    if (t && lastPos.acc <= 40) {
      var tr = t.track, prev = tr.length ? tr[tr.length - 1] : null, add = false;
      if (!prev) add = true;
      else {
        var d = Geo.dist(prev.lat, prev.lon, lastPos.lat, lastPos.lon);
        if (d >= 500) add = true;                                       // saut : tracé mais distance non comptée
        else if (d >= Math.max(4, Math.min(prev.acc, lastPos.acc) * 0.5)) { t.dist += d; add = true; }
      }
      if (add) { var q = trk(lastPos); tr.push(q); if (!viewId || cur()) trackLine.addLatLng([q.lat, q.lon]); saveTSoon(); }
    }
    if (cur()) {
      if (!map.hasLayer(posDot)) { posDot.addTo(map); posAcc.addTo(map); }
      posDot.setLatLng(ll); posAcc.setLatLng(ll); posAcc.setRadius(Math.max(3, lastPos.acc));
      if (follow) { if (first && map.getZoom() < 16) map.setView(ll, 17); else map.panTo(ll, { animate: true, duration: 0.5 }); }
      detect(lastPos);
    }
    updateStats();
  }
  function trk(p) { return { t: p.t, lat: +p.lat.toFixed(7), lon: +p.lon.toFixed(7), acc: Math.round(p.acc) }; }

  // ================= Détection de la parcelle =================
  function detect(pos) {
    if (!P.parcelles.length) return;
    var found = '';
    for (var i = 0; i < P.parcelles.length; i++) if (Geo.contains(P.parcelles[i], pos.lon, pos.lat)) { found = P.parcelles[i].id; break; }
    if (found === autoPid) { candN = 0; candPid = found; return; }
    if (found === candPid) candN++; else { candPid = found; candN = 1; }
    if (candN >= 2) {                                                   // 2 relevés consécutifs pour valider un changement
      autoPid = found; candN = 0;
      renderActive(); restyle(); renderPList();
      if (found && !P.activeManual) { var p = parcelle(found); say('Parcelle ' + p.nom + (p.client ? ', ' + p.client : '')); vib([40, 40, 40]); }
    }
  }
  function setManual(id) {
    P.activeManual = id; saveP(); renderActive(); restyle(); renderPList();
    var p = parcelle(id); if (p) toast('Parcelle active : ' + p.nom);
  }
  function renderActive() {
    var sel = $('actSel'), html = '<option value="">Auto (détection par la position GPS)</option>';
    P.parcelles.forEach(function (p) { html += '<option value="' + esc(p.id) + '">' + esc(p.nom) + (p.client ? ' — ' + esc(p.client) : '') + '</option>'; });
    sel.innerHTML = html; sel.value = P.activeManual || '';
    var id = effective(), p = id ? parcelle(id) : null;
    $('actTxt').textContent = p ? p.nom + (p.client ? ' · ' + p.client : '') + (P.activeManual ? ' (manuel)' : ' (auto)')
      : (P.parcelles.length ? '— aucune (hors des parcelles importées)' : '— aucune parcelle importée');
  }
  $('actSel').onchange = function () { P.activeManual = this.value; saveP(); renderActive(); restyle(); renderPList(); };

  // ================= Tournée =================
  function startTournee() {
    unlockAudio();
    if (!startWatch()) return;
    var t = { id: 't' + Date.now(), start: Date.now(), end: null, track: [], points: [], dist: 0 };
    T.tournees.unshift(t); T.current = t.id; viewId = ''; follow = true; $('btnFollow').classList.add('on');
    saveT(); wake(); startMedia();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    ui();
  }
  function stopTournee() {
    var t = cur(); if (!t) return;
    if (!confirm('Terminer la tournée ?')) return;
    t.end = Date.now(); T.current = null; saveT();
    sleepOff(); stopWatch(); unwake(); stopMedia(); autoPid = ''; candPid = ''; ui(); fitAll();
  }

  // ================= Prélèvements =================
  function quickAdd(src) {
    var t = cur(); if (!t) return false;
    var now = Date.now(); if (now - lastAdd < 1200) return false;       // anti double-appui
    if (!lastPos) { feedback('err'); toast('Pas encore de position GPS'); say('Pas de position'); return false; }
    lastAdd = now;
    var par = parcelle(effective()), last = t.points.length ? t.points[t.points.length - 1] : null;
    var n = par ? countIn(par.id) + 1 : t.points.length + 1;
    var p = {
      t: now, lat: +lastPos.lat.toFixed(7), lon: +lastPos.lon.toFixed(7), acc: Math.round(lastPos.acc),
      pid: par ? par.id : '', client: par ? par.client : (last ? last.client : ''), parcelle: par ? par.nom : (last ? last.parcelle : ''),
      ref: (par ? par.nom + '-' : 'P') + n, prof: last ? last.prof : '', notes: '', src: src || 'btn'
    };
    t.points.push(p);
    if (p.client && T.clients.indexOf(p.client) < 0) T.clients.push(p.client);
    saveT(); feedback('ok'); say('Prélèvement ' + n);
    ui(); toast('Prélèvement ' + t.points.length + (p.parcelle ? ' · ' + p.parcelle : ''), 1500);
    return true;
  }
  function undoLast() {
    var t = cur(); if (!t || !t.points.length) { feedback('err'); return false; }
    var now = Date.now(); if (now - lastAdd < 800) return false; lastAdd = now;
    t.points.pop(); saveT(); feedback('undo'); say('Annulé'); ui(); toast('Dernier prélèvement annulé', 1500); return true;
  }
  function openEdit(i) {
    var t = cur(); if (!t || !t.points[i]) { toast('Aucun prélèvement à modifier'); return; }
    var p = t.points[i]; editIdx = i;
    $('ptTitle').textContent = 'Prélèvement n° ' + (i + 1);
    $('ptPos').textContent = 'Position : ' + p.lat.toFixed(6) + ', ' + p.lon.toFixed(6) + ' (± ' + p.acc + ' m)';
    $('fClient').value = p.client || ''; $('fParcelle').value = p.parcelle || ''; $('fRef').value = p.ref || '';
    $('fProf').value = p.prof || ''; $('fNotes').value = p.notes || '';
    var names = T.clients.slice(); P.parcelles.forEach(function (x) { if (x.client && names.indexOf(x.client) < 0) names.push(x.client); });
    $('dlClients').innerHTML = names.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('');
    $('ovPoint').classList.add('on');
  }
  function saveEdit() {
    var t = cur(); if (!t || !t.points[editIdx]) { $('ovPoint').classList.remove('on'); return; }
    var p = t.points[editIdx];
    p.client = $('fClient').value.trim(); p.parcelle = $('fParcelle').value.trim(); p.ref = $('fRef').value.trim();
    p.prof = $('fProf').value; p.notes = $('fNotes').value.trim();
    if (p.client && T.clients.indexOf(p.client) < 0) T.clients.push(p.client);
    saveT(); $('ovPoint').classList.remove('on'); editIdx = -1; ui();
  }
  function delPoint(i) { var t = cur(); if (!t || !confirm('Supprimer ce prélèvement ?')) return; t.points.splice(i, 1); saveT(); ui(); }
  function sheetOpen() { return $('ovPoint').classList.contains('on'); }

  // ================= Télécommande =================
  function keyIs(e, k) { return k && (e.code === k || e.key === k); }
  function isAdd(e) { return C.keyAdd ? keyIs(e, C.keyAdd) : DEFAULT_ADD.some(function (k) { return keyIs(e, k); }); }
  function isUndo(e) { return C.keyUndo ? keyIs(e, C.keyUndo) : DEFAULT_UNDO.some(function (k) { return keyIs(e, k); }); }
  document.addEventListener('keydown', function (e) {
    if (learn) {
      e.preventDefault();
      var k = (e.code && e.code !== 'Unidentified') ? e.code : e.key;
      if (learn === 'add') C.keyAdd = k; else C.keyUndo = k;
      learn = ''; saveC(); renderKeys(); toast('Touche enregistrée : ' + k, 2500); return;
    }
    if (!cur() || sheetOpen()) return;
    var tg = e.target && e.target.tagName;
    if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT') return;
    var add = isAdd(e), und = !add && isUndo(e);
    if (!add && !und) return;
    e.preventDefault();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (e.repeat) return;
    if (add) quickAdd('key'); else undoLast();
  }, true);
  document.addEventListener('keyup', function (e) { if (cur() && !sheetOpen() && (isAdd(e) || isUndo(e))) e.preventDefault(); }, true);

  function silenceUrl() {
    var rate = 8000, n = rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function s(o, str) { for (var i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); }
    s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  function startMedia() {
    if (!C.media) { renderRemote(); return; }
    try {
      if (!sil) { sil = new Audio(silenceUrl()); sil.loop = true; }
      var pr = sil.play(); if (pr && pr.catch) pr.catch(function () {});
    } catch (e) {}
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: 'Tournée en cours', artist: 'Suivi de tournée', album: 'Prélèvements' });
        navigator.mediaSession.playbackState = 'playing';
        var add = function () {
          quickAdd('media');
          try { if (sil && sil.paused) sil.play().catch(function () {}); navigator.mediaSession.playbackState = 'playing'; } catch (e) {}
        };
        ['nexttrack', 'play', 'pause'].forEach(function (a) { try { navigator.mediaSession.setActionHandler(a, add); } catch (e) {} });
        try { navigator.mediaSession.setActionHandler('previoustrack', undoLast); } catch (e) {}
      } catch (e) {}
    }
    renderRemote();
  }
  function stopMedia() {
    try { if (sil) sil.pause(); } catch (e) {}
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = 'none'; ['nexttrack', 'play', 'pause', 'previoustrack'].forEach(function (a) { navigator.mediaSession.setActionHandler(a, null); }); } catch (e) {}
    }
    renderRemote();
  }
  function keyLabel(k) { return k || ''; }
  function renderKeys() {
    $('keyInfo').textContent = 'Prélèvement : ' + (C.keyAdd ? keyLabel(C.keyAdd) : 'Entrée, Page suivante, ↓, →, média suivant/lecture')
      + ' · Annuler : ' + (C.keyUndo ? keyLabel(C.keyUndo) : 'Page précédente, ↑, ←, média précédent');
  }
  function renderRemote() {
    $('remoteState').textContent = cur() ? ('Télécommande : ' + (C.keyAdd ? C.keyAdd : 'touches par défaut') + (C.media ? ' · mode média actif' : '')) : '';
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
      P.parcelles = replace ? all : P.parcelles.concat(all);
      P.activeManual = ''; autoPid = ''; candPid = ''; candN = 0;
      saveP(); drawParcelles(); renderActive(); renderPList(); fitAll();
      toast(all.length + ' parcelle' + (all.length > 1 ? 's' : '') + ' importée' + (all.length > 1 ? 's' : ''), 3000);
      if (warns.length) showWarn(warns.join(' '));
    });
  }
  function renderPList() {
    $('pEmpty').classList.toggle('hide', P.parcelles.length > 0);
    var act = effective();
    $('pList').innerHTML = P.parcelles.map(function (p) {
      var n = countIn(p.id), ha = Geo.areaHa(p.geom);
      return '<li class="item' + (p.id === act ? ' act' : '') + '" data-pa="' + esc(p.id) + '"><div class="row"><div class="grow"><b>' + esc(p.nom) + '</b>' +
        (p.client ? ' · ' + esc(p.client) : '') + '<div class="muted">' + (ha ? ha.toFixed(2).replace('.', ',') + ' ha' : 'point') + '</div>' +
        (n ? '<span class="tag ok">' + n + ' prélèvement' + (n > 1 ? 's' : '') + '</span>' : '') + '</div>' +
        '<button class="sec small" data-pz="' + esc(p.id) + '" aria-label="Zoom">🎯</button>' +
        '<button class="sec small" data-pe="' + esc(p.id) + '" aria-label="Modifier">✎</button>' +
        '<button class="sec small" data-pd="' + esc(p.id) + '" aria-label="Supprimer">✕</button></div></li>';
    }).join('');
  }
  function editParcelle(id) {
    var p = parcelle(id); if (!p) return;
    var nom = prompt('Nom de la parcelle', p.nom); if (nom === null) return;
    var cl = prompt('Client', p.client || ''); if (cl === null) return;
    p.nom = nom.trim() || p.nom; p.client = cl.trim(); saveP(); drawParcelles(); renderActive(); renderPList();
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
  function askDownload(b, plan, label) {
    if (!plan) { alert('Zone trop étendue pour un téléchargement hors-ligne. Zoomez sur la zone voulue.'); return; }
    if (!('caches' in window)) { alert("Le stockage hors-ligne n'est pas disponible sur ce navigateur."); return; }
    var mo = Math.max(1, Math.round(plan.total * 0.02));
    if (!confirm(label + '\n≈ ' + plan.total + ' tuiles satellite (≈ ' + mo + ' Mo), zooms ' + plan.zMin + ' à ' + plan.zMax + '.\nÀ faire avec une bonne connexion. Continuer ?')) return;
    runDownload(b, plan);
  }
  function runDownload(b, plan) {
    var list = [], z, x, y;
    for (z = plan.zMin; z <= plan.zMax; z++) { var r = Geo.tileRange(b, z); for (x = r.x0; x <= r.x1; x++) for (y = r.y0; y <= r.y1; y++) list.push([z, x, y]); }
    var N = list.length, idx = 0, done = 0, fail = 0; dlAbort = false;
    $('dlProg').classList.remove('hide'); $('dlProg').max = N; $('dlProg').value = 0; $('btnDlStop').classList.remove('hide');
    $('btnDl').disabled = true; $('btnDlRegion').disabled = true;
    caches.open(TILE_CACHE).then(function (cache) {
      function worker() {
        if (dlAbort || idx >= N) return Promise.resolve();
        var it = list[idx++], url = TPL.sat.replace('{z}', it[0]).replace('{x}', it[1]).replace('{y}', it[2]);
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
  function ui() {
    var t = cur(), running = !!t;
    $('btnStart').classList.toggle('hide', running);
    $('runCtrl').classList.toggle('hide', !running);
    $('curPointsCard').classList.toggle('hide', !running || !t.points.length);
    if (running) {
      $('curPoints').innerHTML = t.points.map(function (p, i) {
        return '<li class="item"><div class="row"><div class="grow"><b>' + (i + 1) + '. ' + esc(p.client || '(client ?)') + '</b>' + (p.parcelle ? ' · ' + esc(p.parcelle) : '') +
          '<div class="muted">' + new Date(p.t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + (p.ref ? ' · réf. ' + esc(p.ref) : '') + (p.prof ? ' · ' + esc(p.prof) : '') + ' · ± ' + p.acc + ' m</div>' +
          (p.notes ? '<div class="muted">' + esc(p.notes) + '</div>' : '') + '</div>' +
          '<button class="sec small" data-ed="' + i + '" aria-label="Modifier">✎</button><button class="sec small" data-del="' + i + '" aria-label="Supprimer">✕</button></div></li>';
      }).reverse().join('');
    }
    var done = T.tournees.filter(function (x) { return x.end; });
    $('histEmpty').classList.toggle('hide', done.length > 0);
    $('history').innerHTML = done.map(function (x) {
      var cl = {}; x.points.forEach(function (p) { var k = p.client || '(client ?)'; cl[k] = (cl[k] || 0) + 1; });
      var tags = Object.keys(cl).map(function (c) { return '<span class="tag">' + esc(c) + ' · ' + cl[c] + '</span>'; }).join(' ');
      return '<li class="item"><div><b>' + esc(fmtDate(x.start)) + '</b></div><div class="muted">' + fmtKm(x.dist) + ' km · ' + fmtDur(x.end - x.start) + ' · ' + x.points.length + ' prélèvement' + (x.points.length > 1 ? 's' : '') + '</div>' +
        (tags ? '<div style="margin:6px 0;display:flex;flex-wrap:wrap;gap:4px">' + tags + '</div>' : '') +
        '<div class="row wrap" style="margin-top:6px"><button class="sec small" data-view="' + x.id + '">Voir</button><button class="sec small" data-gpx="' + x.id + '">GPX</button><button class="sec small" data-csv="' + x.id + '">CSV</button><button class="sec small" data-rm="' + x.id + '">Supprimer</button></div></li>';
    }).join('');
    updateStats(); renderPList(); renderActive(); renderRemote(); refreshMap();
  }

  // ================= Exports =================
  function download(name, mime, text) {
    var url = URL.createObjectURL(new Blob([text], { type: mime })), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1500);
  }
  function xml(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function stamp(t) { var d = new Date(t.start); return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()); }
  function toGPX(t) {
    var s = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Suivi de tournée" xmlns="http://www.topografix.com/GPX/1/1">\n';
    t.points.forEach(function (p, i) {
      s += '<wpt lat="' + p.lat + '" lon="' + p.lon + '"><time>' + new Date(p.t).toISOString() + '</time><name>' + xml((p.ref || ('P' + (i + 1))) + ' ' + (p.client || '')) + '</name><desc>' +
        xml([p.client, p.parcelle, p.prof, p.notes].filter(Boolean).join(' | ')) + '</desc></wpt>\n';
    });
    s += '<trk><name>Tournée ' + xml(fmtDate(t.start)) + '</name><trkseg>\n';
    t.track.forEach(function (p) { s += '<trkpt lat="' + p.lat + '" lon="' + p.lon + '"><time>' + new Date(p.t).toISOString() + '</time></trkpt>\n'; });
    return s + '</trkseg></trk>\n</gpx>\n';
  }
  function csvc(v) { v = String(v == null ? '' : v); return /[";\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function toCSV(t) {
    var rows = [['n', 'date_heure', 'client', 'parcelle', 'reference', 'profondeur', 'latitude', 'longitude', 'precision_m', 'notes']];
    t.points.forEach(function (p, i) { rows.push([i + 1, new Date(p.t).toISOString(), p.client, p.parcelle, p.ref, p.prof, p.lat, p.lon, p.acc, p.notes]); });
    return '﻿' + rows.map(function (r) { return r.map(csvc).join(';'); }).join('\r\n');
  }

  // ================= Événements =================
  $('btnStart').onclick = startTournee;
  $('btnStop').onclick = stopTournee;
  $('btnPoint').onclick = function () { unlockAudio(); quickAdd('btn'); };
  $('btnUndo').onclick = undoLast;
  $('btnEditLast').onclick = function () { var t = cur(); openEdit(t ? t.points.length - 1 : -1); };
  $('btnSleep').onclick = sleepOn;
  $('ptCancel').onclick = function () { $('ovPoint').classList.remove('on'); editIdx = -1; };
  $('ptSave').onclick = saveEdit;
  $('lySat').onclick = function () { setLayer('sat'); };
  $('lyPlan').onclick = function () { setLayer('plan'); };
  $('btnFollow').onclick = function () { follow = !follow; this.classList.toggle('on', follow); if (follow && lastPos) map.setView([lastPos.lat, lastPos.lon], Math.max(map.getZoom(), 17)); };
  $('btnFit').onclick = function () { follow = false; $('btnFollow').classList.remove('on'); fitAll(); };
  $('viewClose').onclick = function () { viewId = ''; refreshMap(); fitAll(); };
  $('btnImport').onclick = function () { $('fileImport').click(); };
  $('fileImport').onchange = function () { var f = [].slice.call(this.files); this.value = ''; if (f.length) importFiles(f); };
  $('btnClearP').onclick = function () {
    if (!P.parcelles.length || !confirm('Effacer toutes les parcelles importées ?')) return;
    P = { parcelles: [], activeManual: '' }; autoPid = ''; saveP(); drawParcelles(); renderActive(); renderPList();
  };
  $('btnDl').onclick = function () { var b = dlBounds(); askDownload(b, Geo.planTiles(b, 10, 18, 3500), P.parcelles.length ? 'Zone des parcelles importées' : 'Zone actuellement affichée'); };
  $('btnDlRegion').onclick = function () { askDownload(BFC_BOUNDS, Geo.planTiles(BFC_BOUNDS, 8, 12, 3000), 'Vue d’ensemble Bourgogne-Franche-Comté'); };
  $('btnDlStop').onclick = function () { dlAbort = true; };
  $('btnClearTiles').onclick = function () { if (confirm('Supprimer toutes les cartes hors-ligne ?')) { caches.delete(TILE_CACHE).then(function () { toast('Cartes hors-ligne supprimées'); updateCacheInfo(); }); } };
  $('btnLearnAdd').onclick = function () { learn = 'add'; toast('Appuyez maintenant sur la touche « Prélèvement » de la télécommande…', 6000); setTimeout(function () { if (learn === 'add') learn = ''; }, 10000); };
  $('btnLearnUndo').onclick = function () { learn = 'undo'; toast('Appuyez maintenant sur la touche « Annuler » de la télécommande…', 6000); setTimeout(function () { if (learn === 'undo') learn = ''; }, 10000); };
  $('btnKeyReset').onclick = function () { C.keyAdd = ''; C.keyUndo = ''; saveC(); renderKeys(); renderRemote(); };
  [['cfgMedia', 'media'], ['cfgBeep', 'beep'], ['cfgVoice', 'voice'], ['cfgVib', 'vib']].forEach(function (x) {
    $(x[0]).checked = !!C[x[1]];
    $(x[0]).onchange = function () { C[x[1]] = this.checked; saveC(); if (x[1] === 'media' && cur()) { if (C.media) startMedia(); else stopMedia(); } if (this.checked) unlockAudio(); };
  });
  document.querySelector('details').addEventListener('toggle', updateCacheInfo);

  document.body.addEventListener('click', function (e) {
    var b = e.target.closest('button'), d = b ? b.dataset : null;
    if (d) {
      if (d.del !== undefined) return delPoint(+d.del);
      if (d.ed !== undefined) return openEdit(+d.ed);
      if (d.gpx) { var t = byId(d.gpx); if (t) download('tournee-' + stamp(t) + '.gpx', 'application/gpx+xml', toGPX(t)); return; }
      if (d.csv) { var t2 = byId(d.csv); if (t2) download('prelevements-' + stamp(t2) + '.csv', 'text/csv;charset=utf-8', toCSV(t2)); return; }
      if (d.rm) { var t3 = byId(d.rm); if (t3 && confirm('Supprimer cette tournée définitivement ?')) { T.tournees = T.tournees.filter(function (x) { return x !== t3; }); if (viewId === d.rm) viewId = ''; saveT(); ui(); } return; }
      if (d.view) { viewId = d.view; follow = false; $('btnFollow').classList.remove('on'); refreshMap(); fitAll(); document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
      if (d.pz) { var pz = parcelle(d.pz); if (pz) { follow = false; $('btnFollow').classList.remove('on'); map.fitBounds([[pz.bbox[1], pz.bbox[0]], [pz.bbox[3], pz.bbox[2]]], { padding: [40, 40], maxZoom: 18 }); document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); } return; }
      if (d.pe) return editParcelle(d.pe);
      if (d.pd) { var pd = parcelle(d.pd); if (pd && confirm('Supprimer la parcelle « ' + pd.nom + ' » ?')) { P.parcelles = P.parcelles.filter(function (x) { return x !== pd; }); if (P.activeManual === d.pd) P.activeManual = ''; if (autoPid === d.pd) autoPid = ''; saveP(); drawParcelles(); renderActive(); renderPList(); } return; }
    }
    var li = e.target.closest('li[data-pa]'); if (li) setManual(li.dataset.pa === P.activeManual ? '' : li.dataset.pa);
  });
  window.addEventListener('resize', function () { map.invalidateSize(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      if (cur()) { wake(); stopWatch(); startWatch(); if (C.media) startMedia(); }
    } else saveT();
  });
  window.addEventListener('pagehide', saveT);
  // reprise de la lecture silencieuse après un rechargement (nécessite un geste)
  document.addEventListener('pointerdown', function once() { if (cur()) { unlockAudio(); if (C.media && (!sil || sil.paused)) startMedia(); } document.removeEventListener('pointerdown', once); }, true);
  setInterval(function () {
    if (cur()) { updateStats(); if (lastPos && Date.now() - lastFixAt > 20000) setGps('bad', 'Signal perdu'); }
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
  if ('serviceWorker' in navigator && secure) navigator.serviceWorker.register('sw.js').catch(function () {});

  // ================= Démarrage =================
  load();
  setLayer(C.layer);
  $('btnFollow').classList.toggle('on', follow);
  $('dlBox').classList.remove('hide');
  drawParcelles(); renderKeys(); updateCacheInfo();
  if (cur()) { startWatch(); wake(); }                                   // reprise après fermeture / rechargement
  ui();
  fitAll();
})();
