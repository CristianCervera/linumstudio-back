// Pruebas de la API contra una base de datos PostgreSQL de pruebas (TEST_DATABASE_URL, se borra entera)
// y con un Instagram y un deploy hook falsos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import pg from 'pg';
import path from 'node:path';
import sharp from 'sharp';
import { crearApp } from '../src/app.js';

let base, servidor, falso, token, db, publicaciones = 0;
// Base de datos de pruebas: se vacía entera al empezar
const URL_PRUEBAS = process.env.TEST_DATABASE_URL ?? 'postgres://linum:linum@localhost:5432/linum_test';
const raiz = path.resolve(import.meta.dirname, '..');
const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#c39a6b' } }).png().toBuffer();
const jpg = await sharp({ create: { width: 640, height: 800, channels: 3, background: '#2b2622' } }).jpeg().toBuffer();

before(async () => {
  // Instagram y deploy hook falsos
  falso = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/me/media') {
      const media = (id) => `http://localhost:${falso.address().port}/img/${id}.jpg`;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        data: [
          { id: '1', media_type: 'IMAGE', media_url: media(1), caption: 'Tapiz Granada en un recibidor #linum', permalink: 'https://instagram.com/p/1', timestamp: '2026-11-01T10:00:00+0000' },
          { id: '2', media_type: 'VIDEO', media_url: media(2), caption: 'Un vídeo' },
          { id: '3', media_type: 'CAROUSEL_ALBUM', caption: 'Dos fotos', timestamp: '2026-10-20T10:00:00+0000', children: { data: [
            { id: '31', media_type: 'IMAGE', media_url: media(31) }, { id: '32', media_type: 'IMAGE', media_url: media(32) },
          ] } },
        ],
      }));
    }
    if (url.pathname === '/refresh_access_token') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ access_token: 'renovado', expires_in: 5184000 }));
    }
    if (url.pathname.startsWith('/img/')) return res.end(jpg);
    if (url.pathname === '/hook' && req.method === 'POST') { publicaciones++; return res.end('{}'); }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => falso.listen(0, r));
  const puertoFalso = falso.address().port;

  const limpiar = new pg.Client({ connectionString: URL_PRUEBAS });
  await limpiar.connect();
  await limpiar.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await limpiar.end();
  let app;
  ({ app, db } = await crearApp({
    puerto: 0,
    databaseUrl: URL_PRUEBAS,
    semilla: path.join(raiz, 'semilla'),
    origenes: ['http://localhost:4321'],
    secreto: 'secreto-de-prueba',
    horasSesion: 1,
    admin: { usuario: 'estudio', password: 'contraseña-larga' },
    instagram: { token: 'token', api: `http://localhost:${puertoFalso}`, limite: 100 },
    deployHook: `http://localhost:${puertoFalso}/hook`,
  }));
  servidor = app.listen(0);
  await new Promise((r) => servidor.once('listening', r));
  base = `http://localhost:${servidor.address().port}`;
});

after(async () => {
  servidor?.close();
  falso?.close();
  await db?.cerrar();
});

const api = async (ruta, { metodo = 'GET', json, form, sinToken } = {}) => {
  const headers = {};
  if (token && !sinToken) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + ruta, { method: metodo, headers, body: json ? JSON.stringify(json) : form });
  return { estado: r.status, datos: await r.json().catch(() => null), r };
};

test('el contenido público sale de la semilla', async () => {
  const { estado, datos, r } = await api('/api/contenido');
  assert.equal(estado, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.ok(datos.telas.length > 10);
  assert.ok(datos.trabajos.every((t) => !('instagram' in t)));
  assert.equal(datos.precios.tamanos.length, 8);
  const img = await fetch(`${base}/media/cuadritos/disenos/${datos.cuadrito.disenos[0].slug}.jpg`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(`${base}/media/cuadritos/disenos/${datos.cuadrito.disenos[0].slug}.jpg`, { headers: { 'If-None-Match': img.headers.get('etag') } })).status, 304);
  assert.equal((await fetch(`${base}/media/otra/cosa.jpg`)).status, 404);
});

test('el panel pide sesión y rechaza contraseñas malas', async () => {
  assert.equal((await api('/api/admin/contenido')).estado, 401);
  assert.equal((await api('/api/login', { metodo: 'POST', json: { usuario: 'estudio', password: 'mala' } })).estado, 401);
  assert.equal((await api('/api/admin/sesion', { metodo: 'GET', sinToken: true })).estado, 401);
  const { estado, datos } = await api('/api/login', { metodo: 'POST', json: { usuario: 'estudio', password: 'contraseña-larga' } });
  assert.equal(estado, 200);
  token = datos.token;
  assert.equal((await api('/api/admin/sesion')).datos.usuario, 'estudio');
  token = token.slice(0, -2) + 'xx';
  assert.equal((await api('/api/admin/sesion')).estado, 401);
  token = datos.token;
});

