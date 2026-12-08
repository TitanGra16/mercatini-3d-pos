/**
 * Dati dimostrativi per testare e mostrare la PWA senza collegare un foglio Google reale.
 * Allineati ai 31 articoli reali portati ai mercatini da Inventía (con prezzi e codici QR unici).
 * Attivabile con ?demo=1 nell'URL o dal pulsante "Prova Demo".
 */

export const DEMO_DATASET = {
  spreadsheetName: 'Modalità Demo — Inventía Mercatini 3D',
  markets: [
    { row: 5, name: 'Tussio', date: '2026-12-08', place: 'Borgo Tussio' },
    { row: 6, name: 'Stiffe', date: '2026-12-09', place: 'Stiffe' }
  ],
  paymentMethods: ['Contanti', 'POS / Carta', 'Satispay', 'Bonifico', 'Altro'],
  products: [
    // 1. Mini Animali Articolati (tutti 3 €, esclusi Coniglio, Mucca, Tigre)
    { row: 6, code: '3D-001', name: 'Bradipo Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Nero / Bianco / Grigio', price: 3, produced: 12, sold: 3, remaining: 9, minStock: 4, stockStatus: 'Disponibile', marketActive: true },
    { row: 7, code: '3D-002', name: 'Camaleonte Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Verde', price: 3, produced: 12, sold: 4, remaining: 8, minStock: 4, stockStatus: 'Disponibile', marketActive: true },
    { row: 8, code: '3D-003', name: 'Apina Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Giallo / Nero', price: 3, produced: 10, sold: 3, remaining: 7, minStock: 4, stockStatus: 'Disponibile', marketActive: true },
    { row: 9, code: '3D-004', name: 'Squalo Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Azzurro / Nero', price: 3, produced: 10, sold: 7, remaining: 3, minStock: 3, stockStatus: 'Ristampare', marketActive: true },
    { row: 10, code: '3D-005', name: 'Lontra Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Marrone / Nero', price: 3, produced: 8, sold: 2, remaining: 6, minStock: 3, stockStatus: 'Disponibile', marketActive: true },
    { row: 11, code: '3D-006', name: 'Dromedario Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Marrone / Nero / Bianco', price: 3, produced: 5, sold: 1, remaining: 4, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 12, code: '3D-007', name: 'Maialino Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Rosa / Nero', price: 3, produced: 5, sold: 1, remaining: 4, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 13, code: '3D-008', name: 'Manta Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Azzurro / Nero / Bianco', price: 3, produced: 5, sold: 0, remaining: 5, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 16, code: '3D-011', name: 'Dinosauro Mini Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Rosso / Bianco / Giallo', price: 3, produced: 5, sold: 1, remaining: 4, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 19, code: '3D-014', name: 'Sdentato Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Nero / Bianco / Rosso / Verde', price: 3, produced: 5, sold: 1, remaining: 4, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 71, code: '3D-066', name: 'Furia Chiara Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Bianco / Azzurro / Nero', price: 3, produced: 5, sold: 0, remaining: 5, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 72, code: '3D-067', name: 'Draghetto Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Blu / Rosso / Bianco', price: 3, produced: 8, sold: 2, remaining: 6, minStock: 3, stockStatus: 'Disponibile', marketActive: true },
    { row: 73, code: '3D-068', name: 'Coccodrillo Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Verde / Bianco / Nero', price: 3, produced: 6, sold: 1, remaining: 5, minStock: 2, stockStatus: 'Disponibile', marketActive: true },

    // 2. Addobbi & Natale
    { row: 20, code: '3D-015', name: 'Pallina di Natale con Iniziale', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso / Blu / Verde', price: 4, produced: 40, sold: 8, remaining: 32, minStock: 10, stockStatus: 'Disponibile', marketActive: true },
    { row: 22, code: '3D-017', name: 'Pallina Grinch Multicolore', category: 'Addobbi & Natale', material: 'PLA Silk / Multicolore', variant: 'Verde / Rosso / Bianco / Nero', price: 4, produced: 12, sold: 3, remaining: 9, minStock: 4, stockStatus: 'Disponibile', marketActive: true },
    { row: 28, code: '3D-023', name: 'Presepe Grande', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso', price: 8, produced: 4, sold: 1, remaining: 3, minStock: 1, stockStatus: 'Disponibile', marketActive: true },
    { row: 74, code: '3D-069', name: 'Presepe Piccolo', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso', price: 5, produced: 6, sold: 1, remaining: 5, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 30, code: '3D-025', name: 'Portatovaglioli Natalizio Grande', category: 'Addobbi & Natale', material: 'PLA', variant: 'Rosso / Bianco', price: 10, produced: 4, sold: 0, remaining: 4, minStock: 1, stockStatus: 'Disponibile', marketActive: true },
    { row: 75, code: '3D-070', name: 'Portatovaglioli Natalizio Piccolo', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso', price: 5, produced: 6, sold: 1, remaining: 5, minStock: 2, stockStatus: 'Disponibile', marketActive: true },

    // 3. Orecchini & Gioielli
    { row: 76, code: '3D-071', name: 'Orecchini Grinch (Paio)', category: 'Orecchini & Gioielli', material: 'PLA Silk / Multicolore', variant: 'Verde / Rosso / Bianco / Nero', price: 5, produced: 6, sold: 1, remaining: 5, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 33, code: '3D-028', name: 'Orecchini Mandala (Paio)', category: 'Orecchini & Gioielli', material: 'PLA', variant: 'Bianco / Nero', price: 3, produced: 15, sold: 3, remaining: 12, minStock: 4, stockStatus: 'Disponibile', marketActive: true },
    { row: 35, code: '3D-030', name: 'Orecchini Zampetta di Cane (Paio)', category: 'Orecchini & Gioielli', material: 'PLA', variant: 'Rosso / Nero / Bianco', price: 3, produced: 6, sold: 1, remaining: 5, minStock: 2, stockStatus: 'Disponibile', marketActive: true },

    // 4. Portachiavi & Segnalibri
    { row: 37, code: '3D-032', name: 'Portachiavi Lettera', category: 'Portachiavi & Segnalibri', material: 'PLA', variant: 'Blu / Rosso / Giallo', price: 3, produced: 45, sold: 10, remaining: 35, minStock: 10, stockStatus: 'Disponibile', marketActive: true },
    { row: 39, code: '3D-034', name: 'Portachiavi Logo F1', category: 'Portachiavi & Segnalibri', material: 'PLA Silk / Multicolore', variant: 'Rosso / Bianco / Nero', price: 3, produced: 10, sold: 2, remaining: 8, minStock: 4, stockStatus: 'Disponibile', marketActive: true },
    { row: 77, code: '3D-072', name: 'Portachiavi One Piece Luffy', category: 'Portachiavi & Segnalibri', material: 'PLA', variant: 'Bianco / Multicolore', price: 3, produced: 10, sold: 2, remaining: 8, minStock: 4, stockStatus: 'Disponibile', marketActive: true },
    { row: 44, code: '3D-039', name: 'Segnalibro Loch Ness', category: 'Portachiavi & Segnalibri', material: 'PLA', variant: 'Azzurro', price: 4, produced: 7, sold: 1, remaining: 6, minStock: 2, stockStatus: 'Disponibile', marketActive: true },

    // 5. Decorazioni Casa & Regali
    { row: 47, code: '3D-042', name: 'Porta Foto Mamma', category: 'Decorazioni Casa & Regali', material: 'PLA', variant: 'Rosso / Bianco', price: 12, produced: 3, sold: 0, remaining: 3, minStock: 1, stockStatus: 'Disponibile', marketActive: true },
    { row: 78, code: '3D-073', name: 'Porta Foto Nonni', category: 'Decorazioni Casa & Regali', material: 'PLA', variant: 'Bianco', price: 10, produced: 3, sold: 0, remaining: 3, minStock: 1, stockStatus: 'Disponibile', marketActive: true },

    // 6. Giochi, Modellini & Tech
    { row: 62, code: '3D-057', name: 'Tris con Scatola', category: 'Giochi, Modellini & Tech', material: 'PLA', variant: 'Nero / Blu / Bianco / Giallo', price: 8, produced: 5, sold: 1, remaining: 4, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 63, code: '3D-058', name: 'Reggi Telefono da Scrivania', category: 'Giochi, Modellini & Tech', material: 'PLA', variant: 'Rosa / Rosso / Ottanio', price: 6, produced: 4, sold: 1, remaining: 3, minStock: 2, stockStatus: 'Disponibile', marketActive: true },
    { row: 64, code: '3D-059', name: 'Reggi Telefono da Viaggio', category: 'Giochi, Modellini & Tech', material: 'PLA', variant: 'Azzurro / Blu', price: 5, produced: 4, sold: 0, remaining: 4, minStock: 2, stockStatus: 'Disponibile', marketActive: true }
  ],
  recentSales: [
    {
      row: 5,
      date: '2026-12-08',
      market: 'Tussio',
      code: '3D-001',
      name: 'Bradipo Flexi',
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
      market: 'Tussio',
      code: '3D-015',
      name: 'Pallina di Natale con Iniziale',
      category: 'Addobbi & Natale',
      qty: 2,
      unitPrice: 4,
      discount: 0,
      total: 8,
      payment: 'Satispay',
      note: 'Vendita dimostrativa'
    }
  ]
};
