<script>
{
const $ = id => document.getElementById(id);
const CLIP = 50;          // segundos que se guardan al pulsar
const KEEP = CLIP + 4;    // segundos que se guardan en memoria
const KEY_EVERY = 1e6;    // un fotograma clave cada segundo (µs)
const PAUSA = 5;          // segundos de pausa entre un clip y el siguiente (en la misma cancha)
const MAX_CANCHAS = 9;    // una por cada tecla de número

// ---------- Ajustes: el club y sus canchas ----------
// Todas las canchas viven en esta misma página: así siguen grabando a la vez,
// se mire la que se mire. Lo que se guarda de cada una: id, pista (su nombre), cam, camId y camName,
// y mic, micId y micName. mic: '' (automático), 'id' (el elegido) o 'no' (sin sonido).
// cam: 'web' (la predeterminada de Chrome), 'id' (la elegida), 'ip' (cámara de red) o '' (sin elegir).
const nuevoId = () => 'c' + Date.now().toString(36);
function leerAjustes(){
  const leer = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch(e) { return null; } };
  const a = leer('puntazo-canchas');
  if (a && Array.isArray(a.canchas) && a.canchas.length) return a;
  // Versión anterior (una sola cancha): se aprovechan sus ajustes y no se borran.
  const v = leer('puntazo-cfg') || {};
  return { club: v.club === undefined ? 'Mi club de pádel' : v.club, canchas: [{ id: 'c1', pista: v.pista || 'Cancha 1', cam: v.cam || 'web', camId: v.camId || '', camName: v.camName || '' }] };
}
const ajustes = leerAjustes();
let club = ajustes.club || '';
const canchas = ajustes.canchas.map(crearCancha);
let activa = null;        // la cancha que se está viendo; null = el panel con todas
let clips = [];

function crearCancha({ id, pista, cam, camId = '', camName = '', mic = '', micId = '', micName = '' }){
  return {
    id, pista, cam, camId, camName, mic, micId, micName,
    estado: 'apagada',    // 'apagada', 'encendiendo' o 'grabando'
    error: '', turno: 0, volver: false,
    devId: '', stream: null, ip: null,
    vEnc: null, aEnc: null, vMeta: null, aMeta: null, vMux: '', aMux: '', aInfo: null, size: null,
    aTurno: 0, aStream: null, aError: '', micEn: '', micTxt: '', nivel: 0, ultimoSonido: 0,
    vChunks: [], aChunks: [], lienzo: null, marcador: null, marcaDe: '',
    ultimoFotograma: 0, sinSenal: false, negros: 0, vistos: 0, saltados: 0, lenta: false, reducida: false, pausaHasta: 0, n: 0,
    ui: null
  };
}
function guardarAjustes(){
  try { localStorage.setItem('puntazo-canchas', JSON.stringify({ club, canchas: canchas.map(({ id, pista, cam, camId, camName, mic, micId, micName }) => ({ id, pista, cam, camId, camName, mic, micId, micName })) })); } catch(e){}
}
const numero = c => canchas.indexOf(c) + 1;
const clipsDe = c => clips.filter(x => x.cancha === c.id);
// Igual que en server.js: dos canchas con la misma dirección mezclarían sus clips en el QR.
const slugify = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

const pad = n => String(n).padStart(2,'0');
const MESES = ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
const hhmmss = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

// ---------- Marcador que va "pegado" al vídeo ----------
const COND = "'Barlow Condensed', 'Arial Narrow', Arial, sans-serif";
function slant(ctx, x, y, w, h, k, color){
  ctx.fillStyle = color; ctx.beginPath();
  ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w - k, y + h); ctx.lineTo(x, y + h); ctx.closePath(); ctx.fill();
}
function drawOverlay(ctx, W, H, now, clubTxt, pista){
  const s = W / 1280, m = 24*s, h = 52*s, k = 14*s;
  ctx.save();
  ctx.textBaseline = 'middle';
  // logo PUNTAZO
  ctx.font = `italic 800 ${34*s}px ${COND}`;
  const brandW = ctx.measureText('PUNTAZO').width + 70*s;
  ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 12*s; ctx.shadowOffsetY = 3*s;
  slant(ctx, m, m, brandW, h, k, '#dff23a');
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = '#0b1a00'; ctx.beginPath(); ctx.arc(m + 26*s, m + h/2, 13*s, 0, 7); ctx.fill();
  ctx.fillStyle = '#dff23a'; ctx.beginPath(); ctx.arc(m + 26*s, m + h/2, 10.5*s, 0, 7); ctx.fill();
  ctx.strokeStyle = '#0b1a00'; ctx.lineWidth = 1.8*s; ctx.beginPath();
  ctx.moveTo(m + 18*s, m + h/2 - 7*s); ctx.quadraticCurveTo(m + 24*s, m + h/2, m + 18*s, m + h/2 + 7*s);
  ctx.moveTo(m + 34*s, m + h/2 - 7*s); ctx.quadraticCurveTo(m + 28*s, m + h/2, m + 34*s, m + h/2 + 7*s); ctx.stroke();
  ctx.fillStyle = '#0b1a00'; ctx.fillText('PUNTAZO', m + 48*s, m + h/2 + 1*s);
  // club y pista
  const club = (clubTxt || '').toUpperCase();
  if (club || pista) {
    ctx.font = `800 ${24*s}px ${COND}`; const cw = ctx.measureText(club).width;
    ctx.font = `600 ${17*s}px Inter, Arial, sans-serif`; const pw = ctx.measureText(pista).width;
    const bw = Math.max(cw, pw) + 44*s;
    slant(ctx, m + brandW - k, m, bw, h, k, 'rgba(6,20,31,.82)');
    ctx.fillStyle = '#fff'; ctx.font = `800 ${24*s}px ${COND}`;
    ctx.fillText(club, m + brandW + 8*s, m + (pista ? 17 : 26)*s);
    ctx.fillStyle = '#b9d0e2'; ctx.font = `600 ${17*s}px Inter, Arial, sans-serif`;
    ctx.fillText(pista, m + brandW + 8*s, m + 38*s);
  }
  // fecha y hora
  const date = `${pad(now.getDate())} ${MESES[now.getMonth()]} ${now.getFullYear()}`, time = hhmmss(now);
  ctx.font = `800 ${30*s}px ${COND}`; const tw = ctx.measureText(time).width;
  ctx.font = `600 ${15*s}px Inter, Arial, sans-serif`; const dw = ctx.measureText(date).width;
  const bw2 = tw + dw + 44*s, x2 = W - m - bw2;
  ctx.fillStyle = 'rgba(6,20,31,.82)'; ctx.beginPath(); ctx.roundRect(x2, m, bw2, h, 8*s); ctx.fill();
  ctx.fillStyle = '#b9d0e2'; ctx.fillText(date, x2 + 16*s, m + h/2);
  ctx.fillStyle = '#fff'; ctx.font = `800 ${30*s}px ${COND}`; ctx.fillText(time, x2 + 28*s + dw, m + h/2 + 1*s);
  ctx.restore();
}
// El marcador solo cambia una vez por segundo: se dibuja aparte y se copia en cada fotograma.
function ponerMarcador(c, ctx){
  const { width: W, height: H } = c.size, now = new Date(), clave = [hhmmss(now), club, c.pista].join('|');
  if (!c.marcador) { c.marcador = new OffscreenCanvas(W, Math.ceil(W * 100 / 1280)); c.marcaDe = ''; }
  if (c.marcaDe !== clave) {
    const m = c.marcador.getContext('2d');
    m.clearRect(0, 0, W, c.marcador.height); drawOverlay(m, W, H, now, club, c.pista); c.marcaDe = clave;
  }
  ctx.drawImage(c.marcador, 0, 0);
}

// ---------- Grabación en bucle, un codificador por cancha ----------
// Cada fotograma se dibuja con el marcador encima, se comprime una vez
// y se guarda en una "cinta" de 54 s.
// Lo más viejo se va borrando. Al pulsar, se copia el trozo final a un MP4.
function trim(arr, isVideo){
  const limit = performance.now() - KEEP*1000;
  while (arr.length && arr[0].w < limit) arr.shift();
  if (isVideo) while (arr.length && arr[0].c.type !== 'key') arr.shift();
}

async function pump(track, onItem){
  const reader = new MediaStreamTrackProcessor({track}).readable.getReader();
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    onItem(value);
  }
}

// ¿Se ve negro? Se mira una copia diminuta de la imagen, sin el marcador, una vez por segundo.
const mini = new OffscreenCanvas(32, 18), miniCtx = mini.getContext('2d', { willReadFrequently: true });
const SEGUNDOS_NEGROS = 5;
function mirarSiNegra(c, frame){
  miniCtx.drawImage(frame, 0, 0, 32, 18);
  const p = miniCtx.getImageData(0, 0, 32, 18).data, luz = [];
  for (let i = 0; i < p.length; i += 4) luz.push(p[i] * .3 + p[i+1] * .59 + p[i+2] * .11);
  luz.sort((a, b) => a - b);
  // Casi todo negro: ni la media ni las zonas claras pasan de un gris muy oscuro.
  const negra = luz.reduce((a, b) => a + b, 0) / luz.length < 14 && luz[Math.floor(luz.length * .95)] < 40;
  c.negros = negra ? c.negros + 1 : 0;
}

// Muestra el fotograma en la pantalla: grande si es la cancha abierta, pequeño si se ve el panel.
function mostrar(c){
  if (document.hidden) return;
  const cv = activa === c ? $('view') : !activa && c.ui && c.n % 2 === 0 ? c.ui.canvas : null;
  if (!cv) return;
  const w = activa ? c.size.width : 480, h = activa ? c.size.height : Math.round(480 * c.size.height / c.size.width);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  cv.getContext('2d').drawImage(c.lienzo, 0, 0, w, h);
}

