// Puntazo: subida de clips a internet (Supabase Storage).
// Se activa solo si existe el archivo "puntazo-config.txt" con la dirección y la clave del proyecto.
// La clave secreta se queda en esta computadora: nunca se sube a GitHub ni a la página pública.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const BUCKET = 'clips';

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
    dias: Number(cfg.DIAS_EN_INTERNET) || 7,
  };
}

function request(cfg, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(cfg.url + urlPath);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(u, {
      method,
      // Las claves nuevas (sb_secret_...) van solo en "apikey"; las clásicas (JWT) también en Authorization.
      headers: { ...(cfg.key.startsWith('sb_') ? {} : { Authorization: `Bearer ${cfg.key}` }), apikey: cfg.key, ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
      timeout: 120000,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('tiempo agotado')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function createNube({ root, log = console.log }) {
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
    if (r.status === 401 || r.status === 403 || /signature|Invalid Compact JWS|invalid api key|Unauthorized/i.test(r.text)) throw new Error(`Supabase no acepta la clave (${r.status}): revisa que sea la service_role completa`);
    if (r.status >= 300 && !/already exists|Duplicate|409/i.test(r.text + r.status)) throw new Error(`no se pudo preparar el almacén (${r.status}): ${r.text.slice(0, 200)}`);
  }

  async function putFile(objPath, body, type) {
    const r = await request(cfg, 'POST', `/storage/v1/object/${BUCKET}/${objPath}`, body, { 'Content-Type': type, 'x-upsert': 'true', 'cache-control': 'no-cache' });
    if (r.status >= 300) throw new Error(`subida rechazada (${r.status}): ${r.text.slice(0, 200)}`);
  }

  // index.json de cada pista: lo que lee la página pública para mostrar los clips.
  async function publishIndex(slug) {
    const list = entries.filter(e => e.slug === slug).sort((a, b) => (a.id < b.id ? 1 : -1))
      .map(({ id, pista, club, name, v }) => ({ id, pista, club, name, path: `${slug}/${id}.mp4`, ...(v ? { vertical: `${slug}/${id}_v.mp4` } : {}) }));
    await putFile(`${slug}/index.json`, JSON.stringify({ actualizado: new Date().toISOString(), clips: list }), 'application/json');
  }

  async function upload(id, file, info) {
    const slug = info.slug;
    await putFile(`${slug}/${id}.mp4`, fs.readFileSync(file), 'video/mp4');
    entries.push({ id, slug, pista: info.pista, club: info.club, name: info.name, at: Date.now() });
    saveIndex();
    await publishIndex(slug);
    return clipUrl(slug, id);
  }

  async function uploadVertical(id, file, info) {
    const e = entries.find(x => x.id === id);
    if (!e) throw new Error('el clip normal aún no está en internet');
    await putFile(`${e.slug}/${id}_v.mp4`, fs.readFileSync(file), 'video/mp4');
    e.v = true; saveIndex();
    await publishIndex(e.slug);
  }

  async function cleanOld() {
    const limit = Date.now() - cfg.dias * 864e5;
    const old = entries.filter(e => e.at < limit);
    if (!old.length) return;
    const r = await request(cfg, 'DELETE', `/storage/v1/object/${BUCKET}`, JSON.stringify({ prefixes: old.flatMap(e => [`${e.slug}/${e.id}.mp4`, ...(e.v ? [`${e.slug}/${e.id}_v.mp4`] : [])]) }), { 'Content-Type': 'application/json' });
    if (r.status >= 300) throw new Error(`borrado rechazado (${r.status})`);
    entries = entries.filter(e => e.at >= limit);
    saveIndex();
    for (const slug of new Set(old.map(e => e.slug))) await publishIndex(slug);
    log(`  Internet: borrados ${old.length} clips de más de ${cfg.dias} días.`);
  }

  return { cfg, ensureBucket, upload, uploadVertical, cleanOld, pistaUrl, status: { ok: false, msg: 'conectando…' } };
}

module.exports = { createNube };
