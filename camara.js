// Puntazo: cámara IP (de red). Busca la cámara, prueba el usuario y la contraseña,
// y pasa su vídeo a la página usando FFmpeg.
// La contraseña se guarda solo en esta computadora (camara.json): nunca va a GitHub ni a la página.
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const dgram = require('dgram');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

// FFmpeg 6.1.1 para Windows (compilación de gyan.dev publicada por ffmpeg-static). Se descarga una sola vez.
const FFMPEG_WIN = {
  url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-win32-x64.gz',
  gzBytes: 29581307,
  sha256: '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
};
const SIN_DATOS_MS = 15000;   // si la cámara no manda nada en este tiempo, se corta y se reintenta

// Direcciones de vídeo de las marcas más comunes (calidad alta).
const RUTAS = [
  '/Streaming/Channels/101',                  // Hikvision, HiLook, Ezviz
  '/cam/realmonitor?channel=1&subtype=0',     // Dahua, Imou, Amcrest
  '/h264Preview_01_main', '/Preview_01_main', // Reolink
  '/stream1',                                 // TP-Link Tapo y VIGI
  '/media/video1',                            // Uniview
  '/axis-media/media.amp',                    // Axis
  '/videoMain',                               // Foscam
  '/live/ch00_0', '/live/ch0', '/11', '/onvif1', '/ch0_0.h264', '/live', '/stream', '/',
];

const md5 = s => crypto.createHash('md5').update(s).digest('hex');

class ErrorCamara extends Error {
  constructor(tipo, msg) { super(msg); this.tipo = tipo; }
}

// ---------- Preguntar a la cámara por RTSP (sin FFmpeg, para probar rápido) ----------
function pedir(sock, texto) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const fin = (f, x) => { sock.off('data', onData); sock.off('error', onError); sock.off('close', onClose); sock.off('timeout', onTime); f(x); };
    const onData = d => {
      buf += d.toString('latin1');
      const h = buf.indexOf('\r\n\r\n');
      if (h < 0) return;
      const largo = Number((/^content-length:\s*(\d+)/im.exec(buf.slice(0, h)) || [])[1] || 0);
      if (buf.length < h + 4 + largo) return;
      fin(resolve, { codigo: Number((/^RTSP\/\d\.\d (\d+)/.exec(buf) || [])[1] || 0), cabecera: buf.slice(0, h), cuerpo: buf.slice(h + 4) });
    };
    const onError = e => fin(reject, e);
    const onClose = () => fin(reject, new Error('conexión cerrada'));
    const onTime = () => { sock.destroy(); fin(reject, new Error('tiempo agotado')); };
    sock.on('data', onData); sock.on('error', onError); sock.on('close', onClose); sock.on('timeout', onTime);
    sock.write(texto);
  });
}

