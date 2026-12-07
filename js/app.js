import { defaultSiteContent } from "./site-content.js";

export let products = defaultSiteContent.products.map(product => ({ ...product }));
let storefrontCopy = defaultSiteContent;

export let cart = [];
let currentFilter = 'all';
let activeProduct = null;
let activeGalleryIndex = 0;
let productDetailsQuantity = 1;
let cartNotificationTimer = null;

const productImagePaths = {
    "Hungarian Cheese": "assets/images/cheese.png",
    "Saikoro Wagyu": "assets/images/saikoro.png",
    "Kuchidoke": "assets/images/kuchidoke.png",
    "Tuna Belly": "assets/images/tuna-belly.png",
    "Tuna Panga": "assets/images/tuna-panga.png",
    "Salmon Fillet": "assets/images/salmon-fillet.png",
    "Salmon Belly": "assets/images/salmon-belly.png",
    "Salmon Crazycut": "assets/images/salmon-cut.png"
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
    if (currentFilter !== 'all' && !products.some(product => product.category === currentFilter)) {
        currentFilter = 'all';
    }
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
}

export function setStorefrontCopy(copy) {
    storefrontCopy = copy;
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
    if (product.name.startsWith("Porterhouse")) return "assets/images/porterhouse.png";
    return productImagePaths[product.name]
        || (typeof product.image === "string" && product.image.startsWith("assets/images/")
            ? product.image
            : "");
}

function renderProductDetails() {
    const modal = document.getElementById("product-details-modal");
    if (!modal || !activeProduct) return;

    const images = Array.isArray(activeProduct.galleryImages)
        ? activeProduct.galleryImages.filter(image => typeof image === "string" && image.trim()).slice(0, 4)
        : [];
    if (images.length === 0) {
        const imagePath = getProductImagePath(activeProduct);
        if (imagePath) images.push(imagePath);
    }

    const mainImage = images[activeGalleryIndex];
    const preview = modal.querySelector("[data-product-preview]");
    preview.innerHTML = mainImage
        ? `<img src="${escapeHtml(mainImage)}" alt="${escapeHtml(activeProduct.name)}" class="product-details-main-image${activeProduct.name === "Butteraged Ribeye (4 Cuts)" ? " product-details-main-image--zoomed" : ""}${activeProduct.name === "Mondelli Ribeye (5 Cuts)" ? " product-details-main-image--mondelli" : ""}">`
        : `<span class="product-details-emoji" aria-hidden="true">${escapeHtml(activeProduct.image || "🥩")}</span>`;

    modal.querySelector("[data-product-name]").textContent = activeProduct.name;
    modal.querySelector("[data-product-unit]").textContent = activeProduct.unit;
    modal.querySelector("[data-product-description]").textContent = activeProduct.desc;

    const thumbnails = modal.querySelector("[data-product-thumbnails]");
    thumbnails.replaceChildren();
    for (let index = 0; index < 4; index += 1) {
        const image = images[index];
        const button = document.createElement("button");
        button.type = "button";
        button.className = `product-details-thumbnail${index === activeGalleryIndex ? " is-active" : ""}`;
        button.setAttribute("aria-label", image ? `View product image ${index + 1}` : `Product image ${index + 1} will be added`);
        button.disabled = !image;
        if (image) {
            const thumbnail = document.createElement("img");
            thumbnail.src = image;
            thumbnail.alt = "";
            button.append(thumbnail);
            button.addEventListener("click", () => {
                activeGalleryIndex = index;
                renderProductDetails();
            });
        } else {
            button.innerHTML = `<span aria-hidden="true">+</span><small>Photo ${index + 1}</small>`;
        }
        thumbnails.append(button);
    }

    updateProductDetailsQuantityUI();
}

