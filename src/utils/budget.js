// Free-text budgets ("₹10,000 - ₹25,000", "₹5,00,000+", "15K–25K", "1.5L")
// → whole-rupee bounds for sorting and totals. Unparseable → nulls.

const MAX_INT = 2147483647;
const UNITS = { k: 1e3, l: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7 };

function parseAmount(text) {
  if (!text) return null;
  const m = String(text).toLowerCase().replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(k|lakhs?|l|crore|cr)?/);
  if (!m) return null;
  const value = Math.round(Number(m[1]) * (m[2] ? UNITS[m[2]] : 1));
  return Number.isFinite(value) && value > 0 && value <= MAX_INT ? value : null;
}

/** @returns {{ budgetMin: number|null, budgetMax: number|null }} */
function parseBudget(budget) {
  const text = typeof budget === 'string' ? budget.trim() : '';
  if (!text) return { budgetMin: null, budgetMax: null };
  const [lo, hi] = text.split(/\s*[-–—]\s*|\s+to\s+/i);
  const budgetMin = parseAmount(lo);
  if (hi !== undefined) return { budgetMin, budgetMax: parseAmount(hi) };
  // "₹5,00,000+" is open-ended: a floor, no ceiling.
  return { budgetMin, budgetMax: text.endsWith('+') ? null : budgetMin };
}

module.exports = { parseBudget, parseAmount };
