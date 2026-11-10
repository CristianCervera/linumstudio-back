// Lo que se gestiona desde el panel: dónde vive cada colección en contenido.json, dónde van sus imágenes
// (las mismas carpetas que src/assets/ de la web) y cómo se validan sus campos.

export const IDIOMAS = ['es', 'en', 'de', 'fr'];
export const FAMILIAS = ['ikat', 'floral'];
export const PRODUCTOS = ['tapiz', 'cuadrito'];

export class ErrorDatos extends Error {
  constructor(mensaje, estado = 400) {
    super(mensaje);
    this.estado = estado;
  }
}

const texto = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const bool = (v) => v === true || v === 'true' || v === 'on' || v === '1';

const textosIdiomas = (v, campos) =>
  Object.fromEntries(
    IDIOMAS.map((l) => [l, campos ? Object.fromEntries(campos.map((c) => [c, texto(v?.[l]?.[c])])) : texto(v?.[l], 120)])
  );

/**
 * Cada colección: `lista(c)` devuelve su array dentro de contenido.json, `carpeta` la de sus imágenes,
 * `imagen` cómo se recorta al subirla y `limpiar(datos, previo)` los campos aceptados.
 */
export const colecciones = {
  telas: {
    nombre: 'tela',
    lista: (c) => c.telas,
    carpeta: 'telas',
    // Muestra cuadrada, como las del catálogo
    imagen: { ancho: 1200, alto: 1200, recortar: true },
    titulo: (x) => x.nombre,
    limpiar(d, previo = {}) {
      const nombre = d.nombre !== undefined ? texto(d.nombre, 60) : previo.nombre;
      if (!nombre) throw new ErrorDatos('La tela necesita un nombre');
      const familia = d.familia ?? previo.familia ?? 'ikat';
      if (!FAMILIAS.includes(familia)) throw new ErrorDatos(`Familia desconocida: ${familia}`);
      return {
        nombre,
        familia,
        nueva: d.nueva !== undefined ? bool(d.nueva) : (previo.nueva ?? false),
        destacada: d.destacada !== undefined ? bool(d.destacada) : (previo.destacada ?? false),
        visible: d.visible !== undefined ? bool(d.visible) : (previo.visible ?? true),
      };
    },
  },
  trabajos: {
    nombre: 'foto de trabajo',
    lista: (c) => c.trabajos,
    carpeta: 'trabajos',
    imagen: { ancho: 1600, alto: 1600, recortar: false },
    titulo: (x) => x.textos?.es?.pie || x.slug,
    limpiar(d, previo = {}) {
      const producto = d.producto !== undefined ? d.producto || null : (previo.producto ?? null);
      if (producto !== null && !PRODUCTOS.includes(producto)) throw new ErrorDatos(`Producto desconocido: ${producto}`);
      const textos = d.textos !== undefined ? textosIdiomas(d.textos, ['alt', 'pie']) : (previo.textos ?? textosIdiomas({}, ['alt', 'pie']));
      const visible = d.visible !== undefined ? bool(d.visible) : (previo.visible ?? true);
      // Las de la galería de un producto llevan pie y descripción; las que solo salen en el mosaico de la portada, no
      if (visible && producto && !textos.es.alt) {
        throw new ErrorDatos('Para mostrar la foto en la galería, escribe al menos su descripción (alt) en español');
      }
      const limpio = { producto, visible, textos };
      if (previo.instagram) limpio.instagram = previo.instagram;
      return limpio;
    },
  },
  'cuadrito-telas': {
    nombre: 'tela de cuadrito',
    lista: (c) => c.cuadrito.telas,
    carpeta: 'cuadritos/telas',
    // Vertical, en la proporción del cuadrito (20 × 27)
    imagen: { ancho: 900, alto: 1215, recortar: true },
    titulo: (x) => x.nombres?.es || x.slug,
    limpiar(d, previo = {}) {
      const nombres = d.nombres !== undefined ? textosIdiomas(d.nombres) : previo.nombres;
      if (!nombres?.es) throw new ErrorDatos('Escribe al menos el nombre en español');
      return { nombres, visible: d.visible !== undefined ? bool(d.visible) : (previo.visible ?? true) };
    },
  },
  disenos: {
    nombre: 'diseño',
    lista: (c) => c.cuadrito.disenos,
    carpeta: 'cuadritos/disenos',
    // El dibujo original, sobre fondo claro, sin recortar
    imagen: { ancho: 1600, alto: 1600, recortar: false },
    titulo: (x) => x.nombres?.es || x.slug,
    limpiar(d, previo = {}) {
      const nombres = d.nombres !== undefined ? textosIdiomas(d.nombres) : previo.nombres;
      if (!nombres?.es) throw new ErrorDatos('Escribe al menos el nombre en español');
      return { nombres, visible: d.visible !== undefined ? bool(d.visible) : (previo.visible ?? true) };
    },
  },
};

