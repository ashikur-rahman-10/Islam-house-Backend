import { COST_CATEGORIES, categoryLabel } from '../config/productionCategories.js';
import { round2 } from './financeMath.js';

// Totals of a production job (no database): cost per category, paid / due, expected or final unit cost.
export function summarize(job) {
  const lines = (job.lines || []).map((l) => ({ ...l, categoryLabel: categoryLabel(l.category), due: round2(l.amount - l.paidAmount) }));
  const totalCost = round2(lines.reduce((s, l) => s + l.amount, 0));
  const paidTotal = round2(lines.reduce((s, l) => s + l.paidAmount, 0));
  const byCategory = COST_CATEGORIES.map((c) => ({ category: c.id, label: c.label, amount: round2(lines.filter((l) => l.category === c.id).reduce((s, l) => s + l.amount, 0)) })).filter((x) => x.amount > 0);
  return {
    ...job, lines, totalCost, paidTotal, dueTotal: round2(totalCost - paidTotal), byCategory,
    expectedUnitCost: job.status === 'open' && job.plannedCopies ? round2(totalCost / job.plannedCopies) : null,
    wastedCopies: job.status === 'completed' ? Math.max(0, job.plannedCopies - job.goodCopies) : null,
  };
}
