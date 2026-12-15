// Storefront banner rules (pure). Banners are shown only while active AND inside their schedule window.
export const BANNER_THEMES = ['green', 'gold', 'dark', 'light', 'custom'];

export function isLive(b, now = new Date()) {
  if (b.status !== 'active') return false;
  if (b.startsAt && new Date(b.startsAt).getTime() > now.getTime()) return false;
  if (b.endsAt && new Date(b.endsAt).getTime() < now.getTime()) return false;
  return true;
}

export const sortBanners = (list) => [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a._id).localeCompare(String(b._id)));

// a link may be a site path (/books) or an https address - never javascript:, data: or protocol-relative //
export const isSafeLink = (v) => v === '' || (/^\/(?!\/)[^\s]*$/.test(v)) || /^https:\/\/[^\s]+$/.test(v);
export const isHex = (v) => /^#[0-9a-fA-F]{6}$/.test(v);

/** Returns a list of problems (empty = fine). Text-only banners need a heading; image banners need a desktop image. */
export function bannerProblems(b) {
  const p = [];
  const hasImage = !!b.desktopImageUrl;
  if (!hasImage && !String(b.title || '').trim()) p.push('A banner without an image needs a heading');
  for (const k of ['desktopImageUrl', 'mobileImageUrl']) if (b[k] && !/^https:\/\//.test(b[k])) p.push(`${k} must be an https link`);
  if (!isSafeLink(b.ctaLink || '')) p.push('Button link must be a site path like /books or an https address');
  if (b.ctaText && !b.ctaLink) p.push('A button needs a link');
  if (b.startsAt && b.endsAt && new Date(b.startsAt) > new Date(b.endsAt)) p.push('Start date must be before the end date');
  if (b.theme === 'custom' && !(isHex(b.bgColor || '') && isHex(b.textColor || ''))) p.push('Custom theme needs background and text colours like #0b8043');
  return p;
}
