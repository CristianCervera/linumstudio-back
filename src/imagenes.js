// Las imágenes se guardan siempre en JPG (como en src/assets/ de la web), giradas según su EXIF y a un tamaño razonable.
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ErrorDatos } from './colecciones.js';

/**
 * @param {Buffer} entrada imagen original (JPG, PNG, WebP, HEIC si sharp lo admite…)
 * @param {{ ancho: number, alto: number, recortar: boolean }} spec
 * @param {string} destino ruta del .jpg
 */
export async function guardarImagen(entrada, spec, destino) {
  let img;
  try {
    img = sharp(entrada, { failOn: 'error' }).rotate();
    const meta = await img.metadata();
    if (!meta.width || !meta.height) throw new Error();
  } catch {
    throw new ErrorDatos('El archivo no es una imagen válida');
  }
  const jpg = await img
    .resize(spec.ancho, spec.alto, spec.recortar ? { fit: 'cover', position: 'attention' } : { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
  await fs.mkdir(path.dirname(destino), { recursive: true });
  await fs.writeFile(destino, jpg);
}
