/* Lecture des trames NMEA 0183 d'un module GNSS (UM982, etc.) : GGA, RMC, GST, GNS. */
(function (root) {
  'use strict';
  var N = {};

  function xor(str) { var c = 0; for (var i = 0; i < str.length; i++) c ^= str.charCodeAt(i); return c; }
  N.checksumOk = function (line) {
    var m = /^\$([^*]+)\*([0-9A-Fa-f]{2})\s*$/.exec(line);
    return !!m && xor(m[1]) === parseInt(m[2], 16);
  };
  N.addChecksum = function (body) { var c = xor(body).toString(16).toUpperCase(); return '$' + body + '*' + (c.length < 2 ? '0' + c : c); };

  function dm(v, h) {
    if (!v) return NaN;
    var x = parseFloat(v), d = Math.floor(x / 100), r = d + (x - d * 100) / 60;
    return (h === 'S' || h === 'W') ? -r : r;
  }
  N.qLabel = { 0: 'Pas de fix', 1: 'GPS', 2: 'DGPS', 3: 'PPS', 4: 'RTK fixe', 5: 'RTK flottant', 6: 'Estimé', 7: 'Manuel', 8: 'Simulé' };

  // GNS : mode = 1 lettre par constellation ; on garde la meilleure
  function qFromMode(mode) {
    if (!mode) return 0;
    if (mode.indexOf('R') >= 0) return 4;
    if (mode.indexOf('F') >= 0) return 5;
    if (mode.indexOf('D') >= 0) return 2;
    if (/[AP]/.test(mode)) return 1;
    return 0;
  }

  // Retourne null (ignorée), {type:'BAD'} (somme de contrôle fausse) ou un objet décrit ci-dessous.
  N.parse = function (line) {
    line = (line || '').trim();
    if (line.charAt(0) !== '$') return null;
    if (line.indexOf('*') > 0 && !N.checksumOk(line)) return { type: 'BAD' };
    var f = line.slice(1).split('*')[0].split(','), id = f[0], type = id.slice(-3);
    if (type === 'GGA') {
      var q = parseInt(f[6], 10) || 0, lat = dm(f[2], f[3]), lon = dm(f[4], f[5]);
      return { type: 'GGA', q: q, lat: lat, lon: lon, sats: parseInt(f[7], 10) || 0, hdop: parseFloat(f[8]), alt: parseFloat(f[9]), age: parseFloat(f[13]), valid: q > 0 && isFinite(lat) && isFinite(lon) };
    }
    if (type === 'GNS') {
      var q2 = qFromMode(f[6]), lat2 = dm(f[2], f[3]), lon2 = dm(f[4], f[5]);
      return { type: 'GGA', q: q2, lat: lat2, lon: lon2, sats: parseInt(f[7], 10) || 0, hdop: parseFloat(f[8]), alt: parseFloat(f[9]), age: parseFloat(f[11]), valid: q2 > 0 && isFinite(lat2) && isFinite(lon2), fromGNS: true };
    }
    if (type === 'RMC') return { type: 'RMC', valid: f[2] === 'A', speedKn: parseFloat(f[7]), course: parseFloat(f[8]) };
    if (type === 'GST') return { type: 'GST', sdlat: parseFloat(f[6]), sdlon: parseFloat(f[7]) };
    return { type: 'OTHER', id: id };
  };

  // Assemble des morceaux de texte en lignes complètes
  N.createFeed = function () {
    var buf = '';
    return {
      push: function (txt) {
        buf += txt; if (buf.length > 8192) buf = buf.slice(-2048);
        var out = [], i;
        while ((i = buf.indexOf('\n')) >= 0) {
          var ln = buf.slice(0, i); buf = buf.slice(i + 1);
          var r = N.parse(ln); if (r) out.push(r);
        }
        return out;
      }
    };
  };

  // Précision horizontale (m) : GST si récente, sinon estimation selon le type de fix
  N.accuracy = function (gga, gst, nowMs) {
    if (gst && nowMs - gst.at < 3000 && isFinite(gst.sdlat) && isFinite(gst.sdlon)) {
      return { acc: Math.sqrt(gst.sdlat * gst.sdlat + gst.sdlon * gst.sdlon), est: false };
    }
    var a = { 4: 0.03, 5: 0.4, 2: 1.5 }[gga.q];
    if (a === undefined) a = Math.max(2, (isFinite(gga.hdop) ? gga.hdop : 1.5) * 2.5);
    return { acc: a, est: true };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = N;
  root.Nmea = N;
})(typeof window !== 'undefined' ? window : (typeof self !== 'undefined' ? self : globalThis));
