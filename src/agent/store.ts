import type { WorkStore } from './types.js';

export function createDefaultStore(): WorkStore {
  return {
    inventory: [
      { sku: 'TOM-01', name: 'Roma tomatoes', quantity: 12, unit: 'lb', reorderAt: 20 },
      { sku: 'OLV-02', name: 'Olive oil', quantity: 4, unit: 'L', reorderAt: 3 },
      { sku: 'CHK-03', name: 'Chicken thighs', quantity: 8, unit: 'lb', reorderAt: 15 },
      { sku: 'FLR-04', name: 'Pizza flour', quantity: 25, unit: 'kg', reorderAt: 10 },
    ],
    staff: [
      { id: 's1', name: 'Maya Chen', role: 'line cook', shifts: ['Mon-eve', 'Wed-eve', 'Fri-eve'] },
      { id: 's2', name: 'Luis Ortega', role: 'server', shifts: ['Tue-eve', 'Thu-eve', 'Sat-eve'] },
      { id: 's3', name: 'Asha Patel', role: 'host', shifts: ['Wed-day', 'Sat-day', 'Sun-day'] },
    ],
    reservations: [
      {
        id: 'r100',
        guestName: 'Nguyen party',
        partySize: 4,
        time: '2026-09-20T19:00:00Z',
        status: 'booked',
      },
      {
        id: 'r101',
        guestName: 'Kim party',
        partySize: 2,
        time: '2026-09-20T20:00:00Z',
        status: 'booked',
      },
    ],
    orders: [
      {
        id: 'o200',
        table: '12',
        items: ['Margherita', 'Caesar salad'],
        status: 'preparing',
      },
    ],
    notes: [],
  };
}
