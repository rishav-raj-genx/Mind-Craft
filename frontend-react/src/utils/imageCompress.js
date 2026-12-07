const MAX_DIMENSION = 1280;
const WEBP_QUALITY = 0.78;
const SMALL_FILE_THRESHOLD_BYTES = 150 * 1024;

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to decode image file.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

/**
 * Self-contained HTML5 Canvas image compressor (zero external CDN workers).
 * Resizes images to at most 1280px on the longest side and encodes as WebP
 * (falling back to JPEG if WebP encoding is unavailable).
 */
export async function compressImageFile(file) {
  if (!file || !file.type?.startsWith('image/')) {
    throw new Error('Please select a valid image file.');
  }

  const img = await loadImageFromFile(file);
  const { naturalWidth: origW, naturalHeight: origH } = img;

  if (!origW || !origH) {
    throw new Error('Image has invalid dimensions.');
  }

  // Skip re-encoding if already small and within max dimensions
  if (file.size <= SMALL_FILE_THRESHOLD_BYTES && origW <= MAX_DIMENSION && origH <= MAX_DIMENSION) {
    return file;
  }

  let targetW = origW;
  let targetH = origH;
  if (origW > MAX_DIMENSION || origH > MAX_DIMENSION) {
    const scale = Math.min(MAX_DIMENSION / origW, MAX_DIMENSION / origH);
    targetW = Math.max(1, Math.round(origW * scale));
    targetH = Math.max(1, Math.round(origH * scale));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return file;
  }

  ctx.drawImage(img, 0, 0, targetW, targetH);

  let blob = await canvasToBlob(canvas, 'image/webp', WEBP_QUALITY);
  let outputMime = 'image/webp';
  let ext = 'webp';

  if (!blob || (blob.type && blob.type !== 'image/webp')) {
    blob = await canvasToBlob(canvas, 'image/jpeg', WEBP_QUALITY);
    outputMime = 'image/jpeg';
    ext = 'jpg';
  }

  if (!blob) {
    return file;
  }

  // If compression made an already-small file larger, keep original
  if (origW <= MAX_DIMENSION && origH <= MAX_DIMENSION && blob.size >= file.size) {
    return file;
  }

  const baseName = (file.name || 'doubt-image').replace(/\.[^.]+$/, '') || 'doubt-image';
  return new File([blob], `${baseName}.${ext}`, {
    type: outputMime,
    lastModified: Date.now(),
  });
}
