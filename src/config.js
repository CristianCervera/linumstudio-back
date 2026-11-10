// Configuración leída del entorno (o de .env con `npm start`). Ver .env.example.
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const raiz = path.resolve(import.meta.dirname, '..');
const env = process.env;

const lista = (s) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export const config = {
  puerto: Number(env.PORT ?? 3001),
  /** Base de datos PostgreSQL (en producción, la cadena de conexión de Neon). */
  databaseUrl: env.DATABASE_URL ?? 'postgres://linum:linum@localhost:5432/linum',
  /** SSL sin verificar el certificado, para servidores que no lo indiquen en la URL (la de Neon ya lleva sslmode). */
  ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  /** Contenido e imágenes iniciales: los de la web cuando se creó el back. */
  semilla: path.join(raiz, 'semilla'),
  /** Orígenes que pueden llamar a la API desde el navegador (el panel /admin/ de la web). */
  origenes: lista(env.CORS_ORIGINS ?? 'http://localhost:4321,https://linumestudio.es,https://www.linumestudio.es'),
  /** Clave con la que se firman las sesiones. Si falta, se genera una y las sesiones caducan al reiniciar. */
  secreto: env.SESSION_SECRET || randomBytes(32).toString('hex'),
  secretoGenerado: !env.SESSION_SECRET,
  /** Horas que dura una sesión del panel. */
  horasSesion: Number(env.SESSION_HOURS ?? 12),
  /** Usuario del panel: al arrancar se crea o se le pone esta contraseña. */
  admin: { usuario: (env.ADMIN_USER ?? '').trim(), password: env.ADMIN_PASSWORD ?? '' },
  instagram: {
    /** Token de larga duración de la API de Instagram (Instagram API with Instagram Login). */
    token: env.INSTAGRAM_TOKEN ?? '',
    api: env.INSTAGRAM_API ?? 'https://graph.instagram.com',
    /** Máximo de publicaciones que se revisan en cada sincronización. */
    limite: Number(env.INSTAGRAM_LIMIT ?? 100),
  },
  /** URL que reconstruye y publica la web (deploy hook de Cloudflare, Netlify, GitHub…). */
  deployHook: env.DEPLOY_HOOK_URL ?? '',
};
