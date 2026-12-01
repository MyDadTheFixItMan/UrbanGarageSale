import React from 'react';
import { CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

// Shared look for the admin dashboard's tabs: one header layout, filter buttons and empty states,
// so every tab lines up the same way on a phone and on a desktop.

// Icon buttons and small buttons: 44px tall on phones (easy to tap), compact on larger screens.
export const TAP = 'h-11 min-w-11 sm:h-9 sm:min-w-9';

// A card's title (with an optional icon and count) and its tools (filters, search, bulk actions).
export function TabHeader({ icon: Icon, title, count, children, className }) {
    return (
        <CardHeader className={cn('p-4 sm:p-5 border-b border-slate-100', className)}>
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <CardTitle className="flex items-center gap-2 text-lg text-navy">
                    {Icon && <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />}
                    <span>{title}</span>
                    {count !== undefined && count !== null && (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-sm font-semibold text-slate-700">{count}</span>
                    )}
                </CardTitle>
                {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
            </div>
        </CardHeader>
    );
}

// One-tap filter buttons, in place of a drop-down. `options` is [[value, label], ...].
export function FilterPills({ label, value, onChange, options }) {
    return (
        <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
            {options.map(([optionValue, optionLabel]) => {
                const active = optionValue === value;
                return (
                    <button
                        key={optionValue}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onChange(optionValue)}
                        className={cn(
                            'h-11 sm:h-9 rounded-full border px-3.5 text-sm font-medium transition-colors',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy focus-visible:ring-offset-2',
                            active
                                ? 'border-navy bg-navy text-white'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                        )}
                    >
                        {optionLabel}
                    </button>
                );
            })}
        </div>
    );
}

export function EmptyState({ icon: Icon, children }) {
    return (
        <div className="text-center py-10">
            {Icon && <Icon className="w-10 h-10 text-slate-300 mx-auto mb-3" aria-hidden="true" />}
            <p className="text-slate-600">{children}</p>
        </div>
    );
}

// A heading inside a tab, e.g. "Edits to live listings", with an optional count.
export function SectionHeading({ children, count, note }) {
    return (
        <div className="space-y-0.5">
            <div className="flex items-center gap-2">
                <h3 className="font-semibold text-navy">{children}</h3>
                {Boolean(count) && (
                    <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700">{count}</span>
                )}
            </div>
            {note && <p className="text-sm text-slate-600">{note}</p>}
        </div>
    );
}
