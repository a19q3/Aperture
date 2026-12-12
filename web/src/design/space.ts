export type Space = 'observatory' | 'control' | 'archive' | 'workshop';

export function applySpace(pathname: string): Space {
  const space = spaceFor(pathname);
  document.documentElement.dataset.space = space;
  return space;
}

export function spaceFor(pathname: string): Space {
  if (pathname.startsWith('/cockpit')) return 'control';
  if (pathname.startsWith('/host')) return 'workshop';
  if (pathname.startsWith('/captures') || pathname.startsWith('/pairs')) return 'archive';
  return 'observatory';
}
