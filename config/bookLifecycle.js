// Item life cycle: active <-> inactive <-> archived. Pure, so it can be tested without a database.
//
// Leaving "active" hides the item from the website. We remember whether it WAS on the website, so that
// activating it again puts it back exactly as it was (an item that was a hidden draft stays a draft;
// an item that was live goes live again). Moving between inactive and archived keeps the remembered value.
export const BOOK_STATUSES = ['active', 'inactive', 'archived'];

export function lifecycleChange(book, status, now = new Date()) {
  const from = book.status || 'active';
  if (from === status) return null;
  const set = { status, updatedAt: now };
  const unset = {};
  if (status !== 'active') {
    set.isPublished = false;
    if (from === 'active') set.publishedBeforeInactive = book.isPublished !== false;
  } else {
    set.isPublished = book.publishedBeforeInactive ?? true; // old records had no memory: they were live
    unset.publishedBeforeInactive = '';
  }
  return { set, unset };
}
