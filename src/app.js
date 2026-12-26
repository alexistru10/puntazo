<script>
{
const $ = id => document.getElementById(id);
const CLIP = 50;          // segundos que se guardan al pulsar
const KEEP = CLIP + 4;    // segundos que se guardan en memoria
const KEY_EVERY = 1e6;    // un fotograma clave cada segundo (µs)
const PAUSA = 5;          // segundos de pausa entre un clip y el siguiente
const BORRAR_HORAS = 24;  // los clips se borran solos pasadas estas horas

let vEnc = null, aEnc = null, vMeta = null, aMeta = null, vMux = '', aMux = '', aInfo = null, size = null;
let vChunks = [], aChunks = [], clips = [], camIP = false;

// ---------- Grabación en bucle con un solo codificador ----------
// Cada fotograma se dibuja con el marcador encima, se comprime una vez
// y se guarda en una "cinta" de 54 s.
// Lo más viejo se va borrando. Al pulsar, se copia el trozo final a un MP4.
// ---------- Ajustes (nombre del club y pista) ----------
const cfg = { club: 'Mi club de pádel', pista: 'Pista 1', cam: 'web', camId: '', camName: '' };   // cam: 'web' (predeterminada), 'id' (la elegida: camId y camName) o 'ip' (cámara de red)
try { Object.assign(cfg, JSON.parse(localStorage.getItem('puntazo-cfg') || '{}')); } catch(e){}
function applyCfg(){
  $('clubTxt').textContent = cfg.club || ' ';
  $('pistaTxt').textContent = cfg.pista || '';
  $('cfgClub').value = cfg.club; $('cfgPista').value = cfg.pista;
}
for (const [id, k] of [['cfgClub','club'], ['cfgPista','pista']]) {
  $(id).addEventListener('input', e => {
    cfg[k] = e.target.value.trim();
    try { localStorage.setItem('puntazo-cfg', JSON.stringify(cfg)); } catch(e){}
    $('clubTxt').textContent = cfg.club || ' '; $('pistaTxt').textContent = cfg.pista;
  });
}
applyCfg();

const pad = n => String(n).padStart(2,'0');
const MESES = ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
const hhmmss = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
setInterval(() => { $('clock').textContent = hhmmss(new Date()); }, 500);
$('clock').textContent = hhmmss(new Date());

// ---------- Marcador que va "pegado" al vídeo ----------
const COND = "'Barlow Condensed', 'Arial Narrow', Arial, sans-serif";
function slant(ctx, x, y, w, h, k, color){
  ctx.fillStyle = color; ctx.beginPath();
  ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w - k, y + h); ctx.lineTo(x, y + h); ctx.closePath(); ctx.fill();
}
function drawOverlay(ctx, W, H, now){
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
  const club = (cfg.club || '').toUpperCase(), pista = cfg.pista || '';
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

async function firstSupported(list, Klass){
  for (const [cfg, mux] of list) {
    try { const r = await Klass.isConfigSupported(cfg); if (r.supported) return [cfg, mux]; } catch(e){}
  }
  return [null, null];
}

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

// Prepara el compresor y devuelve la función que recibe cada fotograma de la cámara.
async function prepareVideo(width, height){
  size = { width, height };
  const base = { ...size, bitrate: 4_000_000, framerate: 30, latencyMode: 'realtime' };
  // Varias opciones de compresión: si una falla en este PC, se prueba la siguiente.
  const all = [];
  for (const hw of ['no-preference', 'prefer-software']) {
    all.push([{...base, hardwareAcceleration: hw, codec: 'avc1.420028', avc: {format: 'avc'}}, 'avc']);
    all.push([{...base, hardwareAcceleration: hw, codec: 'avc1.4d4028', avc: {format: 'avc'}}, 'avc']);
    all.push([{...base, hardwareAcceleration: hw, codec: 'vp09.00.40.08'}, 'vp9']);
  }
  const cands = [];
  for (const c of all) { try { if ((await VideoEncoder.isConfigSupported(c[0])).supported) cands.push(c); } catch(e){} }
  if (!cands.length) throw new Error('codec');
  let ci = -1, gotOutput = false, watchdog = null;
  const nextEncoder = why => {
    if (why) console.warn('Codificador falló, probando otro:', why);
    try { if (vEnc && vEnc.state !== 'closed') vEnc.close(); } catch(e){}
    ci++;
    if (ci >= cands.length) { vEnc = null; showError('Este PC no consigue comprimir el vídeo. Prueba con Google Chrome actualizado.'); return; }
    vChunks = []; vMeta = null; gotOutput = false; lastKey = -Infinity;
    vMux = cands[ci][1];
    vEnc = new VideoEncoder({
      output: (c, meta) => { gotOutput = true; if (meta && meta.decoderConfig) vMeta = meta; vChunks.push({c, w: performance.now()}); trim(vChunks, true); },
      error: e => nextEncoder(e && e.message || String(e))
    });
    try { vEnc.configure(cands[ci][0]); } catch (e) { return nextEncoder(e.message); }
    clearTimeout(watchdog);
    const mine = ci;
    watchdog = setTimeout(() => { if (ci === mine && !gotOutput) nextEncoder('sin vídeo tras 4 s'); }, 4000);
  };
  let lastKey = -Infinity;
  nextEncoder();
  const cv = $('view'); cv.width = size.width; cv.height = size.height;
  const ctx = cv.getContext('2d');
  return frame => {
    // La imagen se ajusta entera, sin deformarla (la webcam ya viene a la medida justa).
    const e = Math.min(size.width / frame.displayWidth, size.height / frame.displayHeight), w = frame.displayWidth * e, h = frame.displayHeight * e;
    if (w < size.width - 2 || h < size.height - 2) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, size.width, size.height); }
    ctx.drawImage(frame, (size.width - w) / 2, (size.height - h) / 2, w, h);
    drawOverlay(ctx, size.width, size.height, new Date());
    const ts = frame.timestamp; frame.close();
    if (!vEnc || vEnc.state !== 'configured' || vEnc.encodeQueueSize > 3) return;   // si el PC va lento, salta un fotograma
    const vf = new VideoFrame(cv, {timestamp: ts});
    const keyFrame = ts - lastKey >= KEY_EVERY;
    if (keyFrame) lastKey = ts;
    try { vEnc.encode(vf, {keyFrame}); } catch (e) { nextEncoder(e.message); }
    vf.close();
  };
}