test('CORS: el panel solo desde orígenes permitidos', async () => {
  const ok = await fetch(`${base}/api/login`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:4321' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:4321');
  const no = await fetch(`${base}/api/login`, { method: 'OPTIONS', headers: { Origin: 'https://otro.com' } });
  assert.equal(no.headers.get('access-control-allow-origin'), null);
});

test('crear, editar, ordenar y borrar una tela', async () => {
  const form = new FormData();
  form.append('imagen', new Blob([png], { type: 'image/png' }), 'tela.png');
  form.append('datos', JSON.stringify({ nombre: 'Lisboa Azul', familia: 'floral', nueva: true }));
  const creada = await api('/api/admin/telas', { metodo: 'POST', form });
  assert.equal(creada.estado, 201, JSON.stringify(creada.datos));
  assert.equal(creada.datos.slug, 'lisboa-azul');
  const meta = await sharp(Buffer.from(await (await fetch(`${base}/media/telas/lisboa-azul.jpg`)).arrayBuffer())).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1200, 1200]);

  const editada = await api('/api/admin/telas/lisboa-azul', { metodo: 'PATCH', json: { nombre: 'Lisboa', visible: false } });
  assert.equal(editada.datos.nombre, 'Lisboa');
  assert.equal(editada.datos.familia, 'floral');
  assert.ok(!(await api('/api/contenido')).datos.telas.some((t) => t.slug === 'lisboa-azul'));

  assert.equal((await api('/api/admin/telas/lisboa-azul', { metodo: 'PATCH', json: { familia: 'otra' } })).estado, 400);

  const todas = (await api('/api/admin/contenido')).datos.telas.map((t) => t.slug);
  await api('/api/admin/telas', { metodo: 'PUT', json: { orden: ['lisboa-azul', ...todas.filter((s) => s !== 'lisboa-azul')] } });
  assert.equal((await api('/api/admin/contenido')).datos.telas[0].slug, 'lisboa-azul');

  assert.equal((await api('/api/admin/telas/lisboa-azul', { metodo: 'DELETE' })).estado, 200);
  assert.equal((await fetch(`${base}/media/telas/lisboa-azul.jpg`)).status, 404);
  assert.equal((await api('/api/admin/telas/lisboa-azul', { metodo: 'DELETE' })).estado, 404);
});

test('un archivo que no es imagen se rechaza', async () => {
  const form = new FormData();
  form.append('imagen', new Blob(['hola'], { type: 'image/png' }), 'x.png');
  form.append('datos', JSON.stringify({ nombres: { es: 'Rosa' } }));
  const r = await api('/api/admin/disenos', { metodo: 'POST', form });
  assert.equal(r.estado, 400);
});

test('precios', async () => {
  const precios = (await api('/api/admin/contenido')).datos.precios;
  const r = await api('/api/admin/precios', { metodo: 'PUT', json: { ...precios, enmarcado: 35 } });
  assert.equal(r.datos.enmarcado, 35);
  assert.equal((await api('/api/admin/precios', { metodo: 'PUT', json: { ...precios, diptico: 3 } })).estado, 400);
});

test('sincronizar con Instagram trae solo las fotos nuevas, ocultas y sin producto', async () => {
  const r = await api('/api/admin/instagram/sincronizar', { metodo: 'POST' });
  assert.equal(r.estado, 200, JSON.stringify(r.datos));
  assert.deepEqual(r.datos.nuevas.map((t) => t.instagram.id), ['1', '31', '32']);
  const primera = r.datos.nuevas[0];
  assert.equal(primera.slug, 'ig-2026-11-01-tapiz-granada-en-un-recibidor');
  assert.equal(primera.visible, false);
  assert.equal(primera.producto, null);

  // La segunda vez no hay nada nuevo
  assert.equal((await api('/api/admin/instagram/sincronizar', { metodo: 'POST' })).datos.nuevas.length, 0);

  // Mostrarla en la galería exige descripción
  assert.equal((await api(`/api/admin/trabajos/${primera.slug}`, { metodo: 'PATCH', json: { producto: 'tapiz', visible: true } })).estado, 400);
  const ok = await api(`/api/admin/trabajos/${primera.slug}`, {
    metodo: 'PATCH',
    json: { producto: 'tapiz', visible: true, textos: { es: { alt: 'Tapiz de ikat en un recibidor', pie: 'Granada en un recibidor' } } },
  });
  assert.equal(ok.estado, 200);
  assert.equal(ok.datos.instagram.id, '1');
  assert.equal(ok.datos.textos.en.alt, '');

  // Una borrada no vuelve
  await api('/api/admin/trabajos/' + r.datos.nuevas[1].slug, { metodo: 'DELETE' });
  assert.equal((await api('/api/admin/instagram/sincronizar', { metodo: 'POST' })).datos.nuevas.length, 0);

  const estado = (await api('/api/admin/estado')).datos;
  assert.equal(estado.instagram.configurado, true);
  assert.ok(estado.instagram.caduca);
});

