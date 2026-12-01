import React, { useState, useEffect } from 'react';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { firebase } from '@/api/firebaseClient';
import { Link, useNavigate } from 'react-router-dom';
import { createPageUrl } from '../utils';
import { formatAud } from '@/lib/format';
import { LISTING_FEE_AUD } from '@/lib/pricing';
import { Check, Loader2, ArrowLeft, AlertCircle } from 'lucide-react';
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { PROMO_ROTATE_MS } from '@/lib/usePromotions';
import { isNativeApp, openCheckout, paidListingsHidden } from '@/lib/nativeApp';
import { SUPPORT_EMAIL } from '@/lib/business';

// Coming back from the checkout, Square may not have finished the payment yet, so the page asks
// the server again after these waits (about 6 seconds in all) before saying it's still confirming.
export const VERIFY_RETRY_DELAYS_MS = [2000, 4000];
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export default function Payment() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const urlParams = new URLSearchParams(window.location.search);
    const saleId = urlParams.get('id');
    // Set by the Square checkout's return address (functions checkoutRedirectUrl). It only says to
    // check the payment: the server asks Square, so nothing here is trusted.
    const returnedFromCheckout = urlParams.get('paid') === '1';
    // Stripe Checkout (before the move to Square) came back with session_id. That payment can't be
    // checked here any more, so don't offer to pay again.
    const earlierPaymentReturn = !returnedFromCheckout && urlParams.has('session_id');

    const [sale, setSale] = useState(null);
    const [loading, setLoading] = useState(true);
    const [processingPayment, setProcessingPayment] = useState(false);
    const [paymentSuccess, setPaymentSuccess] = useState(false);
    const [promoIndex, setPromoIndex] = useState(0);
    // A free listing code publishes the listing instead of paying.
    const [freeCode, setFreeCode] = useState('');
    const [usingCode, setUsingCode] = useState(false);
    const [usedCode, setUsedCode] = useState(false);
    // Back from the checkout but Square hasn't confirmed the payment yet.
    const [stillConfirming, setStillConfirming] = useState(false);
    // The owner's switch for the iPhone app (lib/nativeApp.js): no buying there, codes still work.
    const payHidden = paidListingsHidden();

    const { data: allPromotions = [] } = useQuery({
        queryKey: ['allPromotions'],
        queryFn: async () => {
            try {
                return await firebase.firestore.collection('promotions').getDocs('sequence', 'asc');
            } catch (error) {
                console.error('Error fetching promotions:', error);
                return [];
            }
        },
        staleTime: 1000 * 60 * 5,
    });

    // Rotate promotional messages every 10 seconds
    useEffect(() => {
        if (allPromotions.length === 0) return;
        const interval = setInterval(() => {
            setPromoIndex((prevIndex) => (prevIndex + 1) % allPromotions.length);
        }, PROMO_ROTATE_MS);
        return () => clearInterval(interval);
    }, [allPromotions.length]);

    const handleCheckout = async () => {
        if (payHidden) return;
        if (!saleId) {
            toast.error('Sale ID is missing');
            return;
        }
        
        setProcessingPayment(true);
        try {
            const result = await firebase.functions.invoke('createListingCheckout', {
                saleId: saleId,
                // In the iPhone app the checkout returns to a page that needs no sign-in (AppPaymentDone).
                ...(isNativeApp() ? { app: true } : {}),
            });

            if (result?.url) {
                // In the iPhone app the checkout opens over the app. Once it's closed, the Square
                // webhook has marked the listing paid (or not), so show My Listings with fresh data.
                if (await openCheckout(result.url) === 'closed') {
                    setProcessingPayment(false);
                    await queryClient.invalidateQueries({ queryKey: ['userListings'] });
                    toast.success('Your listing shows as paid in My Listings once the payment goes through.');
                    navigate(createPageUrl('Profile'));
                }
            } else {
                throw new Error('No checkout URL returned from server');
            }
        } catch (error) {
            console.error('Checkout error:', error);
            toast.error('Failed to start payment: ' + error.message);
            setProcessingPayment(false);
        }
    };

    const handleUseCode = async () => {
        if (!freeCode.trim()) {
            toast.error('Please enter your free listing code');
            return;
        }
        setUsingCode(true);
        try {
            await firebase.entities.FreeListingCode.redeem(saleId, freeCode);
            await queryClient.invalidateQueries({ queryKey: ['admin'] });
            await queryClient.invalidateQueries({ queryKey: ['userListings'] });
            setUsedCode(true);
            setPaymentSuccess(true);
            toast.success('Free listing code used! Your listing is pending approval.');
        } catch (error) {
            console.error('Free listing code error:', error);
            toast.error(error.message);
        } finally {
            setUsingCode(false);
        }
    };

    useEffect(() => {
        const init = async () => {
            try {
                const authenticated = await firebase.auth.isAuthenticated();
                if (!authenticated) {
                    window.location.href = '/login';
                    return;
                }

                const userData = await firebase.auth.me();

                if (saleId) {
                    try {
                        const sales = await firebase.entities.GarageSale.filter({ id: saleId });
                        if (sales[0] && sales[0].user_id === userData.id) {
                            setSale(sales[0]);
                        }
                    } catch (error) {
                        console.error('Error fetching sale:', error);
                    }
                }

                // Back from the Square checkout: the server checks the payment with Square.
                if (returnedFromCheckout && saleId) {
                    setProcessingPayment(true);
                    try {
                        // The server checks the payment with Square, records it and marks the
                        // listing paid; the browser is not trusted to do either. `pending` means
                        // nothing paid was found yet, so ask again after a short wait.
                        let result = await firebase.functions.invoke('verifyListingPayment', { saleId });
                        for (const delay of VERIFY_RETRY_DELAYS_MS) {
                            if (result?.success || !result?.pending) break;
                            await wait(delay);
                            result = await firebase.functions.invoke('verifyListingPayment', { saleId });
                        }

                        if (result?.success) {
                            setPaymentSuccess(true);
                            // Invalidate queries to refresh data in admin dashboard
                            await queryClient.invalidateQueries({ queryKey: ['admin'] });
                            await queryClient.invalidateQueries({ queryKey: ['userListings'] });
                            toast.success('Payment successful! Your listing is pending approval.');
                        } else if (result?.pending) {
                            setStillConfirming(true);
                        } else {
                            toast.error('Payment verification failed: ' + (result?.message || 'Unknown error'));
                        }
                    } catch (error) {
                        console.error('Payment verification error:', error);
                        toast.error('Failed to verify payment: ' + error.message);
                    } finally {
                        setProcessingPayment(false);
                    }
                }

                setLoading(false);
            } catch (error) {
                console.error('Payment page init error:', error);
                toast.error('An error occurred');
                setLoading(false);
            }
        };
        init();
    }, [returnedFromCheckout, saleId, queryClient]);

    // Instead of the pay button: a payment that may already be on its way.
    let paymentNotice = null;
    if (stillConfirming) paymentNotice = "We're still confirming your payment. Check My Listings shortly.";
    else if (earlierPaymentReturn) paymentNotice = `We're checking an earlier payment. Please contact us at ${SUPPORT_EMAIL} before paying again.`;

    if (loading || processingPayment) {
        return (
            <div className="min-h-screen flex flex-col items-center justify-center gap-4">
                <Loader2 className="w-8 h-8 animate-spin text-navy" />
                <p className="text-slate-600">
                    {processingPayment ? 'Verifying your payment...' : 'Loading...'}
                </p>
            </div>
        );
    }

    if (paymentSuccess) {
        return (
            <div className="bg-brand-cream min-h-screen flex flex-col overflow-hidden pb-24 md:pb-0">
                {/* Watermark */}
                <style>{`
                    @media (min-width: 768px) {
                        .watermark-page {
                            top: -90px !important;
                        }
                    }
                `}</style>
                <img
                    src="/logo-web.webp"
                    alt=""
                    className="fixed left-0 top-0 z-5 opacity-35 watermark-page"
                    style={{
                        width: '1200px',
                        height: 'auto',
                        clipPath: 'polygon(0 0, 46% 0, 46% 100%, 0 100%)',
                        top: '35px',
                        pointerEvents: 'none'
                    }}
                />

                {/* Advertising Ribbon */}
                {allPromotions.length > 0 && (
                    <div className="bg-brand-orange-dark text-white py-3 px-4 text-center shadow-lg fixed top-20 left-0 right-0 z-30 w-full">
                        <p className="text-sm sm:text-base font-semibold">
                            {allPromotions[promoIndex]?.message}
                        </p>
                    </div>
                )}

                <div className="flex-1 flex items-center justify-center p-4 pt-32 md:pt-4 relative z-10">
                    <Card className="max-w-md w-full border-green-200 bg-green-50">
                        <CardHeader className="text-center pb-4">
                            <div className="w-16 h-16 bg-green-500 rounded-full flex items-center justify-center mx-auto mb-4">
                                <Check className="w-8 h-8 text-white" />
                            </div>
                            <CardTitle className="text-2xl text-green-900">{usedCode ? 'Free Listing Code Used!' : 'Payment Successful!'}</CardTitle>
                            <CardDescription className="text-green-700">
                                Your listing has been submitted for review
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <Alert className="border-green-200 bg-white">
                                <AlertCircle className="w-4 h-4 text-green-600" />
                                <AlertDescription className="text-green-900">
                                    Your listing is pending approval. You'll receive an email once it's live.
                                </AlertDescription>
                            </Alert>

                            <div className="flex flex-col gap-3">
                                <Link to={createPageUrl('Profile')} className="w-full">
                                    <Button variant="outline" className="w-full">
                                        View My Listings
                                    </Button>
                                </Link>
                                <Link to={createPageUrl('Home')} className="w-full">
                                    <Button className="w-full bg-navy hover:bg-navy-dark">
                                        Back to Home
                                    </Button>
                                </Link>
                            </div>
                        </CardContent>
                    </Card>
                </div>
            </div>
        );
    }

    // Not back from the checkout (or not paid yet): show the payment page
    return (
        <div className="bg-brand-cream min-h-screen flex flex-col overflow-hidden pb-24 md:pb-0">
            {/* Watermark */}
            <style>{`
                @media (min-width: 768px) {
                    .watermark-page {
                        top: -90px !important;
                    }
                }
            `}</style>
            <img
                src="/logo-web.webp"
                alt=""
                className="fixed left-0 top-0 z-5 opacity-35 watermark-page"
                style={{
                    width: '1200px',
                    height: 'auto',
                    clipPath: 'polygon(0 0, 46% 0, 46% 100%, 0 100%)',
                    top: '35px',
                    pointerEvents: 'none'
                }}
            />

            {/* Advertising Ribbon */}
            {allPromotions.length > 0 && (
                <div className="bg-brand-orange-dark text-white py-3 px-4 text-center shadow-lg fixed top-20 left-0 right-0 z-30 w-full">
                    <p className="text-sm sm:text-base font-semibold">
                        {allPromotions[promoIndex]?.message}
                    </p>
                </div>
            )}
            
            <div className="flex-1 flex items-center justify-center p-4 pt-32 md:pt-4 relative z-10">
                <Card className="max-w-2xl w-full">
                    <CardHeader className="text-center">
                        <CardTitle>{payHidden ? 'Publish Listing' : 'Listing Fee Payment'}</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <Alert variant={sale ? 'default' : 'destructive'}>
                            <AlertCircle className="w-4 h-4" />
                            <AlertDescription>
                                {paymentNotice
                                    ? paymentNotice
                                    : !sale
                                    ? `We couldn't find this listing. Go back to My Listings and press ${payHidden ? 'Use a code' : 'Pay'} on the listing.`
                                    : payHidden
                                        ? 'Use a free listing code to publish this listing.'
                                        : 'Complete payment for your listing to get it approved.'}
                            </AlertDescription>
                        </Alert>

                        {!payHidden && !paymentNotice && (
                            <div className="bg-slate-100 rounded-lg p-4 text-center">
                                <p className="text-sm text-slate-600 mb-2">Listing Fee</p>
                                <p className="text-3xl font-bold text-navy">{formatAud(LISTING_FEE_AUD, { withCode: true })}</p>
                                <p className="text-xs text-slate-500 mt-2">One-time fee to list your garage sale, including GST</p>
                            </div>
                        )}

                        <div className="flex flex-col gap-3">
                            {sale && !payHidden && !paymentNotice && (
                                <Button
                                    onClick={handleCheckout}
                                    disabled={processingPayment}
                                    className="w-full bg-navy hover:bg-navy-dark"
                                >
                                    {processingPayment && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                                    {processingPayment ? 'Processing...' : `Pay ${formatAud(LISTING_FEE_AUD, { withCode: true })} by card`}
                                </Button>
                            )}
                            {sale && (
                                <div className="border-t border-slate-200 pt-4 space-y-2">
                                    <label htmlFor="free-listing-code" className="block text-sm font-medium text-slate-700">
                                        Have a free listing code?
                                    </label>
                                    <div className="flex gap-2">
                                        <Input
                                            id="free-listing-code"
                                            value={freeCode}
                                            onChange={(e) => setFreeCode(e.target.value)}
                                            placeholder="FREE-XXXX-XXXX"
                                            autoComplete="off"
                                            autoCapitalize="characters"
                                            spellCheck={false}
                                            className="flex-1 uppercase"
                                        />
                                        <Button
                                            type="button"
                                            variant="outline"
                                            onClick={handleUseCode}
                                            disabled={usingCode || processingPayment}
                                        >
                                            {usingCode && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                                            Use code
                                        </Button>
                                    </div>
                                </div>
                            )}
                            <Link to={createPageUrl('Profile')}>
                                <Button variant="outline" className="w-full">
                                    <ArrowLeft className="w-4 h-4 mr-2" />
                                    Back to My Listings
                                </Button>
                            </Link>
                        </div>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}