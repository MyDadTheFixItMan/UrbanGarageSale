import { formatAud } from '@/lib/format';

/**
 * What the admin is told after rejecting a listing (rejectListing's result). A Square refund is
 * only called done once Square has finished it; until then it has been started. A refund that
 * needs doing by hand (a fee paid through Stripe, or one Square refused) comes with a warning.
 * @param {{ refunded?: number, refundState?: string, manualRefunds?: number, returnedCodes?: string[] } | undefined} result
 * @returns {{ message: string, warning: string | null }}
 */
export function rejectionToast(result) {
    let message = 'Listing rejected';
    let warning = null;
    if (result?.refundState === 'arranged') {
        message = 'Listing rejected';
        warning = result?.manualRefunds
            ? 'The listing fee was paid through Stripe: refund it by hand in the Stripe Dashboard (details are in your email).'
            : "Square couldn't refund the listing fee: refund it by hand in the Square Dashboard (details are in your email).";
    } else if (result?.refunded) {
        const amount = formatAud(result.refunded, { withCode: true });
        message = result.refundState === 'completed'
            ? `Listing rejected and ${amount} refunded`
            : `Listing rejected and a refund of ${amount} started`;
    } else if (result?.returnedCodes?.length) {
        message = 'Listing rejected. Their free listing code can be used again.';
    }
    return { message, warning };
}