function updateProductDetailsQuantityUI() {
    const modal = document.getElementById("product-details-modal");
    if (!modal || !activeProduct) return;

    const quantityInput = modal.querySelector("[data-product-quantity]");
    const decrementButton = modal.querySelector("[data-product-quantity-decrement]");
    const incrementButton = modal.querySelector("[data-product-quantity-increment]");
    const addButton = modal.querySelector("[data-product-add]");
    const cartQuantity = cart.find(item => item.id === activeProduct.id)?.qty || 0;
    const maxAddQuantity = Math.max(0, 999 - cartQuantity);
    productDetailsQuantity = Math.min(
        Math.max(1, productDetailsQuantity),
        Math.max(1, maxAddQuantity)
    );

    quantityInput.min = "1";
    quantityInput.max = String(maxAddQuantity);
    quantityInput.value = String(productDetailsQuantity);
    quantityInput.disabled = maxAddQuantity === 0;
    decrementButton.disabled = maxAddQuantity === 0 || productDetailsQuantity <= 1;
    incrementButton.disabled = maxAddQuantity === 0 || productDetailsQuantity >= maxAddQuantity;

    const orderType = document.getElementById("order-type")?.value || "Retail";
    const orderQuantity = cartQuantity + (maxAddQuantity === 0 ? 0 : productDetailsQuantity);
    const wholesaleOnly = Number(activeProduct.price) === 0 && Number(activeProduct.wholesalePrice) > 0;
    const price = wholesaleOnly && orderQuantity < 10
        ? "Wholesale only (10+)"
        : `₱${priceForOrderType(activeProduct, orderType, orderQuantity).toLocaleString()}`;
    modal.querySelector("[data-product-price]").textContent = price;

    addButton.disabled = maxAddQuantity === 0;
    addButton.querySelector("span").textContent = maxAddQuantity === 0
        ? "Maximum available in cart"
        : productDetailsQuantity > 1
            ? `Add ${productDetailsQuantity} to cart`
            : "Add to cart";
}

export function openProductDetails(id) {
    activeProduct = products.find(product => product.id === id) || null;
    if (!activeProduct) return;
    activeGalleryIndex = 0;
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
        const quantity = Number(input.value);
        if (!input.value || !Number.isInteger(quantity) || quantity < 1) {
            document.getElementById("product-details-modal")
                ?.querySelector("[data-product-add]")
                ?.setAttribute("disabled", "");
            return;
        }
        productDetailsQuantity = quantity;
        updateProductDetailsQuantityUI();
    });

document.getElementById("product-details-modal")
    ?.querySelector("[data-product-quantity-decrement]")
    ?.addEventListener("click", () => {
        productDetailsQuantity = Math.max(1, productDetailsQuantity - 1);
        updateProductDetailsQuantityUI();
    });

