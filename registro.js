// Puntazo: contador de clips por cancha y día, espacio en disco y limpieza de clips viejos.
// La limpieza no borra NADA hasta que alguien elige los días en "Ajustes del club".
const fs = require('fs');
const path = require('path');

const OPCIONES = [0, 1, 2, 3, 7, 15, 30];   // días que se guardan los clips; 0 = no borrar nunca
const DIA = 864e5, GB = 1e9;
const POCO = 15 * GB, MUY_POCO = 3 * GB;     // espacio libre con el que se avisa
const MB_POR_CLIP = 100e6;                   // clip + vertical, en la carpeta y en Chrome (para estimar)
const ARCHIVO = /^puntazo_(\d{8}-\d{6}-\d{3})(_v)?\.(mp4|json|jpg|mp4\.part)$/;

const fechaDe = id => new Date(+id.slice(0, 4), id.slice(4, 6) - 1, +id.slice(6, 8), +id.slice(9, 11), +id.slice(11, 13), +id.slice(13, 15)).getTime();

function createRegistro({ root, clips, log = console.log }) {
  const fContador = path.join(root, 'contador.json'), fLimpieza = path.join(root, 'limpieza.json');

  // Se escribe en un archivo aparte y se cambia de golpe: un apagón no lo deja a medias.
  function guardar(file, datos) {
    fs.writeFileSync(file + '.tmp', JSON.stringify(datos));
    fs.renameSync(file + '.tmp', file);
  }

  // ---------- Contador: { "20261230": { "cancha-1": { pista, n } } } ----------
  function leerContador() {
    let texto;
    try { texto = fs.readFileSync(fContador, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; return contarCarpeta(); }
    try { const j = JSON.parse(texto); if (j && typeof j === 'object' && !Array.isArray(j)) return j; } catch (e) {}
    fs.renameSync(fContador, `${fContador}.danado-${Date.now()}`);
    log('  El contador estaba dañado: se guardó aparte y se empieza con los clips de la carpeta.');
    return contarCarpeta();
  }
  // La primera vez se cuentan los clips que ya hay en la carpeta.
  function contarCarpeta() {
    const c = {};
    for (const f of fs.readdirSync(clips)) {
      const m = ARCHIVO.exec(f);
      if (!m || m[2] || m[3] !== 'mp4') continue;
      let info = {};
      try { info = JSON.parse(fs.readFileSync(path.join(clips, `puntazo_${m[1]}.json`), 'utf8')) || {}; } catch (e) {}
      sumar(c, m[1], info);
    }
    return c;
  }
  function sumar(c, id, { slug, pista }) {
    const dia = c[id.slice(0, 8)] = c[id.slice(0, 8)] || {}, s = slug || 'pista';
    const x = dia[s] = dia[s] || { pista: '', n: 0 };
    x.pista = pista || x.pista || s; x.n++;
  }
  let contador = {};
  try { contador = leerContador(); guardar(fContador, contador); } catch (e) { log(`  No se pudo preparar el contador (${e.message}).`); }
  // Nunca debe impedir que se guarde un clip.
  function contar(id, info) {
    try { sumar(contador, id, info); guardar(fContador, contador); } catch (e) { log(`  No se pudo apuntar el clip en el contador (${e.message}).`); }
  }

  // ---------- Limpieza ----------
  let dias = null;   // null = todavía nadie ha elegido: no se borra nada
  try { const d = JSON.parse(fs.readFileSync(fLimpieza, 'utf8')).dias; if (OPCIONES.includes(d)) dias = d; } catch (e) {}

  async function archivos() {
    const out = [];
    for (const f of await fs.promises.readdir(clips)) {
      const m = ARCHIVO.exec(f);
      if (!m) continue;
      try { out.push({ f, id: m[1], clip: !m[2] && m[3] === 'mp4', bytes: (await fs.promises.stat(path.join(clips, f))).size }); } catch (e) {}
    }
    return out;
  }
  const viejos = (lista, d) => d > 0 ? lista.filter(x => fechaDe(x.id) < Date.now() - d * DIA) : [];
  const resumen = lista => ({ clips: lista.filter(x => x.clip).length, bytes: lista.reduce((a, x) => a + x.bytes, 0) });

  async function limpiar() {
    if (!(dias > 0)) return;
    const lista = viejos(await archivos(), dias);
    for (const x of lista) { try { await fs.promises.unlink(path.join(clips, x.f)); } catch (e) { log(`  No se pudo borrar ${x.f} (${e.message}).`); } }
    if (lista.length) log(`Limpieza: borrados ${resumen(lista).clips} clips de más de ${dias} día${dias > 1 ? 's' : ''}.`);
  }

  async function espacio(lista) {
    const r = resumen(lista);
    try {
      const s = await fs.promises.statfs(clips), libre = s.bavail * s.bsize;
      return { ...r, libre, total: s.blocks * s.bsize, caben: Math.floor(libre / MB_POR_CLIP), nivel: libre < MUY_POCO ? 'muy poco' : libre < POCO ? 'poco' : 'bien' };
    } catch (e) { return { ...r, libre: null, nivel: 'desconocido' }; }
  }

  // ---------- Lo que pide la app (solo desde esta computadora) ----------
  function atender(req, res, url, permitido) {
    if (url.pathname !== '/api/registro' && url.pathname !== '/api/limpieza') return false;
    const json = (code, x) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(x)); };
    const fallo = e => json(500, { error: e.message });
    if (!permitido(req)) { json(403, { error: 'Solo desde la computadora de Puntazo.' }); return true; }
    if (url.pathname === '/api/registro' && req.method === 'GET') {
      archivos().then(async l => json(200, { contador, dias, opciones: OPCIONES, espacio: await espacio(l) })).catch(fallo);
    } else if (url.pathname === '/api/limpieza' && req.method === 'GET') {
      // Cuántos clips se borrarían ahora mismo con esos días.
      const d = Number(url.searchParams.get('dias'));
      if (!OPCIONES.includes(d)) json(400, { error: 'Días no válidos.' });
      else archivos().then(l => json(200, resumen(viejos(l, d)))).catch(fallo);
    } else if (url.pathname === '/api/limpieza' && req.method === 'POST') {
      let texto = '';
      req.on('data', c => { texto += c; if (texto.length > 1000) req.destroy(); });
      req.on('end', () => {
        let d;
        try { d = JSON.parse(texto).dias; } catch (e) {}
        if (!OPCIONES.includes(d)) return json(400, { error: 'Días no válidos.' });
        try { guardar(fLimpieza, { dias: d }); } catch (e) { return fallo(e); }
        dias = d;
        limpiar().then(() => json(200, { dias })).catch(fallo);
      });
    } else json(405, { error: 'No disponible.' });
    return true;
  }

  return { contar, limpiar, atender, dias: () => dias };
}

module.exports = { createRegistro };