// Prepara el compresor y devuelve la función que recibe cada fotograma de la cámara.
async function prepareVideo(c, width, height){
  const turno = c.turno, vigente = () => c.turno === turno;
  const size = c.size = { width, height };
  const base = { ...size, bitrate: 4_000_000, framerate: 30, latencyMode: 'realtime' };
  // Varias opciones de compresión: si una falla en este PC, se prueba la siguiente.
  const all = [];
  for (const hw of ['no-preference', 'prefer-software']) {
    all.push([{...base, hardwareAcceleration: hw, codec: 'avc1.420028', avc: {format: 'avc'}}, 'avc']);
    all.push([{...base, hardwareAcceleration: hw, codec: 'avc1.4d4028', avc: {format: 'avc'}}, 'avc']);
    all.push([{...base, hardwareAcceleration: hw, codec: 'vp09.00.40.08'}, 'vp9']);
  }
  const cands = [];
  for (const x of all) { try { if ((await VideoEncoder.isConfigSupported(x[0])).supported) cands.push(x); } catch(e){} }
  if (!cands.length) throw new Error('codec');
  if (!vigente()) return f => f.close();
  let ci = -1, gotOutput = false, watchdog = null, lastKey = -Infinity, ultimaMirada = 0;
  const nextEncoder = why => {
    if (!vigente()) return;
    if (why) console.warn('Codificador falló, probando otro:', why);
    try { if (c.vEnc && c.vEnc.state !== 'closed') c.vEnc.close(); } catch(e){}
    ci++;
    if (ci >= cands.length) { apagar(c); c.error = 'Esta computadora no consigue comprimir el vídeo de esta cámara. Prueba con Google Chrome actualizado o con menos cámaras.'; pintar(); return; }
    const mine = ci;
    c.vChunks = []; c.vMeta = null; gotOutput = false; lastKey = -Infinity;
    c.vMux = cands[ci][1];
    c.vEnc = new VideoEncoder({
      output: (k, meta) => {
        if (!vigente() || ci !== mine) return;
        gotOutput = true; if (meta && meta.decoderConfig) c.vMeta = meta;
        c.vChunks.push({c: k, w: performance.now()}); trim(c.vChunks, true);
      },
      error: e => { if (ci === mine) nextEncoder(e && e.message || String(e)); }
    });
    try { c.vEnc.configure(cands[ci][0]); } catch (e) { return nextEncoder(e.message); }
    clearTimeout(watchdog);
    watchdog = setTimeout(() => { if (ci === mine && !gotOutput && c.n) nextEncoder('sin vídeo tras 4 s'); }, 4000);
  };
  nextEncoder();
  const cv = c.lienzo = new OffscreenCanvas(width, height), ctx = cv.getContext('2d');
  c.marcador = null; c.n = 0; c.negros = 0; c.vistos = c.saltados = 0; c.lenta = false;
  return frame => {
    if (!vigente()) { frame.close(); return; }
    const ahora = performance.now();
    c.ultimoFotograma = ahora; c.n++; c.vistos++;
    if (ahora - ultimaMirada >= 1000) { ultimaMirada = ahora; mirarSiNegra(c, frame); }
    // La imagen se ajusta entera, sin deformarla (la webcam ya viene a la medida justa).
    const e = Math.min(size.width / frame.displayWidth, size.height / frame.displayHeight), w = frame.displayWidth * e, h = frame.displayHeight * e;
    if (w < size.width - 2 || h < size.height - 2) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, size.width, size.height); }
    ctx.drawImage(frame, (size.width - w) / 2, (size.height - h) / 2, w, h);
    ponerMarcador(c, ctx);
    const ts = frame.timestamp; frame.close();
    mostrar(c);
    if (!c.vEnc || c.vEnc.state !== 'configured' || c.vEnc.encodeQueueSize > 3) { c.saltados++; return; }   // si el PC va lento, salta un fotograma
    const vf = new VideoFrame(cv, {timestamp: ts});
    const keyFrame = ts - lastKey >= KEY_EVERY;
    if (keyFrame) lastKey = ts;
    try { c.vEnc.encode(vf, {keyFrame}); } catch (e) { nextEncoder(e.message); }
    vf.close();
  };
}

// Cámara IP: el vídeo llega por la red a través del servidor local (ver camara-ip.js).
async function startIP(c){
  const turno = c.turno, onFrame = await prepareVideo(c, 1280, 720);
  if (c.turno !== turno) return;
  await new Promise(primera => {
    let encendida = false;
    c.alApagar = primera;
    c.ip = CamaraIP.conectar({
      cancha: c.id, onFrame,
      onAudio: k => {
        if (!c.aMeta) { c.aMeta = CamaraIP.AUDIO.meta; c.aInfo = CamaraIP.AUDIO.info; c.aMux = 'aac'; }
        c.aChunks.push({c: k, w: performance.now()}); trim(c.aChunks, false);
      },
      onEstado: (ok, motivo) => {
        if (ok && !encendida) { encendida = true; primera(); }
        if (!encendida) { c.error = `No llega el vídeo: ${motivo}. Sigo intentándolo…`; pintar(); return; }
        c.sinSenal = !ok; pintar();
        if (!ok) toast(`${c.pista}: cámara sin señal. Reconectando…`);
      }
    });
  });
}

async function startWebcam(c, stream){
  const turno = c.turno, vt = stream.getVideoTracks()[0];
  vt.onended = () => {
    if (c.turno !== turno) return;
    apagar(c); c.volver = true;
    c.error = 'Se desconectó la cámara. Vuelve a conectarla y se encenderá sola.'; toast(`${c.pista}: se desconectó la cámara`); pintar();
  };
  const st = vt.getSettings();
  const onFrame = await prepareVideo(c, (st.width || 1280) & ~1, (st.height || 720) & ~1);
  if (c.turno !== turno) return;
  pump(vt, onFrame);
}

// ---------- Sonido: cada cancha con su micrófono ----------
// Va aparte de la cámara: se puede cambiar o perder el micrófono sin cortar el vídeo.
// Los micrófonos se abren de uno en uno, para que dos canchas no elijan a la vez el mismo.
let colaSonido = Promise.resolve();
const ponerSonido = c => colaSonido = colaSonido.then(() => abrirSonido(c)).catch(e => console.error(e));

function cerrarSonido(c){
  c.aTurno++;
  if (c.aStream) c.aStream.getTracks().forEach(t => t.stop());
  try { if (c.aEnc && c.aEnc.state !== 'closed') c.aEnc.close(); } catch(e){}
  c.aStream = c.aEnc = c.aMeta = null; c.aChunks = []; c.aError = c.micEn = c.micTxt = ''; c.nivel = 0;
}

// Ni las mezclas internas de Windows ni los micrófonos virtuales oyen la cancha.
const MIC_RARO = /virtual|\bOBS\b|stereo mix|mezcla est[eé]reo|cable output/i;
const usbId = s => (/\(([0-9a-f]{4}:[0-9a-f]{4})\)\s*$/i.exec(s || '') || [])[1];
function micDeCamara(mic, cam){
  if (mic.groupId && mic.groupId === cam.groupId) return true;
  const a = usbId(mic.label), b = usbId(cam.label);
  if (a && b) return a.toLowerCase() === b.toLowerCase();
  const n = nombreCam(cam.label).toLowerCase();
  return n.length > 3 && mic.label.toLowerCase().includes(n);
}
async function microfonos(){
  const todos = await dispositivos('audioinput');
  return { reales: todos.filter(d => d.label && d.deviceId && !['default', 'communications'].includes(d.deviceId)), pre: todos.find(d => d.deviceId === 'default') };
}
// Automático: el micrófono de su propia cámara. Si no tiene, uno que no sea de otra cámara
// ni lo use otra cancha (el de la laptop, por ejemplo).
async function elegirMicro(c){
  const { reales, pre } = await microfonos(), cams = await camaras();
  if (c.mic === 'id') {
    const m = reales.find(d => d.deviceId === c.micId) || reales.find(d => d.label === c.micName);
    if (m && m.deviceId !== c.micId) { c.micId = m.deviceId; guardarAjustes(); }
    return m;
  }
  const mia = cams.find(d => d.deviceId === c.devId);
  const propio = mia && reales.find(m => micDeCamara(m, mia));
  if (propio) return propio;
  const libres = reales.filter(m => !MIC_RARO.test(m.label) && !cams.some(d => d !== mia && micDeCamara(m, d)) && !canchas.some(x => x !== c && x.micEn === m.deviceId));
  return (pre && libres.find(m => m.groupId && m.groupId === pre.groupId)) || libres[0];
}