// Cámara IP: el vídeo llega por la red a través del servidor local (ver camara-ip.js).
async function startIP(){
  const onFrame = await prepareVideo(1280, 720);
  camIP = true;
  await new Promise(primera => {
    let encendida = false;
    CamaraIP.conectar({
      onFrame,
      onAudio: c => {
        if (!aMeta) { aMeta = CamaraIP.AUDIO.meta; aInfo = CamaraIP.AUDIO.info; aMux = 'aac'; }
        aChunks.push({c, w: performance.now()}); trim(aChunks, false);
      },
      onEstado: (ok, motivo) => {
        if (ok && !encendida) { encendida = true; primera(); }
        if (!encendida) { $('camErr').textContent = `No llega el vídeo: ${motivo}. Sigo intentándolo…`; return; }
        $('live').classList.toggle('off', !ok); $('liveTxt').textContent = ok ? 'EN VIVO' : 'SIN SEÑAL';
        if (!ok) toast('Cámara sin señal. Reconectando…');
      }
    });
  });
  setInterval(meter, 500); meter();
}

async function startRecording(stream){
  const vt = stream.getVideoTracks()[0], at = stream.getAudioTracks()[0];
  const st = vt.getSettings();
  pump(vt, await prepareVideo((st.width || 1280) & ~1, (st.height || 720) & ~1));

  if (at) {
    const as = at.getSettings();
    const ab = { sampleRate: as.sampleRate || 48000, numberOfChannels: Math.min(as.channelCount || 1, 2), bitrate: 128000 };
    let aCfg;
    [aCfg, aMux] = await firstSupported([[{...ab, codec: 'mp4a.40.2'}, 'aac'], [{...ab, codec: 'opus'}, 'opus']], AudioEncoder);
    if (aCfg) {
      aInfo = ab;
      aEnc = new AudioEncoder({
        output: (c, meta) => { if (meta && meta.decoderConfig) aMeta = meta; aChunks.push({c, w: performance.now()}); trim(aChunks, false); },
        error: e => { console.error(e); aEnc = null; }
      });
      aEnc.configure(aCfg);
      pump(at, data => { if (aEnc) aEnc.encode(data); data.close(); });
    }
  }
  setInterval(meter, 500); meter();
}

