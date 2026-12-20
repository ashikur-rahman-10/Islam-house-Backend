import { CATALOG_PRESETS } from './catalogPresets.js';

export const defaultSettings = {
  company: {
    name: 'Islam House Publications',
    nameBn: '',
    address: '',
    phone: '',
    logoUrl: '',
  },
  currency: 'BDT',
  timezone: 'Asia/Dhaka',
  invoice: {
    prefix: 'INV',
    shopNameLanguage: 'en', // which shop name the invoice prints: en | bn | both
    defaultSize: 'A4',
    enableBarcode: true,
    enableQr: true,
  },
  paymentMethods: {
    cash: true,
    bank: true,
    bkash: true,
    rocket: true,
    nagad: true,
    cod: true,
  },
  // Where customers send money for online orders (bKash / Nagad / Rocket / bank), with optional QR codes. Super Admin edits these.
  paymentAccounts: [],
  // Look & feel: all of this can be changed in Settings without touching code
  site: {
    tagline: CATALOG_PRESETS.books.site.tagline,
    footerAbout: '',
    slides: CATALOG_PRESETS.books.site.slides,
    features: [
      { icon: 'cod', title: 'Cash on delivery', text: 'Pay when you receive' },
      { icon: 'shield', title: 'Genuine products', text: 'Directly from the source' },
      { icon: 'truck', title: 'Fast delivery', text: 'All over Bangladesh' },
      { icon: 'return', title: 'Easy returns', text: 'If something is wrong' },
    ],
  },
  theme: { primary: '#0b8043', accent: '#f0bb3b', radius: 'soft' },
  catalog: CATALOG_PRESETS.books.catalog,
  shipping: {
    insideDhaka: 70,
    outsideDhaka: 130,
  },
  stock: {
    allowNegativeStock: false,
  },
  expense: {
    ownerWithdrawalEnabled: true, // when off, the "Owner withdrawal" type disappears from Expenses and the server refuses it
  },
  pos: {
    allowPriceChange: false, // when off, the POS shows only the set price (no price box on a sale line)
    maxDiscountPercent: 10, // above this, only people with discount-approval permission can finish the sale
  },
};
