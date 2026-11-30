import React from 'react';
import { render, screen } from '@testing-library/react';

import AppPaymentDone from '@/pages/AppPaymentDone';

const at = (search) => window.history.pushState({}, '', `/app-payment-done${search}`);

describe('AppPaymentDone', () => {
  it('says the payment went through and to tap Done', () => {
    at('?status=success');
    render(<AppPaymentDone />);
    expect(screen.getByRole('heading', { name: 'Payment received' })).toBeInTheDocument();
    expect(screen.getByText('Tap Done to return to the app.')).toBeInTheDocument();
  });

  it('says the payment was cancelled', () => {
    at('?status=cancel');
    render(<AppPaymentDone />);
    expect(screen.getByRole('heading', { name: 'Payment cancelled' })).toBeInTheDocument();
  });

  it('never claims a payment without the success status', () => {
    at('?status=whatever');
    render(<AppPaymentDone />);
    expect(screen.queryByText('Payment received')).not.toBeInTheDocument();
  });
});
