// Crea un usuario del panel o cambia su contraseña.
//   npm run usuario -- <nombre>             pide la contraseña
//   npm run usuario -- <nombre> <contraseña>
import { createInterface } from 'node:readline/promises';
import { config } from '../src/config.js';
import { Almacen } from '../src/almacen.js';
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
const almacen = new Almacen(config.datos, config.semilla);
await almacen.iniciar();
try {
  console.log(`Usuario ${usuario} ${await guardarUsuario(almacen, usuario, password)}.`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
