// API de Linum Estudio. Todo (contenido, imágenes, usuarios y estado) se guarda en PostgreSQL: ver db.js.
//
// Pública (la usa la web al construirse):
//   GET  /api/salud
//   GET  /api/contenido                    telas, trabajos, cuadritos y precios visibles (formato de src/data/contenido.json)
//   GET  /media/<carpeta>/<slug>.jpg       imágenes (guardadas en la base de datos), con las carpetas de src/assets/ de la web
//
// Panel (/admin/ de la web), con `Authorization: Bearer <token>`:
//   POST   /api/login                      { usuario, password } → { token, usuario, caduca }
//   GET    /api/admin/sesion
//   GET    /api/admin/contenido            todo, también lo oculto
//   POST   /api/admin/:coleccion           multipart: imagen + datos (JSON)        coleccion: telas | trabajos | cuadrito-telas | disenos
//   PATCH  /api/admin/:coleccion/:slug     JSON con los campos que cambian
//   PUT    /api/admin/:coleccion/:slug/imagen   multipart: imagen
//   DELETE /api/admin/:coleccion/:slug
//   PUT    /api/admin/:coleccion           { orden: [slug, …] }
//   PUT    /api/admin/precios
//   PUT    /api/admin/web/:hueco/imagen     imágenes sueltas: portada-tapices, portada-cuadritos, catalogo-portada, compartir
//   PATCH  /api/admin/web/:hueco            { pos: '45% 58%' } (encuadre)
//   DELETE /api/admin/web/:hueco/imagen     quitar (solo compartir)
//   GET    /api/admin/estado               cambios sin publicar, Instagram, publicación
//   POST   /api/admin/instagram/sincronizar
//   POST   /api/admin/publicar             llama al deploy hook para reconstruir la web
//   POST   /api/admin/password             { actual, nueva }
import express from 'express';
import multer from 'multer';
import { BaseDatos } from './db.js';
import { autenticar, crearToken, leerToken, limitadorLogin, guardarUsuario } from './auth.js';
import { coleccion, ErrorDatos, slugLibre, limpiarPrecios, contenidoPublico, hueco, limpiarEncuadre } from './colecciones.js';
import { procesarImagen } from './imagenes.js';
import { sincronizarInstagram, estadoInstagram } from './instagram.js';

