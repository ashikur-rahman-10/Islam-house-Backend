// Costs of making a book. Plain words on purpose: this list is what people see in the Production screen.
// Every cost line belongs to ONE of these, so reports can show e.g. "binding" and "cutting" separately.
export const COST_CATEGORIES = [
  { id: 'rights', label: 'Author rights / writing fee' },
  { id: 'composing', label: 'Composing & design' },
  { id: 'proofreading', label: 'Proofreading / editing' },
  { id: 'paper', label: 'Paper' },
  { id: 'plate', label: 'Plate / film' },
  { id: 'printing', label: 'Printing' },
  { id: 'cutting', label: 'Cutting' },
  { id: 'binding', label: 'Binding' },
  { id: 'cover', label: 'Cover / lamination' },
  { id: 'transport', label: 'Transport to shop' },
  { id: 'other', label: 'Other' },
];
export const COST_CATEGORY_IDS = COST_CATEGORIES.map((c) => c.id);
export const categoryLabel = (id) => COST_CATEGORIES.find((c) => c.id === id)?.label || id;
