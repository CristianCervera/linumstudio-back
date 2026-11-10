// API de Linum Estudio.
//
// Pública (la usa la web al construirse):
//   GET  /api/salud
//   GET  /api/contenido                    telas, trabajos, cuadritos y precios visibles (formato de src/data/contenido.json)
//   GET  /media/<carpeta>/<slug>.jpg       imágenes, con las mismas carpetas que src/assets/ de la web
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
//   GET    /api/admin/estado               cambios sin publicar, Instagram, publicación
//   POST   /api/admin/instagram/sincronizar
//   POST   /api/admin/publicar             llama al deploy hook para reconstruir la web
//   POST   /api/admin/password             { actual, nueva }
import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import { Almacen } from './almacen.js';
import { autenticar, crearToken, leerToken, limitadorLogin, guardarUsuario } from './auth.js';
import { coleccion, ErrorDatos, slugLibre, limpiarPrecios, contenidoPublico } from './colecciones.js';
import { guardarImagen } from './imagenes.js';
import { sincronizarInstagram, estadoInstagram, descartarInstagram } from './instagram.js';

export async function crearApp(config) {
  const almacen = new Almacen(config.datos, config.semilla);
  await almacen.iniciar();

  // Primer usuario desde ADMIN_USER y ADMIN_PASSWORD, si aún no hay ninguno
  const { usuarios } = await almacen.leer('usuarios.json');
  if (!usuarios.length && config.admin.usuario && config.admin.password) {
    await guardarUsuario(almacen, config.admin.usuario, config.admin.password);
    console.log(`Usuario del panel creado: ${config.admin.usuario}`);
  } else if (!usuarios.length) {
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
  app.get('/api/salud', (_req, res) => res.json({ ok: true }));
  app.get('/api/contenido', async (_req, res) => {
    res.set('Cache-Control', 'no-cache').json(contenidoPublico(await almacen.leer('contenido.json')));
  });
  app.use('/media', express.static(almacen.media, { fallthrough: false, maxAge: 0, dotfiles: 'deny', index: false }));

  // ── Login ──
  app.post('/api/login', async (req, res) => {
    const ip = req.ip ?? 'desconocida';
    if (login.bloqueado(ip)) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
    const usuario = await autenticar(almacen, String(req.body?.usuario ?? ''), String(req.body?.password ?? ''));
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

  const marcarCambios = () => almacen.cambiar('estado.json', (e) => { e.cambiosSinPublicar = true; });

  admin.get('/sesion', (req, res) => res.json({ usuario: req.usuario }));
  admin.get('/contenido', async (_req, res) => res.json(await almacen.leer('contenido.json')));

  admin.get('/estado', async (_req, res) => {
    const e = await almacen.leer('estado.json');
    res.json({
      cambiosSinPublicar: Boolean(e.cambiosSinPublicar),
      ultimaPublicacion: e.ultimaPublicacion ?? null,
      publicarConfigurado: Boolean(config.deployHook),
      instagram: await estadoInstagram(almacen, config),
    });
  });

  admin.post('/password', async (req, res) => {
    const { actual, nueva } = req.body ?? {};
    if (!(await autenticar(almacen, req.usuario, String(actual ?? '')))) throw new ErrorDatos('La contraseña actual no es correcta', 403);
    await guardarUsuario(almacen, req.usuario, String(nueva ?? ''));
    res.json({ ok: true });
  });

  admin.put('/precios', async (req, res) => {
    const precios = limpiarPrecios(req.body);
    await almacen.cambiar('contenido.json', (c) => { c.precios = precios; });
    await marcarCambios();
    res.json(precios);
  });

  admin.post('/instagram/sincronizar', async (_req, res) => {
    const r = await sincronizarInstagram(almacen, config);
    res.json({ revisadas: r.revisadas, nuevas: r.nuevas, errores: r.errores });
  });

  admin.post('/publicar', async (_req, res) => {
    if (!config.deployHook) throw new ErrorDatos('Falta DEPLOY_HOOK_URL en el back para poder publicar la web', 409);
    const r = await fetch(config.deployHook, { method: 'POST', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new ErrorDatos(`El servicio de publicación ha respondido ${r.status}`, 502);
    const ahora = new Date().toISOString();
    await almacen.cambiar('estado.json', (e) => { e.cambiosSinPublicar = false; e.ultimaPublicacion = ahora; });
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

  admin.post('/:coleccion', subida.single('imagen'), async (req, res) => {
    const col = coleccion(req.params.coleccion);
    if (!req.file) throw new ErrorDatos('Falta la imagen');
    const datos = datosDe(req);
    const limpio = col.limpiar(datos);
    const nuevo = await almacen.cambiar('contenido.json', async (c) => {
      const lista = col.lista(c);
      const slug = slugLibre(lista, datos.slug || datos.nombre || datos.nombres?.es || datos.textos?.es?.pie || 'foto');
      await guardarImagen(req.file.buffer, col.imagen, almacen.rutaImagen(col.carpeta, slug));
      const item = { slug, ...limpio };
      // Las fotos de trabajos nuevas van primero; lo demás, al final
      if (req.params.coleccion === 'trabajos') lista.unshift(item);
      else lista.push(item);
      return item;
    });
    await marcarCambios();
    res.status(201).json(nuevo);
  });

  admin.put('/:coleccion', async (req, res) => {
    const col = coleccion(req.params.coleccion);
    const orden = req.body?.orden;
    if (!Array.isArray(orden)) throw new ErrorDatos('Falta el orden');
    await almacen.cambiar('contenido.json', (c) => {
      const lista = col.lista(c);
      const pos = new Map(orden.map((s, i) => [s, i]));
      const ordenada = [...lista].sort((a, b) => (pos.get(a.slug) ?? Infinity) - (pos.get(b.slug) ?? Infinity));
      lista.splice(0, lista.length, ...ordenada);
    });
    await marcarCambios();
    res.json({ ok: true });
  });

  const buscar = (lista, slug, col) => {
    const i = lista.findIndex((x) => x.slug === slug);
    if (i < 0) throw new ErrorDatos(`No existe la ${col.nombre} ${slug}`, 404);
    return i;
  };

  admin.patch('/:coleccion/:slug', async (req, res) => {
    const col = coleccion(req.params.coleccion);
    const item = await almacen.cambiar('contenido.json', (c) => {
      const lista = col.lista(c);
      const i = buscar(lista, req.params.slug, col);
      lista[i] = { slug: lista[i].slug, ...col.limpiar(req.body ?? {}, lista[i]) };
      return lista[i];
    });
    await marcarCambios();
    res.json(item);
  });

  admin.put('/:coleccion/:slug/imagen', subida.single('imagen'), async (req, res) => {
    const col = coleccion(req.params.coleccion);
    if (!req.file) throw new ErrorDatos('Falta la imagen');
    const c = await almacen.leer('contenido.json');
    buscar(col.lista(c), req.params.slug, col);
    await guardarImagen(req.file.buffer, col.imagen, almacen.rutaImagen(col.carpeta, req.params.slug));
    await marcarCambios();
    res.json({ ok: true });
  });

  admin.delete('/:coleccion/:slug', async (req, res) => {
    const col = coleccion(req.params.coleccion);
    const borrado = await almacen.cambiar('contenido.json', (c) => {
      const lista = col.lista(c);
      if (req.params.coleccion !== 'trabajos' && lista.length <= 1) {
        throw new ErrorDatos(`No se puede borrar la última ${col.nombre}: la web necesita al menos una`, 409);
      }
      return lista.splice(buscar(lista, req.params.slug, col), 1)[0];
    });
    await fs.rm(almacen.rutaImagen(col.carpeta, borrado.slug), { force: true });
    if (borrado.instagram?.id) await descartarInstagram(almacen, borrado.instagram.id);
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

  return { app, almacen };
}
