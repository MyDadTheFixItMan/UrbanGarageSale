import { rejectionToast } from '@/pages/admin/rejectionToast';

describe('rejectionToast', () => {
  it('only says refunded once Square has finished the refund', () => {
    expect(rejectionToast({ refunded: 10, refundState: 'completed' }).message).toMatch(/^Listing rejected and .*10\.00.* refunded$/);
    expect(rejectionToast({ refunded: 10, refundState: 'started' }).message).toMatch(/a refund of .*10\.00.* started/);
    expect(rejectionToast({ refunded: 10 }).message).toMatch(/started/);
    expect(rejectionToast({ refunded: 10, refundState: 'started' }).warning).toBeNull();
  });

  it('warns when the refund needs doing by hand', () => {
    expect(rejectionToast({ refunded: 0, refundState: 'arranged', manualRefunds: 1 }).warning).toMatch(/Stripe Dashboard/);
    expect(rejectionToast({ refunded: 10, refundState: 'arranged', manualRefunds: 0 }).warning).toMatch(/Square Dashboard/);
    expect(rejectionToast({ refunded: 10, refundState: 'arranged' }).message).toBe('Listing rejected');
  });

  it('mentions a free listing code that can be used again', () => {
    expect(rejectionToast({ refunded: 0, returnedCodes: ['FREE-AAAA-BBBB'] }).message).toMatch(/free listing code can be used again/);
    expect(rejectionToast(undefined)).toEqual({ message: 'Listing rejected', warning: null });
  });
});
