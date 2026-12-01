// Fees on Urban Pay card sales.
//
// Square charges its own processing fee straight to the seller's Square account (in Australia
// 1.6% per in-person card payment, Tap to Pay included, for sellers who joined Square on or after
// 30 May 2024; 1.9% before: squareup.com/au/en/pricing). The platform pays nothing to Square, so
// unlike the old Stripe set-up there is no processing cost to pass on.
//
// Urban Garage Sales can add its own application fee to each card sale (Square's app_fee_money,
// paid into the platform's Square account). It is off unless set with these settings:
//   URBAN_PAY_APP_FEE_PERCENT       e.g. 1 for 1%
//   URBAN_PAY_APP_FEE_FIXED_CENTS   e.g. 10 for 10c
// If you turn it on, update the fee wording on the website (UrbanPay.jsx, Terms) to match, and
// read Square's Australian Product Disclosure Statement for application fees first:
// developer.squareup.com/docs/payments-api/take-payments-and-collect-fees

// Square's standard Australian in-person rate, shown to sellers. Square sets and charges it.
export const SQUARE_IN_PERSON_PERCENT = 1.6;

function nonNegativeNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

// The platform's application fee settings (both zero unless configured; capped at 10% + A$1).
export function appFeeSettings(env = process.env) {
  return {
    percent: Math.min(nonNegativeNumber(env.URBAN_PAY_APP_FEE_PERCENT), 10),
    fixedCents: Math.round(Math.min(nonNegativeNumber(env.URBAN_PAY_APP_FEE_FIXED_CENTS), 100)),
  };
}

// The application fee in cents for a card sale. Square never lets an application fee exceed
// 90% of a payment (60% below A$8), so it is capped well inside that: at most half the sale.
export function appFeeCents(amountCents, settings = appFeeSettings()) {
  const fee = Math.round((amountCents * settings.percent) / 100) + settings.fixedCents;
  return Math.max(0, Math.min(fee, Math.floor(amountCents / 2)));
}