async function abrirSonido(c){
  if (c.estado !== 'grabando' || c.cam === 'ip') return;
  cerrarSonido(c);
  if (c.mic === 'no') return;
  const turno = c.aTurno, vigente = () => c.aTurno === turno;
  const fallo = t => { if (vigente()) { cerrarSonido(c); c.aError = t; pintar(); } };
  const pedir = audio => navigator.mediaDevices.getUserMedia({ audio });
  try {
    // Sin permiso, Chrome no dice qué micrófonos hay.
    if (!(await microfonos()).reales.length) (await pedir(true)).getTracks().forEach(t => t.stop());
    if (!vigente()) return;
    const m = await elegirMicro(c);
    if (!vigente()) return;
    if (!m) return fallo(c.mic === 'id' ? `Sin sonido: no encuentro el micrófono "${nombreCam(c.micName)}". Conéctalo o elige otro en "Ajustes".`
      : 'Sin sonido: no hay un micrófono libre para esta cancha. Conecta uno o elígelo en "Ajustes".');
    // Sin los filtros para llamadas: borrarían los golpes de la pelota.
    const cfg = { deviceId: { exact: m.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: true };
    let st;
    try { st = await pedir(cfg); }
    catch (e) { if (!OCUPADA.includes(e.name)) throw e; await new Promise(r => setTimeout(r, 1000)); if (!vigente()) return; st = await pedir(cfg); }
    if (!vigente()) { st.getTracks().forEach(t => t.stop()); return; }
    c.aStream = st; c.micEn = m.deviceId; c.micTxt = nombreCam(m.label); c.ultimoSonido = performance.now();
    const at = st.getAudioTracks()[0];
    at.onended = () => fallo('Sin sonido: se desconectó el micrófono. Vuelve a conectarlo y sonará solo.');
    pump(at, comprimirSonido(c, vigente, () => fallo('Sin sonido: esta computadora no pudo comprimir el sonido de este micrófono. Prueba con otro en "Ajustes".')));
    listarMicros(); pintar();
  } catch (e) {
    console.warn('No se abrió el micrófono', e.name, e.message);
    fallo(e.name === 'NotAllowedError' ? 'Sin sonido: falta el permiso del micrófono. Dáselo en Chrome (icono junto a la dirección) y en Windows: Configuración, Privacidad, Micrófono.'
      : e.name === 'NotFoundError' ? 'Sin sonido: no hay ningún micrófono conectado.'
      : 'Sin sonido: Windows no deja abrir el micrófono. Cierra otros programas que lo usen o elige otro en "Ajustes".');
  }
}

// Devuelve la función que recibe cada trocito de sonido. Todo pasa a un solo canal, y la hora
// de cada trozo es la del reloj de la página, igual que en el vídeo, para que vayan a la vez.
function comprimirSonido(c, vigente, alFallar){
  let enc = null, preparando = false, opciones = null, sig = 0, ritmo = 0;   // sig: hora (µs) del próximo trozo
  const codificar = (muestras, ts) => {
    const d = new AudioData({ format: 'f32-planar', sampleRate: ritmo, numberOfFrames: muestras.length, numberOfChannels: 1, timestamp: Math.round(ts), data: muestras });
    enc.encode(d); d.close();
  };
  const silencio = us => {
    for (let n = Math.round(us * ritmo / 1e6); n > 0; n -= ritmo) { const m = new Float32Array(Math.min(n, ritmo)); codificar(m, sig); sig += m.length * 1e6 / ritmo; }
  };
  const preparar = async () => {
    preparando = true; enc = null;
    if (!opciones) {
      const ab = { sampleRate: ritmo, numberOfChannels: 1, bitrate: 128000 };
      opciones = [];
      for (const x of [[{...ab, codec: 'mp4a.40.2'}, 'aac'], [{...ab, codec: 'opus'}, 'opus']])
        try { if ((await AudioEncoder.isConfigSupported(x[0])).supported) opciones.push(x); } catch(e){}
      if (!vigente()) return;
    }
    const op = opciones.shift();
    if (!op) return alFallar();
    const nuevo = new AudioEncoder({
      output: (k, meta) => {
        if (!vigente() || enc !== nuevo) return;
        if (meta && meta.decoderConfig) c.aMeta = meta;
        c.aChunks.push({c: k, w: k.timestamp / 1000}); trim(c.aChunks, false);
      },
      error: e => { console.warn('Compresor de sonido:', e.message); if (vigente() && enc === nuevo) preparar(); }
    });
    try { nuevo.configure(op[0]); } catch(e) { return preparar(); }
    c.aChunks = []; c.aMeta = null; c.aInfo = op[0]; c.aMux = op[1]; c.aEnc = enc = nuevo;
    // Lo grabado antes de abrir el micrófono se rellena con silencio: así el sonido no se adelanta.
    const ahora = performance.now();
    sig = Math.max(ahora - KEEP * 1000, c.vChunks.length ? c.vChunks[0].w : ahora) * 1000;
    silencio(ahora * 1000 - sig);
    preparando = false;
  };
  return d => {
    if (!vigente()) { d.close(); return; }
    const n = d.numberOfFrames, canales = d.numberOfChannels, m = new Float32Array(n), parte = new Float32Array(n);
    for (let i = 0; i < canales; i++) { d.copyTo(parte, { planeIndex: i, format: 'f32-planar' }); for (let j = 0; j < n; j++) m[j] += parte[j] / canales; }
    const r = d.sampleRate; d.close();
    let pico = 0; for (let j = 0; j < n; j++) pico = Math.max(pico, Math.abs(m[j]));
    c.nivel = Math.max(pico, c.nivel * .96);
    if (pico > 1e-4) c.ultimoSonido = performance.now();   // un micrófono que funciona siempre tiene algo de ruido
    if (preparando) return;
    if (r !== ritmo) { ritmo = r; opciones = null; preparar(); return; }
    if (!enc || enc.state !== 'configured') return;
    try {
      const falta = performance.now() * 1000 - n * 1e6 / ritmo - sig;
      if (falta > 300000) silencio(falta);   // hubo un corte: se rellena para no desfasarse del vídeo
      codificar(m, sig); sig += n * 1e6 / ritmo;
    } catch(e) { console.warn(e); preparar(); }
  };
}

const SEGUNDOS_MUDO = 6;
const mudo = c => c.aStream && performance.now() - c.ultimoSonido > SEGUNDOS_MUDO * 1000;
const avisoSonido = c => c.aError || (mudo(c) ? `El micrófono "${c.micTxt}" no capta nada. Revisa que no esté silenciado (en Windows o con la tecla de micrófono del teclado) o elige otro en "Ajustes".` : '');
function pintarSonido(c, caja, txt, barra){
  const on = c.estado === 'grabando';
  caja.hidden = !on; if (!on) return;
  barra.hidden = !c.aStream;
  // Escala en decibelios: de -60 (nada) a 0 (lo máximo).
  barra.style.setProperty('--n', Math.round(Math.max(0, Math.min(1, 1 + Math.log10(c.nivel || 1e-9) / 3)) * 100) + '%');
  poner(txt, c.cam === 'ip' ? (c.aChunks.length ? 'Sonido: el de la cámara IP' : 'La cámara IP no manda sonido')
    : c.mic === 'no' ? 'Sin sonido (elegido en Ajustes)' : c.aStream ? c.micTxt : c.aError ? 'Sin sonido' : 'Buscando el micrófono…');
}

async function listarMicros(){
  const c = activa; if (!c) return;
  const { reales } = await microfonos();
  if (activa !== c) return;
  const ops = [['', 'Automático (el de su cámara)']];
  for (const m of reales) {
    const otra = canchas.find(x => x !== c && x.micEn === m.deviceId);
    ops.push(['id:' + m.deviceId, nombreCam(m.label) + (otra ? ` (lo usa ${otra.pista})` : ''), m.label]);
  }
  if (c.mic === 'id' && !reales.some(m => m.deviceId === c.micId)) ops.push(['id:' + c.micId, nombreCam(c.micName) + ' (no conectado)', c.micName]);
  ops.push(['no', 'Sin sonido']);
  $('cfgMic').replaceChildren(...ops.map(([valor, texto, nombre]) => {
    const o = document.createElement('option'); o.value = valor; o.textContent = texto; if (nombre) o.dataset.nombre = nombre; return o;
  }));
  $('cfgMic').value = c.mic === 'id' ? 'id:' + c.micId : c.mic;
  $('micBox').hidden = c.cam === 'ip';
}
$('cfgMic').onchange = e => {
  const c = activa, v = e.target.value;
  if (v.startsWith('id:')) { c.mic = 'id'; c.micId = v.slice(3); c.micName = e.target.selectedOptions[0].dataset.nombre; }
  else c.mic = v;
  guardarAjustes(); e.target.blur();
  if (c.estado === 'grabando') ponerSonido(c);
};

// ---------- Encender y apagar una cancha (sin tocar las demás) ----------
function apagar(c){
  c.turno++; c.estado = 'apagada'; c.error = ''; c.volver = false; c.sinSenal = false; c.devId = '';
  if (c.stream) c.stream.getTracks().forEach(t => t.stop());
  if (c.ip) c.ip.parar();
  cerrarSonido(c);
  if (c.alApagar) c.alApagar();
  try { if (c.vEnc && c.vEnc.state !== 'closed') c.vEnc.close(); } catch(x){}
  c.stream = c.ip = c.alApagar = c.vEnc = c.vMeta = null; c.vChunks = []; c.negros = 0; c.lenta = false;
  pintar();
}

class Aviso extends Error {}
async function encender(c){
  if (c.estado !== 'apagada') return;
  c.estado = 'encendiendo'; c.error = ''; c.volver = false; const turno = ++c.turno;
  pintar();
  try {
    if (!window.VideoEncoder || !window.MediaStreamTrackProcessor || !window.Mp4Muxer) throw new Aviso('Este navegador no sirve para esto. Abre Puntazo con Chrome o Edge.');
    try { await document.fonts.load(`800 30px 'Barlow Condensed'`); await document.fonts.load(`italic 800 30px 'Barlow Condensed'`); } catch(e){}
    if (c.cam === 'ip') await encenderIP(c);
    else {
      const stream = await abrirWebcam(c, turno);
      if (c.turno !== turno) { if (stream) stream.getTracks().forEach(t => t.stop()); return; }
      c.stream = stream; c.devId = stream.getVideoTracks()[0].getSettings().deviceId || '';
      await startWebcam(c, stream);
    }
    if (c.turno !== turno) return;
    c.estado = 'grabando'; c.error = ''; c.ultimoFotograma = performance.now();
    if (c.cam !== 'ip') ponerSonido(c);
    listarCamaras();
  } catch (e) {
    if (c.turno !== turno) return;
    if (!(e instanceof Aviso)) console.error(e);
    apagar(c);
    c.error = e instanceof Aviso ? e.message : 'Tu navegador no puede comprimir vídeo. Prueba con Chrome o Edge actualizados.';
  }
  pintar();
}
async function encenderTodas(){
  // De una en una: Chrome pide el permiso una sola vez y dos canchas no eligen la misma cámara.
  // Una cámara IP que no contesta sigue intentándolo por su cuenta, sin frenar a las demás.
  $('todas').disabled = true;
  for (const c of [...canchas]) { const p = encender(c); if (c.cam !== 'ip') await p; }
  $('todas').disabled = false; pintar();
}

const SIN_PERMISO = 'No pude abrir la cámara. Dale permiso en el navegador (icono de la cámara junto a la dirección) y vuelve a probar.';
const OCUPADA = ['NotReadableError', 'AbortError'];   // la cámara existe, pero Windows no la deja abrir
const noAbre = nombre => `Windows no deja abrir la cámara${nombre ? ` "${nombreCam(nombre)}"` : ''}. Cierra otros programas que la usen, desconéctala y conéctala en otro puerto USB, o elige otra cámara.`;
async function abrirWebcam(c, turno){
  if (!navigator.mediaDevices) throw new Aviso('Abre Puntazo en esta computadora con "Iniciar Puntazo" (localhost).');
  const video = {width:{ideal:1280}, height:{ideal:720}, frameRate:{ideal:30}};
  if (!c.cam || (c.cam === 'web' && canchas.length > 1)) {
    // Con varias canchas cada una necesita su propia cámara: se fija la primera que esté libre.
    await pedirPermiso();
    if (c.turno !== turno) return null;
    if (!await elegirLibre(c)) throw new Aviso('No hay otra cámara libre. Conecta una cámara más o elige otra en "Ajustes de la cancha".');
  }
  let id = '';
  if (c.cam === 'id') {
    // Si la cámara elegida no está, se avisa: no se graba con otra sin que nadie se entere.
    id = await buscarElegida(c);
    if (!id) throw new Aviso(`No encuentro la cámara "${nombreCam(c.camName)}". Revisa que esté conectada o elige otra en "Ajustes de la cancha".`);
    const otra = usadaPor(id, c);
    if (otra) throw new Aviso(`Esa cámara ya la usa ${otra.pista}. Elige otra en "Ajustes de la cancha".`);
    video.deviceId = { exact: id };
  }
  // Windows a veces tarda en soltar la cámara, y dos cámaras USB pueden no caber a la vez a
  // calidad completa: se espera, se vuelve a probar y, al final, se pide menos calidad.
  // El micrófono se abre aparte (ver ponerSonido): si falla, la cámara sigue grabando y se avisa.
  const pedir = v => navigator.mediaDevices.getUserMedia({ video: v });
  const poca = {...video, width:{ideal:640}, height:{ideal:360}, frameRate:{ideal:25}};
  c.reducida = false;
  let e;
  for (const [espera, v] of [[0, video], [1200, video], [1200, poca]]) {
    if (espera) await new Promise(r => setTimeout(r, espera));
    if (c.turno !== turno) return null;
    try { const st = await pedir(v); c.reducida = v === poca; return st; }
    catch (x) { e = x; if (!OCUPADA.includes(x.name)) break; }
  }
  console.warn('No se abrió la cámara', c.camName, e.name, e.message);
  throw new Aviso(OCUPADA.includes(e.name) ? noAbre(c.cam === 'id' ? c.camName : '')
    : e.name === 'NotFoundError' ? 'No hay ninguna cámara conectada.' : SIN_PERMISO);
}
async function encenderIP(c){
  const turno = c.turno, e = await estadoIP(c);
  if (c.turno !== turno) return;
  if (!e) throw new Aviso('Abre Puntazo en esta computadora con "Iniciar Puntazo" (localhost).');
  if (!e.lista) throw new Aviso('Primero configura la cámara IP en "Ajustes de la cancha".');
  c.error = 'Conectando con la cámara IP…'; pintar();
  const t = avisoDescarga(c, x => { if (c.turno === turno) { c.error = x; pintar(); } });
  try { await startIP(c); } finally { clearInterval(t); }
}

// ---------- Elegir la cámara ----------
// Chrome solo dice los nombres de las cámaras cuando ya tiene permiso para usarlas.
async function dispositivos(tipo){
  try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === tipo); } catch(e) { return []; }
}
const camaras = () => dispositivos('videoinput');
async function pedirPermiso(){
  if ((await camaras()).some(d => d.label)) return;
  try { (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach(t => t.stop()); }
  catch (e) { throw new Aviso(e.name === 'NotFoundError' ? 'No hay ninguna cámara conectada.' : OCUPADA.includes(e.name) ? noAbre('') : SIN_PERMISO); }
}
const usadaPor = (id, menos) => id && canchas.find(c => c !== menos && (c.devId === id || (c.cam === 'id' && c.camId === id)));
// Ni la cámara infrarroja de Windows Hello ni las virtuales (OBS…) sirven para grabar: no se eligen solas.
const RARA = /\bIR\b|infra|virtual|\bOBS\b/i;
async function elegirLibre(c){
  const d = (await camaras()).find(d => d.label && d.deviceId && !RARA.test(d.label) && !usadaPor(d.deviceId, c));
  if (!d) return false;
  c.cam = 'id'; c.camId = d.deviceId; c.camName = d.label; guardarAjustes(); return true;
}
async function buscarElegida(c){
  const l = await camaras();
  // El identificador puede cambiar (otro puerto USB, borrar datos de Chrome): entonces se busca por el nombre.
  const d = l.find(d => d.deviceId && d.deviceId === c.camId) || l.find(d => d.label && d.label === c.camName && !usadaPor(d.deviceId, c));
  if (d) { if (c.camId !== d.deviceId) { c.camId = d.deviceId; guardarAjustes(); } return d.deviceId; }
  return l.length && !l.some(d => d.label) ? c.camId : '';   // sin permiso todavía: Chrome lo pedirá al encender
}
const nombreCam = s => String(s || '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '');
async function listarCamaras(){
  listarMicros();
  const c = activa; if (!c) return;
  const sel = $('cfgCam'), l = (await camaras()).filter(d => d.label && d.deviceId);
  if (c.cam === 'id') await buscarElegida(c);
  if (activa !== c) return;
  const ops = [];
  if (!c.cam) ops.push(['', 'Elige una cámara']);
  if (c.cam === 'web' || canchas.length === 1) ops.push(['web', 'La predeterminada de Chrome']);
  const veces = {};
  for (const d of l) {
    const otra = usadaPor(d.deviceId, c), base = nombreCam(d.label), n = veces[base] = (veces[base] || 0) + 1;
    ops.push(['id:' + d.deviceId, base + (n > 1 ? ` (${n})` : '') + (otra ? ` (la usa ${otra.pista})` : ''), d.label, !!otra]);
  }
  if (c.cam === 'id' && !l.some(d => d.deviceId === c.camId)) ops.push(['id:' + c.camId, nombreCam(c.camName) + (l.length ? ' (no conectada)' : ''), c.camName]);
  ops.push(['ip', 'Cámara IP (con cable de red)']);
  sel.replaceChildren(...ops.map(([valor, texto, nombre, ocupada]) => {
    const o = document.createElement('option'); o.value = valor; o.textContent = texto; o.disabled = !!ocupada; if (nombre) o.dataset.nombre = nombre; return o;
  }));
  sel.value = c.cam === 'id' ? 'id:' + c.camId : c.cam;
  $('ipBox').hidden = c.cam !== 'ip'; $('camBuscar').hidden = l.length > 0;
}
if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', async () => {
  listarCamaras();
  for (const c of canchas) if (c.estado === 'grabando' && c.cam !== 'ip' && c.mic !== 'no' && !c.aStream) ponerSonido(c);
  for (const c of canchas) if (c.volver && c.estado === 'apagada' && (c.cam !== 'id' || await buscarElegida(c))) {
    await encender(c);
    if (c.estado === 'apagada') { c.volver = true; pintar(); }   // aún no estaba lista: se espera al siguiente aviso
  }
});
$('camBuscar').onclick = async () => {
  try { await pedirPermiso(); await listarCamaras(); $('camMsg').textContent = 'Elige tu cámara en la lista de arriba.'; }
  catch(e) { $('camMsg').textContent = e.message; }
};
$('cfgCam').onchange = async e => {
  const c = activa, v = e.target.value, encendida = c.estado !== 'apagada';
  if (v.startsWith('id:')) { c.cam = 'id'; c.camId = v.slice(3); c.camName = e.target.selectedOptions[0].dataset.nombre; }
  else c.cam = v;
  guardarAjustes(); $('ipBox').hidden = c.cam !== 'ip';
  $('camMsg').textContent = c.cam === 'ip' ? '' : 'Guardada. Esta cancha usará siempre esta cámara.';
  e.target.blur();
  // Solo se reinicia esta cancha; las demás siguen grabando.
  if (encendida) { apagar(c); await encender(c); } else { c.error = ''; pintar(); }
  listarCamaras();
};