/**
 * Imágenes sueltas de la web (no son telas ni trabajos): huecos fijos que solo se cambian.
 * `encuadre`: la web la recorta y se elige qué punto queda en el centro (CSS object-position).
 * `opcional`: se puede quitar; sin ella, la web usa la suya automática.
 * Las fotos de las estancias del simulador no están: van calibradas en píxeles (src/data/estancias.ts de la web).
 */
export const HUECOS = {
  'portada-tapices': {
    nombre: 'Foto de los tapices',
    donde: 'Portada (bloque de los tapices Linum) y cabecera de la página de tapices.',
    imagen: { ancho: 1600, alto: 1600, recortar: false },
    encuadre: true,
    pos: '45% 58%',
  },
  'portada-cuadritos': {
    nombre: 'Foto de los cuadritos',
    donde: 'Portada (bloque de los cuadritos).',
    imagen: { ancho: 1600, alto: 1600, recortar: false },
    encuadre: true,
    pos: '50% 50%',
  },
  'catalogo-portada': {
    nombre: 'Portada del catálogo',
    donde: 'Sección del catálogo, junto al botón para descargarlo. Vertical, como la primera página del PDF.',
    imagen: { ancho: 1200, alto: 1600, recortar: false },
  },
  compartir: {
    nombre: 'Imagen para compartir',
    donde: 'La que sale al enviar la web por WhatsApp, Instagram o Facebook (1200 × 630). Sin ella, se hace sola con tres fotos de trabajos.',
    imagen: { ancho: 1200, alto: 630, recortar: true },
    opcional: true,
  },
};

export function hueco(slug) {
  const h = HUECOS[slug];
  if (!h) throw new ErrorDatos(`No existe la imagen ${slug}`, 404);
  return h;
}

/** «45% 58%»: el punto de la foto que queda en el centro al recortarla. */
export function limpiarEncuadre(pos) {
  const m = /^(\d{1,3}(?:\.\d+)?)% (\d{1,3}(?:\.\d+)?)%$/.exec(String(pos ?? '').trim());
  if (!m || Number(m[1]) > 100 || Number(m[2]) > 100) throw new ErrorDatos('Encuadre no válido: debe ser «x% y%»');
  return `${Math.round(Number(m[1]))}% ${Math.round(Number(m[2]))}%`;
}

export function coleccion(id) {
  const c = colecciones[id];
  if (!c) throw new ErrorDatos(`No existe la colección ${id}`, 404);
  return c;
}

/** «Virgen del Pilar» → «virgen-del-pilar» */
export function slugDe(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export const slugValido = (s) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s ?? '');

/** Un slug libre en la lista: añade -2, -3… si ya existe. */
export function slugLibre(lista, base) {
  const raiz = slugDe(base) || 'elemento';
  let slug = raiz;
  for (let i = 2; lista.some((x) => x.slug === slug); i++) slug = `${raiz}-${i}`;
  return slug;
}

export function limpiarPrecios(p) {
  const num = (v, nombre, { min = 0, max = 100000 } = {}) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new ErrorDatos(`Valor no válido en ${nombre}`);
    return n;
  };
  if (!Array.isArray(p?.tamanos) || !p.tamanos.length) throw new ErrorDatos('Hace falta al menos una medida de tapiz');
  return {
    tamanos: p.tamanos.map((t, i) => ({
      ancho: num(t.ancho, `ancho de la medida ${i + 1}`, { min: 1, max: 500 }),
      alto: num(t.alto, `alto de la medida ${i + 1}`, { min: 1, max: 500 }),
      precio: num(t.precio, `precio de la medida ${i + 1}`),
    })),
    enmarcado: num(p.enmarcado, 'enmarcado'),
    diptico: num(p.diptico, 'descuento del díptico', { max: 1 }),
    impresiones: { papel: num(p.impresiones?.papel, 'impresión en papel'), tela: num(p.impresiones?.tela, 'impresión en tela') },
  };
}

/** Lo que necesita la web para construirse: solo lo visible y sin datos internos (como los textos de Instagram). */
export function contenidoPublico(c) {
  const visibles = (xs) => xs.filter((x) => x.visible !== false);
  return {
    telas: visibles(c.telas),
    trabajos: visibles(c.trabajos).map(({ instagram, ...t }) => t),
    cuadrito: { telas: visibles(c.cuadrito.telas), disenos: visibles(c.cuadrito.disenos) },
    precios: c.precios,
    web: c.web,
  };
}

/** «cuadritos/telas» → «cuadrito-telas» */
export function coleccionPorCarpeta(carpeta) {
  if (carpeta === 'web') return 'web';
  return Object.keys(colecciones).find((id) => colecciones[id].carpeta === carpeta) ?? null;
}
