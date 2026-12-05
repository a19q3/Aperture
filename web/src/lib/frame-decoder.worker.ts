/** Decode and resize photographic frames away from input and animation work. */
self.onmessage = async (event: MessageEvent<{ id: number; url: string; maximumWidth: number }>) => {
  const { id, url, maximumWidth } = event.data;
  try {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) throw new Error('The photographic frame is unavailable.');
    let bitmap = await createImageBitmap(await response.blob());
    if (bitmap.width > maximumWidth) {
      const resized = await createImageBitmap(bitmap, { resizeWidth: maximumWidth, resizeQuality: 'high' });
      bitmap.close();
      bitmap = resized;
    }
    self.postMessage({ id, bitmap }, { transfer: [bitmap] });
  } catch {
    self.postMessage({ id, error: true });
  }
};
export {};
