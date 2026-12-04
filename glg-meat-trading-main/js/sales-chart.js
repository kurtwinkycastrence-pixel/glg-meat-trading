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
        if (order.status === "Cancelled") continue;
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

export function buildSalesSeries(orders, period = "daily", today = new Date()) {
    if (period === "daily") return buildDailySalesSeries(orders, today);
    if (!Array.isArray(orders) || !(today instanceof Date) || Number.isNaN(today.getTime())) {
        throw new TypeError("Orders and a valid current date are required.");
    }
    if (period !== "weekly" && period !== "monthly") {
        throw new RangeError("Sales period must be daily, weekly, or monthly.");
    }

    const periods = period === "weekly"
        ? Array.from({ length: 7 }, (_, index) => {
            const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
            const mondayOffset = (start.getDay() + 6) % 7;
            start.setDate(start.getDate() - mondayOffset - (6 - index) * 7);
            return {
                key: localDateKey(start),
                label: start.toLocaleDateString("en-PH", { month: "short", day: "numeric" }),
                total: 0
            };
        })
        : Array.from({ length: 6 }, (_, index) => {
            const month = new Date(today.getFullYear(), today.getMonth() - (5 - index), 1);
            return {
                key: `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`,
                label: month.toLocaleDateString("en-PH", { month: "short", year: "2-digit" }),
                total: 0
            };
        });
    const totalsByPeriod = new Map(periods.map(item => [item.key, item]));

    for (const order of orders) {
        if (order.status === "Cancelled") continue;
        const orderDate = new Date(order.createdAt);
        const amount = Number(order.totalAmount);
        if (!order.createdAt || Number.isNaN(orderDate.getTime()) || !Number.isFinite(amount) || amount < 0) {
            throw new TypeError("Each order must include a valid date and non-negative total.");
        }
        let key;
        if (period === "weekly") {
            const weekStart = new Date(orderDate.getFullYear(), orderDate.getMonth(), orderDate.getDate());
            weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7);
            key = localDateKey(weekStart);
        } else {
            key = `${orderDate.getFullYear()}-${String(orderDate.getMonth() + 1).padStart(2, "0")}`;
        }
        const item = totalsByPeriod.get(key);
        if (item) item.total += amount;
    }

    return periods.map(({ label, total }) => ({ label, total }));
}

export function summarizeOrderItems(orders) {
    if (!Array.isArray(orders)) {
        throw new TypeError("Orders must be an array.");
    }

    const productsByName = new Map();
    let totalItems = 0;
    for (const order of orders) {
        if (order.orderType === "Quick Inquiry" || order.status === "Cancelled") continue;
        if (!Array.isArray(order.items)) {
            throw new TypeError("Each order must include an item list.");
        }
        for (const item of order.items) {
            if (typeof item.name !== "string" || !item.name.trim()
                || !Number.isInteger(item.qty) || item.qty < 1) {
                throw new TypeError("Each ordered item must include a name and positive quantity.");
            }
            const name = item.name.trim();
            const current = productsByName.get(name) || { name, quantity: 0 };
            current.quantity += item.qty;
            productsByName.set(name, current);
            totalItems += item.qty;
        }
    }

    return {
        totalItems,
        products: [...productsByName.values()].sort((first, second) =>
            second.quantity - first.quantity || first.name.localeCompare(second.name)
        )
    };
}