// ---------- Ajustes de la cámara IP ----------
async function estadoIP(c){
  try { const r = await fetch('/api/camara?cancha=' + c.id); return r.ok ? await r.json() : null; } catch(e) { return null; }
}
// La primera vez se descarga FFmpeg: muestra cuánto falta.
function avisoDescarga(c, decir){
  return setInterval(async () => { const e = await estadoIP(c); if (e && e.descargando && e.pct) decir(`Preparando la cámara por primera vez: ${e.pct} %`); }, 1000);
}
async function pedirIP(que, datos){
  let r;
  try { r = await fetch('/api/camara/' + que, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(datos || {}) }); }
  catch(e) { throw new Error('No contesta Puntazo. ¿Está abierta la ventana negra?'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Algo falló. Vuelve a probar.');
  return j;
}
const ipMsg = (c, t) => { if (activa === c) $('ipMsg').textContent = t; };
async function rellenarIP(c){
  for (const id of ['ipDir', 'ipUser', 'ipPass']) $(id).value = '';
  $('ipPass').placeholder = ''; $('ipMsg').textContent = ''; $('ipLista').replaceChildren();
  const e = await estadoIP(c);
  if (activa !== c || !e || !e.lista) return;
  $('ipDir').value = e.ip; $('ipUser').value = e.usuario; $('ipPass').placeholder = 'Ya guardada';
}
$('ipBuscar').onclick = async () => {
  const c = activa;
  $('ipBuscar').disabled = true; $('ipLista').replaceChildren(); ipMsg(c, 'Buscando cámaras en tu red… (unos 5 segundos)');
  try {
    const { camaras } = await pedirIP('buscar');
    if (activa === c) {
      for (const x of camaras) {
        const b = document.createElement('button'); b.textContent = x.nombre ? `${x.nombre} (${x.ip})` : x.ip;
        b.onclick = () => { $('ipDir').value = x.ip; $('ipUser').focus(); };
        $('ipLista').append(b);
      }
      if (camaras.length === 1) $('ipDir').value = camaras[0].ip;
    }
    ipMsg(c, !camaras.length ? 'No encontré ninguna cámara. Revisa que esté encendida y conectada con el cable al mismo router que esta computadora.'
      : camaras.length === 1 ? 'Encontré una cámara. Escribe su usuario y su contraseña, y pulsa "Probar y guardar".' : 'Encontré varias. Pulsa la de esta cancha.');
  } catch(e) { ipMsg(c, e.message); }
  $('ipBuscar').disabled = false;
};
$('ipProbar').onclick = async () => {
  const c = activa;
  $('ipProbar').disabled = true; ipMsg(c, 'Probando…');
  const t = avisoDescarga(c, x => ipMsg(c, x));
  try {
    await pedirIP('probar', { cancha: c.id, otras: canchas.filter(x => x !== c && x.cam === 'ip').map(x => x.id), direccion: $('ipDir').value, usuario: $('ipUser').value, clave: $('ipPass').value });
    if (activa === c) { $('ipPass').value = ''; $('ipPass').placeholder = 'Ya guardada'; }
    ipMsg(c, '¡Listo! La cámara funciona.' + (c.estado === 'apagada' ? ' Ahora pulsa "Encender cámara".' : ''));
    // Si ya estaba encendida (o intentándolo), se conecta con los datos nuevos.
    if (c.cam === 'ip' && c.estado !== 'apagada') { apagar(c); encender(c); }
  } catch(e) { ipMsg(c, e.message); }
  clearInterval(t); $('ipProbar').disabled = false;
};

// ---------- Guardar un clip ----------
// El navegador no siempre dice cuánto dura cada trozo: se calcula con el siguiente.
function feed(list, add, meta, fallback){
  let last = fallback;
  list.forEach((x, j) => {
    const c = x.c, next = list[j+1];
    let du = c.duration || (next ? next.c.timestamp - c.timestamp : last);
    if (!(du > 0)) du = last;
    last = du;
    const data = new Uint8Array(c.byteLength); c.copyTo(data);
    add(data, c.type, c.timestamp, du, j === 0 ? meta : undefined);
  });
}
function grabado(c){ return c.vChunks.length ? Math.min(CLIP, (performance.now() - c.vChunks[0].w) / 1000) : 0; }
const enPausa = c => Math.max(0, Math.ceil((c.pausaHasta - performance.now()) / 1000));

function save(c){
  if (c.estado !== 'grabando') { toast(`${c.pista}: la cámara está apagada`); return; }
  if (enPausa(c)) return;   // pausa tras cada clip para no llenar la lista de repetidos
  if (!c.vChunks.length || !c.vMeta) { toast(`${c.pista}: todavía no hay vídeo grabado. Espera un segundo.`); return; }
  const { vChunks, aChunks, vMeta, aMeta, aMux, aInfo, vMux, size } = c;
  const target = performance.now() - CLIP*1000;
  // último fotograma clave antes de "hace 50 s" (o el primero que haya)
  let i = -1;
  for (let k = 0; k < vChunks.length; k++) {
    if (vChunks[k].c.type !== 'key') continue;
    if (vChunks[k].w <= target) i = k; else { if (i < 0) i = k; break; }
  }
  const vs = vChunks.slice(i);
  // En la cámara IP, vídeo y sonido comparten reloj: se corta por la hora de la cámara.
  const as = c.ip ? aChunks.filter(x => x.c.timestamp >= vs[0].c.timestamp) : aMeta ? aChunks.filter(x => x.w >= vs[0].w) : [];
  try {
    const out = new Mp4Muxer.ArrayBufferTarget();
    const mux = new Mp4Muxer.Muxer({
      target: out,
      video: { codec: vMux, width: size.width, height: size.height },
      audio: as.length ? { codec: aMux, sampleRate: aInfo.sampleRate, numberOfChannels: aInfo.numberOfChannels } : undefined,
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset'
    });
    feed(vs, (d, t, ts, du, m) => mux.addVideoChunkRaw(d, t, ts, du, m), vMeta, 33333);
    feed(as, (d, t, ts, du, m) => mux.addAudioChunkRaw(d, t, ts, du, m), aMeta, 20000);
    mux.finalize();
    const secs = (vs[vs.length-1].c.timestamp - vs[0].c.timestamp) / 1e6;
    c.pausaHasta = performance.now() + PAUSA*1000;
    const clip = addClip(c, new Blob([out.buffer], {type: 'video/mp4'}), secs);
    queueVertical(clip, { vs, as, vMeta, aMeta, aMux, aInfo, vMux });
    toast((canchas.length > 1 ? `${c.pista}: ¡puntazo guardado!` : '¡Puntazo guardado!') + (as.length ? '' : ' (sin sonido)'));
  } catch (e) {
    console.error(e); toast(`${c.pista}: no se pudo guardar el clip (${e && e.message || e})`);
  }
  pintar();
}

$('start').onclick = () => { $('start').blur(); encender(activa); };
$('apagarBtn').onclick = () => { $('apagarBtn').blur(); if (activa.estado === 'apagada') encender(activa); else apagar(activa); };
$('save').onclick = () => { $('save').blur(); save(activa); };
$('todas').onclick = () => { $('todas').blur(); encenderTodas(); };

// ---------- Teclas y botones físicos ----------
// Los números (1, 2, 3…) guardan siempre en su cancha, se vea la pantalla que se vea.
// La barra espaciadora y las teclas que mandan los botones físicos (presentadores de diapositivas,
// controles de selfie) guardan en la cancha abierta, o en la única que haya.
const BUTTON_KEYS = new Set(['Space', 'PageDown', 'PageUp', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Enter', 'NumpadEnter', 'F5', 'KeyB', 'Period', 'AudioVolumeUp', 'AudioVolumeDown', 'MediaPlayPause', 'MediaTrackNext']);
const BUTTON_NAMES = new Set(['AudioVolumeUp', 'AudioVolumeDown', 'MediaPlayPause', 'MediaTrackNext', 'VolumeUp', 'VolumeDown']);
const libre = e => !e.ctrlKey && !e.altKey && !e.metaKey;
const isButton = e => libre(e) && (BUTTON_KEYS.has(e.code) || BUTTON_NAMES.has(e.key));
const typing = e => e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
const canchaDeNumero = e => libre(e) && /^[1-9]$/.test(e.key) ? canchas[e.key - 1] : null;
// En el panel con varias canchas, Espacio y Enter manejan los botones de la pantalla y las flechas la desplazan.
const deLaPantalla = e => !activa && canchas.length > 1 && (/^Arrow/.test(e.code) || (['Space', 'Enter', 'NumpadEnter'].includes(e.code) && e.target && ['BUTTON', 'A', 'SUMMARY'].includes(e.target.tagName)));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { hideQR(); return; }
  if (typing(e)) return;
  const n = canchaDeNumero(e);
  if (n) { e.preventDefault(); if (!e.repeat) save(n); return; }
  if (!isButton(e) || deLaPantalla(e)) return;
  e.preventDefault(); if (e.repeat) return;
  const c = activa || (canchas.length === 1 ? canchas[0] : null);
  if (c) save(c); else toast('Pulsa el número de la cancha: ' + canchas.map((_, i) => i + 1).join(', '));
});
document.addEventListener('keyup', e => { if (isButton(e) && !typing(e) && !deLaPantalla(e)) e.preventDefault(); });

let tt;
function toast(t){ const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('show'), 2600); }

