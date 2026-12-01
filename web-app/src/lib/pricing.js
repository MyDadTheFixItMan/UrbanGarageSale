// Listing fee in Australian dollars. Must match LISTING_FEE_CENTS in functions/index.js.
export const LISTING_FEE_AUD = 10;

// The card fees Urban Pay charged under Stripe. Urban Pay now uses Square, which charges sellers
// its own fee directly (api/_shared/fees.js); these are only still quoted by Terms.jsx until its
// Square wording is written. Remove them then.
export const CARD_FEES = {
  online: { percent: 1.65, fixedCents: 30 },
  terminal: { percent: 1.65, fixedCents: 10 },
  tap_to_pay: { percent: 1.65, fixedCents: 25 },
};

// e.g. "1.65% + 25c"
export function describeCardFee({ percent, fixedCents }) {
  return `${percent}% + ${fixedCents}c`;
}
