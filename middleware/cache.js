// HTTP caching rules. Safe default: nothing is cached. Only routes that are truly public opt in.
//   noStore      - private/staff/API data: browsers and CDNs must not keep it
//   publicCache  - same for every visitor (books list/detail): browser keeps it briefly, the CDN a little longer
//   revalidate   - public but edited by admins (settings, banners, catalog): the browser keeps a copy but asks the
//                  server every time (ETag -> tiny "304 Not Modified"), so an admin's change shows up immediately
export const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

export const publicCache = (maxAge = 30, { shared = maxAge * 2, swr = 300 } = {}) => (req, res, next) => {
  if (req.method === 'GET') res.set('Cache-Control', `public, max-age=${maxAge}, s-maxage=${shared}, stale-while-revalidate=${swr}`);
  next();
};

export const revalidate = (req, res, next) => {
  if (req.method === 'GET') res.set('Cache-Control', 'no-cache');
  next();
};