// ---------- Panel con todas las canchas ----------
const crear = (tag, clase, texto) => { const e = document.createElement(tag); if (clase) e.className = clase; if (texto !== undefined) e.textContent = texto; return e; };
const abrir = (c, parte) => { location.hash = c ? c.id + (parte ? '/' + parte : '') : ''; };   // parte: 'clips' o 'ajustes'
function construirPanel(){
  $('panelLista').replaceChildren(...canchas.map(c => {
    const u = c.ui = {}, el = crear('article', 'cancha');
    u.ver = crear('button', 'ver'); u.canvas = crear('canvas'); u.canvas.width = 480; u.canvas.height = 270; u.tapa = crear('span', 'tapa');
    u.ver.append(u.canvas, u.tapa); u.ver.onclick = () => abrir(c);
    const cuerpo = crear('div', 'cuerpo'), fila = crear('div', 'fila');
    u.nombre = crear('h3'); u.chip = crear('span', 'chip'); fila.append(u.nombre, u.chip);
    u.aviso = crear('p', 'aviso'); u.sonido = crear('p', 'sonido'); u.sonTxt = crear('span'); u.sonBar = crear('i'); u.sonido.append(u.sonBar, u.sonTxt); u.info = crear('p', 'info');
    const acts = crear('div', 'pbtns');
    u.accion = crear('button', 'pri'); u.accion.onclick = () => { if (c.estado === 'apagada') encender(c); else save(c); };
    u.clips = crear('button', '', 'Ver clips'); u.clips.onclick = () => abrir(c, 'clips');
    u.ajustes = crear('button', '', 'Ajustes'); u.ajustes.onclick = () => abrir(c, 'ajustes');
    u.qr = crear('button', '', 'Último QR'); u.qr.onclick = () => { const x = clipsDe(c).find(k => k.remote); if (x) showQR(x); };
    acts.append(u.accion, u.clips, u.ajustes, u.qr); cuerpo.append(fila, u.aviso, u.sonido, u.info, acts); el.append(u.ver, cuerpo);
    return el;
  }));
  $('agregar').hidden = canchas.length >= MAX_CANCHAS;
}
$('agregar').onclick = async () => {
  $('agregar').disabled = true;
  // "Pista 1" -> "Pista 2"; si el nombre no lleva número, "Cancha 2".
  const m = /^(.*?)\s*\d+$/.exec(canchas[0].pista), base = m && m[1] || 'Cancha', usados = new Set(canchas.map(c => slugify(c.pista)));
  let n = canchas.length + 1; while (usados.has(slugify(`${base} ${n}`))) n++;
  const c = crearCancha({ id: nuevoId(), pista: `${base} ${n}`.slice(-20).trim(), cam: '' });
  canchas.push(c);
  // La que usaba "la predeterminada de Chrome" se queda fija con su cámara, para que no la use otra.
  for (const x of canchas) {
    if (x.cam !== 'web') continue;
    const d = x.devId && (await camaras()).find(d => d.deviceId === x.devId);
    if (d) { x.cam = 'id'; x.camId = d.deviceId; x.camName = d.label; } else if (x.estado === 'apagada') await elegirLibre(x);
  }
  await elegirLibre(c);
  guardarAjustes(); construirPanel(); pintar();
  $('agregar').disabled = false; toast(`${c.pista} agregada`);
};

// ---------- Cambiar entre el panel y una cancha ----------
function navegar(){
  const [id, parte] = location.hash.slice(1).split('/'), c = canchas.find(x => x.id === id) || null;
  activa = c;
  $('panel').hidden = !!c; $('detalle').hidden = !c;
  $('quitar').hidden = canchas.length < 2; soltarQuitar();
  $('ajustesBox').open = false; $('camMsg').textContent = ''; $('nombreMsg').textContent = '';
  if (c) {
    const v = $('view'); v.getContext('2d').clearRect(0, 0, v.width, v.height);
    $('cfgPista').value = c.pista; $('ajustesBox').open = parte === 'ajustes' || !c.cam;
    listarCamaras(); rellenarIP(c);
  }
  render(); pintar(); scrollTo(0, 0);
  if (c && parte === 'ajustes') verAjustes(); else if (c && parte === 'clips') $('clipsTit').scrollIntoView();
}
function verAjustes(){ $('ajustesBox').open = true; $('ajustesBox').scrollIntoView(); }
$('otraCam').onclick = () => { verAjustes(); $('cfgCam').focus(); };
addEventListener('hashchange', navegar);
$('volver').onclick = () => abrir(null);

$('cfgClub').value = club;
$('cfgClub').addEventListener('input', e => { club = e.target.value.trim(); guardarAjustes(); pintar(); });
$('cfgPista').addEventListener('input', e => {
  const v = e.target.value.trim(), s = slugify(v), otra = s && canchas.find(x => x !== activa && slugify(x.pista) === s);
  $('nombreMsg').textContent = !s ? 'Escribe un nombre con letras o números.' : otra ? 'Ya hay otra cancha con ese nombre: sus clips se mezclarían en el QR.' : '';
  if (!s || otra) return;
  activa.pista = v; guardarAjustes(); pintar();
});
$('cfgPista').addEventListener('blur', e => { if (activa) { e.target.value = activa.pista; $('nombreMsg').textContent = ''; } });

// Quitar una cancha: hay que pulsar dos veces.
let quitarT = null;
function soltarQuitar(){ clearTimeout(quitarT); quitarT = null; $('quitar').textContent = 'Quitar esta cancha'; $('quitarMsg').textContent = ''; }
$('quitar').onclick = () => {
  if (!quitarT) {
    $('quitar').textContent = `Sí, quitar ${activa.pista}`;
    $('quitarMsg').textContent = 'Sus clips dejarán de verse aquí, pero sus QR y la carpeta "clips" siguen igual hasta que caduquen.';
    quitarT = setTimeout(soltarQuitar, 8000); return;
  }
  const c = activa; apagar(c); canchas.splice(canchas.indexOf(c), 1); guardarAjustes(); construirPanel();
  if (SERVER) pedirIP('olvidar', { cancha: c.id }).catch(() => {});
  abrir(null); toast(`${c.pista} quitada`);
};

