// One rule for "is this item in stock?" used by the inventory screen, filters and the summary cards.
//   out   = nothing available to sell
//   low   = something is left, but not more than the reorder level
//   ok    = comfortably in stock
export const stockStatus = (available, reorderLevel = 0) => {
  const a = Number(available) || 0;
  if (a <= 0) return 'out';
  if (a <= (Number(reorderLevel) || 0)) return 'low';
  return 'ok';
};
