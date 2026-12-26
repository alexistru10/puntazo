<script>
// ---------- Cámara IP: recibe el vídeo del servidor local y lo descomprime ----------
// El servidor manda un MP4 "en trocitos" (un fotograma por trozo). Aquí se separan
// el vídeo, que se descomprime, y el sonido, que ya llega en AAC y se guarda tal cual.
window.CamaraIP = (() => {
  const hex = n => n.toString(16).padStart(2, '0');

  function* cajas(b, ini, fin) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    while (ini + 8 <= fin) {
      const largo = v.getUint32(ini), tipo = String.fromCharCode(...b.subarray(ini + 4, ini + 8));
      if (largo < 8) return;
      yield { tipo, ini: ini + 8, fin: ini + largo };
      ini += largo;
    }
  }
  const hija = (b, c, ...ruta) => ruta.reduce((p, t) => p && [...cajas(b, p.ini, p.fin)].find(x => x.tipo === t), c);

  function codecHEVC(d) {   // d = contenido de hvcC
    let compat = 0;
    for (let i = 0; i < 32; i++) if (d[2 + (i >> 3)] & (0x80 >> (i & 7))) compat += 2 ** i;
    const extra = [...d.subarray(6, 12)]; while (extra.length && !extra[extra.length - 1]) extra.pop();
    return ['hvc1', ['', 'A', 'B', 'C'][d[1] >> 6] + (d[1] & 31), compat.toString(16), (d[1] & 32 ? 'H' : 'L') + d[12], ...extra.map(x => x.toString(16))].join('.');
  }

  function leerMoov(b, moov) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength), pistas = {};
    for (const trak of cajas(b, moov.ini, moov.fin)) {
      if (trak.tipo !== 'trak') continue;
      const tkhd = hija(b, trak, 'tkhd'), mdhd = hija(b, trak, 'mdia', 'mdhd'), stsd = hija(b, trak, 'mdia', 'minf', 'stbl', 'stsd');
      const id = v.getUint32(tkhd.ini + (b[tkhd.ini] ? 20 : 12)), escala = v.getUint32(mdhd.ini + (b[mdhd.ini] ? 20 : 12));
      const e = [...cajas(b, stsd.ini + 8, stsd.fin)][0];
      if (e.tipo === 'mp4a') { pistas[id] = { audio: true, escala }; continue; }
      const p = pistas[id] = { audio: false, escala, config: null };
      const sub = [...cajas(b, e.ini + 78, e.fin)], c = sub.find(x => x.tipo === 'avcC' || x.tipo === 'hvcC');
      if (!c) continue;
      const d = b.slice(c.ini, c.fin);
      p.config = { codec: c.tipo === 'avcC' ? 'avc1.' + hex(d[1]) + hex(d[2]) + hex(d[3]) : codecHEVC(d), description: d, optimizeForLatency: true };
    }
    return pistas;
  }

  function leerMoof(b, moof, pistas, alSalir) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (const traf of cajas(b, moof.ini, moof.fin)) {
      if (traf.tipo !== 'traf') continue;
      const h = hija(b, traf, 'tfhd'), t = hija(b, traf, 'tfdt'), hf = v.getUint32(h.ini) & 0xffffff;
      const pista = pistas[v.getUint32(h.ini + 4)];
      let q = h.ini + 8 + (hf & 1 ? 8 : 0) + (hf & 2 ? 4 : 0), dDur = 0, dLargo = 0, dMarca = 0;
      if (hf & 8) { dDur = v.getUint32(q); q += 4; }
      if (hf & 16) { dLargo = v.getUint32(q); q += 4; }
      if (hf & 32) dMarca = v.getUint32(q);
      let dts = b[t.ini] ? Number(v.getBigUint64(t.ini + 4)) : v.getUint32(t.ini + 4), pos = moof.ini - 8;
      for (const r of cajas(b, traf.ini, traf.fin)) {
        if (r.tipo !== 'trun') continue;
        const f = v.getUint32(r.ini) & 0xffffff, n = v.getUint32(r.ini + 4); q = r.ini + 8;
        if (f & 1) { pos = moof.ini - 8 + v.getInt32(q); q += 4; }
        let primera = null; if (f & 4) { primera = v.getUint32(q); q += 4; }
        for (let i = 0; i < n; i++) {
          let dur = dDur, largo = dLargo, marca = i === 0 && primera !== null ? primera : dMarca, cts = 0;
          if (f & 0x100) { dur = v.getUint32(q); q += 4; }
          if (f & 0x200) { largo = v.getUint32(q); q += 4; }
          if (f & 0x400) { marca = v.getUint32(q); q += 4; }
          if (f & 0x800) { cts = v.getInt32(q); q += 4; }
          if (pista) alSalir(pista, { data: b.slice(pos, pos + largo), clave: !(marca & 0x10000), us: Math.round((dts + cts) / pista.escala * 1e6) });
          dts += dur; pos += largo;
        }
      }
    }
  }

  // Junta los bytes que van llegando y avisa de cada fotograma completo.
  function separador(alAbrir, alSalir) {
    let buf = new Uint8Array(1 << 20), n = 0, pistas = null;
    return trozo => {
      if (n + trozo.length > buf.length) { const g = new Uint8Array(Math.max(buf.length * 2, n + trozo.length)); g.set(buf.subarray(0, n)); buf = g; }
      buf.set(trozo, n); n += trozo.length;
      const v = new DataView(buf.buffer); let p = 0;
      while (p + 8 <= n) {
        const largo = v.getUint32(p), tipo = String.fromCharCode(...buf.subarray(p + 4, p + 8));
        if (largo < 8) throw new Error('vídeo ilegible');
        let fin = p + largo;
        if (tipo === 'moof') { if (fin + 8 > n) break; fin += v.getUint32(fin); }   // moof + mdat van juntos
        if (fin > n) break;
        const b = buf.subarray(p, fin), caja = { ini: 8, fin: largo };
        if (tipo === 'moov') { pistas = leerMoov(b, caja); alAbrir(pistas); }
        else if (tipo === 'moof' && pistas) leerMoof(b, caja, pistas, alSalir);
        p = fin;
      }
      if (p) { buf.copyWithin(0, p, n); n -= p; }
    };
  }

  // Mantiene la cámara conectada para siempre; si se corta, vuelve a intentarlo.
  // onFrame(VideoFrame), onAudio(EncodedAudioChunk), onEstado(true|false, motivo)
  // Devuelve { parar } para desconectar esa cámara.
  function conectar({ cancha, onFrame, onAudio, onEstado }) {
    let convertir = false, espera = 1000, ultimo = -1, parado = false, ctrl = null, despertar = () => {};
    async function sesion() {
      ctrl = new AbortController();
      let dec = null, config = null, listo = false, desfase = null, fallos = 0, roto = null, video = false;
      const cerrar = () => { try { if (dec && dec.state !== 'closed') dec.close(); } catch (e) {} };
      const abrirDec = () => {
        cerrar(); listo = false;
        dec = new VideoDecoder({
          output: f => { if (!video) { video = true; espera = 1000; onEstado(true); } fallos = 0; onFrame(f); },
          error: e => {
            console.warn('No se pudo descomprimir la cámara:', e);
            if (++fallos < 3) { try { abrirDec(); return; } catch (x) {} }
            roto = new Error('formato'); ctrl.abort();
          }
        });
        dec.configure(config);
      };
      try {
        const r = await fetch(`/api/camara/video?cancha=${cancha}${convertir ? '&convertir=1' : ''}`, { signal: ctrl.signal, cache: 'no-store' });
        if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'la cámara no contesta'); }
        let pv = null;
        const meter = separador(pistas => { pv = Object.values(pistas).find(p => !p.audio); }, (pista, m) => {
          // La hora de la cámara empieza en 0 en cada conexión: se suma para que nunca retroceda.
          if (desfase === null) desfase = Math.max(Math.round(performance.now() * 1000), ultimo + 1) - m.us;
          const ts = m.us + desfase; ultimo = Math.max(ultimo, ts);
          if (pista.audio) { onAudio(new EncodedAudioChunk({ type: 'key', timestamp: ts, data: m.data })); return; }
          if (!dec || dec.state !== 'configured') return;
          if (dec.decodeQueueSize > 60) listo = false;      // el PC va lento: salta al siguiente fotograma clave
          if (!listo && !m.clave) return;
          listo = true;
          dec.decode(new EncodedVideoChunk({ type: m.clave ? 'key' : 'delta', timestamp: ts, data: m.data }));
        });
        const lector = r.body.getReader();
        for (;;) {
          const { value, done } = await lector.read();
          if (done) throw new Error('se cortó la señal');
          meter(value);
          if (pv && !config) {
            config = pv.config;
            // Chrome no siempre entiende H.265: entonces lo convierte el servidor.
            const vale = config && await VideoDecoder.isConfigSupported(config).then(x => x.supported, () => false);
            if (!vale) { roto = new Error('formato'); throw roto; }
            abrirDec();
          }
        }
      } catch (e) {
        ctrl.abort(); cerrar();
        if (parado) return;
        if (roto && !convertir) { convertir = true; return; }   // se vuelve a conectar enseguida, ya convertido
        onEstado(false, roto ? 'no se entiende el vídeo de la cámara' : e instanceof TypeError ? '¿está abierta la ventana negra?' : e.message);
        // Con la contraseña mal no se insiste: la cámara se bloquearía. Se espera a que se corrija.
        const pausa = /contraseña/.test(e.message) ? 300000 : espera;
        await new Promise(ok => { const t = setTimeout(ok, pausa); despertar = () => { clearTimeout(t); ok(); }; });
        espera = Math.min(espera * 2, 15000);
      }
    }
    (async () => { while (!parado) await sesion(); })();
    return { parar() { parado = true; ctrl.abort(); despertar(); } };
  }

  // El servidor siempre manda el sonido así: AAC-LC, 48 kHz, un canal.
  const AUDIO = { info: { sampleRate: 48000, numberOfChannels: 1 }, meta: { decoderConfig: { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, description: new Uint8Array([0x11, 0x88]) } } };
  return { conectar, AUDIO };
})();
</script>
