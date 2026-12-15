// What the shop sells. The system always stores items in the same tables; a preset only changes the WORDS shown on screen,
// which fields appear on the product form, and which extra fields (custom fields) are asked for.
const base = {
  itemName: 'Book', itemNamePlural: 'Books',
  creatorLabel: 'Author', creatorLabelPlural: 'Authors',
  translatorLabel: 'Translator', translatorLabelPlural: 'Translators',
  editorLabel: 'Editor', editorLabelPlural: 'Editors',
  publisherLabel: 'Publisher', publisherLabelPlural: 'Publishers',
  categoryLabel: 'Category', categoryLabelPlural: 'Categories',
  codeLabel: 'ISBN',
  showCreator: true, showEditor: false, showTranslator: true, showPublisher: true, showCode: true,
  showPages: true, showBinding: true, showEdition: true, showLanguage: true,
  trackExpiry: false, expiryWarnDays: 90,
  customFields: [],
};

export const CATALOG_PRESETS = {
  books: {
    label: 'Book shop / publication',
    catalog: { ...base, preset: 'books' },
    site: {
      tagline: 'Authentic books delivered across Bangladesh',
      slides: [
        { title: 'Authentic books', text: 'Carefully published, delivered across Bangladesh.', cta: 'Browse all books', to: '/books' },
        { title: 'Special offers', text: 'Save on selected titles while stock lasts.', cta: 'See offers', to: '/books?offers=true' },
        { title: 'New arrivals', text: 'The latest books, fresh on the shelf.', cta: "See what's new", to: '/books?sort=newest' },
      ],
    },
  },
  pharmacy: {
    label: 'Pharmacy / medical items',
    catalog: {
      ...base, preset: 'pharmacy',
      itemName: 'Medicine', itemNamePlural: 'Medicines',
      creatorLabel: 'Brand', creatorLabelPlural: 'Brands',
      publisherLabel: 'Manufacturer', publisherLabelPlural: 'Manufacturers',
      codeLabel: 'Barcode',
      showEditor: false, showTranslator: false, showPages: false, showBinding: false, showEdition: false, showLanguage: false,
      trackExpiry: true, expiryWarnDays: 90,
      customFields: [
        { key: 'generic_name', label: 'Generic name', type: 'text', options: [], showOnStorefront: true, required: false },
        { key: 'strength', label: 'Strength', type: 'text', options: [], showOnStorefront: true, required: false },
        { key: 'dosage_form', label: 'Dosage form', type: 'select', options: ['Tablet', 'Capsule', 'Syrup', 'Injection', 'Cream / Ointment', 'Drops', 'Other'], showOnStorefront: true, required: false },
        { key: 'prescription_required', label: 'Prescription required', type: 'yesno', options: [], showOnStorefront: true, required: false },
      ],
    },
    site: {
      tagline: 'Genuine medicines and health products, delivered to your door',
      slides: [
        { title: 'Genuine medicines', text: 'Sourced from trusted manufacturers, with expiry always checked.', cta: 'Browse medicines', to: '/books' },
        { title: 'Special offers', text: 'Save on selected health products.', cta: 'See offers', to: '/books?offers=true' },
        { title: 'New arrivals', text: 'Newly stocked items.', cta: "See what's new", to: '/books?sort=newest' },
      ],
    },
  },
  computer: {
    label: 'Computer components & accessories',
    catalog: {
      ...base, preset: 'computer',
      itemName: 'Product', itemNamePlural: 'Products',
      creatorLabel: 'Brand', creatorLabelPlural: 'Brands',
      publisherLabel: 'Manufacturer', publisherLabelPlural: 'Manufacturers',
      codeLabel: 'Model / Barcode',
      showEditor: false, showTranslator: false, showPages: false, showBinding: false, showEdition: false, showLanguage: false,
      trackExpiry: false,
      customFields: [
        { key: 'model', label: 'Model', type: 'text', options: [], showOnStorefront: true, required: false },
        { key: 'warranty_months', label: 'Warranty (months)', type: 'number', options: [], showOnStorefront: true, required: false },
        { key: 'condition', label: 'Condition', type: 'select', options: ['New', 'Used', 'Refurbished'], showOnStorefront: true, required: false },
        { key: 'specifications', label: 'Key specifications', type: 'text', options: [], showOnStorefront: true, required: false },
      ],
    },
    site: {
      tagline: 'Computer parts, laptops and accessories with warranty',
      slides: [
        { title: 'Build your setup', text: 'Processors, RAM, storage, monitors and more.', cta: 'Browse products', to: '/books' },
        { title: 'Special offers', text: 'Save on selected products while stock lasts.', cta: 'See offers', to: '/books?offers=true' },
        { title: 'New arrivals', text: 'The latest products in stock.', cta: "See what's new", to: '/books?sort=newest' },
      ],
    },
  },
  general: {
    label: 'General store',
    catalog: {
      ...base, preset: 'general',
      itemName: 'Product', itemNamePlural: 'Products',
      creatorLabel: 'Brand', creatorLabelPlural: 'Brands',
      publisherLabel: 'Supplier', publisherLabelPlural: 'Suppliers',
      codeLabel: 'Barcode',
      showEditor: false, showTranslator: false, showPages: false, showBinding: false, showEdition: false, showLanguage: false,
    },
    site: {
      tagline: 'Quality products delivered to your door',
      slides: [
        { title: 'Shop everything you need', text: 'Quality products at fair prices.', cta: 'Browse products', to: '/books' },
        { title: 'Special offers', text: 'Save on selected products.', cta: 'See offers', to: '/books?offers=true' },
        { title: 'New arrivals', text: 'Fresh in stock.', cta: "See what's new", to: '/books?sort=newest' },
      ],
    },
  },
};
