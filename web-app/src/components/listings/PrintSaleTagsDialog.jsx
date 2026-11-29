import React, { useState } from 'react';
import { Plus, Printer, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import {
    MAX_TAG_SHEETS,
    TAGS_PER_SHEET,
    blankTagLabels,
    priceTagLabels,
    printTagsAfterDialogCloses,
    saleTagsProblem,
} from '@/utils/printSaleTags';

const QUICK_PRICES = ['Free', '50c', '1', '2', '5', '10', '20'];
let nextRowId = 0;
const newRow = (price = '') => ({ id: (nextRowId += 1), price, count: String(TAGS_PER_SHEET) });
const quickLabel = (price) => (/^\d+$/.test(price) ? `$${price}` : price);
const sheetCount = (tags) => Math.ceil(tags / TAGS_PER_SHEET);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// Printable price tags for a seller's sale: blank ones to write on, or ones with prices printed.
// `children` is the button that opens it.
export default function PrintSaleTagsDialog({ children }) {
    const [open, setOpen] = useState(false);
    const [kind, setKind] = useState('blank');
    const [sheets, setSheets] = useState('1');
    const [rows, setRows] = useState(() => [newRow()]);

    const sheetsNumber = Number(sheets);
    const blankProblem = Number.isInteger(sheetsNumber) && sheetsNumber >= 1 && sheetsNumber <= MAX_TAG_SHEETS
        ? '' : `Choose 1 to ${MAX_TAG_SHEETS} sheets.`;
    const problem = kind === 'blank' ? blankProblem : saleTagsProblem(rows);
    const tagTotal = kind === 'blank'
        ? sheetsNumber * TAGS_PER_SHEET
        : rows.reduce((sum, row) => sum + (Number(row.count) || 0), 0);
    // No price typed yet isn't a mistake, so it gets a hint rather than an error.
    const nothingYet = kind === 'priced' && !rows.some((row) => row.price.trim());

    const updateRow = (id, field) => (e) => setRows((prev) => prev.map((row) => (row.id === id ? { ...row, [field]: e.target.value } : row)));
    const removeRow = (id) => setRows((prev) => prev.filter((row) => row.id !== id));
    // A quick price fills the empty row if there is one, otherwise adds a row.
    const addPrice = (price) => setRows((prev) => {
        const empty = prev.find((row) => !row.price.trim());
        return empty ? prev.map((row) => (row === empty ? { ...row, price } : row)) : [...prev, newRow(price)];
    });

    const handleOpenChange = (next) => {
        if (next) {
            setKind('blank');
            setSheets('1');
            setRows([newRow()]);
        }
        setOpen(next);
    };

    const handlePrint = () => {
        if (problem) {
            toast.error(problem);
            return;
        }
        const labels = kind === 'blank' ? blankTagLabels(sheetsNumber) : priceTagLabels(rows);
        setOpen(false);
        printTagsAfterDialogCloses(labels);
        toast.success('Opening your sale tags to print...');
    };

    const kindOption = (value, title, detail) => (
        <label className={`flex items-start gap-3 p-3 border rounded-lg cursor-pointer transition-colors ${kind === value ? 'border-navy bg-slate-50' : 'border-slate-200 hover:bg-slate-50'}`}>
            <input
                type="radio"
                name="tag-kind"
                value={value}
                checked={kind === value}
                onChange={() => setKind(value)}
                className="w-4 h-4 mt-0.5"
            />
            <span>
                <span className="block font-medium text-slate-700">{title}</span>
                <span className="block text-sm text-slate-600">{detail}</span>
            </span>
        </label>
    );

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogTrigger asChild>{children}</DialogTrigger>
            <DialogContent className="sm:max-w-[440px] max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Print Sale Tags</DialogTitle>
                    <DialogDescription>
                        Old-school price tags for your items, {TAGS_PER_SHEET} to an A4 sheet.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 py-2">
                    <div className="space-y-2">
                        {kindOption('blank', 'Blank tags', 'Write your own prices on them.')}
                        {kindOption('priced', 'Tags with prices', 'Choose the prices to print.')}
                    </div>

                    {kind === 'blank' ? (
                        <div>
                            <Label htmlFor="tag-sheets">How many sheets?</Label>
                            <Input
                                id="tag-sheets"
                                type="number"
                                inputMode="numeric"
                                min={1}
                                max={MAX_TAG_SHEETS}
                                value={sheets}
                                onChange={(e) => setSheets(e.target.value)}
                                className="mt-1.5 w-24"
                            />
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <div>
                                <p className="text-sm font-medium text-slate-700 mb-2">Quick add</p>
                                <div className="flex flex-wrap gap-2">
                                    {QUICK_PRICES.map((price) => (
                                        <Button key={price} type="button" variant="outline" size="sm" onClick={() => addPrice(price)}>
                                            {quickLabel(price)}
                                        </Button>
                                    ))}
                                </div>
                            </div>
                            <div className="space-y-2">
                                <div className="grid grid-cols-[1fr_5rem_2.25rem] gap-2 text-sm font-medium text-slate-700">
                                    <span>Price</span>
                                    <span>Tags</span>
                                </div>
                                {rows.map((row, index) => (
                                    <div key={row.id} className="grid grid-cols-[1fr_5rem_2.25rem] gap-2 items-center">
                                        <Input
                                            aria-label={`Price ${index + 1}`}
                                            value={row.price}
                                            onChange={updateRow(row.id, 'price')}
                                            placeholder="e.g. 5, 2.50 or 50c"
                                        />
                                        <Input
                                            aria-label={`Number of tags for price ${index + 1}`}
                                            type="number"
                                            inputMode="numeric"
                                            min={1}
                                            value={row.count}
                                            onChange={updateRow(row.id, 'count')}
                                        />
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-9 px-2 text-slate-500"
                                            onClick={() => removeRow(row.id)}
                                            aria-label={`Remove price ${index + 1}`}
                                        >
                                            <X className="w-4 h-4" />
                                        </Button>
                                    </div>
                                ))}
                                <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => setRows((prev) => [...prev, newRow()])}>
                                    <Plus className="w-4 h-4" />
                                    Add a price
                                </Button>
                            </div>
                        </div>
                    )}

                    {nothingYet ? (
                        <p className="text-sm text-slate-600">Type a price, or tap one above to add it.</p>
                    ) : problem ? (
                        <p role="alert" className="text-sm text-red-600">{problem}</p>
                    ) : (
                        <p className="text-sm text-slate-600">
                            {plural(tagTotal, 'tag')} on {plural(sheetCount(tagTotal), 'sheet')} of A4. Print at 100% (Actual size), then cut them out.
                        </p>
                    )}
                </div>

                <div className="flex gap-3 justify-end">
                    <Button variant="outline" onClick={() => setOpen(false)}>
                        Cancel
                    </Button>
                    <Button className="bg-navy hover:bg-navy-dark" onClick={handlePrint} disabled={!!problem}>
                        <Printer className="w-4 h-4 mr-2" />
                        Print Tags
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
