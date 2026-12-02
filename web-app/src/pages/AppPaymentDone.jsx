import React from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';

// Where the Square checkout lands when it was opened from the iPhone app (createListingCheckout
// with app: true). The checkout runs in a Safari sheet over the app, where the seller isn't signed
// in, so this page needs no sign-in and checks nothing: the Square webhook records the payment,
// and the app refreshes My Listings when the seller taps Done. Square only comes here after a
// payment; ?status=cancel is kept for links from before. Not in search results (lib/seo/site.js).
export default function AppPaymentDone() {
    const paid = new URLSearchParams(window.location.search).get('status') === 'success';
    const Icon = paid ? CheckCircle2 : XCircle;

    return (
        <main className="min-h-screen bg-brand-cream flex items-center justify-center p-6">
            <div className="bg-white rounded-lg shadow-md p-8 max-w-sm w-full text-center">
                <img src="/logo-mark.webp" alt="Urban Garage Sales" width="78" height="80" className="mx-auto mb-4" />
                <Icon className={`w-12 h-12 mx-auto mb-3 ${paid ? 'text-green-600' : 'text-slate-400'}`} aria-hidden="true" />
                <h1 className="text-2xl font-bold text-navy-dark mb-2">
                    {paid ? 'Payment received' : 'Payment cancelled'}
                </h1>
                <p className="text-slate-600">Tap Done to return to the app.</p>
            </div>
        </main>
    );
}
