import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('@/utils/printSaleTags', () => ({
  ...jest.requireActual('@/utils/printSaleTags'),
  printTagsAfterDialogCloses: jest.fn(),
}));

import PrintSaleTagsDialog from '@/components/listings/PrintSaleTagsDialog';
import { printTagsAfterDialogCloses } from '@/utils/printSaleTags';

const openDialog = async () => {
  render(<PrintSaleTagsDialog><button type="button">Tags</button></PrintSaleTagsDialog>);
  await userEvent.click(screen.getByRole('button', { name: 'Tags' }));
};

describe('PrintSaleTagsDialog', () => {
  beforeEach(() => printTagsAfterDialogCloses.mockClear());

  it('prints a sheet of blank tags by default', async () => {
    await openDialog();
    expect(screen.getByText(/12 tags on 1 sheet of A4/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Print Tags' }));
    expect(printTagsAfterDialogCloses).toHaveBeenCalledWith(Array(12).fill(null));
  });

  it('prints as many sheets of blank tags as asked for', async () => {
    await openDialog();
    const sheets = screen.getByLabelText('How many sheets?');
    await userEvent.clear(sheets);
    await userEvent.type(sheets, '2');
    await userEvent.click(screen.getByRole('button', { name: 'Print Tags' }));
    expect(printTagsAfterDialogCloses).toHaveBeenCalledWith(Array(24).fill(null));
  });

  it('prints the prices and counts entered', async () => {
    await openDialog();
    await userEvent.click(screen.getByLabelText(/Tags with prices/));
    expect(screen.getByRole('button', { name: 'Print Tags' })).toBeDisabled();

    await userEvent.type(screen.getByLabelText('Price 1'), '2.50');
    const count = screen.getByLabelText('Number of tags for price 1');
    await userEvent.clear(count);
    await userEvent.type(count, '2');
    await userEvent.click(screen.getByRole('button', { name: '50c' }));
    const secondCount = screen.getByLabelText('Number of tags for price 2');
    await userEvent.clear(secondCount);
    await userEvent.type(secondCount, '1');

    expect(screen.getByText(/3 tags on 1 sheet of A4/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Print Tags' }));
    expect(printTagsAfterDialogCloses).toHaveBeenCalledWith(['$2.50', '$2.50', '50c']);
  });

  it('fills the empty row with a quick price', async () => {
    await openDialog();
    await userEvent.click(screen.getByLabelText(/Tags with prices/));
    await userEvent.click(screen.getByRole('button', { name: '$5' }));
    expect(screen.getByLabelText('Price 1')).toHaveValue('5');
    expect(screen.queryByLabelText('Price 2')).not.toBeInTheDocument();
  });

  it('explains a price it cannot read and will not print it', async () => {
    await openDialog();
    await userEvent.click(screen.getByLabelText(/Tags with prices/));
    await userEvent.type(screen.getByLabelText('Price 1'), 'heaps');
    expect(screen.getByRole('alert')).toHaveTextContent('"heaps" isn\'t a price.');
    expect(screen.getByRole('button', { name: 'Print Tags' })).toBeDisabled();
  });

  it('removes a price', async () => {
    await openDialog();
    await userEvent.click(screen.getByLabelText(/Tags with prices/));
    await userEvent.click(screen.getByRole('button', { name: 'Add a price' }));
    expect(screen.getByLabelText('Price 2')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove price 2' }));
    expect(screen.queryByLabelText('Price 2')).not.toBeInTheDocument();
  });
});
