export const LOW_STOCK_MAX = 40;
const MODERATE_STOCK_MAX = 74;

export function getStockStatus(quantity) {
    if (quantity === null || quantity === undefined) {
        return { label: "Untracked", status: "untracked" };
    }

    const availableQuantity = Number(quantity);
    if (!Number.isFinite(availableQuantity) || availableQuantity < 0) {
        return { label: "Stock unavailable", status: "out-of-stock" };
    }
    if (availableQuantity === 0) {
        return { label: "Out of stock", status: "out-of-stock" };
    }
    if (availableQuantity <= LOW_STOCK_MAX) {
        return { label: "Low stocks", status: "low-stock" };
    }
    if (availableQuantity <= MODERATE_STOCK_MAX) {
        return { label: "Moderate stocks", status: "moderate-stock" };
    }
    return { label: "Good stocks", status: "good-stock" };
}
