/**
 * gift-catalog.js — the single source of truth for built-in gifts.
 * Imported by the browser (services/gifts.js) and by the Worker (worker/legends-api.js),
 * so prices can never drift between what is shown and what is charged.
 * Firestore giftCatalog/{id} may override `coins` / `enabled` per gift; new gifts are
 * added here (art lives in ui/gifts-ui.js keyed by `glyph`).
 * IDs and prices match the existing Wave catalog (snx-gifts.js).
 */
export const GIFTS = [
  { id: 'black_cat',        name: 'Black Cat',        coins: 10,  tier: 1, fx: 'pop',       glyph: 'cat' },
  { id: 'shadow_lightning', name: 'Shadow Lightning', coins: 25,  tier: 1, fx: 'strike',    glyph: 'bolt' },
  { id: 'blue_flame',       name: 'Blue Flame',       coins: 50,  tier: 2, fx: 'flame',     glyph: 'flame' },
  { id: 'wolf',             name: 'Wolf',             coins: 100, tier: 2, fx: 'howl',      glyph: 'wolf' },
  { id: 'grim_reaper',      name: 'Grim Reaper',      coins: 200, tier: 3, fx: 'shroud',    glyph: 'scythe' },
  { id: 'stay_legendary',   name: 'STAY LEGENDARY',   coins: 300, tier: 3, fx: 'legendary', glyph: 'crown' },
];
/**
 * Is gifting open? false: the app shows gifts and percentages as a preview ("coming soon") and sells no coins,
 * and the Worker refuses gifts. Coins somebody has stay theirs, and TEST gifts (which move no coins) still work.
 * To open gifting: set this to true, rebuild the Worker bundle and raise the version. The Gifts switch in the
 * Admin Control Center can still pause gifting after that.
 */
export const GIFTING_OPEN = false;
/* How a gift's coins are shared: shared/revenue.js. */
