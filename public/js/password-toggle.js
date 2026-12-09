export function togglePasswordVisibility(input, button) {
    const showPassword = input.type === "password";
    input.type = showPassword ? "text" : "password";
    button.textContent = showPassword ? "Hide" : "Show";
    button.setAttribute("aria-label", `${showPassword ? "Hide" : "Show"} password`);
    button.setAttribute("aria-pressed", String(showPassword));
}

export function initializePasswordToggles(root = document) {
    for (const button of root.querySelectorAll("[data-password-toggle]")) {
        const inputId = button.getAttribute("aria-controls");
        const input = inputId ? root.getElementById(inputId) : null;
        if (!(input instanceof HTMLInputElement)) {
            throw new Error("Password toggle must reference a password input.");
        }
        button.addEventListener("click", () => togglePasswordVisibility(input, button));
    }
}