function meter(){
  const have = vChunks.length ? (performance.now() - vChunks[0].w)/1000 : 0;
  const ready = Math.min(CLIP, have);
  $('fill').style.width = (ready/CLIP*100) + '%';
  if (!cooling) $('mlbl').textContent = ready >= CLIP - 0.5 ? 'Se guardarán los últimos 50 s' : `Se guardarán ${Math.floor(ready)} s (lo grabado hasta ahora)`;
}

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

function showError(t){ $('mlbl').textContent = t; toast(t); }

function save(){
  if (!vChunks.length || !vMeta) { showError('Todavía no hay vídeo grabado. Espera un segundo y vuelve a pulsar.'); return; }
  const target = performance.now() - CLIP*1000;
  // último fotograma clave antes de "hace 30 s" (o el primero que haya)
  let i = -1;
  for (let k = 0; k < vChunks.length; k++) {
    if (vChunks[k].c.type !== 'key') continue;
    if (vChunks[k].w <= target) i = k; else { if (i < 0) i = k; break; }
  }
  const vs = vChunks.slice(i);
  // En la cámara IP, vídeo y sonido comparten reloj: se corta por la hora de la cámara.
  const as = camIP ? aChunks.filter(x => x.c.timestamp >= vs[0].c.timestamp) : aEnc && aMeta ? aChunks.filter(x => x.w >= vs[0].w) : [];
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
    const c = addClip(new Blob([out.buffer], {type: 'video/mp4'}), secs);
    queueVertical(c, { vs, as, vMeta, aMeta, aMux, aInfo, vMux });
    toast('¡Puntazo guardado!');
    cooldown();
  } catch (e) {
    console.error(e); showError('No se pudo guardar el clip: ' + (e && e.message || e));
  }
}

$('start').onclick = async () => {
  if (!window.VideoEncoder || !window.MediaStreamTrackProcessor || !window.Mp4Muxer) {
    $('camErr').textContent = 'Este navegador no sirve para esto. Abre el archivo con Chrome o Edge.'; return;
  }
  if (cfg.cam === 'ip') return encenderIP();
  let stream;
  const video = {width:{ideal:1280}, height:{ideal:720}, frameRate:{ideal:30}};
  if (cfg.cam === 'id') {
    // Si la cámara elegida no está, se avisa: no se graba con otra sin que nadie se entere.
    const id = await buscarElegida();
    if (!id) { $('camErr').textContent = `No encuentro la cámara "${cfg.camName}". Revisa que esté conectada o elige otra en "Ajustes de la pista".`; return; }
    video.deviceId = { exact: id };
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
  } catch (e) {
    try { stream = await navigator.mediaDevices.getUserMedia({ video }); }
    catch (e2) { if (e2.name === 'NotReadableError') { $('camErr').textContent = 'Otro programa está usando la cámara (Zoom, la app Cámara…). Ciérralo y vuelve a probar.'; return; }
      $('camErr').textContent = 'No pude abrir la cámara. Dale permiso en el navegador (icono de la cámara junto a la dirección) y vuelve a probar.'; return; }
  }
  await encender(() => startRecording(stream));
  listarCamaras();
};
async function encender(grabar){
  try { await document.fonts.load(`800 30px 'Barlow Condensed'`); await document.fonts.load(`italic 800 30px 'Barlow Condensed'`); } catch(e){}
  try { await grabar(); }
  catch (e) { $('camErr').textContent = 'Tu navegador no puede comprimir vídeo. Prueba con Chrome o Edge actualizados.'; $('start').disabled = false; return; }
  $('startBox').style.display = 'none';
  $('live').classList.remove('off'); $('liveTxt').textContent = 'EN VIVO';
  $('save').disabled = false; grabando = true;
}
async function encenderIP(){
  $('start').disabled = true; $('camErr').textContent = 'Conectando con la cámara IP…';
  const e = await estadoIP();
  if (!e || !e.lista) {
    $('camErr').textContent = !e ? 'Abre Puntazo en esta computadora con "Iniciar Puntazo" (localhost).' : 'Primero configura la cámara IP en "Ajustes de la pista", aquí abajo.';
    $('start').disabled = false; return;
  }
  const t = avisoDescarga(x => { $('camErr').textContent = x; });
  await encender(startIP);
  clearInterval(t);
}

