import { defaultSiteContent } from "./site-content.js?v=20261210-ribeye";
import { getStockStatus } from "./stock-status.js";

export let products = defaultSiteContent.products.map(product => ({ ...product }));
let storefrontCopy = defaultSiteContent;

export let cart = [];
let cartAccessGuard = () => true;
let currentFilter = 'all';
let activeProduct = null;
let productDetailsQuantity = 1;
let cartNotificationTimer = null;
const maximumOrderQuantity = 999;

const productImagePaths = {
    "Mondelli Ribeye (2 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Mondelli Ribeye (3 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Mondelli Ribeye (4 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Mondelli Ribeye (5 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Hungarian Cheese": "assets/images/cheese.png",
    "Saikoro Wagyu": "assets/images/saikoro.png",
    "Kuchidoke": "assets/images/kuchidoke.png",
    "Butteraged Ribeye (5 Cuts)": "assets/images/butteraged-5-cuts.png",
    "Meltique Ribeye (2 Cuts)": "assets/images/meltique-2-cuts.png",
    "Meltique Ribeye (3 Cuts)": "assets/images/meltique-3-cuts.png",
    "Butteraged Ribeye (2 Cuts)": "assets/images/butteraged-2-cuts.png",
    "Butteraged Ribeye (4 Cuts)": "assets/images/butteraged-4-cuts.jpg",
    "Tuna Belly": "assets/images/tuna-belly.png",
    "Tuna Panga": "assets/images/tuna-panga.png",
    "Salmon Fillet": "assets/images/salmon-fillet.png",
    "Salmon Belly": "assets/images/salmon-belly.png",
    "Salmon Crazycut": "assets/images/salmon-cut.png",
    "Meltique Ribeye (4 Cuts)": "assets/images/meltique-4-cuts.jpg",
    "Porterhouse (2 Cuts)": "assets/images/porterhouse-2-cuts.png",
    "Porterhouse (3 Cuts)": "assets/images/porterhouse-3-cuts.png",
    "Porterhouse (4 Cuts)": "assets/images/porterhouse-4-cuts.png",
    "Porterhouse (5 Cuts)": "assets/images/porterhouse-5-cuts.png",
    "Brazilian Ribeye (2 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Brazilian Ribeye (3 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Brazilian Ribeye (4 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Brazilian Ribeye (5 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png?v=20261210-mondelli",
    "Beef Scrap": "assets/images/beef-scrap.jpg",
    "T-Bone (2 Cuts)": "assets/images/t-bone-2-cuts.png",
    "T-Bone (3 Cuts)": "assets/images/t-bone-3-cuts.png?v=20261209-tbone",
    "T-Bone (4 Cuts)": "assets/images/t-bone-4-cuts.png?v=20261209-tbone",
    "T-Bone (5 Cuts)": "assets/images/t-bone-5-cuts.png?v=20261209-tbone",
    "Flatiron": "assets/images/flatiron.jpg",
    "Hungarian Spicy": "assets/images/hungarian-spicy.png",
    "German Paprika": "assets/images/german-paprika.png",
    "Bratwurst": "assets/images/bratwurst.jpg",
    "Breakfast Sausage": "assets/images/breakfast-sausage.jpg",
    "Chessy Schublig": "assets/images/cheesy-schublig.png",
    "Japanese Sausage": "assets/images/japanese-sausages.jpg"
};

function priceForOrderType(product, orderType, quantity = 1) {
    const wholesaleAvailable = quantity >= 10
        && product.wholesalePrice !== null
        && product.wholesalePrice !== undefined;
    const usesWholesalePrice = wholesaleAvailable
        && (orderType === 'Wholesale' || quantity >= 10);
    if (usesWholesalePrice) {
        return Number(product.wholesalePrice);
    }
    if (Number(product.price) === 0 && Number(product.wholesalePrice) > 0) {
        return 0;
    }
    return Number(product.price);
}

function formatStockQuantity(quantity) {
    return Number(quantity).toLocaleString("en-PH", { maximumFractionDigits: 3 });
}

