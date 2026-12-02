/** The longest side of a thumbnail, in pixels. */
export const THUMB_SIDE = 480;

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/**
 * A small WebP (or JPEG) copy of an image, made in the browser before upload,
 * with the original's size. Null when the browser can't decode the file; the
 * upload then goes ahead without a thumbnail. GIFs use their first frame.
 */
export async function makeThumbnail(file: File): Promise<{ thumb: Blob; width: number; height: number } | null> {
  let bitmap: ImageBitmap;
  try {
    // createImageBitmap honours EXIF orientation.
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    const { width, height } = bitmap;
    if (!width || !height) return null;
    const scale = Math.min(1, THUMB_SIDE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let thumb = await toBlob(canvas, "image/webp", 0.8);
    if (!thumb || thumb.type !== "image/webp") thumb = await toBlob(canvas, "image/jpeg", 0.82);
    return thumb ? { thumb, width, height } : null;
  } catch {
    return null;
  } finally {
    bitmap.close?.();
  }
}