document.getElementById("product-details-modal")
    ?.querySelector("[data-product-quantity-increment]")
    ?.addEventListener("click", () => {
        productDetailsQuantity = Math.min(999, productDetailsQuantity + 1);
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
            const cartQuantity = cart.find(item => item.id === p.id)?.qty || 1;
            const displayedPrice = priceForOrderType(p, orderType, cartQuantity);
            const wholesaleOnly = Number(p.price) === 0 && Number(p.wholesalePrice) > 0;
            const imagePath = getProductImagePath(p);
            return `
            <article class="catalog-product-card">
                <button type="button" class="catalog-product-details-trigger" data-product-id="${p.id}" aria-label="View details for ${escapeHtml(p.name)}">
                    <div class="catalog-product-image${imagePath ? ' catalog-product-image--photo' : ''}${p.name === "Hungarian Cheese" ? ' catalog-product-image--hungarian-cheese' : ''}${p.name === "Salmon Crazycut" ? ' catalog-product-image--salmon-crazycut' : ''}${p.name === "Saikoro Wagyu" ? ' catalog-product-image--saikoro' : ''}${p.name === "Kuchidoke" ? ' catalog-product-image--kuchidoke' : ''}${p.name.startsWith("Porterhouse") ? ' catalog-product-image--porterhouse' : ''}${p.name === "Butteraged Ribeye (4 Cuts)" ? ' catalog-product-image--butteraged' : ''}${p.name === "Mondelli Ribeye (5 Cuts)" ? ' catalog-product-image--mondelli' : ''}${p.name === "Tuna Belly" ? ' catalog-product-image--tuna-belly' : ''}${p.name === "Tuna Panga" ? ' catalog-product-image--tuna-panga' : ''}${p.name === "Salmon Belly" ? ' catalog-product-image--salmon-belly' : ''}" aria-hidden="true">
                        ${imagePath ? `<img src="${imagePath}" alt="" loading="lazy">` : `<span class="catalog-product-placeholder" aria-hidden="true">${escapeHtml(p.image || "🥩")}</span>`}
                    </div>
                    <div class="catalog-product-info">
                        <div class="catalog-product-copy">
                            <h3>${escapeHtml(p.name)}</h3>
                            <p>${wholesaleOnly && cartQuantity < 10 ? 'Wholesale only' : `₱${displayedPrice.toLocaleString()}${p.unit === '1 kg' ? ' / kg' : ''}`}</p>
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

export function addToCart(id, quantity = 1) {
    const product = products.find(p => p.id === id);
    if (!product || !Number.isInteger(quantity) || quantity < 1) return false;
    const existing = cart.find(item => item.id === id);
    if ((existing?.qty || 0) + quantity > 999) {
        window.alert("The maximum order quantity is 999.");
        return false;
    }
    if (activeProduct?.id === id) closeProductDetails();
    if (existing) existing.qty += quantity;
    else cart.push({ ...product, qty: quantity });
    updateCartUI();
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
    showCartNotification(`${product.name} has been added to your cart.`);
    return true;
}

export function updateCartUI() {
    const container = document.getElementById('cart-items-container');
    const badge = document.getElementById('cart-badge');
    const totalEl = document.getElementById('cart-total');
    if (!container || !badge || !totalEl) return;
    
    badge.innerText = cart.reduce((sum, item) => sum + item.qty, 0);

    if (cart.length === 0) {
        container.innerHTML = `<div class="text-center text-slate-400 py-12">${escapeHtml(storefrontCopy.cartEmpty)}</div>`;
        totalEl.innerText = "₱0.00";
        return;
    }

    container.innerHTML = '';
    let total = 0;

    cart.forEach((item, index) => {
        const product = products.find(candidate => candidate.id === item.id) || item;
        const orderType = document.getElementById('order-type')?.value || 'Retail';
        const price = priceForOrderType(product, orderType, item.qty);
        const wholesaleOnly = Number(product.price) === 0 && Number(product.wholesalePrice) > 0;
        total += price * item.qty;
        const automaticWholesale = orderType !== 'Wholesale'
            && item.qty >= 10
            && product.wholesalePrice !== null
            && product.wholesalePrice !== undefined;
        container.innerHTML += `
            <div class="flex items-center justify-between bg-slate-800 p-4 rounded-xl border border-slate-700">
                <div>
                    <h4 class="font-bold text-sm text-white">${escapeHtml(item.name)}</h4>
                    <span class="text-xs text-slate-400">${wholesaleOnly && item.qty < 10 ? 'Wholesale only' : `₱${price.toLocaleString()} / ${escapeHtml(item.unit)}`}</span>
                    ${automaticWholesale ? '<span class="block text-xs text-emerald-700">Wholesale price applied (10 kg+)</span>' : ''}
                </div>
                <div class="flex items-center gap-3">
                    <div class="flex items-center border border-slate-700 rounded-lg bg-slate-900">
                        <button onclick="changeQty(${index}, -1)" class="px-2.5 py-1 text-slate-300 hover:bg-slate-700">-</button>
                        <span class="px-3 text-sm font-bold">${item.qty}</span>
                        <button onclick="changeQty(${index}, 1)" class="px-2.5 py-1 text-slate-300 hover:bg-slate-700">+</button>
                    </div>
                    <button onclick="removeItem(${index})" class="text-red-500 hover:text-red-700 text-sm"><i class="fa-solid fa-trash"></i></button>
                </div>
            </div>
        `;
    });
    totalEl.innerText = `₱${total.toLocaleString()}`;
}

export function changeQty(index, delta) {
    cart[index].qty += delta;
    if (cart[index].qty <= 0) cart.splice(index, 1);
    updateCartUI();
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
}

export function removeItem(index) {
    cart.splice(index, 1);
    updateCartUI();
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
}

export function openCart() { document.getElementById('cart-drawer')?.classList.remove('hidden'); }
export function closeCart() { document.getElementById('cart-drawer')?.classList.add('hidden'); }

export function sendViaWhatsApp() {
    if (cart.length === 0) { alert(storefrontCopy.emptyCartAlert); return; }
    const name = document.getElementById('order-name')?.value.trim() || 'Valued Customer';
    const phone = document.getElementById('order-phone')?.value.trim() || 'N/A';
    const orderType = document.getElementById('order-type')?.value || 'Retail';
    const paymentMethod = document.getElementById('payment-method')?.value || 'Cash';

    let msg = `*${storefrontCopy.whatsappOrderTitle}*\n`;
    msg += `*${storefrontCopy.whatsappNameLabel}:* ${name}\n`;
    msg += `*${storefrontCopy.whatsappContactLabel}:* ${phone}\n`;
    msg += `*${storefrontCopy.whatsappTypeLabel}:* ${orderType}\n`;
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
    window.open(`https://wa.me/${encodeURIComponent(storefrontCopy.whatsAppNumber)}?${query}`, '_blank');
}

window.addToCart = addToCart;
window.filterCategory = filterCategory;
window.searchProducts = searchProducts;
window.changeQty = changeQty;
window.removeItem = removeItem;
window.openCart = openCart;
window.closeCart = closeCart;
window.sendViaWhatsApp = sendViaWhatsApp;

document.getElementById('order-type')?.addEventListener('change', () => {
    renderProducts(currentFilter, document.getElementById('search-input')?.value || '');
    updateCartUI();
});