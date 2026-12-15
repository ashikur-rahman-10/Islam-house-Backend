import { normalizePhone } from '../utils/phone.js';
import { round2 } from './financeMath.js';

// Pure row checking for the old-software import (no database), so it can be unit-tested.
const num = (v) => { const n = Number(String(v ?? '').replace(/[,\s৳]|tk/gi, '')); return Number.isFinite(n) ? n : NaN; };
const str = (v) => String(v ?? '').trim();
const pick = (row, ...keys) => { for (const k of keys) { const hit = Object.keys(row).find((x) => x.toLowerCase().replace(/[\s_]/g, '') === k); if (hit && str(row[hit]) !== '') return row[hit]; } return ''; };
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T00:00:00+06:00`).getTime());

export function parseRows(type, rows) {
  const errors = []; const ok = []; const seen = new Set();
  rows.forEach((row, i) => {
    const line = i + 2; // line 1 of the file is the heading row
    const bad = (message) => errors.push({ line, message });
    if (type === 'customer_dues') {
      const name = str(pick(row, 'name', 'customer')); const phone = str(pick(row, 'phone', 'mobile')); const due = round2(num(pick(row, 'due', 'amount')));
      const date = str(pick(row, 'date')) || null;
      if (name.length < 2) return bad('Customer name is missing');
      if (!/^01\d{9}$/.test(normalizePhone(phone))) return bad(`Mobile number "${phone}" is not valid (use 01XXXXXXXXX)`);
      if (!(due > 0)) return bad('Due amount must be more than zero');
      if (date && !isDay(date)) return bad(`Date "${date}" must look like 2026-01-31`);
      const key = `${name.toLowerCase()}|${normalizePhone(phone)}`;
      if (seen.has(key)) return bad('This customer is in the file twice: add the two amounts into one row');
      seen.add(key);
      ok.push({ name, phone, due, date, address: str(pick(row, 'address')), note: str(pick(row, 'note')) });
    } else if (type === 'supplier_balances') {
      const name = str(pick(row, 'name', 'supplier', 'vendor')); const balance = round2(num(pick(row, 'balance', 'amount')));
      if (name.length < 2) return bad('Supplier name is missing');
      if (Number.isNaN(balance)) return bad('Balance must be a number (use a minus sign if they owe us)');
      if (seen.has(name.toLowerCase())) return bad('This supplier is in the file twice');
      seen.add(name.toLowerCase());
      ok.push({ name, phone: str(pick(row, 'phone', 'mobile')), balance });
    } else {
      const month = str(pick(row, 'month')); const amount = round2(num(pick(row, 'amount', 'sales')));
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return bad(`Month "${month}" must look like 2025-03`);
      if (!(amount >= 0)) return bad('Sales amount must be zero or more');
      if (seen.has(month)) return bad('This month is in the file twice');
      seen.add(month);
      ok.push({ month, amount, note: str(pick(row, 'note')) });
    }
  });
  return { ok, errors };
}

