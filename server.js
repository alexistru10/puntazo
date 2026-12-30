// Puntazo: pequeño servidor para compartir los clips por la WiFi.
// Uso: node server.js  (o doble clic en "Iniciar Puntazo.bat")
// No necesita instalar nada más que Node.js.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 8080;
const ROOT = __dirname;
const CLIPS = path.join(ROOT, 'clips');
const MAX_BYTES = 300 * 1024 * 1024;
fs.mkdirSync(CLIPS, { recursive: true });
const camara = require('./camara').createCamara({ root: ROOT });   // cámara IP (de red)
const registro = require('./registro').createRegistro({ root: ROOT, clips: CLIPS });   // contador, espacio y limpieza

// La IP de esta computadora en la WiFi (evita adaptadores virtuales).
function lanIPs() {
  const bad = /virtual|vmware|vbox|hyper-v|vethernet|loopback|bluetooth|nox|tap|tun|wsl|docker/i;
  const good = /wi-?fi|wlan|wireless|ethernet|en0|eth0|wlp|enp/i;
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || a.address.startsWith('169.254')) continue;
      out.push({ name, ip: a.address, score: (good.test(name) ? 2 : 0) - (bad.test(name) ? 3 : 0) + (a.address.startsWith('192.168.56.') ? -2 : 0) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
const IP = process.env.PUNTAZO_IP || (lanIPs()[0] || { ip: 'localhost' }).ip;
const BASE = `http://${IP}:${PORT}`;

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const validId = id => /^[0-9]{8}-[0-9]{6}-[0-9]{3}$/.test(id);
const fileOf = id => path.join(CLIPS, `puntazo_${id}.mp4`);
const infoOf = id => path.join(CLIPS, `puntazo_${id}.json`);
const vertOf = id => path.join(CLIPS, `puntazo_${id}_v.mp4`);
const miniOf = id => path.join(CLIPS, `puntazo_${id}.jpg`);   // miniatura
const vertName = id => nameOf(id).replace(/\.mp4$/i, '') + ' (vertical).mp4';
// Nombre bonito para la descarga (lo manda la app; si no, uno por defecto).
function infoRead(id) {
  try { return JSON.parse(fs.readFileSync(infoOf(id), 'utf8')) || {}; } catch (e) { return {}; }
}
function nameOf(id) { return infoRead(id).name || `puntazo_${id}.mp4`; }
// "Pista 1" -> "pista-1" (para la dirección fija del QR de cada pista)
function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'pista';
}
function plain(raw, max) {
  let n = '';
  try { n = decodeURIComponent(String(raw || '')); } catch (e) {}
  return n.replace(/[\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function cleanName(raw) {
  let n = '';
  try { n = decodeURIComponent(String(raw || '')); } catch (e) {}
  n = n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!n) return '';
  return /\.mp4$/i.test(n) ? n : n + '.mp4';
}
function disposition(name) {
  const ascii = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function newId() {
  const d = new Date(), p = (n, l = 2) => String(n).padStart(l, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

function send(res, code, type, body, extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}

// Estructura común de las páginas para el móvil.
function layout(title, body) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
:root{--bg:#06141f;--panel:#0c2233;--line:#1b3b54;--ink:#f4f8fc;--soft:#8fb0c9;--ball:#dff23a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:640px;margin:0 auto;padding:16px 16px 40px}
.brand{display:inline-block;background:var(--ball);color:#0b1a00;font:italic 800 26px/1 Impact,'Arial Narrow',sans-serif;padding:10px 26px 10px 14px;clip-path:polygon(0 0,100% 0,calc(100% - 12px) 100%,0 100%);letter-spacing:.5px}
h1{font-size:28px;line-height:1.1;margin:18px 0 4px}h2{font-size:20px;margin:28px 0 10px}p{color:var(--soft);margin:0 0 14px}
video{width:100%;border-radius:12px;background:#000;display:block}
a.dl,button.dl{display:block;width:100%;text-align:center;background:var(--ball);color:#0b1a00;font:800 20px system-ui,sans-serif;text-decoration:none;padding:16px;border-radius:12px;margin:16px 0 10px;border:0}
a.sec{display:block;text-align:center;color:var(--ink);border:1px solid var(--line);border-radius:12px;padding:12px;text-decoration:none;font-weight:600}
.tip{font-size:14px}
ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
li a{display:flex;justify-content:space-between;align-items:center;gap:12px;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;color:var(--ink);text-decoration:none}
li img{width:112px;aspect-ratio:16/9;object-fit:cover;border-radius:8px;background:#000}
li b{font-size:22px;font-variant-numeric:tabular-nums}li span{color:var(--ball);font-weight:700}
.empty{background:var(--panel);border-radius:12px;padding:22px;text-align:center;color:var(--soft)}
</style></head><body><main>
<div class="brand">PUNTAZO</div>
${body}
</main></body></html>`;
}
const IOS_TIP = '<p class="tip">En iPhone: pulsa Descargar, abre la flecha azul de descargas, toca el vídeo y luego Compartir → Guardar vídeo.</p>';
const hora = id => `${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}`;
const fecha = id => `${id.slice(6, 8)}/${id.slice(4, 6)}/${id.slice(0, 4)}`;

// Página de un clip (la del QR que sale al guardar).
function phonePage(id) {
  const info = infoRead(id), slug = info.slug;
  return layout('Tu puntazo', `
<h1>¡Aquí está tu puntazo!</h1>
<p>${esc([info.pista, `${fecha(id)} · ${hora(id)}`].filter(Boolean).join(' · '))}</p>
<video src="/v/${esc(id)}" controls playsinline preload="metadata"></video>
<a class="dl" href="/v/${esc(id)}?dl=1" download="${esc(nameOf(id))}">Descargar vídeo</a>
${fs.existsSync(vertOf(id)) ? `<a class="sec" href="/v/${esc(id)}?dl=1&vertical=1" download="${esc(vertName(id))}">Descargar para Instagram / TikTok</a>` : ''}
${IOS_TIP}
${slug ? `<a class="sec" href="/p/${esc(slug)}">Ver todos los clips de hoy de ${esc(info.pista || 'esta cancha')}</a>` : ''}`);
}

// ids de los clips que hay en la carpeta
function clipIds() {
  let files = [];
  try { files = fs.readdirSync(CLIPS); } catch (e) {}
  return files.map(f => (/^puntazo_([0-9]{8}-[0-9]{6}-[0-9]{3})\.mp4$/.exec(f) || [])[1]).filter(Boolean);
}
const nubeOrError = require('./nube').createNube({ root: ROOT, archivos: {
  clip: fileOf, vertical: vertOf, mini: miniOf, ids: clipIds,
  info: id => { const i = infoRead(id); return { ...i, slug: i.slug || slugify(i.pista) }; },
} });
const nube = nubeOrError.error ? null : nubeOrError;   // null si no hay internet configurado
const nubeStatus = () => nube ? nube.info() : { ok: false, msg: nubeOrError.error };

// Clips de hoy de una pista (la del QR fijo impreso en cada pista).
function clipsOfToday(slug) {
  const t = new Date(), p = n => String(n).padStart(2, '0');
  const today = `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}`;
  return clipIds()
    .filter(id => id.startsWith(today) && infoRead(id).slug === slug)
    .sort().reverse().slice(0, 40);
}
function pistaPage(slug) {
  const ids = clipsOfToday(slug);
  const pista = ids.length ? infoRead(ids[0]).pista : slug.replace(/-/g, ' ');
  if (!ids.length) {
    return layout('Puntazos de hoy', `
<h1>Puntazos de hoy</h1><p>${esc(pista)}</p>
<div class="empty">Todavía no hay clips hoy en esta cancha.<br>Cuando pulséis el botón, aparecerán aquí.</div>
<button class="dl" onclick="location.reload()">Actualizar</button>`);
  }
  const [last, ...rest] = ids;
  return layout('Puntazos de hoy', `
<h1>Puntazos de hoy</h1><p>${esc(pista)} · ${ids.length} clip${ids.length > 1 ? 's' : ''}</p>
<h2>Último · ${hora(last)}</h2>
<video src="/v/${last}" controls playsinline preload="metadata"></video>
<a class="dl" href="/v/${last}?dl=1" download="${esc(nameOf(last))}">Descargar vídeo</a>
${IOS_TIP}
${rest.length ? `<h2>Anteriores</h2><ul>${rest.map(id => `<li><a href="/c/${id}">${fs.existsSync(miniOf(id)) ? `<img src="/m/${id}" alt="">` : ''}<b>${hora(id)}</b><span>Ver y descargar</span></a></li>`).join('')}</ul>` : ''}
<button class="dl" onclick="location.reload()">Actualizar</button>`);
}

// Envía el vídeo con soporte de "Range" (el iPhone lo necesita para reproducir).
function sendVideo(req, res, id, download, vertical) {
  const file = vertical ? vertOf(id) : fileOf(id);
  fs.stat(file, (err, st) => {
    if (err) return send(res, 404, 'text/plain; charset=utf-8', 'Clip no encontrado');
    const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' };
    if (download) headers['Content-Disposition'] = disposition(vertical ? vertName(id) : nameOf(id));
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : st.size - Number(m[2]);
      let end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start < 0) start = 0;
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': st.size });
      fs.createReadStream(file).pipe(res);
    }
  });
}

const enCurso = new Set();
function saveClip(req, res) {
  let id = newId();
  while (enCurso.has(id) || fs.existsSync(fileOf(id))) id = newId();   // dos canchas pueden guardar en el mismo instante
  enCurso.add(id); res.on('close', () => enCurso.delete(id));
  const tmp = fileOf(id) + '.part';
  const niceName = cleanName(req.headers['x-puntazo-name']);
  const pista = plain(req.headers['x-puntazo-pista'], 40), club = plain(req.headers['x-puntazo-club'], 60);
  const out = fs.createWriteStream(tmp);
  let size = 0, failed = false;
  req.on('data', chunk => {
    size += chunk.length;
    if (size > MAX_BYTES && !failed) { failed = true; out.destroy(); fs.unlink(tmp, () => {}); send(res, 413, 'application/json', '{"error":"too big"}'); req.destroy(); }
  });
  req.pipe(out);
  out.on('finish', () => {
    if (failed) return;
    fs.rename(tmp, fileOf(id), err => {
      if (err) return send(res, 500, 'application/json', '{"error":"save"}');
      fs.writeFileSync(infoOf(id), JSON.stringify({ name: niceName, pista, club, slug: slugify(pista) }));
      registro.contar(id, { pista, slug: slugify(pista) });
      console.log(`Clip guardado${pista ? ` (${pista})` : ''}: clips/puntazo_${id}.mp4 (${(size / 1e6).toFixed(1)} MB)`);
      const local = `${BASE}/c/${id}`;
      // La subida a internet sigue sola en segundo plano; la app pregunta cómo va en /api/nube.
      if (nube) nube.encolar(id);
      send(res, 200, 'application/json', JSON.stringify({ id, url: local, nube: false, pendiente: !!nube }));
    });
  });
  out.on('error', () => { if (!failed) { failed = true; send(res, 500, 'application/json', '{"error":"save"}'); } });
}

// Versión vertical (Instagram/TikTok) que la app prepara después de guardar el clip.
function saveVertical(req, res, id) {
  const tmp = vertOf(id) + '.part', out = fs.createWriteStream(tmp);
  let size = 0, failed = false;
  req.on('data', c => { size += c.length; if (size > MAX_BYTES && !failed) { failed = true; out.destroy(); fs.unlink(tmp, () => {}); send(res, 413, 'application/json', '{}'); req.destroy(); } });
  req.pipe(out);
  out.on('finish', () => {
    if (failed) return;
    fs.rename(tmp, vertOf(id), err => {
      if (err) return send(res, 500, 'application/json', '{}');
      console.log(`  Versión vertical lista: clips/puntazo_${id}_v.mp4`);
      if (nube) nube.encolar(id);
      send(res, 200, 'application/json', '{"ok":true}');
    });
  });
}

// Miniatura (JPEG pequeño) que la app saca de cada clip, para la lista del móvil.
function saveMini(req, res, id) {
  const partes = [];
  let size = 0;
  req.on('data', c => { size += c.length; if (size > 300e3) { partes.length = 0; if (!res.headersSent) send(res, 413, 'application/json', '{}'); return req.destroy(); } partes.push(c); });
  req.on('end', () => {
    const b = Buffer.concat(partes);
    if (b[0] !== 0xff || b[1] !== 0xd8) return send(res, 400, 'application/json', '{}');
    fs.writeFile(miniOf(id), b, err => {
      if (err) return send(res, 500, 'application/json', '{}');
      if (nube) nube.encolar(id);
      send(res, 200, 'application/json', '{"ok":true}');
    });
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    return fs.readFile(path.join(ROOT, 'index.html'), (err, buf) => err ? send(res, 500, 'text/plain', 'Falta index.html') : send(res, 200, 'text/html; charset=utf-8', buf));
  }
  if (camara.atender(req, res, url)) return;
  if (registro.atender(req, res, url, camara.permitido)) return;
  if (req.method === 'GET' && p === '/api/info') return send(res, 200, 'application/json', JSON.stringify({ base: BASE, nube: nubeStatus() }));
  // Cómo va la subida de unos clips: { id: { estado: 'lista' | 'pendiente' | 'no', url, pct, fallo } }
  if (req.method === 'GET' && p === '/api/nube') {
    const ids = (url.searchParams.get('ids') || '').split(',').filter(validId).slice(0, 200);
    return send(res, 200, 'application/json', JSON.stringify(Object.fromEntries(ids.map(id => [id, nube ? nube.estado(id) : { estado: 'no' }]))));
  }
  if (req.method === 'POST' && p === '/api/clips') return saveClip(req, res);
  if (req.method === 'GET' && p === '/api/pista-url') {
    const slug = slugify(url.searchParams.get('pista'));
    return send(res, 200, 'application/json', JSON.stringify({ url: nube ? nube.pistaUrl(slug) : `${BASE}/p/${slug}`, nube: !!nube }));
  }
  let m;
  if (req.method === 'GET' && (m = /^\/c\/([\w-]+)$/.exec(p)) && validId(m[1])) {
    if (!fs.existsSync(fileOf(m[1]))) return send(res, 404, 'text/html; charset=utf-8', '<h1>Este clip ya no existe</h1>');
    return send(res, 200, 'text/html; charset=utf-8', phonePage(m[1]));
  }
  if (req.method === 'GET' && (m = /^\/p\/([a-z0-9-]{1,40})$/.exec(p))) return send(res, 200, 'text/html; charset=utf-8', pistaPage(m[1]));
  if (req.method === 'GET' && (m = /^\/v\/([\w-]+)$/.exec(p)) && validId(m[1])) return sendVideo(req, res, m[1], url.searchParams.has('dl'), url.searchParams.has('vertical'));
  if (req.method === 'POST' && (m = /^\/api\/clips\/([\w-]+)\/vertical$/.exec(p)) && validId(m[1]) && fs.existsSync(fileOf(m[1]))) return saveVertical(req, res, m[1]);
  if (req.method === 'POST' && (m = /^\/api\/clips\/([\w-]+)\/mini$/.exec(p)) && validId(m[1]) && fs.existsSync(fileOf(m[1]))) return saveMini(req, res, m[1]);
  if (req.method === 'GET' && (m = /^\/m\/([\w-]+)$/.exec(p)) && validId(m[1])) {
    return fs.readFile(miniOf(m[1]), (err, b) => err ? send(res, 404, 'text/plain', '') : send(res, 200, 'image/jpeg', b, { 'Cache-Control': 'max-age=86400' }));
  }
  send(res, 404, 'text/plain; charset=utf-8', 'No encontrado');
});

// Limpieza de clips viejos (al arrancar y cada 30 minutos). No borra nada si no se han elegido los días.
const limpiar = () => registro.limpiar().catch(e => console.log(`  No se pudo hacer la limpieza (${e.message}).`));
limpiar();
setInterval(limpiar, 30 * 60e3);
if (nube) nube.empezar();
else console.log(`  Internet: no activado (${nubeStatus().msg}). Los QR solo funcionan en la misma WiFi.`);

// Abre Google Chrome si está instalado; si no, el navegador por defecto.
function openBrowser(url) {
  const cp = require('child_process');
  const env = process.env;
  const chrome = [
    path.join(env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
  if (chrome) cp.spawn(chrome, [url], { detached: true, stdio: 'ignore' }).unref();
  else cp.exec(`start "" ${url}`);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  PUNTAZO funcionando');
  console.log(`  En esta computadora:  http://localhost:${PORT}`);
  console.log(`  Los móviles usarán:   ${BASE}`);
  const others = lanIPs().slice(1).map(x => x.ip);
  if (others.length) console.log(`  (otras IP posibles: ${others.join(', ')})`);
  const dias = registro.dias();
  console.log(dias ? `  Los clips se borran solos a los ${dias} día${dias > 1 ? 's' : ''}.` : '  Los clips no se borran solos (se elige en "Ajustes del club").');
  console.log('  No cierres esta ventana mientras uses Puntazo.');
  console.log('');
  if (process.platform === 'win32' && !process.env.PUNTAZO_NO_OPEN) openBrowser(`http://localhost:${PORT}`);
});
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `El puerto ${PORT} ya está en uso. ¿Puntazo ya está abierto en otra ventana?` : e);
  process.exitCode = 1;
});
