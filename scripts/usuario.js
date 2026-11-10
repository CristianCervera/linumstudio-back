// Crea un usuario del panel o cambia su contraseña (en la base de datos de DATABASE_URL).
//   npm run usuario -- <nombre>             pide la contraseña
//   npm run usuario -- <nombre> <contraseña>
import { createInterface } from 'node:readline/promises';
import { config } from '../src/config.js';
import { BaseDatos } from '../src/db.js';
import { guardarUsuario } from '../src/auth.js';

const [usuario, pasada] = process.argv.slice(2);
if (!usuario) {
  console.error('Uso: npm run usuario -- <nombre> [contraseña]');
  process.exit(1);
}
let password = pasada;
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  password = await rl.question(`Contraseña para ${usuario}: `);
  rl.close();
}
const db = new BaseDatos(config.databaseUrl, { ssl: config.ssl });
try {
  await db.iniciar(config.semilla);
  console.log(`Usuario ${usuario} ${await guardarUsuario(db, usuario, password)}.`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await db.cerrar();
}