export async function crearApp(config) {
  const db = new BaseDatos(config.databaseUrl, { ssl: config.ssl });
  if (await db.iniciar(config.semilla)) console.log('Base de datos vacía: cargado el contenido inicial de la web.');

  // ADMIN_USER y ADMIN_PASSWORD se aplican en cada arranque: crean ese usuario o le ponen esa contraseña.
  // Así, cambiándolas en Render (y reiniciando) siempre se puede recuperar el acceso al panel.
  if (config.admin.usuario && config.admin.password) {
    try {
      const r = await guardarUsuario(db, config.admin.usuario, config.admin.password);
      console.log(`Usuario del panel ${r} desde ADMIN_USER: ${config.admin.usuario}`);
    } catch (e) {
      console.error(`ADMIN_USER / ADMIN_PASSWORD no válidos: ${e.message}`);
    }
  } else if (config.admin.usuario || config.admin.password) {
    console.warn('Para crear el usuario del panel hacen falta las dos variables, ADMIN_USER y ADMIN_PASSWORD.');
  }
  if (!(await db.hayUsuarios())) {
    console.warn('No hay usuarios del panel: crea uno con `npm run usuario -- <nombre>` o con ADMIN_USER y ADMIN_PASSWORD.');
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  const subida = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
  const login = limitadorLogin();

  // CORS: lo público, para cualquiera; el panel, solo desde los orígenes configurados
  app.use((req, res, next) => {
    const origen = req.headers.origin;
    const publico = req.method === 'GET' && (req.path === '/api/contenido' || req.path === '/api/salud' || req.path.startsWith('/media/'));
    if (publico) res.set('Access-Control-Allow-Origin', '*');
    else if (origen && config.origenes.includes(origen)) {
      res.set({ 'Access-Control-Allow-Origin': origen, Vary: 'Origin' });
    }
    if (req.method === 'OPTIONS') {
      res.set({
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE',
        'Access-Control-Allow-Headers': 'Authorization,Content-Type',
        'Access-Control-Max-Age': '600',
      });
      return res.sendStatus(204);
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // ── Público ──
  app.get('/api/salud', async (_req, res) => {
    await db.pool.query('SELECT 1');
    res.json({ ok: true });
  });
  app.get('/api/contenido', async (_req, res) => {
    res.set('Cache-Control', 'no-cache').json(contenidoPublico(await db.contenido()));
  });
  // /media/telas/cadiz.jpg, /media/cuadritos/disenos/pilar.jpg…
  app.get(/^\/media\/(.+)\/([a-z0-9-]+)\.jpg$/, async (req, res) => {
    const img = await db.imagen(req.params[0], req.params[1]);
    if (!img) return res.status(404).json({ error: 'No encontrado' });
    const etag = `"${img.actualizada.getTime().toString(36)}"`;
    res.set({ 'Content-Type': 'image/jpeg', ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' });
    if (req.headers['if-none-match'] === etag) return res.sendStatus(304);
    res.send(img.datos);
  });

  // ── Login ──
  app.post('/api/login', async (req, res) => {
    const ip = req.ip ?? 'desconocida';
    if (login.bloqueado(ip)) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
    const usuario = await autenticar(db, String(req.body?.usuario ?? '').trim(), String(req.body?.password ?? ''));
    if (!usuario) {
      login.fallo(ip);
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    }
    login.exito(ip);
    res.json({
      token: crearToken(usuario, config.secreto, config.horasSesion),
      usuario,
      caduca: new Date(Date.now() + config.horasSesion * 3600_000).toISOString(),
    });
  });

  // ── Panel ──
  const admin = express.Router();
  admin.use((req, res, next) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const usuario = leerToken(token, config.secreto);
    if (!usuario) return res.status(401).json({ error: 'Sesión caducada. Vuelve a entrar.' });
    req.usuario = usuario;
    next();
  });

  const marcarCambios = () => db.cambiarAjuste('estado', { cambiosSinPublicar: true });

  admin.get('/sesion', (req, res) => res.json({ usuario: req.usuario }));
  admin.get('/contenido', async (_req, res) => res.json(await db.contenido()));

  admin.get('/estado', async (_req, res) => {
    const e = await db.ajuste('estado', {});
    res.json({
      cambiosSinPublicar: Boolean(e.cambiosSinPublicar),
      ultimaPublicacion: e.ultimaPublicacion ?? null,
      publicarConfigurado: Boolean(config.deployHook),
      instagram: await estadoInstagram(db, config),
    });
  });

  admin.post('/password', async (req, res) => {
    const { actual, nueva } = req.body ?? {};
    if (!(await autenticar(db, req.usuario, String(actual ?? '')))) throw new ErrorDatos('La contraseña actual no es correcta', 403);
    await guardarUsuario(db, req.usuario, String(nueva ?? ''));
    res.json({ ok: true });
  });

  admin.put('/precios', async (req, res) => {
    const precios = limpiarPrecios(req.body);
    await db.transaccion((c) => db.guardarPrecios(c, precios));
    await marcarCambios();
    res.json(precios);
  });

  admin.post('/instagram/sincronizar', async (_req, res) => {
    const r = await sincronizarInstagram(db, config);
    res.json({ revisadas: r.revisadas, nuevas: r.nuevas, errores: r.errores });
  });

  admin.post('/publicar', async (_req, res) => {
    if (!config.deployHook) throw new ErrorDatos('Falta DEPLOY_HOOK_URL en el back para poder publicar la web', 409);
    const r = await fetch(config.deployHook, { method: 'POST', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new ErrorDatos(`El servicio de publicación ha respondido ${r.status}`, 502);
    const ahora = new Date().toISOString();
    await db.cambiarAjuste('estado', { cambiosSinPublicar: false, ultimaPublicacion: ahora });
    res.json({ ok: true, ultimaPublicacion: ahora });
  });

  const datosDe = (req) => {
    if (typeof req.body?.datos !== 'string') return req.body ?? {};
    try {
      return JSON.parse(req.body.datos);
    } catch {
      throw new ErrorDatos('Datos mal formados');
    }
  };

  // ── Imágenes sueltas de la web (portada, catálogo, compartir) ──
  admin.put('/web/:slug/imagen', subida.single('imagen'), async (req, res) => {
    const h = hueco(req.params.slug);
    if (!req.file) throw new ErrorDatos('Falta la imagen');
    const jpg = await procesarImagen(req.file.buffer, h.imagen);
    await db.transaccion((c) => db.guardarImagen(c, 'web', req.params.slug, jpg));
    await marcarCambios();
    res.json((await db.web())[req.params.slug]);
  });

  admin.patch('/web/:slug', async (req, res) => {
    const h = hueco(req.params.slug);
    if (!h.encuadre) throw new ErrorDatos('Esta imagen no se recorta: no tiene encuadre');
    const pos = limpiarEncuadre(req.body?.pos);
    await db.cambiarAjuste('web', { [req.params.slug]: { pos } });
    await marcarCambios();
    res.json((await db.web())[req.params.slug]);
  });

  admin.delete('/web/:slug/imagen', async (req, res) => {
    const h = hueco(req.params.slug);
    if (!h.opcional) throw new ErrorDatos('Esta imagen no se puede quitar, solo cambiar', 409);
    await db.transaccion((c) => db.borrarImagen(c, 'web', req.params.slug));
    await marcarCambios();
    res.json((await db.web())[req.params.slug]);
  });

  const noExiste = (col, slug) => new ErrorDatos(`No existe la ${col.nombre} ${slug}`, 404);

  admin.post('/:coleccion', subida.single('imagen'), async (req, res) => {
    const id = req.params.coleccion;
    const col = coleccion(id);
    if (!req.file) throw new ErrorDatos('Falta la imagen');
    const datos = datosDe(req);
    const limpio = col.limpiar(datos);
    const jpg = await procesarImagen(req.file.buffer, col.imagen);
    const nuevo = await db.transaccion(async (c) => {
      const slug = slugLibre(await db.slugs(id, c), datos.slug || datos.nombre || datos.nombres?.es || datos.textos?.es?.pie || 'foto');
      const item = { slug, ...limpio };
      // Las fotos de trabajos nuevas van primero; lo demás, al final
      await db.insertar(c, id, item, undefined, { primero: id === 'trabajos' });
      await db.guardarImagen(c, id, slug, jpg);
      return item;
    });
    await marcarCambios();
    res.status(201).json(nuevo);
  });

  admin.put('/:coleccion', async (req, res) => {
    coleccion(req.params.coleccion);
    const orden = req.body?.orden;
    if (!Array.isArray(orden) || !orden.every((s) => typeof s === 'string')) throw new ErrorDatos('Falta el orden');
    await db.ordenar(req.params.coleccion, orden);
    await marcarCambios();
    res.json({ ok: true });
  });

  admin.patch('/:coleccion/:slug', async (req, res) => {
    const { coleccion: id, slug } = req.params;
    const col = coleccion(id);
    const item = await db.transaccion(async (c) => {
      const previo = await db.buscar(id, slug, c);
      if (!previo) throw noExiste(col, slug);
      const nuevo = { slug, ...col.limpiar(req.body ?? {}, previo) };
      await db.actualizar(c, id, nuevo);
      return nuevo;
    });
    await marcarCambios();
    res.json(item);
  });

  admin.put('/:coleccion/:slug/imagen', subida.single('imagen'), async (req, res) => {
    const { coleccion: id, slug } = req.params;
    const col = coleccion(id);
    if (!req.file) throw new ErrorDatos('Falta la imagen');
    if (!(await db.buscar(id, slug))) throw noExiste(col, slug);
    const jpg = await procesarImagen(req.file.buffer, col.imagen);
    await db.transaccion((c) => db.guardarImagen(c, id, slug, jpg));
    await marcarCambios();
    res.json({ ok: true });
  });

  admin.delete('/:coleccion/:slug', async (req, res) => {
    const { coleccion: id, slug } = req.params;
    const col = coleccion(id);
    await db.transaccion(async (c) => {
      const previo = await db.buscar(id, slug, c);
      if (!previo) throw noExiste(col, slug);
      if (id !== 'trabajos' && (await db.contar(id, c)) <= 1) {
        throw new ErrorDatos(`No se puede borrar la última ${col.nombre}: la web necesita al menos una`, 409);
      }
      await db.borrar(c, id, slug);
      if (previo.instagram?.id) await db.descartarInstagram(c, previo.instagram.id);
    });
    await marcarCambios();
    res.json({ ok: true });
  });

  app.use('/api/admin', admin);

  app.use((_req, res) => res.status(404).json({ error: 'No encontrado' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof ErrorDatos) return res.status(err.estado).json({ error: err.message });
    if (err instanceof multer.MulterError) {
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'La imagen pesa más de 25 MB' : err.message });
    }
    if (err.status === 404 || err.statusCode === 404) return res.status(404).json({ error: 'No encontrado' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON mal formado' });
    console.error(err);
    res.status(500).json({ error: 'Error interno del servidor' });
  });

  return { app, db };
}
