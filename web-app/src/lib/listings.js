// The listing data model shared by the pages and the Firebase layer. firestore.rules and the
// Cloud Functions use the same values.
//
// Field naming: listings (garageSales), payments, users and savedListings use snake_case
// (user_id, garage_sale_id, created_at). Urban Pay's sales, sellerStats and saleStats use
// camelCase (sellerId, garageSaleId, createdAt) because the mobile app and API read them that
// way. New fields follow the convention of the collection they are added to.
import { format } from 'date-fns';

export const LISTING_STATUS = Object.freeze({
    DRAFT: 'draft',
    PENDING_PAYMENT: 'pending_payment',
    PENDING_APPROVAL: 'pending_approval',
    ACTIVE: 'active',
    COMPLETED: 'completed',
    REJECTED: 'rejected',
});

export const PAYMENT_STATUS = Object.freeze({
    PENDING: 'pending',
    PAID: 'paid',
    COMPLETED: 'completed',
    FREE: 'free',
    REFUNDED: 'refunded',
});

const PAID_STATUSES = [PAYMENT_STATUS.PAID, PAYMENT_STATUS.COMPLETED, PAYMENT_STATUS.FREE];

export const isPaid = (paymentStatus) => PAID_STATUSES.includes(paymentStatus);

// Approved, or paid and awaiting approval.
export const isLiveStatus = (listing) =>
    listing.status === LISTING_STATUS.ACTIVE || listing.status === LISTING_STATUS.PENDING_APPROVAL;

export const isUnpaidDraft = (listing) =>
    listing.status === LISTING_STATUS.DRAFT || listing.status === LISTING_STATUS.PENDING_PAYMENT;

// Only approved sales that haven't finished can be saved to favourites. The status is also checked
// by firestore.rules; the date covers finished sales the nightly job hasn't marked completed yet.
export const canBeSaved = (listing, today = format(new Date(), 'yyyy-MM-dd')) =>
    listing.status === LISTING_STATUS.ACTIVE && (!listing.end_date || listing.end_date >= today);

// The same sales can be shared: visitors who open a shared link can only see approved sales, and a
// finished one is no use to them.
export const canBeShared = (listing, today) => canBeSaved(listing, today);

// Finished: marked completed, or its last day has passed and the nightly job hasn't marked it yet.
export const hasFinished = (listing, today = format(new Date(), 'yyyy-MM-dd')) =>
    listing.status === LISTING_STATUS.COMPLETED || Boolean(listing.end_date && listing.end_date < today);

// Mirrors isPaidOrApproved() in firestore.rules.
// Whether the sale's street address and exact pin are known here: always for the seller and
// admins, and for other signed-in users from 5am on the sale's first day. Until then listings
// carry the suburb and an approximate pin only (approximate_location).
export const hasStreetAddress = (listing) => Boolean(listing?.address) && !listing.approximate_location;

// When the street address is shown, e.g. "5am Saturday 5 December" (5am on the first day, the
// sale's own local time), or null without a start date.
export function addressShownFrom(listing) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(listing?.start_date ?? ''));
  if (!match) return null;
  return `5am ${format(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])), 'EEEE d MMMM')}`;
}

export const isPaidOrApproved = (listing) => isLiveStatus(listing) || isPaid(listing.payment_status);

// The image to show for a listing in lists and on the map: the cover photo's thumbnail when
// there is one, otherwise the full-size cover photo.
export const coverImage = (listing) => listing?.thumbnails?.[0] || listing?.photos?.[0] || null;

export const SALE_TYPE_LABELS = Object.freeze({
    garage_sale: 'Garage Sale',
    yard_sale: 'Yard Sale',
    estate_sale: 'Estate Sale',
    moving_sale: 'Moving Sale',
    multi_family: 'Multi-Family',
    clearing_sale: 'Clearing Sale',
    auction: 'Auction',
    street_sale: 'Street Sale',
    church_sale: 'Church Sale',
    car_boot_sale: 'Car Boot Sale',
    deceased_estate: 'Deceased Estate',
});
