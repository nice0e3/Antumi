// The renderer names a local file as antumi-preview://file/<escaped path>, the scheme desktop
// main serves. These rules are plain TypeScript so the same code runs in the HAP and in vitest.

export const PREVIEW_SCHEME = 'antumi-preview';

const PREFIX = 'antumi-preview://file';
const BASE = 'antumi-preview://file/';

export interface PreviewHeader {
  headerKey: string;
  headerValue: string;
}

export function isPreviewUrl(url: string): boolean {
  return url.startsWith(BASE) || url === PREFIX;
}

// The query and fragment are cut before decoding: a ? inside a file name arrives escaped, so only
// real markers are removed here.
export function filePreviewPath(url: string): string | null {
  if (!isPreviewUrl(url)) return null;
  let path = url.slice(PREFIX.length);
  const cut = path.search(/[?#]/);
  if (cut !== -1) path = path.slice(0, cut);
  try {
    path = decodeURIComponent(path);
  } catch (error) {
    // A stray % is part of the name.
  }
  return path.startsWith('/') ? path : null;
}

export function previewMimeType(path: string): string {
  const dot = path.lastIndexOf('.');
  const extension = dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
  switch (extension) {
    case 'html':
    case 'htm':
      return 'text/html; charset=utf-8';
    case 'svg':
      return 'image/svg+xml';
    case 'css':
      return 'text/css; charset=utf-8';
    case 'js':
    case 'mjs':
      return 'text/javascript; charset=utf-8';
    case 'json':
      return 'application/json';
    case 'txt':
      return 'text/plain; charset=utf-8';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'ico':
      return 'image/x-icon';
    case 'avif':
      return 'image/avif';
    case 'bmp':
      return 'image/bmp';
    case 'woff':
      return 'font/woff';
    case 'woff2':
      return 'font/woff2';
    case 'ttf':
      return 'font/ttf';
    case 'otf':
      return 'font/otf';
    default:
      return 'application/octet-stream';
  }
}

// The page may style itself and run its own scripts, but reach nothing else: no network, no other
// frames, no forms. Same policy as desktop main's preview protocol.
const PREVIEW_CSP = "default-src 'none'; style-src antumi-preview: 'unsafe-inline'; " +
  "img-src antumi-preview: data: blob:; font-src antumi-preview: data:; " +
  "script-src antumi-preview: 'unsafe-inline'; media-src antumi-preview: data: blob:; " +
  "connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

export function previewHeaders(): PreviewHeader[] {
  return [
    { headerKey: 'Cache-Control', headerValue: 'no-store' },
    { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' },
    { headerKey: 'Content-Security-Policy', headerValue: PREVIEW_CSP }
  ];
}