// ---------- Ajustes de la cámara IP ----------
async function estadoIP(){
  try { const r = await fetch('/api/camara'); return r.ok ? await r.json() : null; } catch(e) { return null; }
}
// La primera vez se descarga FFmpeg: muestra cuánto falta.
function avisoDescarga(decir){
  return setInterval(async () => { const e = await estadoIP(); if (e && e.descargando && e.pct) decir(`Preparando la cámara por primera vez: ${e.pct} %`); }, 1000);
}
async function pedirIP(que, datos){
  let r;
  try { r = await fetch('/api/camara/' + que, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(datos || {}) }); }
  catch(e) { throw new Error('No contesta Puntazo. ¿Está abierta la ventana negra?'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Algo falló. Vuelve a probar.');
  return j;
}
const ipMsg = t => { $('ipMsg').textContent = t; };
// ---------- Elegir la cámara ----------
// Chrome solo dice los nombres de las cámaras cuando ya tiene permiso para usarlas.
let grabando = false, trabajos = 0;   // trabajos: clips que aún se están subiendo o preparando
const guardarCfg = () => { try { localStorage.setItem('puntazo-cfg', JSON.stringify(cfg)); } catch(x){} };
async function camaras(){
  try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch(e) { return []; }
}
async function buscarElegida(){
  const l = await camaras();
  // El identificador puede cambiar (otro puerto USB, borrar datos de Chrome): entonces se busca por el nombre.
  const c = l.find(d => d.deviceId && d.deviceId === cfg.camId) || l.find(d => d.label && d.label === cfg.camName);
  if (c) { if (cfg.camId !== c.deviceId) { cfg.camId = c.deviceId; guardarCfg(); } return c.deviceId; }
  return l.length && !l.some(d => d.label) ? cfg.camId : '';   // sin permiso todavía: Chrome lo pedirá al encender
}
const nombreCam = s => s.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '');
async function listarCamaras(){
  const sel = $('cfgCam'), l = (await camaras()).filter(d => d.label && d.deviceId);
  if (cfg.cam === 'id') await buscarElegida();
  sel.querySelectorAll('.con').forEach(o => o.remove());
  const ops = l.map(d => [d.deviceId, nombreCam(d.label), d.label]);
  if (cfg.cam === 'id' && !ops.some(o => o[0] === cfg.camId)) ops.push([cfg.camId, nombreCam(cfg.camName) + (l.length ? ' (no conectada)' : ''), cfg.camName]);
  for (const [id, texto, nombre] of ops) {
    const o = document.createElement('option'); o.className = 'con'; o.value = 'id:' + id; o.textContent = texto; o.dataset.nombre = nombre;
    sel.insertBefore(o, sel.querySelector('[value=ip]'));
  }
  sel.value = cfg.cam === 'id' ? 'id:' + cfg.camId : cfg.cam;
  $('ipBox').hidden = cfg.cam !== 'ip'; $('camBuscar').hidden = l.length > 0;
}
listarCamaras();
if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', listarCamaras);
$('camBuscar').onclick = async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: true });
    await listarCamaras(); s.getTracks().forEach(t => t.stop());
    $('camMsg').textContent = 'Elige tu cámara en la lista de arriba.';
  } catch(e) { $('camMsg').textContent = e.name === 'NotFoundError' ? 'No hay ninguna cámara conectada.' : 'No pude ver las cámaras. Dale permiso en Chrome (icono junto a la dirección) y cierra otros programas que usen la cámara.'; }
};
$('cfgCam').onchange = e => {
  if (grabando && trabajos) { toast('Espera a que termine el último clip'); listarCamaras(); return; }
  const v = e.target.value;
  if (v.startsWith('id:')) { cfg.cam = 'id'; cfg.camId = v.slice(3); cfg.camName = e.target.selectedOptions[0].dataset.nombre; }
  else cfg.cam = v;
  guardarCfg(); $('ipBox').hidden = cfg.cam !== 'ip';
  $('camMsg').textContent = cfg.cam === 'ip' ? '' : 'Guardada. Puntazo usará esta cámara siempre que lo abras.';
  // Ya grabando: se vuelve a abrir la página y se enciende sola con la cámara nueva.
  if (grabando) { try { sessionStorage.setItem('puntazo-encender', '1'); } catch(x){} location.reload(); }
};
estadoIP().then(e => {
  if (!e || !e.lista) return;
  $('ipDir').value = e.ip; $('ipUser').value = e.usuario; $('ipPass').placeholder = 'Ya guardada';
});
$('ipBuscar').onclick = async () => {
  $('ipBuscar').disabled = true; $('ipLista').replaceChildren(); ipMsg('Buscando cámaras en tu red… (unos 5 segundos)');
  try {
    const { camaras } = await pedirIP('buscar');
    for (const c of camaras) {
      const b = document.createElement('button'); b.textContent = c.nombre ? `${c.nombre} (${c.ip})` : c.ip;
      b.onclick = () => { $('ipDir').value = c.ip; $('ipUser').focus(); };
      $('ipLista').append(b);
    }
    if (camaras.length === 1) $('ipDir').value = camaras[0].ip;
    ipMsg(!camaras.length ? 'No encontré ninguna cámara. Revisa que esté encendida y conectada con el cable al mismo router que esta computadora.'
      : camaras.length === 1 ? 'Encontré una cámara. Escribe su usuario y su contraseña, y pulsa "Probar y guardar".' : 'Encontré varias. Pulsa la tuya.');
  } catch(e) { ipMsg(e.message); }
  $('ipBuscar').disabled = false;
};
$('ipProbar').onclick = async () => {
  $('ipProbar').disabled = true; ipMsg('Probando…');
  const t = avisoDescarga(ipMsg);
  try {
    await pedirIP('probar', { direccion: $('ipDir').value, usuario: $('ipUser').value, clave: $('ipPass').value });
    $('ipPass').value = ''; $('ipPass').placeholder = 'Ya guardada';
    CamaraIP.reintentar();
    ipMsg('¡Listo! La cámara funciona. Ahora pulsa "Encender cámara".');
  } catch(e) { ipMsg(e.message); }
  clearInterval(t); $('ipProbar').disabled = false;
};

