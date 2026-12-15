import { AppError } from '../utils/AppError.js';

// Book covers are uploaded to ImgBB. The API key stays on the server (ImgBB warns never to expose it in browser code):
// the browser sends the picture to OUR API, and our API forwards it to ImgBB.
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // base64 grows ~33%, and Vercel rejects request bodies over 4.5 MB
const ENDPOINT = 'https://api.imgbb.com/1/upload';

/** Looks at the file's first bytes, not the name or the claimed type */
export function detectImageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buf.length >= 6 && ['GIF87a', 'GIF89a'].includes(buf.subarray(0, 6).toString('ascii'))) return 'gif';
  return null;
}

/** Accepts plain base64 or a data: URL; rejects bad data, oversize files and anything that is not a real image */
export function parseImageInput(input) {
  const b64 = String(input || '').replace(/^data:[^;,]+;base64,/, '').replace(/\s/g, '');
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new AppError(400, 'Image data is not valid base64');
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length > MAX_IMAGE_BYTES) throw new AppError(413, 'Image is too large (maximum 3 MB)');
  const type = detectImageType(buffer);
  if (!type) throw new AppError(400, 'Only JPEG, PNG, WebP or GIF images are allowed');
  return { b64, buffer, type };
}

const safeName = (n = '') => String(n).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** Uploads one cover to ImgBB and returns its https links */
export async function uploadCover({ image, name }, { apiKey = process.env.IMGBB_API_KEY, fetchImpl = fetch } = {}) {
  if (!apiKey) throw new AppError(503, 'Image upload is not set up on the server (IMGBB_API_KEY is missing).');
  const { b64, type } = parseImageInput(image);

  const form = new FormData();
  form.append('image', b64);
  if (safeName(name)) form.append('name', safeName(name));

  let res;
  try {
    res = await fetchImpl(`${ENDPOINT}?key=${encodeURIComponent(apiKey)}`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
  } catch {
    // never include the request URL here: it contains the API key
    throw new AppError(502, 'Could not reach the image host. Please try again.');
  }
  let json = null;
  try { json = await res.json(); } catch { /* handled below */ }
  const d = json?.data;
  if (!res.ok || !json?.success || !d?.url || !/^https:\/\//.test(d.url)) {
    throw new AppError(502, 'The image host rejected the upload. Please try again.', { status: res.status });
  }
  return { url: d.url, displayUrl: d.display_url || d.url, thumbUrl: d.thumb?.url || null, mediumUrl: d.medium?.url || null, type };
}
