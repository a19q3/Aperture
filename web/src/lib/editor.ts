let inMemory = '';
export function editor() {
  try {
    const key = 'aperture.guestStudio';
    let id = localStorage.getItem(key);
    if (!id) {
      id = newId();
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return (inMemory ||= newId());
  }
}
function newId() {
  const key = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(key, (n) => n.toString(16).padStart(2, '0')).join('');
}