// Pausa tras cada clip para no llenar la lista de repetidos.
let cooling = false;
function cooldown(){
  cooling = true; $('save').disabled = true;
  let left = PAUSA;
  const small = $('save').querySelector('small'), orig = small.textContent;
  const upd = () => {
    if (left <= 0) { clearInterval(t); cooling = false; $('save').disabled = false; small.textContent = orig; meter(); return; }
    small.textContent = `Listo de nuevo en ${left} s`; $('mlbl').textContent = 'Clip guardado'; left--;
  };
  const t = setInterval(upd, 1000); upd();
}

$('save').onclick = () => { save(); $('save').blur(); };
// Teclas que mandan los botones físicos: barra espaciadora, presentadores de diapositivas
// (avanzar/retroceder página, flechas, F5, pantalla negra) y controles de selfie (volumen, Enter).
const BUTTON_KEYS = new Set(['Space', 'PageDown', 'PageUp', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Enter', 'NumpadEnter', 'F5', 'KeyB', 'Period', 'AudioVolumeUp', 'AudioVolumeDown', 'MediaPlayPause', 'MediaTrackNext']);
const BUTTON_NAMES = new Set(['AudioVolumeUp', 'AudioVolumeDown', 'MediaPlayPause', 'MediaTrackNext', 'VolumeUp', 'VolumeDown']);
const isButton = e => !e.ctrlKey && !e.altKey && !e.metaKey && (BUTTON_KEYS.has(e.code) || BUTTON_NAMES.has(e.key));
const typing = e => e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA');
document.addEventListener('keydown', e => {
  if (isButton(e) && !typing(e)) { e.preventDefault(); if (!e.repeat && !$('save').disabled) save(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideQR(); });
document.addEventListener('keyup', e => { if (isButton(e) && !typing(e)) e.preventDefault(); });

let tt;
function toast(t){ const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('show'), 2600); }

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

function addClip(blob, secs){
  const c = { id: Date.now(), date: new Date(), secs: Math.round(secs), blob, club: cfg.club, pista: cfg.pista };
  clips.unshift(c);
  if (db) try { store('readwrite').put(c); } catch(e){}
  render();
  if (SERVER) c.uploading = upload(c);
  return c;
}
function persist(c){
  if (!db || !clips.includes(c)) return;
  try { store('readwrite').put({id: c.id, date: c.date, secs: c.secs, blob: c.blob, club: c.club, pista: c.pista, remote: c.remote, nube: c.nube, sid: c.sid, vblob: c.vblob}); } catch(e){}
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
      : `Internet: NO conectado (${n.msg || 'sin configurar'}). Los QR solo funcionan con el móvil en la misma WiFi.`;
    $('mode').style.color = n.ok || wait ? '' : '#ffb4b4';
    if (wait) setTimeout(nubeInfo, 2000);
  } catch (e) {}
}
nubeInfo(); setInterval(nubeInfo, 15000);
if (!SERVER) {
  $('modeWarn').hidden = false;
  $('posterBtn').disabled = true; $('posterBtn').title = 'Abre Puntazo con "Iniciar Puntazo" para usar el QR';
}

// ---------- Cartel con el QR fijo de la pista (para imprimir) ----------
$('posterBtn').onclick = async () => {
  try {
    const r = await fetch('/api/pista-url?pista=' + encodeURIComponent(cfg.pista || ''));
    const { url } = await r.json();
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    const img = new Image(); img.alt = 'Código QR de la pista'; img.src = q.createDataURL(10, 2);
    $('posterQR').replaceChildren(img);
    $('posterPista').textContent = cfg.pista || 'Pista';
    $('posterClub').textContent = cfg.club || '';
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
    c.remote = j.url; c.nube = !!j.nube; c.sid = j.id;
    persist(c);
    render();
    showQR(j.url, c.nube);
  } catch (e) {
    console.error(e); toast('No se pudo preparar el QR. ¿Está abierta la ventana negra?');
  }
}

let qrTimer = null;
function showQR(url, nube){
  $('qrHint').textContent = nube ? 'Escanea con la cámara del móvil' : 'Escanea con la cámara del móvil (misma WiFi)';
  const q = qrcode(0, 'M'); q.addData(url); q.make();
  const img = new Image(); img.alt = 'Código QR para descargar el clip'; img.src = q.createDataURL(8, 2);
  $('qrCode').replaceChildren(img);
  $('qrUrl').textContent = url;
  $('qr').classList.add('show');
  let left = 30;
  clearInterval(qrTimer);
  const upd = () => { $('qrCount').textContent = `Se cierra solo en ${left} s`; if (left-- <= 0) hideQR(); };
  upd(); qrTimer = setInterval(upd, 1000);
}
function hideQR(){ clearInterval(qrTimer); $('qr').classList.remove('show'); }
$('qrClose').onclick = hideQR;
$('qr').addEventListener('click', e => { if (e.target === $('qr')) hideQR(); });
function delClip(id){
  const c = clips.find(x => x.id === id);
  if (c && c.url) URL.revokeObjectURL(c.url);
  clips = clips.filter(x => x.id !== id);
  if (db) try { store('readwrite').delete(id); } catch(e){}
  render();
}
// Nombre del archivo al descargar, p. ej. "Puntazo - Mi club - Pista 1 - 25 nov 2026 07.02.04.mp4"
function fileName(c){
  const d = new Date(c.date), ext = (c.blob.type || '').includes('mp4') ? 'mp4' : 'webm';
  const club = c.club === undefined ? cfg.club : c.club, pista = c.pista === undefined ? cfg.pista : c.pista;
  const parts = ['Puntazo', club, pista, `${d.getDate()} ${MESES[d.getMonth()].toLowerCase()} ${d.getFullYear()} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`];
  return parts.filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim() + '.' + ext;
}
// ---------- Versión vertical para Instagram y TikTok ----------
// Se hace después de guardar, sin prisa: se descomprime el clip, cada fotograma se coloca
// en una imagen vertical (vídeo al centro, el mismo vídeo desenfocado de fondo, logo arriba)
// y se vuelve a comprimir. El sonido es el mismo.
const VW = 720, VH = 1280;
let vQueue = Promise.resolve();
function queueVertical(c, job){
  if (!window.VideoDecoder) return;
  c.vbusy = true; trabajos++; render();
  vQueue = vQueue.then(() => makeVertical(job)).then(async blob => {
    c.vbusy = false; c.vblob = blob; persist(c); render();
    if (SERVER) {
      try { await c.uploading; } catch(e){}
      if (c.sid) await fetch(`/api/clips/${c.sid}/vertical`, { method: 'POST', headers: {'Content-Type': 'video/mp4'}, body: blob }).catch(() => {});
    }
  }).catch(e => { console.error('vertical', e); c.vbusy = false; render(); }).finally(() => { trabajos--; });
}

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
      while (enc.encodeQueueSize > 4) await new Promise(r => setTimeout(r, 5));
      drawFrame(frames.shift());
    }
  };
  for (const x of vs) {
    if (decErr || encErr) throw (decErr || encErr);
    while (dec.decodeQueueSize > 6) { await pumpOut(); await new Promise(r => setTimeout(r, 5)); }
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

function render(){
  const box = $('clips');
  $('count').textContent = clips.length ? `${clips.length} guardado${clips.length>1?'s':''}` : '';
  if (!clips.length) { box.innerHTML = '<div class="empty">Aún no hay clips. Pulsa ¡Puntazo! cuando pase algo bueno.</div>'; return; }
  box.innerHTML = '';
  clips.forEach((c, idx) => {
    if (!c.url) c.url = URL.createObjectURL(c.blob);
    const el = document.createElement('div'); el.className = 'clip';
    const v = document.createElement('video'); v.controls = true; v.preload = 'metadata'; v.src = c.url;
    const b = document.createElement('div'); b.className = 'body';
    const m = document.createElement('div'); m.className = 'meta';
    const d = new Date(c.date);
    const t = document.createElement('span'); t.className = 'num'; t.textContent = `Puntazo #${clips.length - idx}`;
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
    if (c.remote) { const qb = document.createElement('button'); qb.className = 'qrb'; qb.textContent = 'QR'; qb.onclick = () => showQR(c.remote, c.nube); a.append(qb); }
    a.append(del); b.append(m, a); el.append(v, b); box.append(el);
  });
}
render();
openDB().then(d => {
  db = d; if (!db) return;
  const q = store('readonly').getAll();
  q.onsuccess = () => { clips = q.result.sort((a,b) => b.id - a.id); cleanOld(); render(); };
});
// Borrado automático: los clips con más de BORRAR_HORAS horas desaparecen solos.
function cleanOld(){
  const limit = Date.now() - BORRAR_HORAS*3600e3;
  const old = clips.filter(c => c.id < limit);
  if (!old.length) return;
  for (const c of old) { if (c.url) URL.revokeObjectURL(c.url); if (db) try { store('readwrite').delete(c.id); } catch(e){} }
  clips = clips.filter(c => c.id >= limit);
  render();
}
setInterval(cleanOld, 10*60e3);
// Tras cambiar de cámara mientras grababa, se enciende sola.
try { if (sessionStorage.getItem('puntazo-encender')) { sessionStorage.removeItem('puntazo-encender'); $('start').click(); } } catch(e){}
}
</script>
