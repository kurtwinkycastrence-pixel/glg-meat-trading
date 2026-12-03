function localDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

export function buildDailySalesSeries(orders, today = new Date()) {
    if (!Array.isArray(orders) || !(today instanceof Date) || Number.isNaN(today.getTime())) {
        throw new TypeError("Orders and a valid current date are required.");
    }

    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const days = Array.from({ length: 7 }, (_, index) => {
        const date = new Date(startOfToday);
        date.setDate(startOfToday.getDate() - (6 - index));
        return {
            key: localDateKey(date),
            label: date.toLocaleDateString("en-PH", { month: "short", day: "numeric" }),
            total: 0
        };
    });
    const totalsByDay = new Map(days.map(day => [day.key, day]));

    for (const order of orders) {
        const orderDate = new Date(order.createdAt);
        const amount = Number(order.totalAmount);
        if (!order.createdAt || Number.isNaN(orderDate.getTime()) || !Number.isFinite(amount) || amount < 0) {
            throw new TypeError("Each order must include a valid date and non-negative total.");
        }
        const day = totalsByDay.get(localDateKey(orderDate));
        if (day) day.total += amount;
    }

    return days.map(({ label, total }) => ({ label, total }));
}
