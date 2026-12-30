# Puntazo

Prototipo: una cámara graba la pista de pádel sin parar y, al pulsar **¡Puntazo!**, guarda los últimos 50 segundos como un vídeo MP4 con el marcador (logo, club, pista, fecha y hora).

## Cómo usarlo
1. Haz doble clic en **Iniciar Puntazo.bat** (necesita [Node.js](https://nodejs.org)). Se abre una ventana negra (no la cierres) y la app en el navegador.
2. Sale el panel con todas las canchas. **+ Agregar cancha** crea otra (hasta 9) y le asigna una cámara libre. Pulsa **Encender las cámaras** y da permiso.
   Cada cancha tiene **Ver clips** y **Ajustes** (su nombre, su cámara y su cartel). **← Todas las canchas** vuelve al panel.
3. Pulsa **¡Puntazo!** cuando pase algo bueno, o la tecla con el número de la cancha (1, 2, 3…), que sirve desde cualquier pantalla. La barra espaciadora guarda en la cancha abierta.
4. Sale un **QR**: el jugador lo escanea con su móvil (misma WiFi) y descarga el vídeo.
5. Después de cada clip hay una pausa de 5 s en esa cancha. Se puede guardar desde el primer segundo (guarda lo grabado hasta ese momento, máximo 50 s).
6. En **Ajustes de la cancha → Cartel con el QR de esta cancha** se imprime un QR fijo. Al escanearlo, el móvil muestra los clips de hoy de esa cancha.
7. Los clips quedan en la carpeta `clips`. No se borran solos hasta que elijas los días en **Ajustes del club → Borrar solos los clips viejos**.
8. **Clips por día** (en el panel) cuenta los clips de cada cancha; el número se conserva aunque los clips se borren.
9. El panel avisa cuando quedan menos de 15 GB libres en la computadora.

También puedes abrir `index.html` directamente, pero entonces no hay QR.

## Clips en internet (opcional)
Si existe `puntazo-config.txt` (copia de `puntazo-config.ejemplo.txt` con la URL y la clave `service_role` de un proyecto de [Supabase](https://supabase.com)), cada clip se sube a Supabase Storage y los QR abren la página pública `docs/p/` (GitHub Pages). Así se descargan con datos móviles, desde cualquier sitio, durante 2 días como máximo. Los vencidos se borran mientras Puntazo está abierto; si estaba cerrado, al volver a abrirlo. La clave se queda en la computadora; nunca se sube a GitHub.

Los clips se suben de uno en uno y por trozos de 6 MB. Si se corta internet, la app sigue sola desde donde iba, también después de cerrarla y abrirla. Mientras un clip no ha terminado de subir, su botón dice `Subiendo … %`; si internet falla, sale el QR de la WiFi y se cambia por el de internet en cuanto el clip llega.

## Compartir
La página pública del QR (`docs/p/`) tiene botones para WhatsApp y para Instagram: el móvil descarga el vídeo y abre su menú de compartir. Si el navegador no puede compartir vídeos, se manda el enlace. En la página de la WiFi (`http://`) los navegadores no lo permiten, así que ahí solo se descarga.

## Versión vertical
Después de guardar, la app prepara sola una versión vertical (720x1280) para Instagram y TikTok: el vídeo al centro, el mismo vídeo desenfocado de fondo y el logo arriba. Se descarga con el botón "Descargar para Instagram / TikTok".

## Varias canchas
- Todas graban a la vez, también con Chrome detrás de otra ventana. La pestaña debe seguir abierta.
- Dos canchas no pueden usar la misma cámara ni el mismo nombre (sus clips se mezclarían en el QR).
- El panel avisa si la imagen se ve negra, si se desconecta una cámara o si la computadora va lenta.

## Botón físico
Con varias canchas, cada botón debe mandar el número de su cancha (por ejemplo, un teclado numérico USB). Sirve cualquier presentador de diapositivas o control de selfie Bluetooth: la app guarda con barra espaciadora, Avanzar/Retroceder página, flechas, Enter, F5, B o las teclas de volumen.

## Cámara IP (con cable de red)
1. Conecta la cámara al mismo router que la computadora. Si es PoE, necesita un inyector o un switch PoE.
2. En **Ajustes de la cancha → Cámara**, elige **Cámara IP**.
3. Pulsa **Buscar cámara**, escribe su usuario y su contraseña, y pulsa **Probar y guardar**. La app busca sola la dirección de vídeo de las marcas más comunes; si no la encuentra, se puede escribir la dirección `rtsp://...` completa.
4. Pulsa **Encender cámara**.

La primera vez se descarga FFmpeg para Windows (30 MB, con comprobación SHA-256) en `ffmpeg.exe`. Los datos de la cámara de cada cancha quedan en `camara.json`, solo en esa computadora. Si se corta la señal, la app se reconecta sola.

## Cómo funciona
- Un codificador de vídeo por cancha (WebCodecs) comprime cada fotograma con el marcador dibujado encima.
- Se guardan en memoria los últimos ~54 s; al pulsar se arma un MP4 con [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) (licencia MIT).
- `server.js` (sin dependencias) recibe los clips, los guarda en `clips/` y sirve una página para el móvil con el vídeo y un botón de descarga.
- El QR se genera con [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (licencia MIT).
- `registro.js` lleva el contador (`contador.json`), mide el espacio libre y hace la limpieza (`limpieza.json`).
- El código de la página está en `src/`; `./build.sh` genera `index.html`.
- Cámara IP: `camara.js` lee el RTSP con FFmpeg y lo pasa a la página como MP4 fragmentado; `src/camara-ip.js` lo descomprime con WebCodecs. Si el navegador no entiende el formato (por ejemplo H.265), FFmpeg lo convierte a H.264. Esas rutas solo responden a `localhost`.
