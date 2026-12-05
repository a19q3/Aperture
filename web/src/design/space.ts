import frontier from './frontier.css?inline';
import romantic from './romantic.css?inline';

/**
 * Three spaces, one product.
 *
 * The observatory (the index and a machine's specimen page) is the Scientific
 * Romanticism layer: a dark room where a machine is looked at. The control room
 * (the cockpit) is the darkroom the product already had, where the image is the
 * only light and everything else is a hairline and a number. The archive (field
 * notes, host) is paper, where records are read.
 *
 * The layer is a stylesheet, so it is attached only while the observatory is on
 * screen. Leaving the route removes it and the product's own stylesheets are back
 * in charge. Nothing here changes behaviour.
 */
export type Space = 'observatory' | 'control' | 'archive';

export function spaceFor(pathname: string): Space {
  if (pathname === '/' || pathname.startsWith('/devices/')) return 'observatory';
  if (pathname.startsWith('/cockpit')) return 'control';
  return 'archive';
}

let sheet: HTMLStyleElement | null = null;

/** Put the document in the space this address belongs to. */
export function applySpace(pathname: string): Space {
  const space = spaceFor(pathname);
  const root = document.documentElement;
  root.dataset.space = space;
  if (space === 'observatory') {
    if (!sheet) {
      sheet = document.createElement('style');
      sheet.dataset.space = 'observatory';
      // Frontier is the index's own layer and comes last, so it wins the
      // cascade for the observatory without reaching the other two spaces.
      sheet.textContent = `${romantic}\n${frontier}`;
      document.head.append(sheet);
    }
  } else if (sheet) {
    sheet.remove();
    sheet = null;
  }
  return space;
}

/** The browser chrome is told the truth about the space that is on screen. */
export function themeColorFor(space: Space): string {
  if (space === 'observatory') return '#050608';
  if (space === 'control') return '#08080A';
  return '#F3F1EC';
}
