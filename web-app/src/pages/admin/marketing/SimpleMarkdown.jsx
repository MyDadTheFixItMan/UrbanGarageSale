import React from 'react';

// Shows the agents' Markdown reports: headings, bullet lists, paragraphs and **bold**. Built from
// React elements (no HTML injection), since the text comes from an AI model.
function inline(text, key) {
    const parts = String(text).split(/(\*\*[^*]+\*\*)/g);
    return parts.map((part, i) => (part.startsWith('**') && part.endsWith('**') && part.length > 4
        ? <strong key={`${key}-${i}`}>{part.slice(2, -2)}</strong>
        : <React.Fragment key={`${key}-${i}`}>{part}</React.Fragment>));
}

export function markdownBlocks(markdown) {
    const blocks = [];
    let list = null;
    let para = [];
    const flush = () => {
        if (para.length) blocks.push({ type: 'p', text: para.join(' ') });
        para = [];
        if (list) blocks.push(list);
        list = null;
    };
    for (const raw of String(markdown || '').split(/\r?\n/)) {
        const line = raw.trim();
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        const item = /^[-*]\s+(.*)$/.exec(line) || /^\d+[.)]\s+(.*)$/.exec(line);
        if (!line) flush();
        else if (heading) {
            flush();
            blocks.push({ type: 'h', level: heading[1].length, text: heading[2] });
        } else if (item) {
            if (para.length) {
                blocks.push({ type: 'p', text: para.join(' ') });
                para = [];
            }
            list = list || { type: 'ul', items: [] };
            list.items.push(item[1]);
        } else {
            if (list) {
                blocks.push(list);
                list = null;
            }
            para.push(line);
        }
    }
    flush();
    return blocks;
}

export default function SimpleMarkdown({ text }) {
    return (
        <div className="space-y-3 text-sm text-slate-700 leading-relaxed">
            {markdownBlocks(text).map((b, i) => {
                if (b.type === 'h') return <p key={i} className={`font-bold text-navy ${b.level <= 2 ? 'text-base' : ''}`}>{inline(b.text, i)}</p>;
                if (b.type === 'ul') return <ul key={i} className="list-disc pl-5 space-y-1">{b.items.map((item, j) => <li key={j}>{inline(item, `${i}-${j}`)}</li>)}</ul>;
                return <p key={i}>{inline(b.text, i)}</p>;
            })}
        </div>
    );
}
