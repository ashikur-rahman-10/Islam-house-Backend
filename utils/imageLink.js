// A Google Drive "share" link opens a web page, not the picture, so <img> cannot show it.
// This turns it into Drive's picture address. Any other link is returned unchanged.
const DRIVE = /^https?:\/\/(?:drive|docs)\.google\.com\/(?:(?:u\/\d+\/)?file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([\w-]{10,})/i;

export function directImageUrl(url) {
  const id = DRIVE.exec(String(url || '').trim())?.[1];
  return id ? `https://drive.google.com/thumbnail?id=${id}&sz=w1000` : url;
}
