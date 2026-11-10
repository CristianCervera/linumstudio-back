// Base de datos PostgreSQL: usuarios del panel, contenido de la web, imágenes y estado (Instagram, publicación).
// Las imágenes también van en la base de datos (bytea, ya en JPG y a tamaño web): así todo vive en un solo sitio
// y el servidor no necesita disco persistente.
import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { colecciones, coleccionPorCarpeta, IDIOMAS, HUECOS } from './colecciones.js';

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS usuarios (
  id         serial PRIMARY KEY,
  usuario    text NOT NULL UNIQUE,
  hash       text NOT NULL,
  creado     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telas (
  slug       text PRIMARY KEY,
  nombre     text NOT NULL,
  familia    text NOT NULL CHECK (familia IN ('ikat', 'floral')),
  nueva      boolean NOT NULL DEFAULT false,
  destacada  boolean NOT NULL DEFAULT false,
  visible    boolean NOT NULL DEFAULT true,
  orden      integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS trabajos (
  slug         text PRIMARY KEY,
  producto     text CHECK (producto IN ('tapiz', 'cuadrito')),
  visible      boolean NOT NULL DEFAULT true,
  textos       jsonb NOT NULL DEFAULT '{}',
  instagram_id text UNIQUE,
  instagram    jsonb,
  orden        integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cuadrito_telas (
  slug       text PRIMARY KEY,
  nombres    jsonb NOT NULL,
  visible    boolean NOT NULL DEFAULT true,
  orden      integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS disenos (
  slug       text PRIMARY KEY,
  nombres    jsonb NOT NULL,
  visible    boolean NOT NULL DEFAULT true,
  orden      integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tamanos (
  id         serial PRIMARY KEY,
  ancho      numeric NOT NULL,
  alto       numeric NOT NULL,
  precio     numeric NOT NULL,
  orden      integer NOT NULL DEFAULT 0
);

-- Precios sueltos (enmarcado, díptico, impresiones) y estado (publicación, token de Instagram…)
CREATE TABLE IF NOT EXISTS ajustes (
  clave      text PRIMARY KEY,
  valor      jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS imagenes (
  coleccion   text NOT NULL,
  slug        text NOT NULL,
  datos       bytea NOT NULL,
  actualizada timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (coleccion, slug)
);

-- Fotos de Instagram borradas en el panel, para no volver a traerlas
CREATE TABLE IF NOT EXISTS instagram_descartadas (
  id         text PRIMARY KEY,
  fecha      timestamptz NOT NULL DEFAULT now()
);
`;

// jsonb no guarda el orden de las claves: se devuelven en el de siempre (es, en, de, fr)
const porIdioma = (x) => (x ? Object.fromEntries(IDIOMAS.filter((l) => l in x).map((l) => [l, x[l]])) : x);

/** Cómo se guarda cada colección: tabla y paso de fila a objeto (el formato de contenido.json de la web) y vuelta. */
const tablas = {
  telas: {
    tabla: 'telas',
    columnas: ['nombre', 'familia', 'nueva', 'destacada', 'visible'],
    aFila: (x) => [x.nombre, x.familia, x.nueva, x.destacada, x.visible],
    deFila: (f) => ({ slug: f.slug, nombre: f.nombre, familia: f.familia, nueva: f.nueva, destacada: f.destacada, visible: f.visible }),
  },
  trabajos: {
    tabla: 'trabajos',
    columnas: ['producto', 'visible', 'textos', 'instagram_id', 'instagram'],
    aFila: (x) => [x.producto, x.visible, x.textos, x.instagram?.id ?? null, x.instagram ?? null],
    deFila: (f) => ({
      slug: f.slug, producto: f.producto, visible: f.visible,
      textos: Object.fromEntries(Object.entries(porIdioma(f.textos)).map(([l, t]) => [l, { alt: t.alt, pie: t.pie }])),
      ...(f.instagram ? { instagram: { id: f.instagram.id, permalink: f.instagram.permalink, caption: f.instagram.caption, fecha: f.instagram.fecha } } : {}),
    }),
  },
  'cuadrito-telas': {
    tabla: 'cuadrito_telas',
    columnas: ['nombres', 'visible'],
    aFila: (x) => [x.nombres, x.visible],
    deFila: (f) => ({ slug: f.slug, nombres: porIdioma(f.nombres), visible: f.visible }),
  },
  disenos: {
    tabla: 'disenos',
    columnas: ['nombres', 'visible'],
    aFila: (x) => [x.nombres, x.visible],
    deFila: (f) => ({ slug: f.slug, nombres: porIdioma(f.nombres), visible: f.visible }),
  },
};

const num = (v) => Number(v);

export class BaseDatos {
  /** @param {string} url cadena de conexión (DATABASE_URL) */
  constructor(url, { ssl } = {}) {
    this.pool = new pg.Pool({ connectionString: url, ssl, max: 5 });
  }

  cerrar() {
    return this.pool.end();
  }

  /** Ejecuta `fn` en una transacción. Las escrituras de contenido se hacen en serie (bloqueo consultivo). */
  async transaccion(fn) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(4815)');
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  /** Crea las tablas y, si la base de datos está vacía, carga el contenido y las imágenes de la semilla. */
  async iniciar(semilla) {
    await this.pool.query(ESQUEMA);
    await this.iniciarWeb(semilla);
    const { rows } = await this.pool.query("SELECT 1 FROM ajustes WHERE clave = 'precios'");
    if (rows.length) return false;
    const contenido = JSON.parse(await fs.readFile(path.join(semilla, 'contenido.json'), 'utf8'));
    await this.transaccion(async (c) => {
      for (const [id, def] of Object.entries(colecciones)) {
        const items = def.lista(contenido);
        for (const [i, item] of items.entries()) {
          await this.insertar(c, id, { ...item, ...def.limpiar(item, item) }, i);
          const datos = await fs.readFile(path.join(semilla, 'media', def.carpeta, `${item.slug}.jpg`));
          await c.query('INSERT INTO imagenes (coleccion, slug, datos) VALUES ($1, $2, $3)', [id, item.slug, datos]);
        }
      }
      await this.guardarPrecios(c, contenido.precios);
    });
    return true;
  }

  /** Imágenes sueltas de la web: carga las de la semilla que falten (también en bases de datos ya creadas). */
  async iniciarWeb(semilla) {
    for (const slug of Object.keys(HUECOS)) {
      const archivo = path.join(semilla, 'media', 'web', `${slug}.jpg`);
      const datos = await fs.readFile(archivo).catch(() => null);
      if (datos) {
        await this.pool.query(
          "INSERT INTO imagenes (coleccion, slug, datos) VALUES ('web', $1, $2) ON CONFLICT DO NOTHING",
          [slug, datos]
        );
      }
    }
  }

  /** Estado de cada imagen suelta: si hay imagen y, en las que se recortan, su encuadre. */
  async web(c = this.pool) {
    const ajustes = await this.ajuste('web', {}, c);
    const { rows } = await c.query("SELECT slug FROM imagenes WHERE coleccion = 'web'");
    const hay = new Set(rows.map((r) => r.slug));
    return Object.fromEntries(
      Object.entries(HUECOS).map(([slug, h]) => [
        slug,
        { imagen: hay.has(slug), ...(h.encuadre ? { pos: ajustes[slug]?.pos ?? h.pos } : {}) },
      ])
    );
  }

  async borrarImagen(c, coleccion, slug) {
    await c.query('DELETE FROM imagenes WHERE coleccion = $1 AND slug = $2', [coleccion, slug]);
  }

  // ── Contenido ──

  async lista(id, c = this.pool) {
    const t = tablas[id];
    const { rows } = await c.query(`SELECT * FROM ${t.tabla} ORDER BY orden, slug`);
    return rows.map(t.deFila);
  }

  async contenido() {
    const [telas, trabajos, cTelas, disenos, precios, web] = await Promise.all([
      this.lista('telas'), this.lista('trabajos'), this.lista('cuadrito-telas'), this.lista('disenos'), this.precios(), this.web(),
    ]);
    return { telas, trabajos, cuadrito: { telas: cTelas, disenos }, precios, web };
  }

  async buscar(id, slug, c = this.pool) {
    const t = tablas[id];
    const { rows } = await c.query(`SELECT * FROM ${t.tabla} WHERE slug = $1`, [slug]);
    return rows[0] ? t.deFila(rows[0]) : null;
  }

  async slugs(id, c = this.pool) {
    const { rows } = await c.query(`SELECT slug FROM ${tablas[id].tabla}`);
    return rows.map((r) => ({ slug: r.slug }));
  }

  /** Inserta en la posición `orden`; sin ella, al final (o al principio, con `primero`). */
  async insertar(c, id, item, orden, { primero = false } = {}) {
    const t = tablas[id];
    if (orden === undefined) {
      const { rows } = await c.query(`SELECT COALESCE(${primero ? 'MIN(orden) - 1' : 'MAX(orden) + 1'}, 0) AS o FROM ${t.tabla}`);
      orden = rows[0].o;
    }
    const cols = ['slug', ...t.columnas, 'orden'];
    const valores = [item.slug, ...t.aFila(item), orden];
    await c.query(`INSERT INTO ${t.tabla} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, valores);
  }

  async actualizar(c, id, item) {
    const t = tablas[id];
    const asignaciones = t.columnas.map((col, i) => `${col} = $${i + 2}`).join(', ');
    await c.query(`UPDATE ${t.tabla} SET ${asignaciones} WHERE slug = $1`, [item.slug, ...t.aFila(item)]);
  }

  async ordenar(id, slugs) {
    const t = tablas[id];
    await this.transaccion(async (c) => {
      // Lo que no venga en la lista queda al final, en su orden de antes
      const actuales = (await this.lista(id, c)).map((x) => x.slug);
      const final = [...slugs.filter((s) => actuales.includes(s)), ...actuales.filter((s) => !slugs.includes(s))];
      await c.query(`UPDATE ${t.tabla} AS x SET orden = o.n FROM unnest($1::text[]) WITH ORDINALITY AS o(slug, n) WHERE x.slug = o.slug`, [final]);
    });
  }

  async borrar(c, id, slug) {
    await c.query(`DELETE FROM ${tablas[id].tabla} WHERE slug = $1`, [slug]);
    await c.query('DELETE FROM imagenes WHERE coleccion = $1 AND slug = $2', [id, slug]);
  }

  async contar(id, c = this.pool) {
    const { rows } = await c.query(`SELECT count(*)::int AS n FROM ${tablas[id].tabla}`);
    return rows[0].n;
  }

  // ── Imágenes ──

  async guardarImagen(c, id, slug, datos) {
    await c.query(
      `INSERT INTO imagenes (coleccion, slug, datos) VALUES ($1, $2, $3)
       ON CONFLICT (coleccion, slug) DO UPDATE SET datos = EXCLUDED.datos, actualizada = now()`,
      [id, slug, datos]
    );
  }

  /** Imagen por su ruta pública (`telas`, `cuadritos/disenos`…). */
  async imagen(carpeta, slug) {
    const id = coleccionPorCarpeta(carpeta);
    if (!id) return null;
    const { rows } = await this.pool.query('SELECT datos, actualizada FROM imagenes WHERE coleccion = $1 AND slug = $2', [id, slug]);
    return rows[0] ?? null;
  }

  // ── Precios ──

  async precios(c = this.pool) {
    const { rows: tam } = await c.query('SELECT ancho, alto, precio FROM tamanos ORDER BY orden, id');
    const { rows } = await c.query("SELECT valor FROM ajustes WHERE clave = 'precios'");
    const p = rows[0]?.valor ?? { enmarcado: 0, diptico: 0, impresiones: { papel: 0, tela: 0 } };
    return {
      tamanos: tam.map((t) => ({ ancho: num(t.ancho), alto: num(t.alto), precio: num(t.precio) })),
      enmarcado: p.enmarcado,
      diptico: p.diptico,
      impresiones: { papel: p.impresiones.papel, tela: p.impresiones.tela },
    };
  }

  async guardarPrecios(c, precios) {
    const { tamanos, ...resto } = precios;
    await c.query('DELETE FROM tamanos');
    for (const [i, t] of tamanos.entries()) {
      await c.query('INSERT INTO tamanos (ancho, alto, precio, orden) VALUES ($1, $2, $3, $4)', [t.ancho, t.alto, t.precio, i]);
    }
    await this.ponerAjuste(c, 'precios', resto);
  }

  // ── Ajustes y estado ──

  async ajuste(clave, porDefecto = null, c = this.pool) {
    const { rows } = await c.query('SELECT valor FROM ajustes WHERE clave = $1', [clave]);
    return rows[0]?.valor ?? porDefecto;
  }

  async ponerAjuste(c, clave, valor) {
    await c.query(
      'INSERT INTO ajustes (clave, valor) VALUES ($1, $2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor',
      [clave, JSON.stringify(valor)]
    );
  }

  /** Mezcla `cambios` en un ajuste de tipo objeto. */
  async cambiarAjuste(clave, cambios, c = this.pool) {
    await c.query(
      `INSERT INTO ajustes (clave, valor) VALUES ($1, $2::jsonb)
       ON CONFLICT (clave) DO UPDATE SET valor = ajustes.valor || EXCLUDED.valor`,
      [clave, JSON.stringify(cambios)]
    );
  }

  // ── Instagram ──

  async idsInstagram() {
    const { rows } = await this.pool.query(
      'SELECT instagram_id AS id FROM trabajos WHERE instagram_id IS NOT NULL UNION SELECT id FROM instagram_descartadas'
    );
    return new Set(rows.map((r) => r.id));
  }

  async descartarInstagram(c, id) {
    await c.query('INSERT INTO instagram_descartadas (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
  }

  // ── Usuarios ──

  async usuario(nombre) {
    const { rows } = await this.pool.query('SELECT usuario, hash FROM usuarios WHERE usuario = $1', [nombre]);
    return rows[0] ?? null;
  }

  async hayUsuarios() {
    const { rows } = await this.pool.query('SELECT 1 FROM usuarios LIMIT 1');
    return rows.length > 0;
  }

  /** Crea el usuario o le cambia el hash. Devuelve 'creado' o 'actualizado'. */
  async guardarUsuario(nombre, hash) {
    const { rows } = await this.pool.query(
      `INSERT INTO usuarios (usuario, hash) VALUES ($1, $2)
       ON CONFLICT (usuario) DO UPDATE SET hash = EXCLUDED.hash
       RETURNING (xmax = 0) AS nuevo`,
      [nombre, hash]
    );
    return rows[0].nuevo ? 'creado' : 'actualizado';
  }
}
