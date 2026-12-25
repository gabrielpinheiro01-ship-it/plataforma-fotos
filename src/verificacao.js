// O arquivo enviado só entra se for mesmo uma imagem: extensão e primeiros bytes são fáceis de falsificar.
import sharp from 'sharp';

// Bem acima de qualquer câmera em uso (24 a 61 MP). Barra arquivo pequeno que declara dimensões enormes para esgotar a memória.
const MAX_PIXELS = 150_000_000;

/**
 * Lê a imagem até o fim e diz se ela abre num dos formatos aceitos.
 * Tolera foto com defeito parcial (failOn: 'none'): perder um original de evento é pior do que guardar um arquivo riscado.
 */
export async function imagemLegivel(arquivo, formatos = ['jpeg']) {
  try {
    const { format } = await sharp(arquivo, { limitInputPixels: MAX_PIXELS }).metadata();
    if (!formatos.includes(format)) return false;
    // Saída pequena: o JPEG já é decodificado em escala reduzida, com pouca memória.
    await sharp(arquivo, { failOn: 'none', limitInputPixels: MAX_PIXELS }).resize(64, 64, { fit: 'inside' }).raw().toBuffer();
    return true;
  } catch { return false; }
}
