import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import ProfileListingCard from '@/pages/profile/ProfileListingCard';
import { paidListingsHidden } from '@/lib/nativeApp';

jest.mock('@/lib/nativeApp', () => ({ paidListingsHidden: jest.fn(() => false) }));

const listing = (overrides) => ({
  id: 'sale-1', title: 'Moving sale', address: '25 Moorabool Street', suburb: 'Geelong', start_date: '2026-11-07', ...overrides,
});

const renderCard = (overrides) => render(
  <MemoryRouter>
    <ProfileListingCard listing={listing(overrides)} onDelete={() => {}} onPrint={() => {}} />
  </MemoryRouter>
);

describe('ProfileListingCard', () => {
  it('tells the seller why their listing was rejected', () => {
    renderCard({ status: 'rejected', rejection_reason: 'Please remove the price list photo' });
    expect(screen.getByText('Rejected')).toBeInTheDocument();
    expect(screen.getByText('Please remove the price list photo')).toBeInTheDocument();
  });

  it('shows no rejection reason on other listings', () => {
    renderCard({ status: 'active', rejection_reason: 'Old reason' });
    expect(screen.queryByText('Old reason')).not.toBeInTheDocument();
  });

  it('offers sale tags for a live listing', () => {
    renderCard({ status: 'active' });
    expect(screen.getByRole('button', { name: 'Print sale tags' })).toBeInTheDocument();
  });

  it('offers no sale tags for a listing that is not live', () => {
    renderCard({ status: 'draft' });
    expect(screen.queryByRole('button', { name: 'Print sale tags' })).not.toBeInTheDocument();
  });

  it('offers to pay for an unpaid draft', () => {
    renderCard({ status: 'draft', payment_status: 'pending' });
    expect(screen.getByRole('button', { name: /^Pay / })).toBeInTheDocument();
  });

  it("offers a free listing code instead of paying in the iPhone app when the owner's switch is on", () => {
    paidListingsHidden.mockReturnValue(true);
    renderCard({ status: 'draft', payment_status: 'pending' });
    expect(screen.queryByRole('button', { name: /^Pay / })).not.toBeInTheDocument();
    const useCode = screen.getByRole('button', { name: 'Use a code' });
    expect(useCode.closest('a')).toHaveAttribute('href', '/Payment?id=sale-1');
    paidListingsHidden.mockReturnValue(false);
  });

  it('prints the sale poster from a labelled button', () => {
    const onPrint = jest.fn();
    render(
      <MemoryRouter>
        <ProfileListingCard listing={listing({ status: 'active' })} onDelete={() => {}} onPrint={onPrint} />
      </MemoryRouter>
    );
    screen.getByRole('button', { name: 'Print sale poster' }).click();
    expect(onPrint).toHaveBeenCalledWith(expect.objectContaining({ id: 'sale-1' }));
  });
});
