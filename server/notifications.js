function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

const notificationCopy = {
    paymentSubmitted: orderId => ({
        subject: `Payment received for order #${orderId}`,
        message: "We received your payment details. An administrator will verify your payment before preparation begins."
    }),
    paymentVerified: orderId => ({
        subject: `Payment verified for order #${orderId}`,
        message: "Your payment has been verified. Your order can now proceed to preparation."
    }),
    paymentRejected: (orderId, reason) => ({
        subject: `Payment needs attention for order #${orderId}`,
        message: `Your payment could not be verified. Reason: ${reason}. Please update your transaction details in your customer account.`
    }),
    preparing: orderId => ({
        subject: `Order #${orderId} is being prepared`,
        message: "Our staff has started preparing your order."
    }),
    ready: (orderId, deliveryMethod) => ({
        subject: `Order #${orderId} is ready`,
        message: deliveryMethod === "Lalamove"
            ? "Your order is paid and ready for rider pickup. You may now book your own Lalamove rider. Official booking link: https://www.lalamove.com/en-ph/ Pickup address: Armani St., Novaliches, Quezon City. Pay the delivery fee directly to Lalamove."
            : "Your order is paid and ready for store pickup."
    }),
    completed: orderId => ({
        subject: `Order #${orderId} handoff confirmed`,
        message: "Your order handoff has been recorded. Thank you for shopping with GLG Meat Trading."
    })
};

export async function sendResendNotification({ email, orderId, event, reason, deliveryMethod }, env = process.env) {
    if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
        throw new Error("Resend notifications require RESEND_API_KEY and RESEND_FROM_EMAIL.");
    }
    const copyForEvent = notificationCopy[event];
    if (!copyForEvent) throw new Error(`Unknown customer notification event: ${event}`);
    const { subject, message } = event === "paymentRejected"
        ? copyForEvent(orderId, reason)
        : event === "ready"
            ? copyForEvent(orderId, deliveryMethod)
            : copyForEvent(orderId);
    const safeMessage = escapeHtml(message);
    const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            from: env.RESEND_FROM_EMAIL,
            to: [email],
            subject,
            text: `GLG Meat Trading: ${message}`,
            html: `<p>GLG Meat Trading</p><p>${safeMessage}</p>`
        })
    });
    if (!response.ok) {
        throw new Error(`Resend rejected the customer notification (HTTP ${response.status}).`);
    }
}
