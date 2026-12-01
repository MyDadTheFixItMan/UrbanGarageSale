import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { firebase } from '@/api/firebaseClient';
import { toast } from 'sonner';
import Payment from '@/pages/Payment';
import { isNativeApp, openCheckout, paidListingsHidden } from '@/lib/nativeApp';

jest.mock('@/api/firebaseClient', () => ({
  firebase: {
    auth: { isAuthenticated: jest.fn(), me: jest.fn() },
    entities: {
      GarageSale: { filter: jest.fn() },
      FreeListingCode: { redeem: jest.fn() },
    },
    functions: { invoke: jest.fn() },
    firestore: { collection: () => ({ getDocs: async () => [] }) },
  },
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('@/lib/nativeApp', () => ({ paidListingsHidden: jest.fn(() => false), openCheckout: jest.fn(), isNativeApp: jest.fn(() => false) }));

const sale = { id: 'sale-1', user_id: 'seller', title: 'Big sale', status: 'pending_payment', payment_status: 'pending' };

function openPayment(search) {
  window.history.pushState({}, '', `/Payment${search}`);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Payment />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  firebase.auth.isAuthenticated.mockResolvedValue(true);
  firebase.auth.me.mockResolvedValue({ id: 'seller' });
  firebase.entities.GarageSale.filter.mockResolvedValue([sale]);
  isNativeApp.mockReturnValue(false);
  paidListingsHidden.mockReturnValue(false);
});

describe('paying on the Payment page', () => {
  it('starts a Square checkout for the listing on the website', async () => {
    firebase.functions.invoke.mockResolvedValue({ url: 'https://square.link/u/x' });
    openCheckout.mockResolvedValue('redirected');
    openPayment('?id=sale-1');

    await userEvent.click(await screen.findByRole('button', { name: /Pay .* by card/ }));

    await waitFor(() => expect(openCheckout).toHaveBeenCalledWith('https://square.link/u/x'));
    expect(firebase.functions.invoke).toHaveBeenCalledWith('createListingCheckout', { saleId: 'sale-1' });
    expect(firebase.functions.invoke).not.toHaveBeenCalledWith('verifyListingPayment', expect.anything());
  });

  it('tells the server the checkout is from the iPhone app', async () => {
    isNativeApp.mockReturnValue(true);
    firebase.functions.invoke.mockResolvedValue({ url: 'https://square.link/u/x' });
    openCheckout.mockResolvedValue('closed');
    openPayment('?id=sale-1');

    await userEvent.click(await screen.findByRole('button', { name: /Pay .* by card/ }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/shows as paid in My Listings/)));
    expect(firebase.functions.invoke).toHaveBeenCalledWith('createListingCheckout', { saleId: 'sale-1', app: true });
  });

  it('has no pay button when paid listings are hidden in the iPhone app', async () => {
    paidListingsHidden.mockReturnValue(true);
    openPayment('?id=sale-1');
    expect(await screen.findByText('Use a free listing code to publish this listing.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay / })).not.toBeInTheDocument();
  });
});

describe('coming back from the Square checkout', () => {
  it('asks the server to check the payment, sending only the listing', async () => {
    firebase.functions.invoke.mockResolvedValue({ success: true });
    openPayment('?id=sale-1&paid=1&orderId=forged&transactionId=forged');

    expect(await screen.findByText('Payment Successful!')).toBeInTheDocument();
    expect(firebase.functions.invoke).toHaveBeenCalledWith('verifyListingPayment', { saleId: 'sale-1' });
  });

  it("says so when the server couldn't find a payment", async () => {
    firebase.functions.invoke.mockResolvedValue({ success: false, message: 'Payment not completed' });
    openPayment('?id=sale-1&paid=1');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Payment verification failed: Payment not completed'));
    expect(screen.queryByText('Payment Successful!')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Pay .* by card/ })).toBeInTheDocument();
  });

  it("doesn't check anything without the return marker", async () => {
    openPayment('?id=sale-1&session_id=cs_test_123');
    await screen.findByRole('button', { name: /Pay .* by card/ });
    expect(firebase.functions.invoke).not.toHaveBeenCalled();
  });
});