function autorizacion(cabecera, usuario, clave, uri) {
  const retos = [...cabecera.matchAll(/^www-authenticate:\s*(.+)$/gim)].map(m => m[1].trim());
  const digest = retos.find(r => /^digest/i.test(r) && !/algorithm="?SHA/i.test(r));
  if (digest) {
    const campo = k => (new RegExp(`(?:^|[\\s,])${k}="?([^",]*)"?`, 'i').exec(digest) || [])[1] || '';
    const realm = campo('realm'), nonce = campo('nonce'), qop = /auth/.test(campo('qop'));
    const a1 = md5(`${usuario}:${realm}:${clave}`), a2 = md5(`DESCRIBE:${uri}`);
    const nc = '00000001', cnonce = crypto.randomBytes(8).toString('hex');
    const response = qop ? md5(`${a1}:${nonce}:${nc}:${cnonce}:auth:${a2}`) : md5(`${a1}:${nonce}:${a2}`);
    return `Digest username="${usuario}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"` + (qop ? `, qop=auth, nc=${nc}, cnonce="${cnonce}"` : '');
  }
  if (retos.some(r => /^basic/i.test(r))) return 'Basic ' + Buffer.from(`${usuario}:${clave}`).toString('base64');
  return null;
}

// Devuelve 'ok', 'clave' (usuario o contraseña mal) o 'ruta' (la dirección de vídeo no existe).
async function describir({ ip, puerto, ruta, usuario, clave }) {
  const uri = `rtsp://${ip}:${puerto}${ruta}`;
  const sock = net.connect({ host: ip, port: puerto });
  sock.setTimeout(6000);
  sock.on('error', () => {});
  const msg = (n, auth) => `DESCRIBE ${uri} RTSP/1.0\r\nCSeq: ${n}\r\nUser-Agent: Puntazo\r\nAccept: application/sdp\r\n${auth ? `Authorization: ${auth}\r\n` : ''}\r\n`;
  try {
    let r = await pedir(sock, msg(1));
    if (r.codigo === 401) {
      if (!usuario) return 'clave';
      const auth = autorizacion(r.cabecera, usuario, clave, uri);
      if (!auth) return 'clave';
      r = await pedir(sock, msg(2, auth));
      if (r.codigo === 401 || r.codigo === 403) return 'clave';
    }
    return r.codigo === 200 && /m=video/i.test(r.cuerpo) ? 'ok' : 'ruta';
  } finally { sock.destroy(); }
}

function puertoAbierto(ip, puerto, ms) {
  return new Promise(res => {
    const s = net.connect({ host: ip, port: puerto });
    const fin = v => { s.destroy(); res(v); };
    s.setTimeout(ms, () => fin(false)); s.on('connect', () => fin(true)); s.on('error', () => fin(false));
  });
}

// "192.168.1.64", "192.168.1.64:8554" o "rtsp://usuario:clave@192.168.1.64:554/ruta"
function leerDireccion(texto) {
  const t = String(texto || '').trim();
  if (!t) throw new ErrorCamara('datos', 'Escribe la dirección de la cámara o pulsa "Buscar cámara".');
  let u;
  try { u = new URL('rtsp://' + t.replace(/^(rtsp|https?):\/\//i, '')); if (!u.hostname) throw new Error(); }
  catch (e) { throw new ErrorCamara('datos', 'Esa dirección no parece correcta. Debe ser algo como 192.168.1.64'); }
  const decodificar = s => { try { return decodeURIComponent(s); } catch (e) { return s; } };
  const ruta = u.pathname + u.search;
  return {
    ip: u.hostname,
    // En http://ip:80 el puerto y la ruta son los de la página web de la cámara, no los del vídeo.
    puerto: /^https?:/i.test(t) ? 554 : Number(u.port) || 554,
    ruta: /^rtsp:/i.test(t) && ruta !== '/' ? ruta : '',
    usuario: decodificar(u.username), clave: decodificar(u.password),
  };
}

// ---------- Buscar cámaras en la red ----------
function redes() {
  const out = [];
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const a of lista || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
  }
  return out;
}

// Las cámaras ONVIF contestan a esta pregunta con su nombre y dirección.
function buscarOnvif(ms) {
  const encontradas = new Map();
  const mensaje = () => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:${crypto.randomUUID()}</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`);
  return Promise.all(redes().map(local => new Promise(res => {
    const s = dgram.createSocket('udp4');
    const fin = () => { try { s.close(); } catch (e) {} res(); };
    s.on('error', fin);
    s.on('message', (m, de) => {
      const t = m.toString('utf8');
      if (!/NetworkVideoTransmitter|onvif/i.test(t)) return;
      const campo = k => { const x = new RegExp(`onvif://www\\.onvif\\.org/${k}/([^\\s<]+)`, 'i').exec(t); try { return x ? decodeURIComponent(x[1]) : ''; } catch (e) { return ''; } };
      encontradas.set(de.address, [...new Set([campo('name'), campo('hardware')])].filter(Boolean).join(' ').slice(0, 60));
    });
    s.bind(0, local, () => {
      const m = mensaje();
      s.send(m, 3702, '239.255.255.250', () => {});
      setTimeout(() => { try { s.send(m, 3702, '239.255.255.250', () => {}); } catch (e) {} }, 500);
      setTimeout(fin, ms);
    });
  }))).then(() => encontradas);
}

