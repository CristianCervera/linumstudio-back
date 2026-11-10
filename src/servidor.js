import { config } from './config.js';
import { crearApp } from './app.js';

const { app } = await crearApp(config);
if (config.secretoGenerado) console.warn('SESSION_SECRET no está definido: las sesiones del panel caducarán al reiniciar el servidor.');
app.listen(config.puerto, () => console.log(`API de Linum Estudio en http://localhost:${config.puerto} (datos en ${config.datos})`));
