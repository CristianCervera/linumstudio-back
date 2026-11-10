// Almacén en archivos JSON dentro de la carpeta de datos. El contenido es pequeño (decenas de telas y fotos),
// así que se guarda entero en cada cambio, de forma atómica (archivo temporal + rename) y en serie.
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

export class Almacen {
  /** @param {string} dir carpeta de datos  @param {string} semilla carpeta con el contenido inicial */
  constructor(dir, semilla) {
    this.dir = dir;
    this.semilla = semilla;
    this.media = path.join(dir, 'media');
    this.cola = Promise.resolve();
  }

  /** Crea la carpeta de datos y, la primera vez, copia el contenido y las imágenes de la semilla. */
  async iniciar() {
    await fs.mkdir(this.media, { recursive: true });
    if (!existsSync(this.ruta('contenido.json'))) {
      await fs.cp(path.join(this.semilla, 'media'), this.media, { recursive: true });
      await fs.copyFile(path.join(this.semilla, 'contenido.json'), this.ruta('contenido.json'));
    }
    for (const [nombre, vacio] of [['usuarios.json', { usuarios: [] }], ['estado.json', {}]]) {
      if (!existsSync(this.ruta(nombre))) await this.escribir(nombre, vacio);
    }
  }

  ruta(nombre) {
    return path.join(this.dir, nombre);
  }

  async leer(nombre) {
    return JSON.parse(await fs.readFile(this.ruta(nombre), 'utf8'));
  }

  async escribir(nombre, datos) {
    const tmp = this.ruta(`${nombre}.${process.pid}.tmp`);
    await fs.writeFile(tmp, JSON.stringify(datos, null, 2) + '\n');
    await fs.rename(tmp, this.ruta(nombre));
  }

  /**
   * Lee, cambia y guarda un archivo sin que otro cambio se cuele en medio.
   * @template T
   * @param {string} nombre
   * @param {(datos: any) => T | Promise<T>} fn modifica `datos` en el sitio y devuelve el resultado
   * @returns {Promise<T>}
   */
  cambiar(nombre, fn) {
    const paso = this.cola.then(async () => {
      const datos = await this.leer(nombre);
      const resultado = await fn(datos);
      await this.escribir(nombre, datos);
      return resultado;
    });
    this.cola = paso.catch(() => {});
    return paso;
  }

  /** Ruta de la imagen de un elemento, p. ej. media/cuadritos/telas/granadas.jpg */
  rutaImagen(carpeta, slug) {
    return path.join(this.media, carpeta, `${slug}.jpg`);
  }
}
