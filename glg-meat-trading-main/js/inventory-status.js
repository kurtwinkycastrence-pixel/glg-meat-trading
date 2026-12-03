const statuses = {
    good: { label: "Good Stock", className: "bg-emerald-100 text-emerald-800" },
    moderate: { label: "Moderate Stock", className: "bg-amber-100 text-amber-800" },
    low: { label: "Low Stock", className: "bg-orange-100 text-orange-800" },
    none: { label: "No Stock", className: "bg-red-100 text-red-800" },
    untracked: { label: "Not tracked", className: "bg-slate-100 text-slate-600" }
};

export function getInventoryStatus(quantity) {
    if (quantity === null) return statuses.untracked;
    if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 0) {
        throw new TypeError("Stock quantity must be a non-negative number or null.");
    }
    if (quantity === 0) return statuses.none;
    if (quantity <= 5) return statuses.low;
    if (quantity <= 15) return statuses.moderate;
    return statuses.good;
}
