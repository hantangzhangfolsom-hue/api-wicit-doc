import { formatNumber, t, tCount, tHtml } from "../i18n/index.js";
import { apiUrl } from "../lib/config.js";
import { escapeHtml } from "../lib/utility.js";
import { basePath } from "../lib/paths.js";
import { barcodeDigits, lookupBarcode, readBarcodePhoto } from "../lib/upc-lookup.js";

const RESULTS_PER_PAGE = 25;
const DEBOUNCE = 200;

/**
 * Search the California WIC Authorized Product List through the WICit API.
 *
 * @param {string} query - Words to search for.
 * @param {AbortSignal} signal - Cancels the request when a newer search starts.
 * @returns {Promise<{items: object[], totalItems: number}>}
 */
async function searchProducts(query, signal) {
  const response = await fetch(apiUrl("/api/products", { q: query, size: RESULTS_PER_PAGE }), {
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }

  return response.json();
}

/**
 * "Which Foods Qualify?" product search, with a link to the separate shopping guide.
 *
 * @returns {string} HTML for the search view.
 */
export function SearchView() {
  return `
    <div class="col-md-8 col-md-offset-2" id="content">
      <h2>${t("search.heading")}</h2>
      <aside class="shopping-guide-callout">
        <div>
          <h3>${t("shoppingGuide.searchHeading")}</h3>
          <p>${t("shoppingGuide.searchDescription")}</p>
        </div>
        <a href="${basePath("/shopping-guide")}" data-nav="/shopping-guide">${t("shoppingGuide.openGuide")}</a>
      </aside>
      <div class="row search-wrap">
        <div class="search-col col-xs-12 col-sm-8 col-md-7">
          <p class="info">${t("search.disclaimer")}</p>
          <form id="food-search-form" role="search">
            <label for="search-input">${t("search.inputLabel")}</label>
            <div class="food-search-field">
              <input class="form-control" id="search-input" type="search"
                maxlength="100" autocomplete="off" placeholder="${t("search.placeholder")}" />
              <button type="submit">${t("search.submit")}</button>
            </div>
          </form>
          <label for="barcode-photo">${t("search.barcodePhoto")}</label>
          <input id="barcode-photo" class="form-control" type="file" accept="image/*" aria-describedby="barcode-help" />
          <p id="barcode-help">${t("search.barcodeHelp")}</p>
          <p id="barcode-status" role="status" hidden></p>
          <div id="search-state" aria-live="polite">
            <div class="well">${t("search.initial")}</div>
          </div>
          <p class="info">${t("feedback.tweetUs")}</p>
        </div>
      </div>
    </div>
  `;
}

/**
 * Wire the debounced search input after render.
 */
export function initSearchView() {
  const input = document.querySelector("#search-input");
  const stateEl = document.querySelector("#search-state");
  if (!input || !stateEl) return;

  let timeout = 0;
  const form = document.querySelector("#food-search-form");
  const photo = document.querySelector("#barcode-photo");
  const photoStatus = document.querySelector("#barcode-status");
  let photoRequest = 0;

  /** @type {AbortController | null} */
  let inFlight = null;

  const render = {
    initial: () => `<div class="well">${t("search.initial")}</div>`,
    pending: () => `<div class="well">${t("search.pending")}</div>`,
    error: () => `<div class="alert alert-danger">${t("search.error")}</div>`,
    noResults: (query) => `<div class="well">${tHtml("search.noResults", { query })}</div>`,
    results: (results, count, barcode) => {
      const items = results
        .map(
          (result) => `
            <li class="list-group-item">
              ${escapeHtml(result.description)}
              <div class="category">${escapeHtml(
                result.subcategoryDescription ?? result.categoryDescription ?? "",
              )}</div>
              <div class="upc">${
                result.codeType === "PLU"
                  ? tHtml("search.plu", { plu: result.code })
                  : tHtml("search.upc", { upc: result.code })
              }</div>
            </li>`,
        )
        .join("");

      return `
        ${barcode ? `<p class="barcode-match">${t("search.barcodeMatch")}</p>` : ""}
        <ul class="list-group" id="search-results">${items}</ul>
        <div>${tCount("search.resultCount", count, {
          shown: formatNumber(results.length),
          total: formatNumber(count),
        })}</div>
      `;
    },
  };

  const submit = async () => {
    clearTimeout(timeout);
    inFlight?.abort();
    const query = input.value.trim();
    if (!query) {
      stateEl.innerHTML = render.initial();
      return;
    }

    const controller = new AbortController();
    inFlight = controller;
    const barcode = barcodeDigits(query);
    stateEl.innerHTML = render.pending();

    try {
      const result = barcode
        ? await lookupBarcode(barcode, controller.signal).then((items) => ({
            items,
            totalItems: items.length,
          }))
        : await searchProducts(query, controller.signal);
      if (controller.signal.aborted || !stateEl.isConnected) return;
      stateEl.innerHTML = result.items.length
        ? render.results(result.items, result.totalItems, barcode)
        : barcode
          ? `<div class="well">${tHtml("search.barcodeMissing", { code: barcode })}</div>`
          : render.noResults(query);
    } catch (error) {
      if (controller.signal.aborted || !stateEl.isConnected) return;
      console.error("Product search failed:", error);
      stateEl.innerHTML = render.error();
    }
  };

  function cancelPhoto() {
    photoRequest++;
    photoStatus.hidden = true;
  }

  input.addEventListener("input", () => {
    cancelPhoto();
    clearTimeout(timeout);
    inFlight?.abort();
    timeout = window.setTimeout(submit, DEBOUNCE);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    cancelPhoto();
    submit();
  });

  photo.addEventListener("change", async () => {
    const file = photo.files?.[0];
    if (!file) return;
    photo.value = "";
    clearTimeout(timeout);
    inFlight?.abort();
    const request = ++photoRequest;
    stateEl.innerHTML = "";
    photoStatus.hidden = false;
    photoStatus.textContent = t("search.barcodeReading");
    let code;
    try {
      code = await readBarcodePhoto(file);
    } catch {
      // The browser couldn't open or read the chosen image.
    }
    if (request !== photoRequest || !photo.isConnected) return;
    if (code) {
      input.value = code;
      photoStatus.textContent = t("search.barcodeRead", { code });
      submit();
    } else {
      photoStatus.textContent = t("search.barcodeUnreadable");
      stateEl.innerHTML = render.initial();
    }
  });
}