function showCartNotification(message) {
    const notification = document.getElementById("cart-notification");
    if (!notification) return;

    notification.textContent = message;
    notification.hidden = false;
    if (cartNotificationTimer !== null) window.clearTimeout(cartNotificationTimer);
    cartNotificationTimer = window.setTimeout(() => {
        notification.hidden = true;
        cartNotificationTimer = null;
    }, 3000);
}

function getStockAvailability(product) {
    const quantity = product.stockQuantity;
    if (quantity === null || quantity === undefined) {
        return {
            tracked: false,
            quantity: null,
            maxOrderQuantity: maximumOrderQuantity,
            status: "untracked",
            label: "Stock not tracked — availability will be confirmed"
        };
    }

    const availableQuantity = Number(quantity);
    if (!Number.isFinite(availableQuantity) || availableQuantity < 0) {
        return {
            tracked: true,
            quantity: 0,
            maxOrderQuantity: 0,
            status: "out-of-stock",
            label: "Stock unavailable"
        };
    }

    const maxOrderQuantity = Math.min(maximumOrderQuantity, Math.floor(availableQuantity));
    if (maxOrderQuantity === 0) {
        const stockStatus = getStockStatus(availableQuantity);
        return {
            tracked: true,
            quantity: availableQuantity,
            maxOrderQuantity,
            status: stockStatus.status,
            label: availableQuantity > 0
                ? `${stockStatus.label} · ${formatStockQuantity(availableQuantity)} available — not enough for one order`
                : stockStatus.label
        };
    }

    const stockStatus = getStockStatus(availableQuantity);
    return {
        tracked: true,
        quantity: availableQuantity,
        maxOrderQuantity,
        status: stockStatus.status,
        label: `${stockStatus.label} · ${formatStockQuantity(availableQuantity)} available`
    };
}

function constrainCartToStock() {
    for (let index = cart.length - 1; index >= 0; index -= 1) {
        const product = products.find(candidate => candidate.id === cart[index].id);
        if (!product) continue;
        const maximum = getStockAvailability(product).maxOrderQuantity;
        if (cart[index].qty > maximum) {
            if (maximum === 0) cart.splice(index, 1);
            else cart[index].qty = maximum;
        }
    }
}

const categoryLabels = {
    beef: "Beef",
    wagyu: "Wagyu Cubes",
    sausages: "Sausages",
    "imported-steaks": "Imported Steaks",
    "local-steaks": "Local Steaks",
    seafood: "Seafoods"
};

export function setProducts(updatedProducts) {
    products = updatedProducts.map(product => ({ ...product }));
    constrainCartToStock();
    if (activeProduct) {
        activeProduct = products.find(product => product.id === activeProduct.id) || null;
    }
    updateCartUI();
    if (currentFilter !== 'all' && !products.some(product => product.category === currentFilter)) {
        currentFilter = 'all';
    }
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
    if (activeProduct) renderProductDetails();
}

export function setStorefrontCopy(copy) {
    storefrontCopy = copy;
}

