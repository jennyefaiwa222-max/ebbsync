// Values come from VITE_* environment variables at build time (see .env.example).
// The defaults match the server's EBB_DEV_TOKENS=1 development tokens.
const env = import.meta.env;

// Empty = same origin; the Vite dev and preview servers forward /v1 to the sync server.
export const SYNC_URL: string = env.VITE_SYNC_URL || window.location.origin;
export const SCOPE: string = env.VITE_SCOPE || 'shop-1';
export const CURRENCY: string = env.VITE_CURRENCY || 'USD';

export const DEVICES = [
  {
    key: 'a',
    label: 'Register A',
    actor: 'register_a',
    token: env.VITE_DEVICE_A_TOKEN || 'dev-device-a-token',
  },
  {
    key: 'b',
    label: 'Register B',
    actor: 'register_b',
    token: env.VITE_DEVICE_B_TOKEN || 'dev-device-b-token',
  },
] as const;

export const VIEWER_TOKEN: string = env.VITE_VIEWER_TOKEN || 'dev-viewer-token';

export const SEED_PRODUCTS = [
  { id: 'milk-gallon', name: 'Whole milk, 1 gallon', price: 4.29, stock: 36 },
  { id: 'eggs-dozen', name: 'Large eggs, dozen', price: 3.99, stock: 48 },
  { id: 'bread-loaf', name: 'Sandwich bread, 20 oz loaf', price: 2.79, stock: 30 },
  { id: 'coffee-12oz', name: 'Ground coffee, 12 oz bag', price: 8.49, stock: 20 },
  { id: 'peanut-butter', name: 'Peanut butter, 16 oz jar', price: 3.29, stock: 28 },
  { id: 'cereal-box', name: 'Corn flakes cereal, 18 oz box', price: 4.59, stock: 24 },
] as const;

export const money = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: CURRENCY,
  currencyDisplay: 'narrowSymbol',
});
