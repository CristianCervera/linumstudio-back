// Sincronización con Instagram mediante la API oficial (Instagram API with Instagram Login, graph.instagram.com).
// Instagram no deja leer un perfil sin token, así que hace falta un token de larga duración de la cuenta
// (INSTAGRAM_TOKEN). Dura 60 días y se renueva solo: el renovado se guarda en la base de datos (ajuste «instagram»).
//
// Cada foto nueva (también las de los carruseles) se descarga y se añade a los trabajos oculta y sin producto,
// para revisarla en el panel: elegir dónde sale, escribir su pie y publicarla. Los vídeos se ignoran.
import { ErrorDatos, colecciones, slugDe, slugLibre } from './colecciones.js';
import { procesarImagen } from './imagenes.js';

const CAMPOS = 'id,caption,media_type,media_url,permalink,timestamp,children{id,media_type,media_url}';
const RENOVAR_CADA = 7 * 24 * 3600_000;

async function pedirJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = datos?.error?.message ?? `HTTP ${r.status}`;
    throw new ErrorDatos(`Instagram ha respondido con un error: ${msg}`, 502);
  }
  return datos;
}

async function descargar(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Token en uso: el renovado (base de datos) o el de la configuración. */
export async function tokenInstagram(db, config) {
  return (await db.ajuste('instagram', {})).token || config.instagram.token;
}

/** Renueva el token si hace más de una semana; si falla, se sigue con el actual. */
async function renovarToken(db, config, token) {
  const ig = await db.ajuste('instagram', {});
  if (Date.now() - (Date.parse(ig.renovado ?? 0) || 0) < RENOVAR_CADA) return token;
  try {
    const url = new URL('refresh_access_token', config.instagram.api + '/');
    url.search = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token }).toString();
    const r = await pedirJson(url);
    if (!r.access_token) return token;
    await db.cambiarAjuste('instagram', {
      token: r.access_token,
      renovado: new Date().toISOString(),
      ...(r.expires_in ? { caduca: new Date(Date.now() + r.expires_in * 1000).toISOString() } : {}),
    });
    return r.access_token;
  } catch (e) {
    console.warn('No se ha podido renovar el token de Instagram:', e.message);
    return token;
  }
}

/** Publicaciones de la cuenta, de la más nueva a la más antigua, hasta `limite`. */
async function publicaciones(config, token) {
  const url = new URL('me/media', config.instagram.api + '/');
  url.search = new URLSearchParams({ fields: CAMPOS, limit: '50', access_token: token }).toString();
  const todas = [];
  let siguiente = url.toString();
  while (siguiente && todas.length < config.instagram.limite) {
    const pagina = await pedirJson(siguiente);
    todas.push(...(pagina.data ?? []));
    siguiente = pagina.paging?.next;
  }
  return todas.slice(0, config.instagram.limite);
}

/** Cada imagen de una publicación: la propia o las de su carrusel. */
const imagenesDe = (p) =>
  p.media_type === 'CAROUSEL_ALBUM'
    ? (p.children?.data ?? []).filter((h) => h.media_type === 'IMAGE' && h.media_url).map((h) => ({ ...h, padre: p }))
    : p.media_type === 'IMAGE' && p.media_url
      ? [{ ...p, padre: p }]
      : [];

/** Base del slug: fecha y primeras palabras del texto («ig-2026-11-03-tapiz-granada-en-un-salon»). */
const baseSlug = (img) => {
  const fecha = (img.padre.timestamp ?? '').slice(0, 10);
  const palabras = slugDe((img.padre.caption ?? '').split(/\s+/).filter((w) => !w.startsWith('#') && !w.startsWith('@')).slice(0, 5).join(' '));
  return ['ig', fecha, palabras].filter(Boolean).join('-').slice(0, 60);
};

export async function estadoInstagram(db, config) {
  const ig = await db.ajuste('instagram', {});
  return {
    configurado: Boolean(ig.token || config.instagram.token),
    ultimaSincronizacion: ig.ultimaSincronizacion ?? null,
    caduca: ig.caduca ?? null,
  };
}

/** Trae las imágenes de Instagram que aún no están en los trabajos. Devuelve las añadidas. */
export async function sincronizarInstagram(db, config) {
  let token = await tokenInstagram(db, config);
  if (!token) {
    throw new ErrorDatos('Falta el token de Instagram (INSTAGRAM_TOKEN en el back). Mira el README para conseguirlo.', 409);
  }
  token = await renovarToken(db, config, token);

  const posts = await publicaciones(config, token);
  const conocidas = await db.idsInstagram();
  const nuevas = posts.flatMap(imagenesDe).filter((img) => !conocidas.has(img.id));

  // Se descargan antes de abrir la transacción, para no tenerla abierta mientras tanto
  const col = colecciones.trabajos;
  const descargadas = [];
  const errores = [];
  for (const img of nuevas) {
    try {
      descargadas.push({ img, jpg: await procesarImagen(await descargar(img.media_url), col.imagen) });
    } catch (e) {
      errores.push(`${img.padre.permalink ?? img.id}: ${e.message}`);
    }
  }

  const anadidas = await db.transaccion(async (c) => {
    const ocupados = await db.slugs('trabajos', c);
    const ya = await db.idsInstagram();
    const hechas = [];
    // De la más antigua a la más nueva, cada una al principio: quedan de más nueva a más antigua
    for (const { img, jpg } of [...descargadas].reverse()) {
      if (ya.has(img.id)) continue;
      const trabajo = {
        slug: slugLibre(ocupados, baseSlug(img)),
        producto: null,
        visible: false,
        textos: Object.fromEntries(['es', 'en', 'de', 'fr'].map((l) => [l, { alt: '', pie: '' }])),
        instagram: {
          id: img.id,
          permalink: img.padre.permalink ?? null,
          caption: (img.padre.caption ?? '').slice(0, 2200),
          fecha: img.padre.timestamp ?? null,
        },
      };
      await db.insertar(c, 'trabajos', trabajo, undefined, { primero: true });
      await db.guardarImagen(c, 'trabajos', trabajo.slug, jpg);
      ocupados.push(trabajo);
      hechas.unshift(trabajo);
    }
    await db.cambiarAjuste('instagram', { ultimaSincronizacion: new Date().toISOString() }, c);
    if (hechas.length) await db.cambiarAjuste('estado', { cambiosSinPublicar: true }, c);
    return hechas;
  });
  return { revisadas: posts.length, nuevas: anadidas, errores };
}
