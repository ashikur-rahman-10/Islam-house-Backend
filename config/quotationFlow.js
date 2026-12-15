// Quotation life cycle as plain data + pure functions (no database), so every rule can be unit-tested.
//   draft -> pending_approval -> approved -> accepted -> converted
//   approved -> rejected (customer said no) | pending_approval -> rejected (approver said no)
//   approved / accepted / pending_approval -> expired (valid-until date passed)
export const STATUSES = ['draft', 'pending_approval', 'approved', 'accepted', 'rejected', 'expired', 'converted', 'cancelled'];

export const ACTIONS = {
  submit: { from: ['draft'], to: 'pending_approval' },
  withdraw: { from: ['pending_approval'], to: 'draft' },
  approve: { from: ['pending_approval'], to: 'approved' },
  decline: { from: ['pending_approval'], to: 'rejected' },   // internal approver says no
  accept: { from: ['approved'], to: 'accepted' },            // customer says yes
  reject: { from: ['approved'], to: 'rejected' },            // customer says no
  cancel: { from: ['draft', 'pending_approval', 'approved'], to: 'cancelled' },
  convert: { from: ['accepted'], to: 'converted' },
};

const EXPIRING = ['pending_approval', 'approved', 'accepted'];

/** The status a quotation really has right now (drafts never expire; they can be edited to extend the date). */
export function effectiveStatus(q, now = new Date()) {
  if (EXPIRING.includes(q.status) && q.validUntil && new Date(q.validUntil).getTime() < now.getTime()) return 'expired';
  return q.status;
}

export function nextStatus(q, action, now = new Date()) {
  const rule = ACTIONS[action];
  if (!rule) return { ok: false, error: 'Unknown action' };
  const current = effectiveStatus(q, now);
  if (current === 'expired') return { ok: false, error: 'This quotation has expired', expired: true };
  if (!rule.from.includes(current)) return { ok: false, error: `A ${current.replace('_', ' ')} quotation cannot be ${action}ed` };
  return { ok: true, from: current, to: rule.to };
}

/** Four-eyes rule: you cannot approve your own quotation (Super Admin may, for one-person shops). */
export function mayApprove(user, q, hasApprovePermission) {
  if (!hasApprovePermission) return false;
  return String(q.createdBy) !== String(user._id) || user.role === 'super_admin';
}

// Stock is held only for quotations the business has committed to, and is given back as soon as the quotation cannot become an invoice.
export const RELEASE_ON = ['rejected', 'cancelled', 'expired'];

export function canReserve(q, now = new Date()) {
  const s = effectiveStatus(q, now);
  if (q.reservation) return { ok: false, error: 'Stock is already reserved for this quotation' };
  if (!['approved', 'accepted'].includes(s)) return { ok: false, error: s === 'expired' ? 'This quotation has expired' : `Stock can only be reserved for an approved or accepted quotation (this one is ${s.replace('_', ' ')})` };
  return { ok: true };
}

/** Draft quotations are the only editable ones: everything later is a frozen snapshot. */
export const isEditable = (q) => q.status === 'draft';
