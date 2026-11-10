// Usuarios del panel (usuarios.json, contraseñas con scrypt) y sesiones firmadas con HMAC.
import { scrypt, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export async function hashPassword(password) {
  const sal = randomBytes(16);
  const hash = await scryptAsync(password, sal, 64);
  return `scrypt$${sal.toString('base64')}$${hash.toString('base64')}`;
}

export async function comprobarPassword(password, guardado) {
  const [tipo, sal, hash] = String(guardado).split('$');
  if (tipo !== 'scrypt' || !sal || !hash) return false;
  const esperado = Buffer.from(hash, 'base64');
  const calculado = await scryptAsync(password, Buffer.from(sal, 'base64'), esperado.length);
  return timingSafeEqual(esperado, calculado);
}

/** Valida usuario y contraseña. Evita revelar si el usuario existe (hace el mismo trabajo en ambos casos). */
export async function autenticar(almacen, usuario, password) {
  const { usuarios } = await almacen.leer('usuarios.json');
  const u = usuarios.find((x) => x.usuario === usuario);
  const ok = await comprobarPassword(password, u?.hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==');
  return ok && u ? u.usuario : null;
}

/** Guarda o cambia la contraseña de un usuario. */
export async function guardarUsuario(almacen, usuario, password) {
  if (!/^[\w.@-]{3,64}$/.test(usuario)) throw new Error('El usuario debe tener entre 3 y 64 letras, números, puntos, guiones o @');
  if (String(password).length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres');
  const hash = await hashPassword(password);
  return almacen.cambiar('usuarios.json', (datos) => {
    const previo = datos.usuarios.find((x) => x.usuario === usuario);
    if (previo) previo.hash = hash;
    else datos.usuarios.push({ usuario, hash, creado: new Date().toISOString() });
    return previo ? 'actualizado' : 'creado';
  });
}

const b64 = (s) => Buffer.from(s).toString('base64url');

export function crearToken(usuario, secreto, horas) {
  const cuerpo = b64(JSON.stringify({ u: usuario, exp: Date.now() + horas * 3600_000 }));
  const firma = createHmac('sha256', secreto).update(cuerpo).digest('base64url');
  return `${cuerpo}.${firma}`;
}

export function leerToken(token, secreto) {
  const [cuerpo, firma] = String(token ?? '').split('.');
  if (!cuerpo || !firma) return null;
  const esperada = Buffer.from(createHmac('sha256', secreto).update(cuerpo).digest('base64url'));
  const recibida = Buffer.from(firma);
  if (esperada.length !== recibida.length || !timingSafeEqual(esperada, recibida)) return null;
  try {
    const datos = JSON.parse(Buffer.from(cuerpo, 'base64url').toString());
    return datos.exp > Date.now() ? datos.u : null;
  } catch {
    return null;
  }
}

/** Limita los intentos de login fallidos por IP: `max` en `minutos`. */
export function limitadorLogin(max = 8, minutos = 15) {
  const intentos = new Map();
  return {
    bloqueado(ip) {
      const x = intentos.get(ip);
      if (x && x.hasta < Date.now()) intentos.delete(ip);
      return (intentos.get(ip)?.n ?? 0) >= max;
    },
    fallo(ip) {
      const x = intentos.get(ip) ?? { n: 0, hasta: Date.now() + minutos * 60_000 };
      x.n++;
      intentos.set(ip, x);
    },
    exito(ip) {
      intentos.delete(ip);
    },
  };
}
