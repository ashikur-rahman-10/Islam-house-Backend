import { P, hasPermission } from './permissions.js';

// ---------------------------------------------------------------------------------------------
// Report scopes (pure). The BACKEND decides what a person may see; the screens only reflect it.
//   own      - only sales where I am the sales executive
//   team     - sales of everyone in my team (needs a team on the account)
//   all      - sales of every employee
//   overall  - whole business: every channel, plus financial reports
// ---------------------------------------------------------------------------------------------
export function resolveSalesScope(user) {
  if (hasPermission(user, P.REPORTS_FINANCIAL)) return 'overall';
  if (hasPermission(user, P.REPORTS_SALES)) return 'all';
  if (hasPermission(user, P.REPORTS_TEAM_SALES) && user.teamId) return 'team';
  if (hasPermission(user, P.REPORTS_OWN_SALES)) return 'own';
  return 'none';
}

/**
 * Which employees may this report cover? Returns { ok, employeeIds } (employeeIds undefined = nobody is filtered out)
 * or { ok:false, status, error }. `requested` is the employee the person asked to look at, if any.
 */
export function employeeFilter({ scope, user, requested, teamMemberIds = [] }) {
  const same = (a, b) => String(a) === String(b);
  if (scope === 'none') return { ok: false, status: 403, error: 'You cannot view sales reports' };
  if (scope === 'own') return { ok: true, employeeIds: [user._id] }; // anything asked for is ignored
  if (scope === 'team') {
    const team = teamMemberIds.length ? teamMemberIds : [user._id];
    if (requested && !team.some((id) => same(id, requested))) return { ok: false, status: 403, error: 'That employee is not in your team' };
    return { ok: true, employeeIds: requested ? [requested] : team };
  }
  return { ok: true, employeeIds: requested ? [requested] : undefined };
}

// Cost and profit figures are a separate permission from seeing sales.
export const COST_KEYS = ['cogs', 'soldCost', 'costRestored', 'costTotal', 'grossProfit', 'profit', 'margin', 'marginPct', 'profitMargin', 'operatingProfit'];

export function redactKeys(value, keys = COST_KEYS) {
  if (Array.isArray(value)) return value.map((v) => redactKeys(v, keys));
  if (value && typeof value === 'object' && !(value instanceof Date) && typeof value.toHexString !== 'function') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !keys.includes(k)).map(([k, v]) => [k, redactKeys(v, keys)]));
  }
  return value;
}