export function setCartAccessGuard(guard) {
    if (typeof guard !== "function") throw new TypeError("Cart access guard must be a function.");
    cartAccessGuard = guard;
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

function getProductImagePath(product) {
    if (productImagePaths[product.name]) return productImagePaths[product.name];
    if (product.name.startsWith("Porterhouse")) return "assets/images/porterhouse.png";
    return typeof product.image === "string" && product.image.startsWith("assets/images/")
        ? product.image
        : "";
}

function renderProductDetails() {
    const modal = document.getElementById("product-details-modal");
    if (!modal || !activeProduct) return;

    const galleryImage = Array.isArray(activeProduct.galleryImages)
        ? activeProduct.galleryImages.find(image => typeof image === "string" && image.trim())
        : "";
    const mainImage = galleryImage || getProductImagePath(activeProduct);
    const preview = modal.querySelector("[data-product-preview]");
    preview.innerHTML = mainImage
        ? `<img src="${escapeHtml(mainImage)}" alt="${escapeHtml(activeProduct.name)}" class="product-details-main-image${activeProduct.name === "Porterhouse (2 Cuts)" ? " product-details-main-image--porterhouse-two-cuts" : ""}${activeProduct.name === "Porterhouse (3 Cuts)" ? " product-details-main-image--porterhouse-three-cuts" : ""}${activeProduct.name === "Porterhouse (4 Cuts)" ? " product-details-main-image--porterhouse-four-cuts" : ""}${activeProduct.name === "Porterhouse (5 Cuts)" ? " product-details-main-image--porterhouse-five-cuts" : ""}${activeProduct.name === "Meltique Ribeye (2 Cuts)" ? " product-details-main-image--meltique-two-cuts" : ""}${activeProduct.name === "Meltique Ribeye (3 Cuts)" ? " product-details-main-image--meltique-three-cuts" : ""}${activeProduct.name === "Butteraged Ribeye (2 Cuts)" ? " product-details-main-image--butteraged-two-cuts" : ""}${activeProduct.name === "Butteraged Ribeye (5 Cuts)" ? " product-details-main-image--butteraged-five-cuts" : ""}${activeProduct.name === "Butteraged Ribeye (4 Cuts)" ? " product-details-main-image--zoomed" : ""}${activeProduct.name === "Hungarian Spicy" ? " product-details-main-image--hungarian-spicy" : ""}${activeProduct.name === "Brazilian Ribeye (2 Cuts)" ? " product-details-main-image--brazilian-ribeye-two-cuts" : ""}${activeProduct.name === "Mondelli Ribeye (5 Cuts)" ? " product-details-main-image--mondelli" : ""}${activeProduct.name === "Japanese Sausage" ? " product-details-main-image--japanese-sausage" : ""}${activeProduct.name === "German Paprika" ? " product-details-main-image--german-paprika" : ""}${activeProduct.name === "Chessy Schublig" ? " product-details-main-image--cheesy-schublig" : ""}${activeProduct.name === "Bratwurst" ? " product-details-main-image--bratwurst" : ""}${activeProduct.name === "Breakfast Sausage" ? " product-details-main-image--breakfast-sausage" : ""}">`
        : `<span class="product-details-emoji" aria-hidden="true">${escapeHtml(activeProduct.image || "🥩")}</span>`;

    modal.querySelector("[data-product-name]").textContent = activeProduct.name;
    modal.querySelector("[data-product-unit]").textContent = activeProduct.unit;
    modal.querySelector("[data-product-description]").textContent = activeProduct.desc;

    const stock = getStockAvailability(activeProduct);
    const stockLabel = modal.querySelector("[data-product-stock]");
    stockLabel.textContent = stock.label;
    stockLabel.dataset.state = stock.status;

    updateProductDetailsQuantityUI();
}

function getProductDetailsMaxAddQuantity() {
    if (!activeProduct) return 0;
    const stock = getStockAvailability(activeProduct);
    const cartQuantity = cart.find(item => item.id === activeProduct.id)?.qty || 0;
    return Math.max(0, stock.maxOrderQuantity - cartQuantity);
}

function updateProductDetailsQuantityUI() {
    if (!activeProduct) return;
    const modal = document.getElementById("product-details-modal");
    const stock = getStockAvailability(activeProduct);
    const maxAddQuantity = getProductDetailsMaxAddQuantity();
    const input = modal.querySelector("[data-product-quantity]");
    const decrementButton = modal.querySelector("[data-product-quantity-decrement]");
    const incrementButton = modal.querySelector("[data-product-quantity-increment]");
    const addButton = modal.querySelector("[data-product-add]");
    const cartQuantity = cart.find(item => item.id === activeProduct.id)?.qty || 0;
    const boundedMaximum = Math.max(1, maxAddQuantity);
    productDetailsQuantity = Math.min(Math.max(1, productDetailsQuantity), boundedMaximum);

    input.min = "1";
    input.max = String(boundedMaximum);
    input.value = String(productDetailsQuantity);
    input.disabled = maxAddQuantity === 0;
    decrementButton.disabled = maxAddQuantity === 0 || productDetailsQuantity <= 1;
    incrementButton.disabled = maxAddQuantity === 0 || productDetailsQuantity >= maxAddQuantity;

    const orderType = document.getElementById("order-type")?.value || "Retail";
    const orderQuantity = cartQuantity + productDetailsQuantity;
    const wholesaleOnly = Number(activeProduct.price) === 0 && Number(activeProduct.wholesalePrice) > 0;
    const price = wholesaleOnly && orderQuantity < 10
        ? "Wholesale only (10+)"
        : `₱${priceForOrderType(activeProduct, orderType, orderQuantity).toLocaleString()}`;
    modal.querySelector("[data-product-price]").textContent = price;

    addButton.disabled = maxAddQuantity === 0;
    addButton.querySelector("span").textContent = stock.maxOrderQuantity === 0
        ? stock.status === "out-of-stock" ? "Out of stock" : "Insufficient stock"
        : maxAddQuantity === 0
            ? "Maximum available in cart"
            : productDetailsQuantity > 1
                ? `Add ${productDetailsQuantity} to cart`
                : "Add to cart";
}

export function openProductDetails(id) {
    activeProduct = products.find(product => product.id === id) || null;
    if (!activeProduct) return;
    productDetailsQuantity = 1;
    renderProductDetails();
    const modal = document.getElementById("product-details-modal");
    modal?.classList.remove("hidden");
    modal?.querySelector("[data-close-product-details]")?.focus();
    document.body.classList.add("product-details-open");
}

export function closeProductDetails() {
    document.getElementById("product-details-modal")?.classList.add("hidden");
    document.body.classList.remove("product-details-open");
    activeProduct = null;
}

document.addEventListener("keydown", event => {
    if (event.key === "Escape" && activeProduct) closeProductDetails();
});

document.getElementById("product-details-modal")?.addEventListener("click", event => {
    const modal = document.getElementById("product-details-modal");
    if (event.target === modal
        || event.target.closest(".product-details-backdrop")
        || event.target.closest("[data-close-product-details]")) {
        closeProductDetails();
    }
});

document.getElementById("product-details-modal")
    ?.querySelector("[data-product-quantity]")
    ?.addEventListener("input", event => {
        const input = event.currentTarget;
        const selectedQuantity = Number(input.value);
        const maximum = getProductDetailsMaxAddQuantity();
        if (!input.value || !Number.isInteger(selectedQuantity) || selectedQuantity < 1) {
            document.getElementById("product-details-modal")
                ?.querySelector("[data-product-add]")
                ?.setAttribute("disabled", "");
            return;
        }
        productDetailsQuantity = Math.min(selectedQuantity, Math.max(1, maximum));
        updateProductDetailsQuantityUI();
    });

document.getElementById("product-details-modal")
    ?.querySelector("[data-product-quantity]")
    ?.addEventListener("change", updateProductDetailsQuantityUI);

document.getElementById("product-details-modal")
    ?.querySelector("[data-product-quantity-decrement]")
    ?.addEventListener("click", () => {
        productDetailsQuantity = Math.max(1, productDetailsQuantity - 1);
        updateProductDetailsQuantityUI();
    });

document.getElementById("product-details-modal")
    ?.querySelector("[data-product-quantity-increment]")
    ?.addEventListener("click", () => {
        productDetailsQuantity = Math.min(
            getProductDetailsMaxAddQuantity(),
            productDetailsQuantity + 1
        );
        updateProductDetailsQuantityUI();
    });

document.getElementById("product-details-modal")
    ?.querySelector("[data-product-add]")
    ?.addEventListener("click", () => {
        if (activeProduct) addToCart(activeProduct.id, productDetailsQuantity);
    });

function renderCategoryFilters() {
    const container = document.getElementById('category-filters');
    if (!container) return;

    const categories = [...new Set(products.map(product => product.category))];
    container.replaceChildren();
    for (const [category, label] of [['all', storefrontCopy.filterAll], ...categories.map(value => [
        value,
        categoryLabels[value] || value
    ])]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cat-btn px-5 py-2.5 rounded-xl font-semibold text-sm transition shadow-sm';
        button.textContent = label;
        button.setAttribute('aria-pressed', String(currentFilter === category));
        button.addEventListener('click', () => filterCategory(category, button));
        if (currentFilter === category) {
            button.classList.add('bg-brand-600', 'text-white');
        } else {
            button.classList.add('bg-slate-900', 'text-slate-300', 'border', 'border-slate-700', 'hover:bg-slate-800');
        }
        container.append(button);
    }
}

export function renderProducts(filter = 'all', searchQuery = '') {
    const grid = document.getElementById('product-grid');
    if (!grid) return;
    renderCategoryFilters();
    grid.innerHTML = '';
    
    const filtered = products.filter(p => {
        const matchesCat = filter === 'all' || p.category === filter;
        const matchesSearch = p.name.toLowerCase().includes(searchQuery.toLowerCase()) || p.desc.toLowerCase().includes(searchQuery.toLowerCase());
        return matchesCat && matchesSearch;
    });

    if (filtered.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-center py-12 text-slate-500">${escapeHtml(storefrontCopy.noProductsMessage)}</div>`;
        return;
    }

    const categories = [...new Set(filtered.map(product => product.category))];
    const orderType = document.getElementById('order-type')?.value || 'Retail';
    categories.forEach(category => {
        const categoryProducts = filtered.filter(product => product.category === category);
        const cards = categoryProducts.map(p => {
            const cartQuantity = cart.find(item => item.id === p.id)?.qty || 0;
            const displayedPrice = priceForOrderType(p, orderType, Math.max(1, cartQuantity));
            const wholesaleOnly = Number(p.price) === 0 && Number(p.wholesalePrice) > 0;
            const imagePath = getProductImagePath(p);
            const stock = getStockAvailability(p);
            return `
            <article class="catalog-product-card">
                <button type="button" class="catalog-product-details-trigger" data-product-id="${p.id}" aria-label="View details for ${escapeHtml(p.name)}">
                    <div class="catalog-product-image${imagePath ? ' catalog-product-image--photo' : ''}${p.name === "Hungarian Cheese" ? ' catalog-product-image--hungarian-cheese' : ''}${p.name === "Hungarian Spicy" ? ' catalog-product-image--hungarian-spicy' : ''}${p.name === "Brazilian Ribeye (2 Cuts)" ? ' catalog-product-image--brazilian-ribeye-two-cuts' : ''}${p.name === "Salmon Crazycut" ? ' catalog-product-image--salmon-crazycut' : ''}${p.name === "Saikoro Wagyu" ? ' catalog-product-image--saikoro' : ''}${p.name === "Kuchidoke" ? ' catalog-product-image--kuchidoke' : ''}${p.name === "Meltique Ribeye (4 Cuts)" ? ' catalog-product-image--meltique-four-cuts' : ''}${p.name === "Meltique Ribeye (3 Cuts)" ? ' catalog-product-image--meltique-three-cuts' : ''}${p.name === "Meltique Ribeye (2 Cuts)" ? ' catalog-product-image--meltique-two-cuts' : ''}${p.name === "Japanese Sausage" ? ' catalog-product-image--japanese-sausage' : ''}${p.name === "German Paprika" ? ' catalog-product-image--german-paprika' : ''}${p.name === "Chessy Schublig" ? ' catalog-product-image--cheesy-schublig' : ''}${p.name === "Bratwurst" ? ' catalog-product-image--bratwurst' : ''}${p.name === "Breakfast Sausage" ? ' catalog-product-image--breakfast-sausage' : ''}${p.name === "Butteraged Ribeye (2 Cuts)" ? ' catalog-product-image--butteraged-two-cuts' : ''}${p.name === "Butteraged Ribeye (5 Cuts)" ? ' catalog-product-image--butteraged-five-cuts' : ''}${p.name === "Porterhouse (2 Cuts)" ? ' catalog-product-image--porterhouse-two-cuts' : ''}${p.name === "Porterhouse (3 Cuts)" ? ' catalog-product-image--porterhouse-three-cuts' : ''}${p.name === "Porterhouse (4 Cuts)" ? ' catalog-product-image--porterhouse-four-cuts' : ''}${p.name === "Porterhouse (5 Cuts)" ? ' catalog-product-image--porterhouse-five-cuts' : ''}${p.name.startsWith("Porterhouse") ? ' catalog-product-image--porterhouse' : ''}${p.name === "Butteraged Ribeye (4 Cuts)" ? ' catalog-product-image--butteraged' : ''}${p.name === "Mondelli Ribeye (5 Cuts)" ? ' catalog-product-image--mondelli' : ''}${p.name === "Tuna Belly" ? ' catalog-product-image--tuna-belly' : ''}${p.name === "Tuna Panga" ? ' catalog-product-image--tuna-panga' : ''}${p.name === "Salmon Belly" ? ' catalog-product-image--salmon-belly' : ''}" aria-hidden="true">
                        ${imagePath ? `<img src="${imagePath}" alt="" loading="lazy">` : `<span class="catalog-product-placeholder" aria-hidden="true">${escapeHtml(p.image || "🥩")}</span>`}
                    </div>
                    <div class="catalog-product-info">
                        <div class="catalog-product-copy">
                            <h3>${escapeHtml(p.name)}</h3>
                            <p>${wholesaleOnly && cartQuantity < 10 ? 'Wholesale only' : `₱${displayedPrice.toLocaleString()}${p.unit === '1 kg' ? ' / kg' : ''}`}</p>
                            ${stock.tracked ? `<span class="catalog-stock-badge is-${stock.status}">${escapeHtml(stock.label)}</span>` : ""}
                        </div>
                    </div>
                </button>
                <button type="button" data-product-id="${p.id}" aria-label="View details and choose quantity for ${escapeHtml(p.name)}" title="View details and choose quantity" class="catalog-add-button">
                    <i class="fa-solid fa-cart-shopping" aria-hidden="true"></i>
                </button>
            </article>
        `;
        }).join('');

        grid.insertAdjacentHTML('beforeend', `
            <section class="catalog-category-section" aria-labelledby="category-${escapeHtml(category)}">
                <h3 id="category-${escapeHtml(category)}" class="catalog-category-heading">${escapeHtml(categoryLabels[category] || category)}</h3>
                <div class="catalog-category-products">${cards}</div>
            </section>
        `);
    });
    grid.querySelectorAll(".catalog-product-details-trigger").forEach(button => {
        button.addEventListener("click", () => openProductDetails(Number(button.dataset.productId)));
    });
    grid.querySelectorAll(".catalog-add-button").forEach(button => {
        button.addEventListener("click", () => openProductDetails(Number(button.dataset.productId)));
    });
}

export function filterCategory(cat) {
    currentFilter = cat;
    const searchVal = document.getElementById('search-input')?.value || '';
    renderProducts(cat, searchVal);
}

export function searchProducts() {
    const query = document.getElementById('search-input')?.value || '';
    renderProducts(currentFilter, query);
}

export function addToCart(id, quantity = 1) {
    const product = products.find(p => p.id === id);
    if (!product) return false;
    if (!Number.isInteger(quantity) || quantity < 1) {
        window.alert("Choose a whole number of items to add.");
        return false;
    }
    if (!cartAccessGuard(id, quantity)) return false;
    const existing = cart.find(item => item.id === id);
    const stock = getStockAvailability(product);
    if (stock.maxOrderQuantity === 0) {
        window.alert(stock.label);
        return false;
    }
    const availableToAdd = stock.maxOrderQuantity - (existing?.qty || 0);
    if (quantity > availableToAdd) {
        window.alert(stock.tracked
            ? `Only ${formatStockQuantity(Math.max(0, availableToAdd))} ${product.unit} remaining to add.`
            : "The maximum order quantity is 999.");
        return false;
    }
    if (activeProduct?.id === id) closeProductDetails();
    if (existing) existing.qty += quantity;
    else cart.push({ ...product, qty: quantity });
    updateCartUI();
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
    const liveRegion = document.getElementById("cart-live-region");
    const message = `${product.name} has been added to your cart.`;
    if (liveRegion) liveRegion.textContent = message;
    showCartNotification(message);
    return true;
}

export function updateCartUI() {
    const container = document.getElementById('cart-items-container');
    const badge = document.getElementById('cart-badge');
    const totalEl = document.getElementById('cart-total');
    const checkoutSummary = document.getElementById('checkout-order-summary');
    const checkoutTotal = document.getElementById('checkout-total');
    const proceedButton = document.getElementById('proceed-to-checkout');
    if (!container || !badge || !totalEl) return;
    
    badge.innerText = cart.reduce((sum, item) => sum + item.qty, 0);

    if (cart.length === 0) {
        container.innerHTML = `<div class="text-center text-slate-400 py-12">${escapeHtml(storefrontCopy.cartEmpty)}</div>`;
        totalEl.innerText = "₱0.00";
        if (checkoutSummary) checkoutSummary.innerHTML = "";
        if (checkoutTotal) checkoutTotal.innerText = "₱0.00";
        if (proceedButton) proceedButton.disabled = true;
        return;
    }

    container.innerHTML = '';
    if (checkoutSummary) checkoutSummary.innerHTML = "";
    if (proceedButton) proceedButton.disabled = false;
    let total = 0;

    cart.forEach((item, index) => {
        const product = products.find(candidate => candidate.id === item.id) || item;
        const orderType = document.getElementById('order-type')?.value || 'Retail';
        const price = priceForOrderType(product, orderType, item.qty);
        const stock = getStockAvailability(product);
        const wholesaleOnly = Number(product.price) === 0 && Number(product.wholesalePrice) > 0;
        const lineTotal = price * item.qty;
        total += lineTotal;
        const automaticWholesale = orderType !== 'Wholesale'
            && item.qty >= 10
            && product.wholesalePrice !== null
            && product.wholesalePrice !== undefined;
        container.innerHTML += `
            <div class="flex items-center justify-between bg-slate-800 p-4 rounded-xl border border-slate-700">
                <div>
                    <h4 class="font-bold text-sm text-white">${escapeHtml(item.name)}</h4>
                    <span class="text-xs text-slate-400">${wholesaleOnly && item.qty < 10 ? 'Wholesale only' : `₱${price.toLocaleString()} / ${escapeHtml(item.unit)}`}</span>
                    <span class="block text-xs text-slate-400">Quantity: ${item.qty} · Subtotal: ₱${lineTotal.toLocaleString()}</span>
                    ${automaticWholesale ? '<span class="block text-xs text-emerald-700">Wholesale price applied (10 kg+)</span>' : ''}
                </div>
                <div class="flex items-center gap-3">
                    <div class="flex items-center border border-slate-700 rounded-lg bg-slate-900">
                        <button onclick="changeQty(${index}, -1)" aria-label="Decrease ${escapeHtml(item.name)} quantity" class="px-2.5 py-1 text-slate-300 hover:bg-slate-700">-</button>
                        <span class="px-3 text-sm font-bold">${item.qty}</span>
                        <button onclick="changeQty(${index}, 1)" aria-label="Increase ${escapeHtml(item.name)} quantity" title="${stock.tracked ? escapeHtml(stock.label) : "Maximum 999 per order"}" class="px-2.5 py-1 text-slate-300 hover:bg-slate-700"${item.qty >= stock.maxOrderQuantity ? " disabled" : ""}>+</button>
                    </div>
                    <button onclick="removeItem(${index})" class="text-red-500 hover:text-red-700 text-sm"><i class="fa-solid fa-trash"></i></button>
                </div>
            </div>
        `;
        if (checkoutSummary) {
            checkoutSummary.insertAdjacentHTML("beforeend", `
                <div class="checkout-order-line">
                    <span>${escapeHtml(item.name)} × ${item.qty} ${escapeHtml(item.unit)}</span>
                    <strong>₱${lineTotal.toLocaleString()}</strong>
                </div>
            `);
        }
    });
    totalEl.innerText = `₱${total.toLocaleString()}`;
    if (checkoutTotal) checkoutTotal.innerText = `₱${total.toLocaleString()}`;
}

export function changeQty(index, delta) {
    const item = cart[index];
    if (!item) return;
    if (delta > 0) {
        const product = products.find(candidate => candidate.id === item.id) || item;
        const stock = getStockAvailability(product);
        if (item.qty >= stock.maxOrderQuantity) {
            window.alert(stock.tracked
                ? `Only ${formatStockQuantity(stock.quantity)} ${product.unit} available.`
                : "The maximum order quantity is 999.");
            return;
        }
    }
    cart[index].qty += delta;
    if (cart[index].qty <= 0) cart.splice(index, 1);
    updateCartUI();
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
}

export function updateProductStock(id, stockQuantity) {
    const product = products.find(candidate => candidate.id === Number(id));
    if (!product) return false;
    product.stockQuantity = stockQuantity;
    if (activeProduct?.id === product.id) activeProduct = product;
    constrainCartToStock();
    updateCartUI();
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
    if (activeProduct?.id === product.id) renderProductDetails();
    return true;
}

export function removeItem(index) {
    cart.splice(index, 1);
    updateCartUI();
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
}

export function openCart() { document.getElementById('cart-drawer')?.classList.remove('hidden'); }
export function closeCart() { document.getElementById('cart-drawer')?.classList.add('hidden'); }

export function getWhatsAppOrderUrl() {
    if (cart.length === 0) throw new Error(storefrontCopy.emptyCartAlert);
    const name = document.getElementById('order-name')?.value.trim() || 'Valued Customer';
    const phone = document.getElementById('order-phone')?.value.trim() || 'N/A';
    const orderType = document.getElementById('order-type')?.value || 'Retail';
    const deliveryMethod = document.getElementById('delivery-method')?.value || 'Pickup';
    const paymentMethod = document.getElementById('payment-method')?.value || 'Cash';

    let msg = `*${storefrontCopy.whatsappOrderTitle}*\n`;
    msg += `*${storefrontCopy.whatsappNameLabel}:* ${name}\n`;
    msg += `*${storefrontCopy.whatsappContactLabel}:* ${phone}\n`;
    msg += `*${storefrontCopy.whatsappTypeLabel}:* ${orderType}\n`;
    msg += `*${storefrontCopy.deliveryMethodLabel}:* ${deliveryMethod}\n`;
    msg += `*Mode of Payment:* ${paymentMethod}\n\n*${storefrontCopy.whatsappItemsLabel}:*\n`;
    
    cart.forEach(i => {
        const product = products.find(candidate => candidate.id === i.id) || i;
        msg += `- ${i.name} (${i.qty}x ${i.unit}) @ ₱${priceForOrderType(product, orderType, i.qty)} / ${i.unit}\n`;
    });

    const total = cart.reduce((sum, item) => {
        const product = products.find(candidate => candidate.id === item.id) || item;
        return sum + priceForOrderType(product, orderType, item.qty) * item.qty;
    }, 0);
    msg += `\n*${storefrontCopy.whatsappTotalLabel}:* ₱${total.toLocaleString()}`;

    const query = new URLSearchParams({ text: msg });
    return `https://wa.me/${encodeURIComponent(storefrontCopy.whatsAppNumber)}?${query}`;
}

window.addToCart = addToCart;
window.filterCategory = filterCategory;
window.searchProducts = searchProducts;
window.changeQty = changeQty;
window.removeItem = removeItem;
window.openCart = openCart;
window.closeCart = closeCart;

document.getElementById('order-type')?.addEventListener('change', () => {
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
    updateCartUI();
});