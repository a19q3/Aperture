/** Blob helpers for the wire: base64 payloads and image dimensions. */

/**
 * Base64 without blowing the argument limit of `String.fromCharCode`. Captures
 * can be several megabytes, so the conversion is chunked.
 */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunk = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/** Pixel dimensions of an encoded image, or null when the browser cannot decode it. */
export async function blobDimensions(blob: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    try {
      return { width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
