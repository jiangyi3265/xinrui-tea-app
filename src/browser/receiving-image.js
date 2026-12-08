const MAX_INPUT = 10 * 1024 * 1024;
const MAX_OUTPUT = 1024 * 1024;

// Some mobile photo pickers omit MIME types or report a generic type. Inspect
// the actual bytes, then let the browser decode before accepting the image.
export async function receivingImageType(file) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  const text = String.fromCharCode(...b);
  if (/^GIF8[79]a/.test(text)) return 'image/gif';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
  throw new Error('请选择微信或支付宝保存的 JPG、PNG、GIF 或 WebP 收款码图片');
}

export async function prepareReceivingImage(file) {
  if (!file.size) throw new Error('图片为空，请重新选择');
  if (file.size > MAX_INPUT) throw new Error('原图不能超过 10 MB，请先裁剪或另存图片');
  const type = await receivingImageType(file);
  const typed = new Blob([file], { type });
  const url = URL.createObjectURL(typed);
  const image = new Image();
  try {
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('图片无法读取，请重新保存收款码后再上传')); image.src = url; });
    const width = image.naturalWidth, height = image.naturalHeight;
    if (!width || !height || width * height > 24000000) throw new Error('图片尺寸过大，请裁剪到收款码后上传');
    if (type !== 'image/webp' && file.size <= MAX_OUTPUT && width <= 4096 && height <= 4096 && width * height <= 8000000) return new File([typed], 'receiving-code.' + ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif' }[type]), { type });
    const scale = Math.min(1, 2048 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法处理图片，请换用 JPG 或 PNG 收款码');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const encode = (mime, quality) => new Promise(resolve => canvas.toBlob(resolve, mime, quality));
    // Prefer lossless output to preserve sharp QR modules.
    let result = await encode('image/png');
    if (result && result.size <= MAX_OUTPUT) return new File([result], 'receiving-code.png', { type: 'image/png' });
    for (const quality of [0.92, 0.84, 0.74]) {
      result = await encode('image/jpeg', quality);
      if (result && result.size <= MAX_OUTPUT) return new File([result], 'receiving-code.jpg', { type: 'image/jpeg' });
    }
    throw new Error('图片背景较复杂，请裁剪保留完整收款码后再上传');
  } finally { image.src = ''; URL.revokeObjectURL(url); }
}
