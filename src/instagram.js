// Sincronización con Instagram mediante la API oficial (Instagram API with Instagram Login, graph.instagram.com).
// Instagram no deja leer un perfil sin token, así que hace falta un token de larga duración de la cuenta
// (INSTAGRAM_TOKEN). Dura 60 días y se renueva solo: el renovado se guarda en estado.json.
//
// Cada foto nueva (también las de los carruseles) se descarga y se añade a los trabajos oculta y sin producto,
// para revisarla en el panel: elegir dónde sale, escribir su pie y publicarla. Los vídeos se ignoran.
import { ErrorDatos, colecciones, slugDe, slugLibre } from './colecciones.js';
import { guardarImagen } from './imagenes.js';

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

/** Token en uso: el renovado (estado.json) o el de la configuración. */
export async function tokenInstagram(almacen, config) {
  const estado = await almacen.leer('estado.json');
  return estado.instagram?.token || config.instagram.token;
}

/** Renueva el token si hace más de una semana; si falla, se sigue con el actual. */
async function renovarToken(almacen, config, token) {
  const estado = await almacen.leer('estado.json');
  const ultima = Date.parse(estado.instagram?.renovado ?? 0) || 0;
  if (Date.now() - ultima < RENOVAR_CADA) return token;
  try {
    const url = new URL('refresh_access_token', config.instagram.api + '/');
    url.search = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token }).toString();
    const r = await pedirJson(url);
    if (!r.access_token) return token;
    await almacen.cambiar('estado.json', (e) => {
      e.instagram = {
        ...e.instagram,
        token: r.access_token,
        renovado: new Date().toISOString(),
        caduca: r.expires_in ? new Date(Date.now() + r.expires_in * 1000).toISOString() : undefined,
      };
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

export async function estadoInstagram(almacen, config) {
  const estado = await almacen.leer('estado.json');
  return {
    configurado: Boolean(estado.instagram?.token || config.instagram.token),
    ultimaSincronizacion: estado.instagram?.ultimaSincronizacion ?? null,
    caduca: estado.instagram?.caduca ?? null,
  };
}

/** Trae las imágenes de Instagram que aún no están en los trabajos. Devuelve las añadidas. */
export async function sincronizarInstagram(almacen, config) {
  let token = await tokenInstagram(almacen, config);
  if (!token) {
    throw new ErrorDatos('Falta el token de Instagram (INSTAGRAM_TOKEN en el back). Mira el README para conseguirlo.', 409);
  }
  token = await renovarToken(almacen, config, token);

  const posts = await publicaciones(config, token);
  const contenido = await almacen.leer('contenido.json');
  const estado = await almacen.leer('estado.json');
  const conocidas = new Set([
    ...contenido.trabajos.map((t) => t.instagram?.id).filter(Boolean),
    ...(estado.instagram?.descartadas ?? []),
  ]);
  const nuevas = posts.flatMap(imagenesDe).filter((img) => !conocidas.has(img.id));

  const col = colecciones.trabajos;
  const anadidas = [];
  const errores = [];
  // Se descargan antes de tocar contenido.json; los slugs se reservan aquí para que no choquen entre sí
  const ocupados = [...contenido.trabajos];
  for (const img of nuevas) {
    const slug = slugLibre(ocupados, baseSlug(img));
    try {
      await guardarImagen(await descargar(img.media_url), col.imagen, almacen.rutaImagen(col.carpeta, slug));
    } catch (e) {
      errores.push(`${img.padre.permalink ?? img.id}: ${e.message}`);
      continue;
    }
    const trabajo = {
      slug,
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
    ocupados.push(trabajo);
    anadidas.push(trabajo);
  }

  await almacen.cambiar('contenido.json', (c) => {
    // Las nuevas van primero (de más nueva a más antigua), sin duplicar si otra sincronización se ha adelantado
    const ya = new Set(c.trabajos.map((t) => t.instagram?.id).filter(Boolean));
    c.trabajos.unshift(...anadidas.filter((t) => !ya.has(t.instagram.id)));
  });
  await almacen.cambiar('estado.json', (e) => {
    e.instagram = { ...e.instagram, ultimaSincronizacion: new Date().toISOString() };
    if (anadidas.length) e.cambiosSinPublicar = true;
  });
  return { revisadas: posts.length, nuevas: anadidas, errores };
}

/** Recuerda una foto de Instagram borrada para no volver a traerla. */
export async function descartarInstagram(almacen, id) {
  await almacen.cambiar('estado.json', (e) => {
    e.instagram = { ...e.instagram, descartadas: [...new Set([...(e.instagram?.descartadas ?? []), id])] };
  });
}
