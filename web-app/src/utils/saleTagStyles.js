// Styles for the printable sale tags built by printSaleTags.js: old-school manila price tags, 3
// across and 4 down on A4, laid out in millimetres. Each tag is a 56 x 60mm rectangle in a
// 63.3 x 69.2mm cell, so there's room to cut between them. The page keeps 10mm
// from the paper's edge, inside the area printers can reach.
export const SALE_TAG_CSS = `
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body {
  background: white;
  font-family: Archivo, Arial, sans-serif;
  /* Print the manila colour, which browsers otherwise leave out as a background. */
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

@page {
  size: A4;
  margin: 0;
}

.sheet {
  width: 210mm;
  height: 297mm;
  padding: 10mm;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  grid-template-rows: repeat(4, 1fr);
  place-items: center;
  overflow: hidden;
  break-after: page;
}

.sheet:last-child {
  break-after: auto;
}

.print-note {
  font-family: Arial, sans-serif;
  font-size: 14px;
  color: #334155;
  padding: 12px 16px;
}

@media print {
  .print-note {
    display: none;
  }
}

.tag {
  position: relative;
  width: 56mm;
  height: 60mm;
  break-inside: avoid;
}

.tag-shape {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.tag-body {
  fill: #f6e7c1;
  stroke: #6b5232;
  stroke-width: 7;
}

.tag-stitch {
  fill: none;
  stroke: #b89a63;
  stroke-width: 4;
  stroke-dasharray: 14 10;
}

.tag-ring {
  fill: #e6cc8f;
  stroke: #6b5232;
  stroke-width: 5;
}

.tag-hole {
  fill: white;
  stroke: #6b5232;
  stroke-width: 4;
}

.tag-logo {
  position: absolute;
  top: 15.5mm;
  left: 50%;
  transform: translateX(-50%);
  height: 11.5mm;
}

.tag-label {
  position: absolute;
  top: 28.5mm;
  left: 0;
  right: 0;
  text-align: center;
  font-weight: 800;
  font-size: 3mm;
  letter-spacing: 1.2mm;
  text-transform: uppercase;
  color: #6b5232;
}

.tag-price,
.tag-blank {
  position: absolute;
  top: 32.5mm;
  left: 5mm;
  right: 5mm;
  height: 19mm;
  display: flex;
  align-items: center;
  justify-content: center;
}

.tag-price {
  font-family: Anton, Impact, sans-serif;
  line-height: 1;
  color: #2b2118;
  white-space: nowrap;
}

.tag-blank {
  align-items: flex-end;
  padding: 0 3mm 3mm;
  gap: 1.5mm;
}

.tag-dollar {
  font-family: Anton, Impact, sans-serif;
  font-size: 11mm;
  line-height: 1;
  color: #2b2118;
}

.tag-line {
  flex: 1;
  border-bottom: 0.5mm solid #2b2118;
  margin-bottom: 1mm;
}

.tag-site {
  position: absolute;
  bottom: 4.2mm;
  left: 0;
  right: 0;
  text-align: center;
  font-weight: 600;
  font-size: 2.3mm;
  color: #6b5232;
}
`;