// ---------- Pone en pantalla el estado de cada cancha ----------
const aviso = c => c.error || (c.estado !== 'grabando' ? '' : c.sinSenal ? 'No llega la imagen de la cámara. Revisa el cable.'
  : c.negros >= SEGUNDOS_NEGROS ? 'La imagen se ve negra. Enciende la luz, destapa la cámara o revisa que sea la cámara correcta.'
  : c.reducida ? 'Graba con menos calidad: esta computadora no pudo con las cámaras a calidad completa. Prueba a conectar la cámara USB en otro puerto.'
  : c.lenta ? 'La computadora va lenta y el vídeo puede verse a saltos. Cierra otros programas.' : avisoSonido(c));
const estadoTxt = c => c.estado === 'apagada' ? 'APAGADA' : c.estado === 'encendiendo' ? 'ENCENDIENDO' : c.sinSenal ? 'SIN SEÑAL' : 'GRABANDO';
const poner = (el, t) => { if (el.textContent !== t) el.textContent = t; };
function pintar(){
  const grabando = canchas.filter(c => c.estado === 'grabando' && !c.sinSenal).length;
  poner($('clubTxt'), club || ' '); poner($('pistaTxt'), activa ? activa.pista : canchas.length === 1 ? '1 cancha' : `${canchas.length} canchas`);
  $('live').classList.toggle('off', activa ? activa.estado !== 'grabando' || activa.sinSenal : !grabando);
  poner($('liveTxt'), activa ? estadoTxt(activa) : `${grabando} DE ${canchas.length} GRABANDO`);
  if (!activa) {
    $('todas').hidden = !canchas.some(c => c.estado === 'apagada');
    poner($('todas'), canchas.length === 1 ? 'Encender cámara' : 'Encender las cámaras');
    for (const c of canchas) {
      const u = c.ui, on = c.estado === 'grabando', suyos = clipsDe(c), p = enPausa(c), t = aviso(c);
      poner(u.nombre, c.pista); u.ver.setAttribute('aria-label', `Ver ${c.pista}`);
      poner(u.chip, estadoTxt(c)); u.chip.classList.toggle('on', on && !c.sinSenal);
      u.tapa.hidden = on; poner(u.tapa, c.estado === 'encendiendo' ? 'Encendiendo…' : 'Cámara apagada');
      poner(u.aviso, t); pintarSonido(c, u.sonido, u.sonTxt, u.sonBar);
      poner(u.info, (suyos.length ? `${suyos.length} clip${suyos.length > 1 ? 's' : ''} · último a las ${hhmmss(new Date(suyos[0].date)).slice(0, 5)}` : 'Sin clips todavía') + ` · tecla ${numero(c)}`);
      poner(u.accion, c.estado === 'apagada' ? 'Encender' : p ? `Listo en ${p} s` : '¡Puntazo!');
      u.accion.disabled = c.estado === 'encendiendo' || (on && p > 0);
      u.qr.hidden = !suyos.some(x => x.remote);
    }
    return;
  }
  const c = activa, on = c.estado === 'grabando', s = grabado(c), p = enPausa(c), t = aviso(c);
  $('startBox').hidden = on; $('start').disabled = c.estado === 'encendiendo'; $('otraCam').hidden = !(c.estado === 'apagada' && c.error);
  poner($('camErr'), on ? '' : t || (c.estado === 'encendiendo' ? 'Encendiendo…' : 'La cámara graba sin parar. Cuando pase algo bueno, pulsa el botón y se guardan los últimos 50 segundos.'));
  poner($('camAviso'), on ? t : ''); pintarSonido(c, $('sonido'), $('sonTxt'), $('sonBar'));
  $('save').disabled = !on || p > 0;
  poner($('saveTxt'), p ? `Listo de nuevo en ${p} s` : 'Guarda los últimos 50 s');
  $('fill').style.width = (s / CLIP * 100) + '%';
  poner($('mlbl'), !on ? 'Cámara apagada' : p ? 'Clip guardado' : s >= CLIP - 0.5 ? 'Se guardarán los últimos 50 s' : `Se guardarán ${Math.floor(s)} s (lo grabado hasta ahora)`);
  poner($('teclas'), canchas.length === 1 ? 'También con la barra espaciadora o un botón inalámbrico' : `También con la barra espaciadora o la tecla ${numero(c)}. La tecla ${numero(c)} sirve desde cualquier pantalla.`);
  poner($('apagarBtn'), c.estado === 'apagada' ? 'Encender cámara' : 'Apagar cámara');
}
setInterval(() => {
  $('clock').textContent = hhmmss(new Date());
  for (const c of canchas) if (c.estado === 'grabando' && !c.ip) c.sinSenal = performance.now() - c.ultimoFotograma > 5000;
  pintar();
}, 500);
// Cada 10 s: ¿se están saltando muchos fotogramas?
setInterval(() => { for (const c of canchas) { c.lenta = c.vistos > 30 && c.saltados / c.vistos > .25; c.vistos = c.saltados = 0; } }, 10000);

// ---------- Clips guardados en este navegador (IndexedDB) ----------
let db = null;
function openDB(){
  return new Promise(res => {
    try {
      const q = indexedDB.open('puntazo', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('clips', {keyPath: 'id'});
      q.onsuccess = () => res(q.result); q.onerror = () => res(null);
    } catch(e) { res(null); }
  });
}
const store = mode => db.transaction('clips', mode).objectStore('clips');
let ultimoId = 0;
function addClip(cancha, blob, secs){
  const id = ultimoId = Math.max(Date.now(), ultimoId + 1);   // dos canchas pueden guardar a la vez
  const c = { id, cancha: cancha.id, date: new Date(), secs: Math.round(secs), blob, club, pista: cancha.pista };
  clips.unshift(c);
  if (db) try { store('readwrite').put(c); } catch(e){}
  render(c.cancha);
  if (SERVER) c.uploading = upload(c);
  return c;
}
function persist(c){
  if (!db || !clips.includes(c)) return;
  try { store('readwrite').put({id: c.id, cancha: c.cancha, date: c.date, secs: c.secs, blob: c.blob, club: c.club, pista: c.pista, remote: c.remote, nube: c.nube, sid: c.sid, pend: c.pend, mini: c.mini, vblob: c.vblob}); } catch(e){}
}

// ---------- Compartir por QR (solo si se abrió con "Iniciar Puntazo") ----------
const SERVER = location.protocol === 'http:' || location.protocol === 'https:';
$('mode').textContent = '';
// Estado de la conexión a internet (Supabase), visible en la pantalla.
async function nubeInfo(){
  if (!SERVER) return;
  try {
    const j = await (await fetch('/api/info')).json(), n = j.nube || {};
    const wait = /conectando/.test(n.msg || '');
    $('mode').textContent = n.ok
      ? 'Internet: conectado. Los QR funcionan desde cualquier sitio, también con datos móviles.'
      : wait ? 'Internet: conectando… (tarda unos segundos al abrir Puntazo)'
      : `Internet: NO conectado (${n.msg || 'sin configurar'}). Se vuelve a intentar solo.${n.pendientes ? ` Clips esperando para subir: ${n.pendientes}.` : ''} Mientras tanto, los QR solo funcionan con el móvil en la misma WiFi.`;
    $('mode').style.color = n.ok || wait ? '' : '#ffb4b4';
    if (wait) setTimeout(nubeInfo, 2000);
  } catch (e) {}
}
nubeInfo(); setInterval(nubeInfo, 15000);
if (!SERVER) {
  $('modeWarn').hidden = false;
  $('posterBtn').disabled = true; $('posterBtn').title = 'Abre Puntazo con "Iniciar Puntazo" para usar el QR';
}

// ---------- Contador de clips, espacio en disco y limpieza ----------
let registro = null;   // lo último que contó el servidor; null = todavía no se sabe
const gb = b => b >= 1e9 ? `${(b / 1e9).toFixed(b < 1e10 ? 1 : 0)} GB` : `${Math.round(b / 1e6)} MB`;
const nClips = n => `${n} clip${n === 1 ? '' : 's'}`;
const claveDia = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const textoDias = d => d === 0 ? 'No borrar nunca' : `Después de ${d} día${d === 1 ? '' : 's'}`;
async function leerRegistro(){
  if (!SERVER) return;
  try { const r = await fetch('/api/registro'); if (!r.ok) return; registro = await r.json(); } catch(e) { return; }
  cleanOld(); pintarCuenta(); pintarDisco();
}
function pintarCuenta(){
  const { contador } = registro, hoy = claveDia(new Date());
  const desde = claveDia(new Date(Date.now() - 29 * 864e5));
  const dias = Object.keys(contador).filter(d => d >= desde).sort().reverse();
  // Una columna por cancha: primero las actuales, luego las que ya no están pero tienen clips.
  const cols = new Map(canchas.map(c => [slugify(c.pista), c.pista]));
  for (const d of dias) for (const [s, x] of Object.entries(contador[d])) if (!cols.has(s)) cols.set(s, x.pista);
  const n = (d, s) => ((contador[d] || {})[s] || { n: 0 }).n, suma = d => [...cols.keys()].reduce((a, s) => a + n(d, s), 0);
  $('cuentaHoy').textContent = `hoy: ${nClips(suma(hoy))}`;
  if (!dias.length) { $('cuenta').replaceChildren(crear('div', 'empty', 'Aquí se verá cuántos clips se guardan cada día en cada cancha.')); return; }
  const fila = (nombre, valores, clase) => { const tr = crear('tr', clase); tr.append(crear('th', '', nombre), ...valores.map(v => crear('td', '', String(v)))); return tr; };
  const t = crear('table'), cab = crear('thead'), cuerpo = crear('tbody'), tr = crear('tr');
  tr.append(...['Día', ...cols.values(), 'Total'].map(x => crear('th', '', x))); cab.append(tr);
  for (const d of dias) cuerpo.append(fila(d === hoy ? 'Hoy' : `${+d.slice(6)} ${MESES[d.slice(4, 6) - 1].toLowerCase()}`, [...[...cols.keys()].map(s => n(d, s)), suma(d)]));
  const totales = [...cols.keys()].map(s => dias.reduce((a, d) => a + n(d, s), 0));
  cuerpo.append(fila('Últimos 30 días', [...totales, totales.reduce((a, b) => a + b, 0)], 'suma'));
  t.append(cab, cuerpo); $('cuenta').replaceChildren(t);
}
function pintarDisco(){
  const e = registro.espacio, sel = $('limpDias'), poco = e.nivel === 'poco' || e.nivel === 'muy poco';
  $('discoAviso').textContent = !poco ? '' : `Queda poco espacio en esta computadora: ${gb(e.libre)} libres, caben unos ${nClips(e.caben)} más. `
    + (registro.dias > 0 ? 'Elige menos días en "Ajustes del club" o libera espacio.' : 'Elige en "Ajustes del club" cuándo borrar los clips viejos, o libera espacio.');
  $('discoAviso').classList.toggle('grave', e.nivel === 'muy poco');
  $('discoTxt').textContent = `La carpeta "clips" tiene ${nClips(e.clips)} (${gb(e.bytes)}).` + (e.libre === null ? '' : ` Quedan ${gb(e.libre)} libres de ${gb(e.total)}.`);
  if (!$('limpOk').hidden) return;   // se está eligiendo: no se cambia lo elegido
  const ops = registro.opciones.map(d => { const o = crear('option', '', textoDias(d)); o.value = d; return o; });
  if (registro.dias === null) { const o = crear('option', '', 'Sin elegir (no se borra nada)'); o.value = ''; ops.unshift(o); }
  if (document.activeElement !== sel) { sel.replaceChildren(...ops); sel.value = registro.dias === null ? '' : registro.dias; }
}
let limpTurno = 0;
$('limpDias').onchange = async e => {
  const v = e.target.value, turno = ++limpTurno; e.target.blur();
  $('limpOk').hidden = true; $('limpMsg').textContent = '';
  if (v === '' || Number(v) === registro.dias) { pintarDisco(); return; }
  try {
    const r = await fetch('/api/limpieza?dias=' + v), j = await r.json();
    if (!r.ok) throw new Error(j.error);
    if (turno !== limpTurno) return;
    $('limpMsg').textContent = v === '0' ? 'Los clips no se borrarán nunca solos.'
      : j.clips ? `Al guardar se borrarán ahora ${nClips(j.clips)} (${gb(j.bytes)}) de la carpeta "clips" y de esta página. No se pueden recuperar.`
      : 'Ahora mismo no se borra ningún clip. Se borrarán solos cuando cumplan esos días.';
    $('limpOk').textContent = v !== '0' && j.clips ? `Sí, borrar ${nClips(j.clips)} y guardar` : 'Guardar'; $('limpOk').hidden = false;
  } catch(x) { if (turno === limpTurno) { $('limpMsg').textContent = 'No se pudo cambiar. ¿Está abierta la ventana negra?'; pintarDisco(); } }
};
$('limpOk').onclick = async () => {
  $('limpOk').disabled = true;
  try {
    const r = await fetch('/api/limpieza', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ dias: Number($('limpDias').value) }) });
    if (!r.ok) throw new Error((await r.json()).error);
    $('limpOk').hidden = true; $('limpMsg').textContent = 'Guardado.'; await leerRegistro(); pintar();
  } catch(x) { $('limpMsg').textContent = 'No se pudo guardar. ¿Está abierta la ventana negra?'; }
  $('limpOk').disabled = false;
};
leerRegistro(); setInterval(leerRegistro, 60000);

