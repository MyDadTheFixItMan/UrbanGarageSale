import {
  MAX_TAGS,
  TAGS_PER_SHEET,
  blankTagLabels,
  buildSaleTagsHtml,
  formatTagPrice,
  parseTagPrice,
  priceTagLabels,
  saleTagsProblem,
  tagPriceSize,
} from '@/utils/printSaleTags';

describe('parseTagPrice', () => {
  it.each([
    ['5', 500],
    ['$5', 500],
    [' $ 5 ', 500],
    ['2.50', 250],
    ['2.5', 250],
    ['.5', 50],
    ['$1,000', 100000],
    ['50c', 50],
    ['50 cents', 50],
    ['50¢', 50],
    ['Free', 0],
    ['FREE', 0],
  ])('reads %p as %p cents', (text, cents) => {
    expect(parseTagPrice(text)).toBe(cents);
  });

  it.each(['', 'abc', '0', '0c', '-5', '2.555', '5 dollars', '1000c', '10000', '<b>5</b>'])(
    'rejects %p',
    (text) => {
      expect(parseTagPrice(text)).toBeNull();
    },
  );
});

describe('formatTagPrice', () => {
  it.each([
    [0, 'FREE'],
    [50, '50c'],
    [100, '$1'],
    [500, '$5'],
    [250, '$2.50'],
    [1205, '$12.05'],
    [100000, '$1,000'],
    [999999, '$9,999.99'],
  ])('shows %p cents as %p', (cents, label) => {
    expect(formatTagPrice(cents)).toBe(label);
  });
});

describe('saleTagsProblem', () => {
  it('accepts good prices and counts', () => {
    expect(saleTagsProblem([{ price: '5', count: '12' }, { price: '50c', count: '3' }])).toBe('');
  });

  it('needs a price', () => {
    expect(saleTagsProblem([])).toMatch(/at least one price/);
    expect(saleTagsProblem([{ price: ' ', count: '12' }])).toMatch(/Enter a price/);
  });

  it('names a price it cannot read', () => {
    expect(saleTagsProblem([{ price: 'heaps', count: '1' }])).toBe('"heaps" isn\'t a price. Try 5, 2.50 or 50c.');
  });

  it('needs a whole number of tags', () => {
    expect(saleTagsProblem([{ price: '5', count: '0' }])).toMatch(/at least 1 tag/);
    expect(saleTagsProblem([{ price: '5', count: '1.5' }])).toMatch(/at least 1 tag/);
    expect(saleTagsProblem([{ price: '5', count: '' }])).toMatch(/at least 1 tag/);
  });

  it('caps the total number of tags', () => {
    expect(saleTagsProblem([{ price: '5', count: String(MAX_TAGS) }])).toBe('');
    expect(saleTagsProblem([{ price: '5', count: String(MAX_TAGS) }, { price: '2', count: '1' }])).toMatch(/up to 120/);
  });
});

describe('tag labels', () => {
  it('repeats each price for its count, in order', () => {
    expect(priceTagLabels([{ price: '2', count: '2' }, { price: '50c', count: '1' }])).toEqual(['$2', '$2', '50c']);
  });

  it('gives whole sheets of blank tags', () => {
    expect(blankTagLabels(2)).toEqual(Array(TAGS_PER_SHEET * 2).fill(null));
  });

  it('shrinks long prices to fit the tag', () => {
    expect(tagPriceSize('$5')).toBe(17);
    expect(tagPriceSize('$9,999.99')).toBeLessThan(11);
  });
});

describe('buildSaleTagsHtml', () => {
  const options = { logoUrl: 'https://example.test/logo-header.webp', fontsUrl: 'https://example.test/fonts' };
  const count = (html, text) => html.split(text).length - 1;

  it('puts 12 tags on each sheet', () => {
    const html = buildSaleTagsHtml(Array(13).fill('$5'), options);
    expect(count(html, '<div class="sheet">')).toBe(2);
    expect(count(html, '<div class="tag">')).toBe(13);
  });

  it('shows the logo and price on priced tags', () => {
    const html = buildSaleTagsHtml(['$2.50'], options);
    expect(html).toContain('src="https://example.test/logo-header.webp"');
    expect(html).toContain('>$2.50</div>');
    expect(html).not.toContain('class="tag-blank"');
  });

  it('leaves a line to write the price on blank tags', () => {
    const html = buildSaleTagsHtml([null], options);
    expect(html).toContain('class="tag-blank"');
    expect(html).not.toContain('class="tag-price"');
  });

  it('escapes the labels', () => {
    const html = buildSaleTagsHtml(['<img src=x>'], options);
    expect(html).not.toContain('<img src=x>');
    expect(html).toContain('&lt;img src=x&gt;');
  });
});
