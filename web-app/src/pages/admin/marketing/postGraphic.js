// Draws a marketing post's branded image in the browser from the words the Creative agent wrote
// (post.graphic: template, headline, subline, cta, area_label), in the printed sign's fonts and the
// site's colours. The owner sees this image on the approval card, and approving sends these exact
// bytes to the server, which stores them and makes their hash part of the approval.
import { fitFontSize, fontsReady, loadImage, roundedRect, wrapLines } from '@/lib/shareFlyer';

export const GRAPHIC_WIDTH = 1080;
export const GRAPHIC_HEIGHT = 1350;
const MARGIN = 90;
const CONTENT = GRAPHIC_WIDTH - MARGIN * 2;

const NAVY = '#1e3a5f';
const NAVY_DARK = '#152a45';
const ORANGE = '#f97316';
const ORANGE_DARK = '#c2410c';
const CREAM = '#f5f1e8';
const TEAL = '#0d9488';
const WHITE = '#ffffff';

// Background, headline, body text, accent (pill and button) and button text, per template.
export const TEMPLATES = {
    weekend: { bg: NAVY, headline: WHITE, body: CREAM, accent: ORANGE, accentText: NAVY_DARK, kicker: 'THIS WEEKEND' },
    declutter: { bg: ORANGE_DARK, headline: WHITE, body: CREAM, accent: CREAM, accentText: ORANGE_DARK, kicker: 'DECLUTTER & EARN' },
    treasure: { bg: CREAM, headline: NAVY, body: NAVY_DARK, accent: ORANGE, accentText: NAVY_DARK, kicker: 'BARGAIN HUNTERS' },
    seller_howto: { bg: TEAL, headline: WHITE, body: CREAM, accent: CREAM, accentText: TEAL, kicker: 'LIST YOUR SALE' },
    town_spotlight: { bg: NAVY_DARK, headline: WHITE, body: CREAM, accent: ORANGE, accentText: NAVY_DARK, kicker: 'LOCAL SPOTLIGHT' },
    seasonal: { bg: ORANGE, headline: NAVY_DARK, body: NAVY_DARK, accent: NAVY, accentText: WHITE, kicker: 'SEASONAL' },
};

const display = (size) => `${size}px Anton, Impact, "Arial Narrow", sans-serif`;
const text = (weight, size) => `${weight} ${size}px Archivo, Arial, sans-serif`;

/** The template for a graphic, falling back to "weekend". */
export function templateFor(graphic) {
    return TEMPLATES[graphic?.template] || TEMPLATES.weekend;
}

function pill(ctx, label, x, y, colours) {
    ctx.font = text(800, 30);
    const width = ctx.measureText(label).width + 56;
    ctx.fillStyle = colours.accent;
    roundedRect(ctx, x, y, width, 62, 31);
    ctx.fill();
    ctx.fillStyle = colours.accentText;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 28, y + 33);
    ctx.textBaseline = 'alphabetic';
    return width;
}

/**
 * Draws the graphic and returns { dataUrl, base64 } as a JPEG, or null if the browser can't draw.
 * @param {{ template?: string, headline?: string, subline?: string, cta?: string, area_label?: string }} graphic
 */
export async function renderPostGraphic(graphic) {
    const canvas = document.createElement('canvas');
    canvas.width = GRAPHIC_WIDTH;
    canvas.height = GRAPHIC_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const colours = templateFor(graphic);
    const [logo] = await Promise.all([loadImage('/logo-header.webp'), fontsReady()]);

    ctx.fillStyle = colours.bg;
    ctx.fillRect(0, 0, GRAPHIC_WIDTH, GRAPHIC_HEIGHT);
    // A band of the accent colour across the bottom, like a sale tag's edge.
    ctx.fillStyle = colours.accent;
    ctx.fillRect(0, GRAPHIC_HEIGHT - 24, GRAPHIC_WIDTH, 24);

    // Logo on a cream card, top left, so it reads on every background.
    let y = MARGIN;
    if (logo) {
        const height = 92;
        const width = (logo.width / logo.height) * height;
        ctx.fillStyle = CREAM;
        roundedRect(ctx, MARGIN - 24, y - 20, width + 48, height + 40, 24);
        ctx.fill();
        ctx.drawImage(logo, MARGIN, y, width, height);
    }
    y += 190;

    // Kicker and area.
    let x = MARGIN;
    x += pill(ctx, colours.kicker, x, y, colours) + 18;
    if (graphic?.area_label) pill(ctx, String(graphic.area_label).toUpperCase(), x, y, { ...colours, accent: colours.body, accentText: colours.bg });
    y += 140;

    // Headline: as big as fits in four lines.
    const headline = String(graphic?.headline || '').toUpperCase();
    let size = 170;
    let lines = [];
    for (; size >= 80; size -= 6) {
        ctx.font = display(size);
        lines = wrapLines((t) => ctx.measureText(t).width, headline, CONTENT, 4);
        if (!lines.some((l) => l.endsWith('…'))) break;
    }
    ctx.fillStyle = colours.headline;
    ctx.font = display(size);
    for (const line of lines) {
        y += size;
        ctx.fillText(line, MARGIN, y);
        y += size * 0.08;
    }

    // Subline.
    if (graphic?.subline) {
        y += 50;
        ctx.fillStyle = colours.body;
        const subSize = fitFontSize((s) => {
            ctx.font = text(600, s);
            return ctx.measureText(graphic.subline).width / 2;
        }, 46, CONTENT, 34);
        ctx.font = text(600, subSize);
        for (const line of wrapLines((t) => ctx.measureText(t).width, graphic.subline, CONTENT, 3)) {
            y += subSize * 1.25;
            ctx.fillText(line, MARGIN, y);
        }
    }

    // Call to action and the web address, at the bottom.
    const bottom = GRAPHIC_HEIGHT - MARGIN - 40;
    if (graphic?.cta) {
        ctx.font = text(800, 44);
        const width = Math.min(CONTENT, ctx.measureText(graphic.cta).width + 96);
        ctx.fillStyle = colours.accent;
        roundedRect(ctx, MARGIN, bottom - 150, width, 104, 52);
        ctx.fill();
        ctx.fillStyle = colours.accentText;
        ctx.textBaseline = 'middle';
        ctx.fillText(graphic.cta, MARGIN + 48, bottom - 96);
        ctx.textBaseline = 'alphabetic';
    }
    ctx.fillStyle = colours.body;
    ctx.font = text(700, 36);
    ctx.fillText('urbangaragesales.com.au', MARGIN, bottom + 20);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    return { dataUrl, base64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
}
