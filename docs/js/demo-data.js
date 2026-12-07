/**
 * Dati dimostrativi per testare e mostrare la PWA senza collegare un foglio Google reale.
 * Attivabile con ?demo=1 nell'URL o dal pulsante "Prova Demo".
 */

export const DEMO_DATASET = {
  spreadsheetName: 'Modalità Demo — Mercatini 3D',
  markets: [
    { row: 5, name: 'Mercatino Demo Primavera', date: '2026-12-08', place: 'Piazza Centrale' },
    { row: 6, name: 'Fiera Artigianato 3D', date: '2026-12-15', place: 'Centro Storico' }
  ],
  paymentMethods: ['Contanti', 'POS / Carta', 'Satispay', 'Bonifico', 'Altro'],
  products: [
    {
      row: 6,
      code: '3D-001',
      name: 'Bradipo Articolato',
      category: 'Mini Animali Articolati',
      material: 'PLA',
      variant: 'Grigio / Azzurro',
      price: 3,
      produced: 12,
      sold: 6,
      remaining: 6,
      minStock: 4,
      stockStatus: 'Disponibile'
    },
    {
      row: 7,
      code: '3D-002',
      name: 'Camaleonte Flexi',
      category: 'Mini Animali Articolati',
      material: 'PLA',
      variant: 'Verde Smeraldo',
      price: 3,
      produced: 10,
      sold: 7,
      remaining: 3,
      minStock: 4,
      stockStatus: 'Ristampare'
    },
    {
      row: 8,
      code: '3D-003',
      name: 'Apina (BabyBee)',
      category: 'Mini Animali Articolati',
      material: 'PLA Silk / Multicolore',
      variant: 'Giallo / Nero / Bianco',
      price: 4,
      produced: 8,
      sold: 2,
      remaining: 6,
      minStock: 3,
      stockStatus: 'Disponibile'
    },
    {
      row: 9,
      code: '3D-004',
      name: 'Squalo Articolato',
      category: 'Mini Animali Articolati',
      material: 'PLA',
      variant: 'Blu Oceano',
      price: 3.5,
      produced: 9,
      sold: 8,
      remaining: 1,
      minStock: 3,
      stockStatus: 'Ristampare'
    },
    {
      row: 10,
      code: '3D-005',
      name: 'Lontra Articolata',
      category: 'Mini Animali Articolati',
      material: 'PLA',
      variant: 'Marrone Caldo',
      price: 3.5,
      produced: 6,
      sold: 6,
      remaining: 0,
      minStock: 3,
      stockStatus: 'Esaurito'
    },
    {
      row: 11,
      code: '3D-012',
      name: 'Portachiavi Drago Mini',
      category: 'Portachiavi & Segnalibri',
      material: 'PLA Silk / Multicolore',
      variant: 'Oro / Rosso',
      price: 5,
      produced: 15,
      sold: 4,
      remaining: 11,
      minStock: 4,
      stockStatus: 'Disponibile'
    },
    {
      row: 12,
      code: '3D-020',
      name: 'Orecchini Foglia Geometrica',
      category: 'Orecchini & Gioielli',
      material: 'PLA Silk / Multicolore',
      variant: 'Rame Metallizzato',
      price: 8,
      produced: 10,
      sold: 3,
      remaining: 7,
      minStock: 3,
      stockStatus: 'Disponibile'
    },
    {
      row: 13,
      code: '3D-031',
      name: 'Pallina Natale Traforata',
      category: 'Addobbi & Natale',
      material: 'PLA Silk / Multicolore',
      variant: 'Oro / Bianco Perla',
      price: 6,
      produced: 14,
      sold: 5,
      remaining: 9,
      minStock: 4,
      stockStatus: 'Disponibile'
    },
    {
      row: 14,
      code: '3D-045',
      name: 'Vaso Spirale Minimal',
      category: 'Decorazioni Casa & Regali',
      material: 'PLA+',
      variant: 'Terracotta Opaco',
      price: 14,
      produced: 5,
      sold: 2,
      remaining: 3,
      minStock: 2,
      stockStatus: 'Disponibile'
    },
    {
      row: 15,
      code: '3D-064',
      name: 'Gettone Decisioni Sì-No',
      category: 'Giochi, Modellini & Tech',
      material: 'PLA',
      variant: 'Nero / Bianco',
      price: 4,
      produced: 12,
      sold: 4,
      remaining: 8,
      minStock: 3,
      stockStatus: 'Disponibile'
    }
  ],
  recentSales: [
    {
      row: 5,
      date: '2026-12-08',
      market: 'Mercatino Demo Primavera',
      code: '3D-001',
      name: 'Bradipo Articolato',
      category: 'Mini Animali Articolati',
      qty: 2,
      unitPrice: 3,
      discount: 0,
      total: 6,
      payment: 'Contanti',
      note: 'Vendita dimostrativa'
    },
    {
      row: 6,
      date: '2026-12-08',
      market: 'Mercatino Demo Primavera',
      code: '3D-020',
      name: 'Orecchini Foglia Geometrica',
      category: 'Orecchini & Gioielli',
      qty: 1,
      unitPrice: 8,
      discount: 1,
      total: 7,
      payment: 'Satispay',
      note: 'Sconto prova'
    }
  ]
};