// ---------- Cartel con el QR fijo de la cancha (para imprimir) ----------
$('posterBtn').onclick = async () => {
  const c = activa;
  try {
    const r = await fetch('/api/pista-url?pista=' + encodeURIComponent(c.pista));
    const { url } = await r.json();
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    const img = new Image(); img.alt = 'Código QR de la cancha'; img.src = q.createDataURL(10, 2);
    $('posterQR').replaceChildren(img);
    $('posterPista').textContent = c.pista;
    $('posterClub').textContent = club;
    $('posterUrl').textContent = url;
    $('poster').classList.add('show');
  } catch (e) { toast('No se pudo crear el cartel. ¿Está abierta la ventana negra?'); }
};
$('posterClose').onclick = () => $('poster').classList.remove('show');
$('posterPrint').onclick = () => window.print();

async function upload(c){
  try {
    const r = await fetch('/api/clips', { method: 'POST', headers: {'Content-Type': 'video/mp4', 'X-Puntazo-Name': encodeURIComponent(fileName(c)), 'X-Puntazo-Pista': encodeURIComponent(c.pista || ''), 'X-Puntazo-Club': encodeURIComponent(c.club || '')}, body: c.blob });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    c.remote = j.url; c.nube = !!j.nube; c.sid = j.id; c.pend = !!j.pendiente;
    persist(c); render(c.cancha); pintar(); leerRegistro();
    mandarMini(c).then(() => { if (c.mini) persist(c); });
    if (c.pend) { c.nuevo = true; vigilar(); } else anunciar(c);   // con internet, el QR sale al terminar la subida
  } catch (e) {
    console.error(e); toast(`${c.pista}: no se pudo preparar el QR. ¿Está abierta la ventana negra?`);
  }
}

// ---------- Miniatura para la lista del móvil ----------
// Una imagen pequeña de casi al final del clip, que es cuando se pulsa el botón.
async function sacarMini(blob){
  const v = document.createElement('video'), url = URL.createObjectURL(blob);
  const espera = que => new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error('miniatura: tardó demasiado')), 8000);
    v.addEventListener(que, () => { clearTimeout(t); ok(); }, { once: true });
    v.addEventListener('error', () => { clearTimeout(t); no(new Error('miniatura: vídeo no legible')); }, { once: true });
  });
  try {
    v.muted = true; v.preload = 'auto';
    const cargado = espera('loadeddata'); v.src = url; await cargado;
    const movido = espera('seeked'); v.currentTime = Math.max(0, (v.duration || 0) - 3); await movido;
    const k = document.createElement('canvas'); k.width = 320; k.height = Math.round(320 * v.videoHeight / v.videoWidth) || 180;
    k.getContext('2d').drawImage(v, 0, 0, k.width, k.height);
    return await new Promise(r => k.toBlob(r, 'image/jpeg', .72));
  } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
}
// Si falla, el clip se comparte igual, sin imagen.
async function mandarMini(c){
  if (!SERVER || !c.sid || c.mini) return;
  try {
    const b = await sacarMini(c.blob);
    const r = b && await fetch(`/api/clips/${c.sid}/mini`, { method: 'POST', headers: {'Content-Type': 'image/jpeg'}, body: b });
    if (r && (r.ok || r.status === 404)) c.mini = true;   // 404: el clip ya no está en la carpeta
  } catch (e) { console.warn(e); }
}
// Los clips guardados antes de que hubiera miniaturas, de uno en uno.
async function minisPendientes(){
  for (const c of [...clips]) if (c.sid && !c.mini) { await mandarMini(c); if (c.mini) persist(c); }
}

// El QR sale solo si no tapa el de otra cancha, no interrumpe a quien está viendo otra y no hay uno más nuevo.
function anunciar(c){
  const estorba = (qrDe && qrDe !== c && (qrDe.cancha !== c.cancha || qrDe.id > c.id)) || $('poster').classList.contains('show');
  if ((!activa || activa.id === c.cancha) && !estorba) showQR(c); else toast(`${c.pista}: QR listo`);
}

// Sigue la subida de los clips que aún no están en internet y cambia su QR cuando llegan.
let vigilando = false;
const esperandoSubir = () => clips.filter(c => c.pend && c.sid);
async function vigilar(){
  if (vigilando || !SERVER) return;
  vigilando = true;
  for (let lista; (lista = esperandoSubir()).length; await new Promise(r => setTimeout(r, 2000))) {
    let j;
    try { const r = await fetch('/api/nube?ids=' + lista.slice(0, 200).map(c => c.sid)); if (!r.ok) continue; j = await r.json(); } catch (e) { continue; }
    for (const c of lista) {
      const n = j[c.sid];
      if (!n) continue;
      if (n.estado === 'pendiente') {
        c.pct = n.pct; c.fallo = n.fallo; textoQR(c);
        if (n.fallo && c.nuevo && !c.wifi) { c.wifi = true; anunciar(c); nubeInfo(); }   // sin internet: de momento, el QR de la WiFi
        continue;
      }
      c.pend = false;
      if (n.estado === 'lista') { c.remote = n.url; c.nube = true; }
      persist(c); textoQR(c); pintar(); nubeInfo();
      if (qrDe === c) showQR(c); else if (c.nube && c.nuevo) anunciar(c);
      c.nuevo = false;
    }
  }
  vigilando = false;
}
function textoQR(c){
  if (c.qb) c.qb.textContent = !c.pend ? 'QR' : c.fallo ? 'QR (WiFi)' : `Subiendo ${c.pct || 0} %`;
  if (qrDe === c) $('qrHint').textContent = pistaQR(c);
}
const pistaQR = c => c.nube ? 'Escanea con la cámara del móvil'
  : !c.pend ? 'Escanea con la cámara del móvil (misma WiFi)'
  : c.fallo ? 'Este QR solo sirve en la misma WiFi. Internet falló y se vuelve a intentar solo.'
  : `Este QR solo sirve en la misma WiFi. El de internet sale aquí al terminar de subir (${c.pct || 0} %).`;

