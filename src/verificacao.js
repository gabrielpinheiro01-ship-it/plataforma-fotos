// O arquivo enviado só entra se for mesmo uma imagem: extensão e primeiros bytes são fáceis de falsificar.
import sharp from 'sharp';

// Cabe o modo de 200 MP dos celulares. Barra arquivo pequeno que declara dimensões enormes para esgotar a memória.
const MAX_PIXELS = 268_402_689;

/**
 * Lê a imagem até o fim e diz se ela abre num dos formatos aceitos.
 * Tolera foto com defeito parcial (failOn: 'none'): perder um original de evento é pior do que guardar um arquivo riscado.
 */
export async function imagemLegivel(arquivo, formatos = ['jpeg'], maxPixels = MAX_PIXELS) {
  try {
    const { format, isProgressive } = await sharp(arquivo, { limitInputPixels: maxPixels }).metadata();
    if (!formatos.includes(format)) return false;
    // PNG entrelaçado só abre inteiro na memória; câmera e celular não gravam assim.
    if (format === 'png' && isProgressive) return false;
    // Saída pequena: o JPEG já é decodificado em escala reduzida, com pouca memória.
    await sharp(arquivo, { failOn: 'none', limitInputPixels: maxPixels }).resize(64, 64, { fit: 'inside' }).raw().toBuffer();
    return true;
  } catch { return false; }
}
