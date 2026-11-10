# linumstudio-back

API en Node.js para gestionar el contenido de la web de Linum Estudio ([linumstudio](https://github.com/cristiancervera/linumstudio)) desde el panel `/admin/` de la propia web:

- **Ejemplos**: las fotos de trabajos (galería de tapices, galería de cuadritos y mosaico de la portada), con su pie y su descripción en español, inglés, alemán y francés.
- **Telas de tapiz**: nombre, familia (ikat o floral), nueva, destacada en la portada, orden.
- **Telas de cuadrito** y **diseños** (los dibujos de las láminas), con sus nombres en los cuatro idiomas.
- **Imágenes**: las fotos sueltas de la web (foto de tapices y de cuadritos de la portada, con su encuadre; portada del catálogo; imagen para compartir).
- **Precios**: medidas y precios de los tapices, enmarcado, descuento del díptico e impresiones de cuadrito.
- **Sincronizar con Instagram**: trae las fotos nuevas de la cuenta y las deja pendientes de revisar.
- **Publicar web**: llama al deploy hook para que la web se reconstruya con el contenido nuevo.

Cualquier elemento se puede ocultar sin borrarlo.

## Cómo encaja con la web

La web es estática (Astro): sus imágenes se optimizan al construirla. Por eso el back no la sirve, sino que es la fuente del contenido:

1. En el panel (`https://linumestudio.es/admin/`) se edita el contenido. El back lo guarda todo en PostgreSQL: contenido, imágenes, usuarios y estado.
2. Al pulsar **Publicar web**, el back llama a `DEPLOY_HOOK_URL` y empieza un build de la web.
3. El build de la web ejecuta antes `npm run contenido` (si tiene `LINUM_API_URL`), que descarga `GET /api/contenido` y las imágenes de `/media/` a `src/data/contenido.json` y `src/assets/`. Luego Astro construye las páginas como siempre.

```
 panel /admin/ ──(login, cambios)──▶ back ──(Publicar: POST deploy hook)──▶ build de la web
                                      ▲                                          │
                                      └────(npm run contenido: contenido e imágenes)┘
```

## Base de datos

Todo vive en PostgreSQL (`DATABASE_URL`); las tablas se crean solas al arrancar (`src/db.js`):

| Tabla | Qué guarda |
| --- | --- |
| `usuarios` | Usuarios del panel y el hash (scrypt) de su contraseña |
| `telas` | Telas de tapiz: nombre, familia, nueva, destacada, visible, orden |
| `trabajos` | Fotos de trabajos: producto, visible, textos en cuatro idiomas (jsonb), datos de Instagram, orden |
| `cuadrito_telas`, `disenos` | Telas de fondo y diseños de cuadrito, con sus nombres en cuatro idiomas |
| `tamanos` | Medidas y precios de los tapices |
| `ajustes` | Resto de precios (enmarcado, díptico, impresiones) y estado: cambios sin publicar, última publicación, token y última sincronización de Instagram |
| `imagenes` | Las imágenes (también las sueltas de la web, colección `web`), ya en JPG y a tamaño web (unos 7 MB en total al empezar) |
| `instagram_descartadas` | Fotos de Instagram borradas en el panel, para no volver a traerlas |

Las imágenes van en la base de datos para que el servidor no necesite disco persistente (en Render, el disco de un servicio gratuito se borra en cada despliegue). La primera vez, con la base de datos vacía, se carga el contenido y las imágenes de `semilla/`, que son los de la web cuando se creó el back. Para hacer copia de seguridad basta con la de la base de datos (Neon guarda un historial para restaurarla).

## Puesta en marcha en local

Necesita Node.js 22.12 o superior y un PostgreSQL.

```sh
npm install
cp .env.example .env      # y rellénalo: DATABASE_URL, ADMIN_USER, ADMIN_PASSWORD…
npm start                 # http://localhost:3001
TEST_DATABASE_URL=postgres://…/linum_test npm test   # ¡borra esa base de datos entera!
```

## Despliegue gratuito: Neon + Render

- **Base de datos en [Neon](https://neon.tech)** (plan gratuito, no caduca). En el proyecto de Neon, *Connect* da la cadena de conexión (`postgresql://…neon.tech/neondb?sslmode=require…`). Se usa tal cual en `DATABASE_URL`: ya lleva el SSL.
- **API y web en Render**, con el Blueprint `render.yaml`, las dos en plan gratuito. La API se duerme tras 15 minutos sin uso y tarda cerca de un minuto en despertar; el build de la web reintenta mientras tanto.

Pasos:

1. En Render: **New → Blueprint**, elige este repositorio y dale acceso también al de la web cuando lo pida.
2. Rellena las variables que pide: `DATABASE_URL` (la de Neon), `ADMIN_USER` y `ADMIN_PASSWORD` (primer usuario del panel), `INSTAGRAM_TOKEN` (puede quedar vacía) y `DEPLOY_HOOK_URL` (vacía de momento). Al arrancar, la API crea las tablas en Neon y carga el contenido de la web.
3. Copia el *Deploy Hook* de la web (linumstudio → Settings → Deploy Hook) en `DEPLOY_HOOK_URL` de `linumstudio-back`.
4. Comprueba que la dirección de la API es `https://linumstudio-back.onrender.com`; si Render le ha dado otra, cámbiala en `LINUM_API_URL` y `PUBLIC_LINUM_API_URL` de la web y vuelve a desplegarla.
5. Para usar el dominio, añade `linumestudio.es` y `www.linumestudio.es` en linumstudio → Settings → Custom Domains y apunta el DNS donde indique Render.

El panel queda en `https://linumstudio.onrender.com/admin/` (o en `/admin/` del dominio).

### Usuarios del panel

- `ADMIN_USER` y `ADMIN_PASSWORD` (en Render: linumstudio-back → Environment) se aplican en cada arranque: crean ese usuario o le ponen esa contraseña. Si olvidas la contraseña, cámbiala ahí y guarda (Render reinicia el back). Mientras estén puestas, una contraseña cambiada desde el panel vuelve a la de la variable al reiniciar.
- O desde la consola: `npm run usuario -- estudio` (pide la contraseña). Sirve también para cambiar la contraseña de un usuario o añadir otros.
- Desde el panel, cada usuario puede cambiar su contraseña (menú de la cuenta).

Las contraseñas se guardan con scrypt en la tabla `usuarios`. Las sesiones duran `SESSION_HOURS` horas y se firman con `SESSION_SECRET` (genera uno con `openssl rand -hex 32`; sin él, las sesiones caducan al reiniciar). Tras 8 intentos fallidos, una IP espera 15 minutos.

### Variables de entorno

| Variable | Para qué |
| --- | --- |
| `PORT` | Puerto (3001; Render pone el suyo) |
| `DATABASE_URL` | PostgreSQL (la cadena de Neon, tal cual) |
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
3. Ponlo en `INSTAGRAM_TOKEN` (en Render: linumstudio-back → Environment) y reinicia el back.

El back renueva el token solo (una vez por semana, al sincronizar) y guarda el renovado en la base de datos, así que mientras se sincronice al menos cada 60 días no caduca.

Al pulsar **Sincronizar con Instagram** se leen las últimas 100 publicaciones (`INSTAGRAM_LIMIT`) y cada foto que aún no esté (también las de los carruseles; los vídeos no) se descarga y se añade a **Ejemplos** oculta, sin producto y con el texto de la publicación a la vista. Desde el filtro *Pendientes de Instagram* se elige dónde sale, se escribe el pie y la descripción y se marca como visible. Una foto de Instagram que se borra en el panel no vuelve a traerse.

## Publicar

`DEPLOY_HOOK_URL` es una URL que, al recibir un `POST`, construye y publica la web: en Render, el *Deploy Hook* del sitio estático. El build de la web necesita `LINUM_API_URL` (de dónde descarga el contenido) y `PUBLIC_LINUM_API_URL` (a quién llama el panel), las dos con la dirección pública de este back; `render.yaml` ya las pone.

## API

Pública (la usa el build de la web):

| | |
| --- | --- |
| `GET /api/contenido` | Lo visible, con el formato de `src/data/contenido.json` de la web |
| `GET /media/<carpeta>/<slug>.jpg` | Imágenes: `telas`, `trabajos`, `cuadritos/telas`, `cuadritos/disenos`, `web` |
| `GET /api/salud` | Comprobación de vida (también de la base de datos) |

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
| `PUT /api/admin/web/:hueco/imagen` | Cambiar una imagen suelta: `portada-tapices`, `portada-cuadritos`, `catalogo-portada`, `compartir` |
| `PATCH /api/admin/web/:hueco` | Encuadre: `{ pos: '45% 58%' }` (solo las dos fotos de la portada) |
| `DELETE /api/admin/web/:hueco/imagen` | Quitar (solo `compartir`) |
| `GET /api/admin/estado` | Cambios sin publicar, Instagram y publicación |
| `POST /api/admin/instagram/sincronizar` | Traer fotos nuevas |
| `POST /api/admin/publicar` | Llamar al deploy hook |
| `POST /api/admin/password` | `{ actual, nueva }` |

Las imágenes se guardan en JPG: las telas de tapiz recortadas en cuadrado (1200 px), las de cuadrito en vertical 20 × 27 y los diseños y fotos de trabajos sin recortar, a 1600 px como máximo.
