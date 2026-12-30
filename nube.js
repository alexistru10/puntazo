// Puntazo: subida de clips a internet (Supabase Storage).
// Se activa solo si existe el archivo "puntazo-config.txt" con la dirección y la clave del proyecto.
// La clave secreta se queda en esta computadora: nunca se sube a GitHub ni a la página pública.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const BUCKET = 'clips';
// Máximo de días que un clip sigue en internet. DIAS_EN_INTERNET puede bajarlo, pero no subirlo:
// las configuraciones ya instaladas traen un 7 de cuando ese era el límite.
const MAX_DIAS = 2;
// Los vídeos se suben por trozos: si se corta internet, se sigue desde el último trozo y no desde cero.
const TROZO = 6 * 1024 * 1024;   // Supabase exige exactamente 6 MB
const SIN_RESPUESTA = Number(process.env.PUNTAZO_ESPERA_RED) || 45000;
const ESPERAS = (process.env.PUNTAZO_REINTENTOS || '3000,6000,12000,30000,60000').split(',').map(Number);

// Lee puntazo-config.txt. Devuelve {error} con el motivo en palabras sencillas si algo falta.
function readConfig(file) {
  const cfg = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { error: 'no existe el archivo puntazo-config.txt' }; }
  text = text.replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = /^\s*([A-Za-z_]+)\s*[=:]\s*(.*?)\s*$/.exec(line);
    if (m) cfg[m[1].toUpperCase()] = m[2].replace(/^["'<]+|["'>]+$/g, '').trim();
  }
  const rawUrl = cfg.SUPABASE_URL || '', key = (cfg.SUPABASE_CLAVE || cfg.SUPABASE_SERVICE_KEY || '').replace(/\s+/g, '');
  if (!rawUrl || /PEGA_AQUI/.test(rawUrl)) return { error: 'falta pegar la Project URL en puntazo-config.txt' };
  if (!key || /PEGA_AQUI/.test(key)) return { error: 'falta pegar la clave service_role en puntazo-config.txt' };
  let url;
  try { url = new URL(/^https?:\/\//.test(rawUrl) ? rawUrl : 'https://' + rawUrl).origin; } catch (e) { return { error: 'la Project URL no parece una dirección (debe ser como https://xxxx.supabase.co)' }; }
  if (key.length < 30) return { error: 'la clave parece incompleta: copia la clave service_role entera' };
  if (/^sb_publishable_/.test(key) || /anon/i.test(Buffer.from((key.split('.')[1] || ''), 'base64').toString('utf8'))) {
    return { error: 'pegaste la clave pública (anon/publishable); hace falta la clave service_role (secreta)' };
  }
  const host = new URL(url).hostname;
  return {
    url, key,
    ref: process.env.PUNTAZO_REF || host.split('.')[0],
    pagina: (cfg.PAGINA || 'https://alexistru10.github.io/puntazo/p/').trim(),
    dias: Number(cfg.DIAS_EN_INTERNET) > 0 ? Math.min(Number(cfg.DIAS_EN_INTERNET), MAX_DIAS) : MAX_DIAS,
  };
}

// Fallo que no es de la conexión: Supabase contestó que no quiere ese archivo o esa petición.
class Rechazo extends Error { constructor(status, msg) { super(msg); this.status = status; } }
// Con estos códigos el problema es del servicio entero (caído, saturado o clave mala), no de un clip concreto.
const esGeneral = e => !(e instanceof Rechazo) || e.status >= 500 || [401, 402, 403, 408, 429].includes(e.status);

function request(cfg, method, urlPath, body, headers = {}, onSent) {
  return new Promise((resolve, reject) => {
    const u = new URL(cfg.url + urlPath);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(u, {
      method,
      agent: false,   // conexión nueva cada vez: reutilizar una que el otro lado ya cerró da "read ECONNRESET"
      // Las claves nuevas (sb_secret_...) van solo en "apikey"; las clásicas (JWT) también en Authorization.
      headers: { ...(cfg.key.startsWith('sb_') ? {} : { Authorization: `Bearer ${cfg.key}` }), apikey: cfg.key, ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
      timeout: SIN_RESPUESTA,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('conexión cortada')));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('tiempo agotado')));
    req.on('error', reject);
    if (!body) return req.end();
    // En pedazos pequeños, para saber cuánto va y para que el límite de tiempo cuente solo si no avanza nada.
    const buf = Buffer.from(body);
    let i = 0;
    const seguir = () => {
      while (i < buf.length) {
        const fin = Math.min(i + 65536, buf.length), hayHueco = req.write(buf.subarray(i, fin));
        i = fin;
        if (onSent) onSent(i);
        if (!hayHueco) return req.once('drain', seguir);
      }
      req.end();
    };
    seguir();
  });
}

// "archivos" dice dónde está cada clip en esta computadora: { clip(id), vertical(id), mini(id), info(id), ids() }
function createNube({ root, archivos, log = console.log }) {
  const cfg = readConfig(path.join(root, 'puntazo-config.txt'));
  if (cfg.error) return { error: cfg.error };
  const indexFile = path.join(root, 'clips', 'nube.json');
  let entries = [];
  try { entries = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch (e) {}
  const saveIndex = () => fs.writeFileSync(indexFile, JSON.stringify(entries));

  const pistaUrl = slug => `${cfg.pagina}?c=${encodeURIComponent(cfg.ref)}&p=${encodeURIComponent(slug)}`;
  const clipUrl = (slug, id) => `${pistaUrl(slug)}&id=${encodeURIComponent(id)}`;

  async function ensureBucket() {
    const r = await request(cfg, 'POST', '/storage/v1/bucket', JSON.stringify({ id: BUCKET, name: BUCKET, public: true }), { 'Content-Type': 'application/json' });
    if (r.status === 401 || r.status === 403 || /signature|Invalid Compact JWS|invalid api key|Unauthorized/i.test(r.text)) throw new Rechazo(401, `Supabase no acepta la clave (${r.status}): revisa que sea la service_role completa`);
    if (r.status >= 300 && !/already exists|Duplicate|409/i.test(r.text + r.status)) throw new Rechazo(r.status, `no se pudo preparar el almacén (${r.status}): ${r.text.slice(0, 200)}`);
  }

  async function putFile(objPath, body, type) {
    const r = await request(cfg, 'POST', `/storage/v1/object/${BUCKET}/${objPath}`, body, { 'Content-Type': type, 'x-upsert': 'true', 'cache-control': 'no-cache' });
    if (r.status >= 300) throw new Rechazo(r.status, `subida rechazada (${r.status}): ${r.text.slice(0, 200)}`);
  }

  // index.json de cada pista: lo que lee la página pública para mostrar los clips.
  async function publishIndex(slug) {
    const list = entries.filter(e => e.slug === slug).sort((a, b) => (a.id < b.id ? 1 : -1))
      .map(({ id, pista, club, name, v, m, at }) => ({ id, pista, club, name, at, path: `${slug}/${id}.mp4`, ...(v ? { vertical: `${slug}/${id}_v.mp4` } : {}), ...(m ? { mini: `${slug}/${id}.jpg` } : {}) }));
    // Los que aún esperan en la cola, para que el móvil avise de que faltan.
    const subiendo = [...cola.keys()].filter(id => !entrada(id) && existe(archivos.clip(id)) && archivos.info(id).slug === slug).length;
    await putFile(`${slug}/index.json`, JSON.stringify({ actualizado: new Date().toISOString(), subiendo, clips: list }), 'application/json');
  }

  // Sube un vídeo por trozos (protocolo TUS). "t" guarda por dónde iba, para seguir ahí después de un corte.
  // Devuelve false si lo deja a medias porque "ceder" dice que hay algo más urgente.
  async function putVideo(objPath, file, t, ceder) {
    const fd = await fs.promises.open(file, 'r');
    try {
      const size = t.total = (await fd.stat()).size;
      const TUS = { 'Tus-Resumable': '1.0.0' };
      let offset = 0;
      if (t.ruta) {
        const r = await request(cfg, 'HEAD', t.ruta, null, TUS);
        if (r.status >= 500 || r.status === 429) throw new Rechazo(r.status, `Supabase no responde bien (${r.status})`);
        const o = Number(r.headers['upload-offset']);
        if (r.status < 300 && Number.isInteger(o)) offset = o;
        else t.ruta = '';   // caducó: se empieza de nuevo
      }
      if (!t.ruta) {
        const b64 = x => Buffer.from(x).toString('base64');
        const r = await request(cfg, 'POST', '/storage/v1/upload/resumable', null, {
          ...TUS, 'Upload-Length': String(size), 'Content-Length': '0', 'x-upsert': 'true',
          'Upload-Metadata': `bucketName ${b64(BUCKET)},objectName ${b64(objPath)},contentType ${b64('video/mp4')},cacheControl ${b64('no-cache')}`,
        });
        if (r.status === 201 && r.headers.location) {
          const l = new URL(r.headers.location, cfg.url + '/storage/v1/upload/resumable');
          t.ruta = l.pathname + l.search;
        } else if ([400, 404, 405, 501].includes(r.status)) {
          // Este proyecto no admite subir por trozos: de una sola vez, como antes.
          await putFile(objPath, await fs.promises.readFile(file), 'video/mp4');
          return true;
        } else throw new Rechazo(r.status, `subida rechazada (${r.status}): ${r.text.slice(0, 200)}`);
      }
      t.enviado = offset;
      while (offset < size) {
        if (ceder && ceder()) return false;
        const trozo = Buffer.alloc(Math.min(TROZO, size - offset));
        await fd.read(trozo, 0, trozo.length, offset);
        const base = offset;
        const r = await request(cfg, 'PATCH', t.ruta, trozo, { ...TUS, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' }, n => { t.enviado = base + n; });
        if (r.status >= 300) {
          if (r.status < 500 && r.status !== 429) t.ruta = '';
          throw new Rechazo(r.status, `subida rechazada (${r.status}): ${r.text.slice(0, 200)}`);
        }
        const o = Number(r.headers['upload-offset']);
        if (!(o > offset)) { t.ruta = ''; throw new Error('Supabase no confirmó lo subido'); }
        offset = t.enviado = o;
      }
      t.ruta = '';
      return true;
    } finally { await fd.close(); }
  }

  // ---------- Cola de subidas: una a la vez, y se reintenta hasta que salga ----------
  // Lo pendiente se deduce de la carpeta clips y de nube.json, así que sobrevive a cerrar Puntazo.
  const cola = new Map();   // id -> { t, tv, intentos, desde, error }
  const status = { ok: false, msg: 'conectando…' };
  const entrada = id => entries.find(e => e.id === id);
  const existe = f => { try { return fs.statSync(f).size > 0; } catch (e) { return false; } };
  // En internet de verdad: el vídeo subido y apuntado en la lista que lee la página pública.
  const enInternet = id => { const e = entrada(id); return !!e && e.pub !== false; };
  const faltaVertical = id => { const e = entrada(id); return !!e && !e.v && existe(archivos.vertical(id)); };
  const faltaMini = id => { const e = entrada(id); return !!e && !e.m && !sinMini.has(id) && existe(archivos.mini(id)); };
  const sinMini = new Set();   // miniaturas rechazadas: no se insiste
  const vencido = id => {
    const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(id);
    return !m || new Date(m[1], m[2] - 1, m[3], m[4], m[5], m[6]).getTime() < Date.now() - cfg.dias * 864e5;
  };

  // Primero los clips normales (hay jugadores esperando el QR), después las miniaturas que falten y al final los verticales. El más nuevo, antes.
  function siguiente() {
    const listos = [...cola.keys()].filter(id => cola.get(id).desde <= Date.now()).sort().reverse();
    return listos.find(id => !enInternet(id)) || listos.find(faltaMini) || listos[0];
  }
  const hayUrgente = () => { const id = siguiente(); return !!id && !enInternet(id); };

  // La miniatura es un extra: si Supabase la rechaza, el clip sale sin ella.
  async function subirMini(e) {
    if (!faltaMini(e.id)) return;
    try { await putFile(`${e.slug}/${e.id}.jpg`, await fs.promises.readFile(archivos.mini(e.id)), 'image/jpeg'); e.m = true; }
    catch (err) { if (esGeneral(err)) throw err; sinMini.add(e.id); }
  }

  async function subir(id) {
    const x = cola.get(id), info = archivos.info(id);
    if (!enInternet(id)) {
      let e = entrada(id);
      if (!e) {
        if (!existe(archivos.clip(id))) { cola.delete(id); return; }   // ya se borró de la computadora
        await putVideo(`${info.slug}/${id}.mp4`, archivos.clip(id), x.t);
        e = { id, slug: info.slug, pista: info.pista, club: info.club, name: info.name, at: Date.now(), pub: false };
        entries.push(e); saveIndex();
      }
      await subirMini(e);
      await publishIndex(e.slug);
      delete e.pub; saveIndex();
      log(`  Subido a internet: ${clipUrl(e.slug, id)}`);
    } else if (faltaMini(id)) {
      const e = entrada(id);
      await subirMini(e);
      if (e.m) { try { await publishIndex(e.slug); } catch (err) { delete e.m; throw err; } saveIndex(); }
    } else if (faltaVertical(id)) {
      const e = entrada(id);
      if (!await putVideo(`${e.slug}/${id}_v.mp4`, archivos.vertical(id), x.tv, hayUrgente)) return;
      e.v = true;
      try { await publishIndex(e.slug); } catch (err) { delete e.v; throw err; }
      saveIndex();
      log('  Versión vertical subida a internet.');
    }
    x.intentos = 0; x.error = '';
    if (enInternet(id) && !faltaVertical(id) && !faltaMini(id)) cola.delete(id);
  }

  let despertar = () => {}, preparado = false, fallos = 0, limpiar = false, revisado = 0;
  const dormir = ms => new Promise(res => { const t = setTimeout(res, ms); despertar = () => { clearTimeout(t); res(); }; });
  const conectado = () => {
    if (!status.ok) log('  Internet: conectado. Los QR funcionan desde cualquier sitio.');
    fallos = 0; revisado = Date.now(); status.ok = true; status.msg = 'conectado';
  };

  function encolar(id) {
    if (!cola.has(id)) cola.set(id, { t: {}, tv: {}, intentos: 0, desde: 0, error: '' });
    if (status.ok) despertar();   // sin conexión se respeta la espera entre reintentos
  }

  async function trabajar() {
    for (;;) {
      let id;
      try {
        if (!preparado) { await ensureBucket(); preparado = true; conectado(); }
        id = siguiente();
        if (id) { await subir(id); conectado(); }
        else if (limpiar) {
          limpiar = false;
          try { await cleanOld(); } catch (e) { if (esGeneral(e)) throw e; log(`  Internet: no se pudo borrar lo viejo (${e.message})`); }
          conectado();
        }
        // Sin nada que subir, se comprueba la conexión cada minuto para que el aviso de la pantalla sea cierto.
        else if (!status.ok || Date.now() - revisado >= 60000) {
          const r = await request(cfg, 'GET', `/storage/v1/bucket/${BUCKET}`);
          if (r.status >= 300) throw new Rechazo(r.status >= 500 ? r.status : 401, `Supabase respondió ${r.status}`);
          conectado();
        } else await dormir(Math.max(200, Math.min(60000 - (Date.now() - revisado), ...[...cola.values()].map(x => x.desde - Date.now()))));
      } catch (e) {
        const x = id && cola.get(id);
        if (x) { x.intentos++; x.error = e.message; }
        if (x && !esGeneral(e)) {   // solo falla este clip: se aparta un rato y se sigue con los demás
          x.desde = Date.now() + ESPERAS[Math.min(x.intentos, ESPERAS.length) - 1];
          log(`  No se pudo subir el clip ${id} (${e.message}). Se volverá a intentar.`);
          continue;
        }
        const espera = ESPERAS[Math.min(fallos++, ESPERAS.length - 1)];
        status.ok = false; status.msg = e.message;
        log(`  Internet: se cortó (${e.message}). Se vuelve a intentar en ${Math.round(espera / 1000)} s.`);
        await dormir(espera);
      }
    }
  }

  function empezar() {
    for (const id of archivos.ids()) if (!vencido(id) && (!enInternet(id) || faltaVertical(id) || faltaMini(id))) encolar(id);
    if (cola.size) log(`  Internet: ${cola.size} clips pendientes de subir.`);
    limpiar = true;
    setInterval(() => { limpiar = true; despertar(); }, 60 * 60e3);
    trabajar();
  }

  // Cómo va un clip, para la pantalla.
  function estado(id) {
    const e = entrada(id);
    if (e && e.pub !== false) return { estado: 'lista', url: clipUrl(e.slug, id) };
    const x = cola.get(id);
    if (!x) return { estado: 'no' };
    return { estado: 'pendiente', pct: x.t.total ? Math.min(99, Math.floor((x.t.enviado || 0) / x.t.total * 100)) : 0, fallo: x.intentos > 0 || !status.ok };
  }
  const info = () => ({ ...status, pendientes: [...cola.keys()].filter(id => !enInternet(id)).length });

  async function removeFiles(paths) {
    for (let i = 0; i < paths.length; i += 100) {
      const r = await request(cfg, 'DELETE', `/storage/v1/object/${BUCKET}`, JSON.stringify({ prefixes: paths.slice(i, i + 100) }), { 'Content-Type': 'application/json' });
      if (r.status >= 300) throw new Rechazo(r.status, `borrado rechazado (${r.status})`);
    }
  }

  async function listFolder(prefix) {
    const all = [];
    for (;;) {
      const r = await request(cfg, 'POST', `/storage/v1/object/list/${BUCKET}`, JSON.stringify({ prefix, limit: 1000, offset: all.length, sortBy: { column: 'name', order: 'asc' } }), { 'Content-Type': 'application/json' });
      if (r.status >= 300) throw new Rechazo(r.status, `no se pudo ver la lista de clips (${r.status})`);
      const page = JSON.parse(r.text);
      all.push(...page);
      if (page.length < 1000) return all;
    }
  }

  // Clips vencidos que esta computadora no tiene apuntados (por ejemplo, subidos desde otra laptop).
  async function cleanUnknown(limit) {
    let total = 0;
    for (const { name: slug } of (await listFolder('')).filter(f => !f.id && /^[a-z0-9-]{1,40}$/.test(f.name))) {
      const names = (await listFolder(slug))
        .filter(f => /^\d{8}-\d{6}-\d{3}(_v\.mp4|\.mp4|\.jpg)$/.test(f.name) && Date.parse(f.created_at) < limit)
        .map(f => f.name);
      if (!names.length) continue;
      await removeFiles(names.map(n => `${slug}/${n}`));
      const gone = new Set(names);
      total += names.filter(n => /\d\.mp4$/.test(n)).length;
      const r = await request(cfg, 'GET', `/storage/v1/object/${BUCKET}/${slug}/index.json`);
      if (r.status >= 300) continue;
      const index = JSON.parse(r.text);
      index.clips = (index.clips || []).filter(c => !gone.has(`${c.id}.mp4`));
      await putFile(`${slug}/index.json`, JSON.stringify(index), 'application/json');
    }
    if (total) log(`  Internet: borrados ${total} clips de más de ${cfg.dias} días subidos desde otra computadora.`);
  }

  async function cleanOld() {
    const limit = Date.now() - cfg.dias * 864e5;
    await cleanKnown(limit);
    await cleanUnknown(limit);
  }

  async function cleanKnown(limit) {
    const old = entries.filter(e => e.at < limit);
    if (!old.length) return;
    await removeFiles(old.flatMap(e => [`${e.slug}/${e.id}.mp4`, ...(e.v ? [`${e.slug}/${e.id}_v.mp4`] : []), ...(e.m ? [`${e.slug}/${e.id}.jpg`] : [])]));
    entries = entries.filter(e => e.at >= limit);
    saveIndex();
    for (const slug of new Set(old.map(e => e.slug))) await publishIndex(slug);
    log(`  Internet: borrados ${old.length} clips de más de ${cfg.dias} días.`);
  }

  return { cfg, empezar, encolar, estado, info, pistaUrl };
}

module.exports = { createNube };
