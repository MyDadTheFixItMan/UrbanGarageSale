import React, { useEffect, useState } from 'react';
import { firebase } from '@/api/firebaseClient';
import { usePromotions, PROMO_ROTATE_MS } from '@/lib/usePromotions';
import { Button } from "@/components/ui/button";
import { toast } from 'sonner';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from "@/components/ui/dialog";

// Shown to everyone, signed in or not (App Store rules ask for published contact details).
const SUPPORT_EMAIL = 'support@urbangaragesales.com.au';

export default function Contact() {
    const [promoIndex, setPromoIndex] = useState(0);
    const [formData, setFormData] = useState({
        name: '',
        message: ''
    });
    const [isLoading, setIsLoading] = useState(false);
    const [showSuccessDialog, setShowSuccessDialog] = useState(false);

    useEffect(() => {
        window.scrollTo(0, 0);
    }, []);

    const allPromotions = usePromotions();

    // Add default promotion if none exist
    const promotions = allPromotions.length > 0 ? allPromotions : [
        { id: 'default', message: '🎉 Welcome to Urban Garage Sales! Find amazing deals near you!' }
    ];

    useEffect(() => {
        if (promotions.length === 0) return;

        const interval = setInterval(() => {
            setPromoIndex((prevIndex) => (prevIndex + 1) % promotions.length);
        }, PROMO_ROTATE_MS);

        return () => clearInterval(interval);
    }, [promotions.length]);

    const handleChange = (e) => {
        const { name, value } = e.target;
        setFormData(prev => ({
            ...prev,
            [name]: value
        }));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();

        if (!formData.name || !formData.message) {
            toast.error('Please fill in all fields');
            return;
        }

        setIsLoading(true);
        try {
            await firebase.entities.ContactMessage.create({
                name: formData.name,
                message: formData.message
            });

            setFormData({
                name: '',
                message: ''
            });
            setShowSuccessDialog(true);
        } catch (error) {
            console.error('Error sending message:', error);
            toast.error(error.message || 'Failed to send message. Please try again.');
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="min-h-screen bg-brand-cream overflow-hidden pb-24 md:pb-0">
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
                className="fixed left-0 pointer-events-none watermark-page"
                style={{
                    width: '1200px',
                    height: 'auto',
                    clipPath: 'polygon(0 0, 46% 0, 46% 100%, 0 100%)',
                    top: '35px',
                    zIndex: 5,
                    opacity: 0.35,
                    objectFit: 'contain'
                }}
            />

            {/* Advertising Ribbon */}
            <div className="bg-brand-orange-dark text-white py-3 px-4 text-center shadow-lg fixed top-20 left-0 right-0 z-30 w-full">
                <p className="text-sm sm:text-base font-semibold">
                    {promotions[promoIndex]?.message}
                </p>
            </div>

            {/* Main Content */}
            <section className="max-w-2xl mx-auto px-4 sm:px-6 pt-24 pb-12 relative z-10">
                <div className="bg-white rounded-lg shadow-md p-8">
                    <h1 className="text-4xl font-bold text-navy-dark mb-2">Contact Us</h1>
                    <p className="text-slate-600 mb-4">We'd love to hear from you! Send us a message and we'll reply to the email address on your account.</p>
                    <p className="text-slate-600 mb-8">
                        Or email us at{' '}
                        <a href={`mailto:${SUPPORT_EMAIL}`} className="text-navy font-medium underline break-all">{SUPPORT_EMAIL}</a>
                    </p>

                    <form onSubmit={handleSubmit} className="space-y-6">
                        {/* Name Field */}
                        <div>
                            <label htmlFor="name" className="block text-sm font-medium text-navy-dark mb-2">
                                Your Name
                            </label>
                            <input
                                type="text"
                                id="name"
                                name="name"
                                value={formData.name}
                                onChange={handleChange}
                                placeholder="Enter your full name"
                                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-orange"
                                required
                            />
                        </div>

                        {/* Message Field */}
                        <div>
                            <label htmlFor="message" className="block text-sm font-medium text-navy-dark mb-2">
                                Message
                            </label>
                            <textarea
                                id="message"
                                name="message"
                                value={formData.message}
                                onChange={handleChange}
                                placeholder="Tell us what's on your mind..."
                                rows={6}
                                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-orange resize-none"
                                required
                            />
                        </div>

                        {/* Submit Button */}
                        <Button
                            type="submit"
                            disabled={isLoading}
                            className="w-full bg-brand-orange-dark hover:bg-brand-orange-darker text-white font-medium py-2 px-4 rounded-lg transition-colors"
                        >
                            {isLoading ? 'Sending...' : 'Send Message'}
                        </Button>
                    </form>
                </div>
            </section>

            {/* Success Dialog */}
            <Dialog open={showSuccessDialog} onOpenChange={setShowSuccessDialog}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle className="text-2xl text-green-600">✓ Thank You!</DialogTitle>
                        <DialogDescription className="text-base pt-4">
                            Thank you for contacting us. We typically respond within 48 hours.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="pt-4">
                        <Button
                            onClick={() => setShowSuccessDialog(false)}
                            className="w-full bg-brand-orange-dark hover:bg-brand-orange-darker"
                        >
                            Close
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
