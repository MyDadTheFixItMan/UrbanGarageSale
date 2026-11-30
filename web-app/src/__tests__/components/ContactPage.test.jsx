import React from 'react';
import { render, screen } from '@testing-library/react';

import Contact from '@/pages/Contact';

jest.mock('@/api/firebaseClient', () => ({ firebase: { entities: { ContactMessage: { create: jest.fn() } } } }));
jest.mock('@/lib/usePromotions', () => ({ usePromotions: () => [], PROMO_ROTATE_MS: 10000 }));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

describe('Contact page', () => {
  beforeEach(() => {
    window.scrollTo = jest.fn();
  });

  it('shows the support email to everyone, signed in or not', () => {
    render(<Contact />);
    const link = screen.getByRole('link', { name: 'support@urbangaragesales.com.au' });
    expect(link).toHaveAttribute('href', 'mailto:support@urbangaragesales.com.au');
  });
});