let qrTimer = null, qrDe = null;   // qrDe: el clip cuyo QR se está mostrando
function showQR(c){
  qrDe = c;
  $('qrPista').textContent = `${c.pista || ''} · ${hhmmss(new Date(c.date))}`;
  $('qrHint').textContent = pistaQR(c);
  const q = qrcode(0, 'M'); q.addData(c.remote); q.make();
  const img = new Image(); img.alt = 'Código QR para descargar el clip'; img.src = q.createDataURL(8, 2);
  $('qrCode').replaceChildren(img);
  $('qrUrl').textContent = c.remote;
  $('qr').classList.add('show');
  let left = 30;
  clearInterval(qrTimer);
  const upd = () => { $('qrCount').textContent = `Se cierra solo en ${left} s`; if (left-- <= 0) hideQR(); };
  upd(); qrTimer = setInterval(upd, 1000);
}
function hideQR(){ qrDe = null; clearInterval(qrTimer); $('qr').classList.remove('show'); }
$('qrClose').onclick = hideQR;
$('qr').addEventListener('click', e => { if (e.target === $('qr')) hideQR(); });
function delClip(id){
  const c = clips.find(x => x.id === id);
  if (c && c.url) URL.revokeObjectURL(c.url);
  clips = clips.filter(x => x.id !== id);
  if (db) try { store('readwrite').delete(id); } catch(e){}
  render();
}
// Nombre del archivo al descargar, p. ej. "Puntazo - Mi club - Cancha 1 - 25 nov 2026 07.02.04.mp4"
function fileName(c){
  const d = new Date(c.date), ext = (c.blob.type || '').includes('mp4') ? 'mp4' : 'webm';
  const parts = ['Puntazo', c.club === undefined ? club : c.club, c.pista, `${d.getDate()} ${MESES[d.getMonth()].toLowerCase()} ${d.getFullYear()} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`];
  return parts.filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim() + '.' + ext;
}
// ---------- Versión vertical para Instagram y TikTok ----------
// Se hace después de guardar, sin prisa: se descomprime el clip, cada fotograma se coloca
// en una imagen vertical (vídeo al centro, el mismo vídeo desenfocado de fondo, logo arriba)
// y se vuelve a comprimir. El sonido es el mismo. Todas las canchas comparten una sola cola.
const VW = 720, VH = 1280;
let vQueue = Promise.resolve();
function queueVertical(c, job){
  if (!window.VideoDecoder) return;
  c.vbusy = true; render(c.cancha);
  vQueue = vQueue.then(() => makeVertical(job)).then(async blob => {
    c.vbusy = false; c.vblob = blob; persist(c); render(c.cancha);
    if (SERVER) {
      try { await c.uploading; } catch(e){}
      if (c.sid) await fetch(`/api/clips/${c.sid}/vertical`, { method: 'POST', headers: {'Content-Type': 'video/mp4'}, body: blob }).catch(() => {});
    }
  }).catch(e => { console.error('vertical', e); c.vbusy = false; render(c.cancha); });
}
// Espera a que el compresor tenga hueco. Con el aviso "dequeue" y no solo con un temporizador:
// Chrome frena los temporizadores cuando la ventana está detrás de otra.
const hueco = x => new Promise(r => { const t = setTimeout(r, 50); x.addEventListener('dequeue', () => { clearTimeout(t); r(); }, { once: true }); });

function drawLogo(ctx, cx, y){
  ctx.save();
  ctx.font = `italic 800 64px ${COND}`; ctx.textBaseline = 'middle';
  const tw = ctx.measureText('PUNTAZO').width, r = 26, gap = 18, w = r*2 + gap + tw, x = cx - w/2;
  ctx.fillStyle = '#dff23a'; ctx.beginPath(); ctx.arc(x + r, y, r, 0, 7); ctx.fill();
  ctx.strokeStyle = '#0b1a00'; ctx.lineWidth = 3.5; ctx.beginPath();
  ctx.moveTo(x + r - 13, y - 15); ctx.quadraticCurveTo(x + r - 3, y, x + r - 13, y + 15);
  ctx.moveTo(x + r + 13, y - 15); ctx.quadraticCurveTo(x + r + 3, y, x + r + 13, y + 15); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 12;
  ctx.fillText('PUNTAZO', x + r*2 + gap, y + 3);
  ctx.restore();
}
async function makeVertical({ vs, as, vMeta: meta, aMeta: am, aMux: amux, aInfo: ai, vMux: vmux }){
  // Compresor para 720x1280
  let enc = null, cfg = null;
  const base = { width: VW, height: VH, bitrate: 4_000_000, framerate: 30 };
  for (const [c, m] of [[{...base, codec: 'avc1.420028', avc: {format: 'avc'}}, 'avc'], [{...base, codec: 'avc1.4d4028', avc: {format: 'avc'}}, 'avc'], [{...base, codec: 'vp09.00.40.08'}, 'vp9']]) {
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) { cfg = [c, m]; break; } } catch(e){}
  }
  if (!cfg) throw new Error('sin codificador vertical');
  const outChunks = []; let outMeta = null, encErr = null;
  enc = new VideoEncoder({ output: (c, m) => { if (m && m.decoderConfig) outMeta = m; outChunks.push({c}); }, error: e => { encErr = e; } });
  enc.configure(cfg[0]);

  const cv = new OffscreenCanvas(VW, VH), ctx = cv.getContext('2d');
  const small = new OffscreenCanvas(48, 85), sctx = small.getContext('2d');   // fondo: imagen diminuta ampliada = desenfoque barato
  const vidH = Math.round(VW * 9 / 16), vidY = Math.round((VH - vidH) / 2);
  let lastKey = -Infinity, decErr = null;
  const frames = [];
  const dec = new VideoDecoder({ output: f => frames.push(f), error: e => { decErr = e; } });
  dec.configure(meta.decoderConfig);

  const drawFrame = f => {
    // fondo desenfocado y oscurecido
    const srcW = f.displayWidth, srcH = f.displayHeight, sw = srcH * 48 / 85;
    sctx.drawImage(f, (srcW - sw) / 2, 0, sw, srcH, 0, 0, 48, 85);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, 0, 0, VW, VH);
    ctx.fillStyle = 'rgba(4,12,20,.55)'; ctx.fillRect(0, 0, VW, VH);
    // vídeo centrado, con un filo fino
    ctx.drawImage(f, 0, vidY, VW, vidH);
    ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(0, vidY - 2, VW, 2); ctx.fillRect(0, vidY + vidH, VW, 2);
    // solo el logo arriba: el marcador ya va dentro del vídeo
    drawLogo(ctx, VW / 2, vidY / 2 + 10);
    const vf = new VideoFrame(cv, { timestamp: f.timestamp, duration: f.duration || undefined });
    const keyFrame = f.timestamp - lastKey >= 1e6; if (keyFrame) lastKey = f.timestamp;
    enc.encode(vf, { keyFrame }); vf.close(); f.close();
  };
  const pumpOut = async () => {
    while (frames.length) {
      while (enc.encodeQueueSize > 4) await hueco(enc);
      drawFrame(frames.shift());
    }
  };
  for (const x of vs) {
    if (decErr || encErr) throw (decErr || encErr);
    while (dec.decodeQueueSize > 6) { await pumpOut(); await hueco(dec); }
    dec.decode(x.c);
    await pumpOut();
  }
  await dec.flush(); await pumpOut(); dec.close();
  await enc.flush(); enc.close();
  if (decErr || encErr) throw (decErr || encErr);
  if (!outChunks.length || !outMeta) throw new Error('vertical vacío');

  const out = new Mp4Muxer.ArrayBufferTarget();
  const mux = new Mp4Muxer.Muxer({
    target: out,
    video: { codec: cfg[1], width: VW, height: VH },
    audio: as.length ? { codec: amux, sampleRate: ai.sampleRate, numberOfChannels: ai.numberOfChannels } : undefined,
    fastStart: 'in-memory', firstTimestampBehavior: 'offset'
  });
  feed(outChunks, (d, t, ts, du, m) => mux.addVideoChunkRaw(d, t, ts, du, m), outMeta, 33333);
  feed(as, (d, t, ts, du, m) => mux.addAudioChunkRaw(d, t, ts, du, m), am, 20000);
  mux.finalize();
  return new Blob([out.buffer], {type: 'video/mp4'});
}
// Lista de clips de la cancha abierta. Con "de", solo si los que cambiaron son de esa cancha.
function render(de){
  const box = $('clips');
  if (!activa) { box.replaceChildren(); return; }
  if (de && de !== activa.id) return;
  const suyos = clipsDe(activa);
  $('count').textContent = suyos.length ? `${suyos.length} guardado${suyos.length>1?'s':''}` : '';
  if (!suyos.length) { box.innerHTML = '<div class="empty">Aún no hay clips en esta cancha. Pulsa ¡Puntazo! cuando pase algo bueno.</div>'; return; }
  box.innerHTML = '';
  suyos.forEach((c, idx) => {
    if (!c.url) c.url = URL.createObjectURL(c.blob);
    const el = document.createElement('div'); el.className = 'clip';
    const v = document.createElement('video'); v.controls = true; v.preload = 'metadata'; v.src = c.url;
    const b = document.createElement('div'); b.className = 'body';
    const m = document.createElement('div'); m.className = 'meta';
    const d = new Date(c.date);
    const t = document.createElement('span'); t.className = 'num'; t.textContent = `Puntazo #${suyos.length - idx}`;
    const s = document.createElement('span'); s.className = 'when'; s.textContent = `${hhmmss(d)} · ${c.secs} s`;
    m.append(t, s);
    const a = document.createElement('div'); a.className = 'acts';
    const dl = document.createElement('a'); dl.href = c.url; dl.download = fileName(c); dl.textContent = 'Descargar';
    const del = document.createElement('button'); del.textContent = 'Borrar'; del.onclick = () => delClip(c.id);
    a.append(dl);
    if (c.vblob) {
      if (!c.vurl) c.vurl = URL.createObjectURL(c.vblob);
      const vl = document.createElement('a'); vl.href = c.vurl; vl.download = fileName(c).replace(/\.mp4$/, ' (vertical).mp4'); vl.textContent = 'Vertical'; vl.title = 'Versión vertical para Instagram y TikTok';
      a.append(vl);
    } else if (c.vbusy) {
      const vb = document.createElement('span'); vb.className = 'vbusy'; vb.textContent = 'Vertical…'; a.append(vb);
    }
    if (c.remote) { const qb = document.createElement('button'); qb.className = 'qrb'; qb.onclick = () => showQR(c); a.append(qb); c.qb = qb; textoQR(c); }
    a.append(del); b.append(m, a); el.append(v, b); box.append(el);
  });
}
construirPanel(); navegar();
openDB().then(d => {
  db = d; if (!db) return;
  const q = store('readonly').getAll();
  // Los clips de la versión anterior no dicen de qué cancha son: son de la primera, que entonces era la única.
  q.onsuccess = () => {
    const ya = new Set(clips.map(c => c.id));
    clips = [...clips, ...q.result.filter(c => !ya.has(c.id)).map(c => ({ ...c, cancha: c.cancha || 'c1' }))].sort((a,b) => b.id - a.id);
    // Clips de hasta 2 días que se quedaron sin subir, también los de versiones anteriores.
    for (const c of clips) if (c.sid && !c.nube && c.pend === undefined) c.pend = true;
    cleanOld(); render(); pintar(); vigilar(); minisPendientes();
  };
});
// Los clips viejos desaparecen de aquí solo si se eligieron los días en "Ajustes del club".
function cleanOld(){
  if (!registro || !(registro.dias > 0)) return;
  const limit = Date.now() - registro.dias*864e5;
  const old = clips.filter(c => c.id < limit);
  if (!old.length) return;
  for (const c of old) { if (c.url) URL.revokeObjectURL(c.url); if (db) try { store('readwrite').delete(c.id); } catch(e){} }
  clips = clips.filter(c => c.id >= limit);
  render();
}
setInterval(cleanOld, 10*60e3);
}
</script>
