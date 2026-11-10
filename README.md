# linumstudio-back

API en Node.js para gestionar el contenido de la web de Linum Estudio ([linumstudio](https://github.com/cristiancervera/linumstudio)) desde el panel `/admin/` de la propia web:

- **Ejemplos**: las fotos de trabajos (galería de tapices, galería de cuadritos y mosaico de la portada), con su pie y su descripción en español, inglés, alemán y francés.
- **Telas de tapiz**: nombre, familia (ikat o floral), nueva, destacada en la portada, orden.
- **Telas de cuadrito** y **diseños** (los dibujos de las láminas), con sus nombres en los cuatro idiomas.
- **Precios**: medidas y precios de los tapices, enmarcado, descuento del díptico e impresiones de cuadrito.
- **Sincronizar con Instagram**: trae las fotos nuevas de la cuenta y las deja pendientes de revisar.
- **Publicar web**: llama al deploy hook para que la web se reconstruya con el contenido nuevo.

Cualquier elemento se puede ocultar sin borrarlo.

## Cómo encaja con la web

La web es estática (Astro): sus imágenes se optimizan al construirla. Por eso el back no la sirve, sino que es la fuente del contenido:

1. En el panel (`https://linumestudio.es/admin/`) se edita el contenido. El back lo guarda en `data/contenido.json` y las imágenes en `data/media/`.
2. Al pulsar **Publicar web**, el back llama a `DEPLOY_HOOK_URL` y empieza un build de la web.
3. El build de la web ejecuta antes `npm run contenido` (si tiene `LINUM_API_URL`), que descarga `GET /api/contenido` y las imágenes de `/media/` a `src/data/contenido.json` y `src/assets/`. Luego Astro construye las páginas como siempre.

```
 panel /admin/ ──(login, cambios)──▶ back ──(Publicar: POST deploy hook)──▶ build de la web
                                      ▲                                          │
                                      └────(npm run contenido: contenido e imágenes)┘
```

## Puesta en marcha

Necesita Node.js 22.12 o superior.

```sh
npm install
cp .env.example .env      # y rellénalo (ver abajo)
npm start                 # http://localhost:3001
npm test
```

La primera vez, la carpeta de datos (`DATA_DIR`, por defecto `data/`) se llena con el contenido y las imágenes de `semilla/`, que son los de la web cuando se creó el back.

### Usuarios del panel

- Para el primero, define `ADMIN_USER` y `ADMIN_PASSWORD` en `.env`: se crea al arrancar si no hay ninguno. Luego puedes quitarlos.
- O desde la consola: `npm run usuario -- estudio` (pide la contraseña). Sirve también para cambiar la contraseña de un usuario o añadir otros.
- Desde el panel, cada usuario puede cambiar su contraseña (menú de la cuenta).

Las contraseñas se guardan con scrypt en `data/usuarios.json`. Las sesiones duran `SESSION_HOURS` horas y se firman con `SESSION_SECRET` (genera uno con `openssl rand -hex 32`; sin él, las sesiones caducan al reiniciar). Tras 8 intentos fallidos, una IP espera 15 minutos.

### Variables de entorno

| Variable | Para qué |
| --- | --- |
| `PORT` | Puerto (3001) |
| `DATA_DIR` | Carpeta de datos. En producción, en un disco persistente |
| `CORS_ORIGINS` | Orígenes desde los que se abre el panel, separados por comas |
| `SESSION_SECRET`, `SESSION_HOURS` | Firma y duración de las sesiones |
| `ADMIN_USER`, `ADMIN_PASSWORD` | Primer usuario |
| `INSTAGRAM_TOKEN` | Token de la API de Instagram |
| `DEPLOY_HOOK_URL` | URL que reconstruye la web con un `POST` |

## Instagram

Instagram no deja leer un perfil sin permiso (la página pública bloquea a los programas), así que la sincronización usa la API oficial, **Instagram API with Instagram Login**, con un token de la cuenta. La cuenta tiene que ser profesional (de empresa o de creador), lo que es gratis y se cambia en la app de Instagram.

Para conseguir el token:

1. En [developers.facebook.com](https://developers.facebook.com/apps/) crea una app de tipo *Empresa* y añádele el producto **Instagram** → *API setup with Instagram login*.
2. En *Generate access tokens*, añade la cuenta `@linumestudio` (como tester de la app, si te lo pide) y pulsa **Generate token**. Ese token ya es de larga duración (60 días).
3. Ponlo en `INSTAGRAM_TOKEN` y reinicia el back.

El back renueva el token solo (una vez por semana, al sincronizar) y guarda el renovado en `data/estado.json`, así que mientras se sincronice al menos cada 60 días no caduca.

Al pulsar **Sincronizar con Instagram** se leen las últimas 100 publicaciones (`INSTAGRAM_LIMIT`) y cada foto que aún no esté (también las de los carruseles; los vídeos no) se descarga y se añade a **Ejemplos** oculta, sin producto y con el texto de la publicación a la vista. Desde el filtro *Pendientes de Instagram* se elige dónde sale, se escribe el pie y la descripción y se marca como visible. Una foto de Instagram que se borra en el panel no vuelve a traerse.

## Publicar

`DEPLOY_HOOK_URL` es una URL que, al recibir un `POST`, construye y publica la web. Por ejemplo, el *deploy hook* de Cloudflare (en el proyecto de la web: Settings → Builds → Deploy hooks), de Netlify o de Vercel.

En el build de la web hace falta la variable `LINUM_API_URL` con la dirección pública de este back (por ejemplo `https://api.linumestudio.es`), y `PUBLIC_LINUM_API_URL` con la misma dirección para que el panel sepa a quién llamar.

## Despliegue

Es un servidor Node.js normal con estado en disco: cualquier VPS, Railway, Render o Fly.io con un volumen persistente para `DATA_DIR`. Detrás de un proxy HTTPS. Haz copia de seguridad de la carpeta de datos (es todo el contenido).

## API

Pública (la usa el build de la web):

| | |
| --- | --- |
| `GET /api/contenido` | Lo visible, con el formato de `src/data/contenido.json` de la web |
| `GET /media/<carpeta>/<slug>.jpg` | Imágenes: `telas`, `trabajos`, `cuadritos/telas`, `cuadritos/disenos` |
| `GET /api/salud` | Comprobación de vida |

Panel, con `Authorization: Bearer <token>` (el token se obtiene en `POST /api/login` con `{ usuario, password }`):

| | |
| --- | --- |
| `GET /api/admin/contenido` | Todo, también lo oculto |
| `POST /api/admin/:coleccion` | Crear (multipart: `imagen` + `datos` en JSON). Colecciones: `telas`, `trabajos`, `cuadrito-telas`, `disenos` |
| `PATCH /api/admin/:coleccion/:slug` | Cambiar campos |
| `PUT /api/admin/:coleccion/:slug/imagen` | Cambiar la imagen (multipart: `imagen`) |
| `DELETE /api/admin/:coleccion/:slug` | Borrar con su imagen |
| `PUT /api/admin/:coleccion` | Ordenar: `{ orden: [slug, …] }` |
| `PUT /api/admin/precios` | Precios |
| `GET /api/admin/estado` | Cambios sin publicar, Instagram y publicación |
| `POST /api/admin/instagram/sincronizar` | Traer fotos nuevas |
| `POST /api/admin/publicar` | Llamar al deploy hook |
| `POST /api/admin/password` | `{ actual, nueva }` |

Las imágenes se guardan en JPG: las telas de tapiz recortadas en cuadrado (1200 px), las de cuadrito en vertical 20 × 27 y los diseños y fotos de trabajos sin recortar, a 1600 px como máximo.