async function buscar() {
  const propias = redes(), ips = new Set();
  for (const ip of propias) {
    if (ip.startsWith('169.254.')) continue;   // red sin router: demasiado grande para recorrerla
    const base = ip.replace(/\d+$/, '');
    for (let i = 1; i < 255; i++) if (!propias.includes(base + i)) ips.add(base + i);
  }
  const pendientes = [...ips], conVideo = [];
  const obrero = async () => { let ip; while ((ip = pendientes.shift())) if (await puertoAbierto(ip, 554, 900)) conVideo.push(ip); };
  const [onvif] = await Promise.all([buscarOnvif(3500), ...Array.from({ length: 64 }, obrero)]);
  const todas = new Map(onvif);
  for (const ip of conVideo) if (!todas.has(ip)) todas.set(ip, '');
  return [...todas].map(([ip, nombre]) => ({ ip, nombre }));
}

function createCamara({ root, log = console.log }) {
  const archivo = path.join(root, 'camara.json');
  const ffLocal = path.join(root, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  let camaras = {}, ffmpeg = null, bajando = null;   // camaras: los datos de la cámara IP de cada cancha, por su id
  const motor = { pct: 0 };
  try {
    const j = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    // Antes solo había una cámara: es la de la primera cancha (c1).
    camaras = j.canchas || (j.ip && j.ruta ? { c1: j } : {});
  } catch (e) {}
  const guardar = () => fs.writeFileSync(archivo, JSON.stringify({ canchas: camaras }, null, 2), { mode: 0o600 });
  const validar = id => { if (!/^c[a-z0-9]{1,20}$/.test(id || '')) throw new ErrorCamara('datos', 'No sé de qué cancha es esta cámara. Vuelve a abrir la página.'); return id; };

  // ---------- FFmpeg: el programa que lee la cámara ----------
  const funciona = exe => new Promise(res => {
    const p = spawn(exe, ['-hide_banner', '-version'], { stdio: 'ignore', windowsHide: true });
    p.on('error', () => res(false)); p.on('close', c => res(c === 0));
  });
  async function descargar() {
    if (process.platform !== 'win32' || process.arch === 'ia32') throw new ErrorCamara('motor', 'Falta instalar FFmpeg en esta computadora.');
    log('  Descargando el programa que lee la cámara (30 MB, solo la primera vez)...');
    const tmp = ffLocal + '.part', hash = crypto.createHash('sha256');
    motor.pct = 0;
    try {
      const r = await fetch(process.env.PUNTAZO_FFMPEG_URL || FFMPEG_WIN.url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      let n = 0;
      const contar = new Transform({ transform(c, _, cb) { n += c.length; motor.pct = Math.min(99, Math.floor(n / FFMPEG_WIN.gzBytes * 100)); cb(null, c); } });
      const revisar = new Transform({ transform(c, _, cb) { hash.update(c); cb(null, c); } });
      await pipeline(Readable.fromWeb(r.body), contar, zlib.createGunzip(), revisar, fs.createWriteStream(tmp));
      if (hash.digest('hex') !== FFMPEG_WIN.sha256) throw new Error('el archivo llegó dañado');
      fs.renameSync(tmp, ffLocal);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      log(`  No se pudo descargar (${e.message}).`);
      throw new ErrorCamara('motor', e.code === 'ENOSPC'
        ? 'No hay espacio en el disco para el programa que lee la cámara (necesita unos 100 MB).'
        : 'No se pudo descargar el programa que lee la cámara. Revisa que haya internet y vuelve a probar.');
    }
    if (!await funciona(ffLocal)) throw new ErrorCamara('motor', 'Windows no dejó abrir ffmpeg.exe. Puede que el antivirus lo haya bloqueado.');
    log('  Programa de la cámara listo.');
    return ffLocal;
  }
  async function prepararMotor() {
    if (ffmpeg) return ffmpeg;
    if (!bajando) {
      bajando = (async () => {
        for (const exe of [process.env.PUNTAZO_FFMPEG, fs.existsSync(ffLocal) && ffLocal, 'ffmpeg']) if (exe && await funciona(exe)) return exe;
        return descargar();
      })().then(x => { ffmpeg = x; return x; }).finally(() => { bajando = null; });
    }
    return bajando;
  }

  // ---------- Probar y guardar los datos ----------
  async function probar({ cancha, otras, direccion, usuario, clave }) {
    const id = validar(cancha), cfg = camaras[id], d = leerDireccion(direccion);
    let u = String(usuario || '').trim() || d.usuario, c = String(clave || '') || d.clave;
    // Contraseña en blanco = seguir usando la que ya está guardada para esa misma cámara.
    if (!c && cfg && cfg.ip === d.ip && cfg.usuario === u) c = cfg.clave;
    if (/[\r\n"]/.test(u)) throw new ErrorCamara('datos', 'El usuario tiene un signo que no se puede usar.');
    if (!await puertoAbierto(d.ip, d.puerto, 4000)) {
      throw new ErrorCamara('red', `La cámara no contesta en ${d.ip}. Revisa que esté encendida, conectada al mismo router que esta computadora y con "RTSP" activado.`);
    }
    const rutas = d.ruta ? [d.ruta] : [...new Set([...(cfg && cfg.ip === d.ip ? [cfg.ruta] : []), ...RUTAS])];
    let fallos = 0;
    for (const ruta of rutas) {
      let r;
      try { r = await describir({ ip: d.ip, puerto: d.puerto, ruta, usuario: u, clave: c }); }
      catch (e) { if (++fallos >= 3) throw new ErrorCamara('red', 'La cámara contesta, pero corta la conexión. Apágala, enciéndela y prueba en un minuto.'); continue; }
      // Se para al primer rechazo: muchas cámaras se bloquean tras varios intentos fallidos.
      if (r === 'clave') throw new ErrorCamara('clave', 'El usuario o la contraseña no son correctos. Revísalos antes de volver a probar: tras varios fallos la cámara se bloquea un rato.');
      if (r === 'ok') {
        if ((Array.isArray(otras) ? otras : []).some(o => o !== id && camaras[o] && camaras[o].ip === d.ip && camaras[o].puerto === d.puerto && camaras[o].ruta === ruta)) {
          throw new ErrorCamara('repetida', 'Esa cámara ya la usa otra cancha. Elige otra.');
        }
        camaras[id] = { ip: d.ip, puerto: d.puerto, ruta, usuario: u, clave: c };
        guardar();
        log(`  Cámara IP guardada: ${d.ip}`);
        return;
      }
    }
    throw new ErrorCamara('ruta', d.ruta
      ? 'La cámara contesta, pero esa dirección de vídeo no existe.'
      : 'La cámara contesta, pero no encontré su vídeo. Hace falta la marca y el modelo para saber su dirección.');
  }

  // ---------- Vídeo en directo ----------
  function motivo(texto) {
    if (/\b(401 Unauthorized|403 Forbidden)|authorization failed/i.test(texto)) return 'el usuario o la contraseña no son correctos';
    if (/\b404 |not found/i.test(texto)) return 'la dirección de vídeo ya no existe';
    if (/refused|timed out|unreachable|no route|error number -(138|113|10060|10061)/i.test(texto)) return 'la cámara no contesta';
    return 'se cortó la señal';
  }
  async function video(req, res, cfg, convertir) {
    const fallo = (codigo, msg) => { if (res.headersSent) return res.destroy(); res.writeHead(codigo, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error: msg })); };
    if (!cfg) return fallo(409, 'Falta configurar la cámara IP en "Ajustes de la cancha".');
    let cerrado = false; res.on('close', () => { cerrado = true; });
    let exe;
    try { exe = await prepararMotor(); } catch (e) { return fallo(503, e.message); }
    if (cerrado) return;
    const enc = encodeURIComponent, { ip, puerto, ruta, usuario, clave } = cfg;
    const url = `rtsp://${usuario ? `${enc(usuario)}:${enc(clave)}@` : ''}${ip}:${puerto}${ruta}`;
    const p = spawn(exe, [
      '-hide_banner', '-nostdin', '-loglevel', 'warning',
      '-fflags', 'nobuffer', '-rtsp_transport', 'tcp', '-i', url,
      '-map', '0:v:0', '-map', '0:a:0?',
      ...(convertir
        ? ['-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-crf', '20', '-g', '30']
        : ['-c:v', 'copy']),
      '-c:a', 'aac', '-ar', '48000', '-ac', '1', '-b:a', '96k',
      '-max_interleave_delta', '500000', '-flush_packets', '1',
      '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof+frag_every_frame', 'pipe:1',
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', mudo = false, vigila;
    const cortar = () => { mudo = true; p.kill('SIGKILL'); };
    const despierta = () => { clearTimeout(vigila); vigila = setTimeout(cortar, SIN_DATOS_MS); };
    despierta();
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    p.stdout.on('data', d => {
      despierta();
      if (!res.headersSent) { log('  Cámara IP: recibiendo vídeo.'); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }); }
      if (!res.write(d)) { p.stdout.pause(); res.once('drain', () => p.stdout.resume()); }
    });
    res.on('close', () => p.kill('SIGKILL'));
    p.on('error', e => { clearTimeout(vigila); fallo(503, 'No se pudo abrir el programa que lee la cámara.'); });
    p.on('close', () => {
      clearTimeout(vigila);
      if (cerrado) return;
      const m = mudo ? 'la cámara no contesta' : res.headersSent ? 'se cortó la señal' : motivo(err);
      log(`  Cámara IP: ${m}.`);
      if (res.headersSent) res.end(); else fallo(502, m);
    });
  }

  // Solo la página de Puntazo abierta en esta computadora puede tocar la cámara,
  // no los móviles de la WiFi ni otras páginas web.
  function permitido(req) {
    const desde = req.socket.remoteAddress || '';
    if (!/^(::1|127\.|::ffff:127\.)/.test(desde)) return false;
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host || '')) return false;
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return false;
    return !['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']);
  }
  function cuerpo(req) {
    return new Promise((res, rej) => {
      let t = '';
      req.on('data', d => { t += d; if (t.length > 10000) { rej(new Error('demasiado grande')); req.destroy(); } });
      req.on('end', () => { try { res(JSON.parse(t || '{}')); } catch (e) { rej(e); } });
      req.on('error', rej);
    });
  }

  // Atiende /api/camara... Devuelve true si la petición era para la cámara.
  function atender(req, res, url) {
    if (!/^\/api\/camara(\/|$)/.test(url.pathname)) return false;
    const json = (codigo, o) => { res.writeHead(codigo, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (!permitido(req)) { json(403, { error: 'La cámara solo se maneja desde la computadora de Puntazo (localhost).' }); return true; }
    const que = `${req.method} ${url.pathname}`;
    (async () => {
      const cfg = camaras[url.searchParams.get('cancha')];
      if (que === 'GET /api/camara') return json(200, { lista: !!cfg, ip: cfg ? cfg.ip : '', usuario: cfg ? cfg.usuario : '', descargando: !!bajando, pct: motor.pct });
      if (que === 'GET /api/camara/video') return video(req, res, cfg, url.searchParams.has('convertir'));
      if (que === 'POST /api/camara/buscar') return json(200, { camaras: await buscar() });
      if (que === 'POST /api/camara/probar') { await probar(await cuerpo(req)); await prepararMotor(); return json(200, { ok: true }); }
      if (que === 'POST /api/camara/olvidar') { const id = validar((await cuerpo(req)).cancha); if (camaras[id]) { delete camaras[id]; guardar(); } return json(200, { ok: true }); }
      json(404, { error: 'No encontrado' });
    })().catch(e => { if (!(e instanceof ErrorCamara)) console.error(e); json(e instanceof ErrorCamara ? 400 : 500, { error: e instanceof ErrorCamara ? e.message : 'Algo falló al hablar con la cámara.' }); });
    return true;
  }

  return { atender, permitido };
}

module.exports = { createCamara, leerDireccion };