test('publicar llama al deploy hook', async () => {
  assert.equal((await api('/api/admin/estado')).datos.cambiosSinPublicar, true);
  const r = await api('/api/admin/publicar', { metodo: 'POST' });
  assert.equal(r.estado, 200);
  assert.equal(publicaciones, 1);
  assert.equal((await api('/api/admin/estado')).datos.cambiosSinPublicar, false);
});

test('cambiar la contraseña', async () => {
  assert.equal((await api('/api/admin/password', { metodo: 'POST', json: { actual: 'mala', nueva: 'otra-contraseña' } })).estado, 403);
  assert.equal((await api('/api/admin/password', { metodo: 'POST', json: { actual: 'contraseña-larga', nueva: 'otra-contraseña' } })).estado, 200);
  assert.equal((await api('/api/login', { metodo: 'POST', json: { usuario: 'estudio', password: 'otra-contraseña' } })).estado, 200);
});

test('orden y precios se guardan en la base de datos', async () => {
  const { datos } = await api('/api/admin/contenido');
  assert.equal(datos.precios.enmarcado, 35);
  assert.equal((await api('/api/admin/disenos/no-existe', { metodo: 'PATCH', json: {} })).estado, 404);
  assert.equal((await api('/api/admin/password', { metodo: 'POST', json: { actual: 'otra-contraseña', nueva: 'corta' } })).estado, 400);
});

test('ADMIN_USER y ADMIN_PASSWORD se aplican en cada arranque', async () => {
  const otra = await crearApp({
    databaseUrl: URL_PRUEBAS,
    semilla: path.join(raiz, 'semilla'),
    origenes: [],
    secreto: 'x',
    horasSesion: 1,
    admin: { usuario: 'estudio', password: 'recuperada-2026' },
    instagram: { token: '', api: 'http://localhost:1', limite: 1 },
    deployHook: '',
  });
  await otra.db.cerrar();
  assert.equal((await api('/api/login', { metodo: 'POST', json: { usuario: ' estudio ', password: 'recuperada-2026' } })).estado, 200);
  assert.equal((await api('/api/login', { metodo: 'POST', json: { usuario: 'estudio', password: 'otra-contraseña' } })).estado, 401);
});

test('imágenes de la web: cambiar, encuadrar y quitar la de compartir', async () => {
  const { datos } = await api('/api/contenido');
  assert.deepEqual(datos.web['portada-tapices'], { imagen: true, pos: '45% 58%' });
  assert.equal(datos.web.compartir.imagen, false);
  assert.equal((await fetch(`${base}/media/web/catalogo-portada.jpg`)).status, 200);

  const form = new FormData();
  form.append('imagen', new Blob([png], { type: 'image/png' }), 'x.png');
  const r = await api('/api/admin/web/compartir/imagen', { metodo: 'PUT', form });
  assert.equal(r.estado, 200, JSON.stringify(r.datos));
  assert.equal(r.datos.imagen, true);
  const meta = await sharp(Buffer.from(await (await fetch(`${base}/media/web/compartir.jpg`)).arrayBuffer())).metadata();
  assert.deepEqual([meta.width, meta.height], [1200, 630]);

  assert.equal((await api('/api/admin/web/portada-tapices', { metodo: 'PATCH', json: { pos: '30.4% 70%' } })).datos.pos, '30% 70%');
  assert.equal((await api('/api/admin/web/portada-tapices', { metodo: 'PATCH', json: { pos: '130% 70%' } })).estado, 400);
  assert.equal((await api('/api/admin/web/catalogo-portada', { metodo: 'PATCH', json: { pos: '50% 50%' } })).estado, 400);
  assert.equal((await api('/api/admin/web/portada-tapices/imagen', { metodo: 'DELETE' })).estado, 409);
  assert.equal((await api('/api/admin/web/no-existe/imagen', { metodo: 'DELETE' })).estado, 404);

  assert.equal((await api('/api/admin/web/compartir/imagen', { metodo: 'DELETE' })).datos.imagen, false);
  assert.equal((await fetch(`${base}/media/web/compartir.jpg`)).status, 404);
  assert.equal((await api('/api/contenido')).datos.web['portada-tapices'].pos, '30% 70%');
});
