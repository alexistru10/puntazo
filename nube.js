// Puntazo: subida de clips a internet (Supabase Storage).
// Se activa solo si existe el archivo "puntazo-config.txt" con la dirección y la clave del proyecto.
// La clave secreta se queda en esta computadora: nunca se sube a GitHub ni a la página pública.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const BUCKET = 'clips';

function readConfig(file) {
  const cfg = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) cfg[m[1]] = m[2];
  }
  const url = (cfg.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = cfg.SUPABASE_CLAVE || cfg.SUPABASE_SERVICE_KEY || '';
  if (!/^https?:\/\/[^/]+$/.test(url) || key.length < 20 || /PEGA_AQUI/.test(url + key)) return null;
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
      headers: { Authorization: `Bearer ${cfg.key}`, apikey: cfg.key, ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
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
  if (!cfg) return null;
  const indexFile = path.join(root, 'clips', 'nube.json');
  let entries = [];
  try { entries = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch (e) {}
  const saveIndex = () => fs.writeFileSync(indexFile, JSON.stringify(entries));

  const pistaUrl = slug => `${cfg.pagina}?c=${encodeURIComponent(cfg.ref)}&p=${encodeURIComponent(slug)}`;
  const clipUrl = (slug, id) => `${pistaUrl(slug)}&id=${encodeURIComponent(id)}`;

  async function ensureBucket() {
    const r = await request(cfg, 'POST', '/storage/v1/bucket', JSON.stringify({ id: BUCKET, name: BUCKET, public: true }), { 'Content-Type': 'application/json' });
    if (r.status >= 300 && !/already exists|Duplicate|409/i.test(r.text + r.status)) throw new Error(`no se pudo preparar el almacén (${r.status}): ${r.text.slice(0, 200)}`);
  }

  async function putFile(objPath, body, type) {
    const r = await request(cfg, 'POST', `/storage/v1/object/${BUCKET}/${objPath}`, body, { 'Content-Type': type, 'x-upsert': 'true', 'cache-control': 'no-cache' });
    if (r.status >= 300) throw new Error(`subida rechazada (${r.status}): ${r.text.slice(0, 200)}`);
  }

  // index.json de cada pista: lo que lee la página pública para mostrar los clips.
  async function publishIndex(slug) {
    const list = entries.filter(e => e.slug === slug).sort((a, b) => (a.id < b.id ? 1 : -1))
      .map(({ id, pista, club, name }) => ({ id, pista, club, name, path: `${slug}/${id}.mp4` }));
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

  async function cleanOld() {
    const limit = Date.now() - cfg.dias * 864e5;
    const old = entries.filter(e => e.at < limit);
    if (!old.length) return;
    const r = await request(cfg, 'DELETE', `/storage/v1/object/${BUCKET}`, JSON.stringify({ prefixes: old.map(e => `${e.slug}/${e.id}.mp4`) }), { 'Content-Type': 'application/json' });
    if (r.status >= 300) throw new Error(`borrado rechazado (${r.status})`);
    entries = entries.filter(e => e.at >= limit);
    saveIndex();
    for (const slug of new Set(old.map(e => e.slug))) await publishIndex(slug);
    log(`  Internet: borrados ${old.length} clips de más de ${cfg.dias} días.`);
  }

  return { cfg, ensureBucket, upload, cleanOld, pistaUrl };
}

module.exports = { createNube };
