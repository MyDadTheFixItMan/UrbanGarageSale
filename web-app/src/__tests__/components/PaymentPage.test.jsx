import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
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

  it('says so when the server says the payment was refunded', async () => {
    firebase.functions.invoke.mockResolvedValue({ success: false, message: "This listing can't be paid for any more, so your payment is being refunded." });
    openPayment('?id=sale-1&paid=1');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/being refunded/)));
    expect(screen.queryByText('Payment Successful!')).not.toBeInTheDocument();
    expect(firebase.functions.invoke).toHaveBeenCalledTimes(1);
  });

  describe('when Square has not confirmed the payment yet', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const advance = async (ms) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };

    it('asks again after a short wait and shows success once it is confirmed', async () => {
      firebase.functions.invoke
        .mockResolvedValueOnce({ success: false, pending: true, message: 'Payment not completed' })
        .mockResolvedValueOnce({ success: true });
      openPayment('?id=sale-1&paid=1');

      await advance(2000);
      expect(await screen.findByText('Payment Successful!')).toBeInTheDocument();
      expect(firebase.functions.invoke).toHaveBeenCalledTimes(2);
      expect(firebase.functions.invoke).toHaveBeenLastCalledWith('verifyListingPayment', { saleId: 'sale-1' });
    });

    it('after three tries says it is still confirming, with no pay button', async () => {
      firebase.functions.invoke.mockResolvedValue({ success: false, pending: true, message: 'Payment not completed' });
      openPayment('?id=sale-1&paid=1');

      await advance(2000);
      await advance(4000);
      expect(await screen.findByText("We're still confirming your payment. Check My Listings shortly.")).toBeInTheDocument();
      expect(firebase.functions.invoke).toHaveBeenCalledTimes(3);
      expect(screen.queryByRole('button', { name: /Pay / })).not.toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();
      await advance(10000);
      expect(firebase.functions.invoke).toHaveBeenCalledTimes(3);
    });
  });

  it("doesn't offer to pay again when coming back from an earlier Stripe payment", async () => {
    openPayment('?id=sale-1&session_id=cs_test_123');
    expect(await screen.findByText(
      "We're checking an earlier payment. Please contact us at admin@urbangaragesales.com.au before paying again.",
    )).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay / })).not.toBeInTheDocument();
    expect(firebase.functions.invoke).not.toHaveBeenCalled();
  });
});
