import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import { getPosition } from "../lib/geolocation.js";
import { addNotification, STATUSES } from "../lib/notifications.js";
import { apiUrl, mapboxIntegrationUrl } from "../lib/config.js";
import { t } from "../i18n/index.js";
import { escapeHtml } from "../lib/utility.js";
import { basePath } from "../lib/paths.js";
import { initMapDirections, MapDirectionsView } from "./map-directions.js";

const DEFAULT_ZOOM = 13;
const MAX_ZOOM = 18;
const MIN_ZOOM = 10;

/** How long to wait on the vendors API, in milliseconds. */
const REQUEST_TIMEOUT = 10000;

/** @type {[number, number]} Default map center used until geolocation resolves. */
const DEFAULT_CENTER = [38.5556, -121.4689];

/**
 * Build a Leaflet icon definition with retina and shadow variants.
 *
 * @param {string} name - Base image name under `/image/` (e.g. `"pin"`).
 * @param {number} [size=30] - Square icon size in pixels.
 * @returns {L.Icon}
 */
function iconFactory(name, size = 30) {
  return new L.Icon({
    iconUrl: `${import.meta.env.BASE_URL}image/${name}.png`,
    iconRetinaUrl: `${import.meta.env.BASE_URL}image/${name}@2x.png`,
    shadowUrl: `${import.meta.env.BASE_URL}image/${name}_shadow.png`,
    iconSize: [size, size],
    shadowSize: [size, size],
    iconAnchor: [0, size / 2],
    shadowAnchor: [0, size / 2],
    popupAnchor: [size / 2, -10],
  });
}

/**
 * Determines if a given URL is a valid tile template.
 *
 * @param {string} url - The URL to validate as a tile template.
 * @return {boolean} Returns true if the URL is a valid tile template, otherwise false.
 */
function isTileTemplate(url) {
  return typeof url === "string" && /^https?:\/\//.test(url) && url.includes("{z}");
}

/**
 * Recalculate the map's size whenever its container is resized.
 *
 * Leaflet 1.x only tracks the window's `resize` event, which iOS Safari does not
 * fire when the address bar collapses or expands. The container still changes
 * height, so the map keeps a stale size and renders blank. Leaflet 2.x watches
 * the container with a ResizeObserver; this restores that behavior.
 *
 * @param {L.Map} map - The Leaflet map instance.
 * @param {Element} container - The map's container element.
 */
function observeContainerSize(map, container) {
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(() => map.invalidateSize({ debounceMoveend: true }));
  observer.observe(container);
  map.on("unload", () => observer.disconnect());
}

/**
 * Trim a value to a string, treating nullish as empty.
 *
 * @param {unknown} value
 * @returns {string}
 */
const clean = (value) => String(value ?? "").trim();

/**
 * Normalize a vendor from the WICit API (`GET /api/vendors/in-bounds`) into the shape the map renders.
 *
 * @param {Object} record - A vendor returned by the API.
 * @param {string} record.name - The name of the vendor.
 * @param {string} record.address - The primary address of the vendor.
 * @param {string|null} record.secondAddress - The secondary address of the vendor.
 * @param {string} record.city - The city of the vendor.
 * @param {string} record.zip - The ZIP code of the vendor.
 * @param {string} record.county - The county of the vendor.
 * @param {number|null} record.latitude - The latitude of the vendor's location.
 * @param {number|null} record.longitude - The longitude of the vendor's location.
 * @return {Object} An object containing normalized properties: name, address, secondAddress, city, zip, county, lat, and lng.
 */
function normalizeVendor(record) {
  return {
    name: clean(record.name),
    address: clean(record.address),
    secondAddress: clean(record.secondAddress),
    city: clean(record.city),
    zip: clean(record.zip),
    county: clean(record.county),
    phone: clean(record.phone),
    hours: clean(record.hours),
    lat: parseFloat(record.latitude),
    lng: parseFloat(record.longitude),
  };
}

/**
 * Render the map's container element.
 *
 * @returns {string} HTML for the map container.
 */
export function MapView() {
  return `
    <div class="store-map-layout">
      <div id="map-container" class="loading" aria-label="${t("map.mapLabel")}"></div>
      <aside class="store-panel" aria-label="${t("map.locationsPanel")}">
        <div id="map-browse">
        <label for="map-location-type">${t("map.locationType")}</label>
        <select id="map-location-type">
          <option value="stores">${t("map.storeHeading")}</option>
          <option value="offices">${t("map.officeHeading")}</option>
        </select>
        <h2 id="store-list-heading">${t("map.storeHeading")}</h2>
        <p id="map-area-description">${t("map.storeArea")}</p>
        <p id="office-source" hidden></p>
        <p id="location-status" role="status">${t("map.locating")}</p>
        <button id="store-locate" type="button">${t("map.useLocation")}</button>
        <div id="store-results" aria-live="polite"><p>${t("map.storesLoading")}</p></div>
        </div>
        ${MapDirectionsView()}
      </aside>
    </div>`;
}

/**
 * Initialize the Leaflet map after {@link MapView} is in the DOM.
 * Use OpenStreetMap streets when no usable Mapbox template is configured.
 */
export function initMapView() {
  const container = document.querySelector("#map-container");
  if (!container) return;

  /** Clear the container's loading state. */
  function stopLoading() {
    container.classList.remove("loading");
  }

  const results = document.querySelector("#store-results");
  const locationStatus = document.querySelector("#location-status");
  const locateButton = document.querySelector("#store-locate");
  let pinIcon, markerIcon, map, userMarker, vendorLayer;
  let request = null;
  let places = [];
  let locating = false;
  let officeDirectory = null;
  const locationType = document.querySelector("#map-location-type");
  const officeSource = document.querySelector("#office-source");
  const officeIcon = L.divIcon({
    className: "wic-office-marker",
    html: "W",
    iconSize: [30, 30],
    iconAnchor: [15, 30],
  });

  // Any throw during setup would otherwise leave the container stuck on its
  // loading spinner with nothing surfaced to the user or the console.
  try {
    pinIcon = iconFactory("pin");
    markerIcon = iconFactory("marker");

    map = new L.Map(container, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      zoomControl: false,
    });
    new L.Control.Zoom({ position: "bottomright" }).addTo(map);

    if (isTileTemplate(mapboxIntegrationUrl)) {
      new L.TileLayer(mapboxIntegrationUrl, {
        maxZoom: MAX_ZOOM,
        detectRetina: true,
      }).addTo(map);
    } else {
      new L.TileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: MAX_ZOOM,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(map);
    }

    vendorLayer = new L.LayerGroup().addTo(map);
    observeContainerSize(map, container);
  } catch (error) {
    console.error("Map failed to initialize:", error);
    stopLoading();
    addNotification({
      message: t("map.initFailed", { reason: error?.message ?? error }),
      status: STATUSES.ERROR,
    });
    return;
  }

  const directions = initMapDirections(
    map,
    container,
    document.querySelector("#map-browse"),
    updateNearbyLocations,
  );

  locationType.addEventListener("change", () => {
    const offices = locationType.value === "offices";
    document.querySelector("#store-list-heading").textContent = t(
      offices ? "map.officeHeading" : "map.storeHeading",
    );
    document.querySelector("#map-area-description").textContent = t(
      offices ? "map.officeArea" : "map.storeArea",
    );
    officeSource.hidden = !offices;
    vendorLayer.clearLayers();
    places = [];
    updateNearbyLocations();
  });

  locateButton.addEventListener("click", () => geolocate({ forceUpdate: true }));
  results.addEventListener("click", (event) => {
    const button = event.target.closest("[data-store-index]");
    if (button) {
      places[Number(button.dataset.storeIndex)]?.marker.openPopup();
      container.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    const routeButton = event.target.closest("[data-directions-index]");
    if (routeButton) {
      const place = places[Number(routeButton.dataset.directionsIndex)];
      if (place) directions.open(place.destination);
    }
    if (event.target.closest("[data-retry-stores]")) updateNearbyLocations();
  });

  addLocateControl(map, () => geolocate({ forceUpdate: true }));

  /**
   * Center the map on the user's position or notify on failure.
   *
   * @param {{ forceUpdate?: boolean }} [options]
   */
  function geolocate(options) {
    if (locating) return;
    locating = true;
    locateButton.disabled = true;
    locationStatus.textContent = t("map.locating");
    getPosition(options)
      .then(
        (position) => {
          if (!container.isConnected) return;
          const latlng = [position.coords.latitude, position.coords.longitude];
          if (!userMarker) userMarker = new L.Marker(latlng, { icon: pinIcon }).addTo(map);
          userMarker.setLatLng(latlng);
          if (!directions.isOpen()) map.setView(latlng, DEFAULT_ZOOM);
          locationStatus.textContent = t("map.locationFound");
        },
        (error) => {
          if (!container.isConnected) return;
          locationStatus.textContent = t(
            error?.code === 1 ? "map.locationPermissionHelp" : "map.locationUnavailable",
          );
        },
      )
      .finally(() => {
        locating = false;
        locateButton.disabled = false;
        stopLoading();
      });
  }

  /** Keep the list and markers in sync with the latest visible map area. */
  async function updateNearbyLocations() {
    request?.abort();
    if (!container.isConnected) {
      map.remove();
      return;
    }
    if (directions.isOpen()) return;
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    const bounds = map.getBounds();
    const offices = locationType.value === "offices";
    results.setAttribute("aria-busy", "true");
    results.innerHTML = `<p>${t(offices ? "map.officesLoading" : "map.storesLoading")}</p>`;
    try {
      let records;
      if (offices) {
        if (!officeDirectory) {
          const response = await fetch(basePath("data/wic-offices.json"), {
            signal: controller.signal,
          });
          if (!response.ok) throw new Error(`Request failed: ${response.status}`);
          const directory = await response.json();
          if (!Array.isArray(directory.offices)) throw new Error("Invalid office directory");
          officeDirectory = directory;
        }
        records = officeDirectory.offices;
      } else {
        const response = await fetch(
          apiUrl("/api/vendors/in-bounds", {
            west: bounds.getWest(),
            south: bounds.getSouth(),
            east: bounds.getEast(),
            north: bounds.getNorth(),
            limit: 1000,
          }),
          { headers: { Accept: "application/json" }, signal: controller.signal },
        );
        if (!response.ok) throw new Error(`Request failed: ${response.status}`);
        records = await response.json();
      }
      if (request !== controller || !container.isConnected) return;
      if (offices) {
        officeSource.innerHTML = `<a href="https://myfamily.wic.ca.gov/Home/WICOfficeGrocer" target="_blank" rel="noopener">${t("map.officeSource")}</a> · ${t("map.officeRetrieved", { date: officeDirectory.retrievedAt })}`;
      }
      const unique = new Map();
      for (const record of records) {
        const vendor = normalizeVendor(record);
        if (
          !vendor.name ||
          !Number.isFinite(vendor.lat) ||
          !Number.isFinite(vendor.lng) ||
          !bounds.contains([vendor.lat, vendor.lng])
        )
          continue;
        const key = JSON.stringify([vendor.name, vendor.address, vendor.lat, vendor.lng]);
        unique.set(key, vendor);
      }
      const center = map.getCenter();
      const vendors = [...unique.values()].sort(
        (a, b) => center.distanceTo([a.lat, a.lng]) - center.distanceTo([b.lat, b.lng]),
      );
      vendorLayer.clearLayers();
      places = [];
      results.innerHTML = vendors.length
        ? `<ol class="store-list">${vendors
            .map((vendor, index) => {
              const address = [
                vendor.address,
                vendor.secondAddress,
                `${vendor.city} ${vendor.zip}`.trim(),
              ]
                .filter(Boolean)
                .join(", ");
              const destination = {
                name: vendor.name,
                address,
                latitude: vendor.lat,
                longitude: vendor.lng,
              };
              const details = offices
                ? `${vendor.phone ? `<p class="office-phone">${escapeHtml(vendor.phone)}</p>` : ""}
                   ${vendor.hours ? `<details class="office-hours"><summary>${t("map.officeHours")}</summary><p>${escapeHtml(vendor.hours)}</p></details>` : ""}`
                : "";
              const popup = `<h3>${escapeHtml(vendor.name)}</h3><p class="address">${escapeHtml(address)}</p>${offices && vendor.phone ? `<p>${escapeHtml(vendor.phone)}</p>` : ""}
                <p class="directions"><button type="button" data-popup-directions>${t("map.directions")}</button></p>`;
              const marker = L.marker([vendor.lat, vendor.lng], {
                icon: offices ? officeIcon : markerIcon,
                title: vendor.name,
              })
                .bindPopup(popup)
                .addTo(vendorLayer);
              marker.on("popupopen", ({ popup }) => {
                popup
                  .getElement()
                  .querySelector("[data-popup-directions]")
                  .addEventListener("click", () => directions.open(destination), { once: true });
              });
              places.push({ marker, destination });
              return `<li><h3>${escapeHtml(vendor.name)}</h3><p>${escapeHtml(address)}</p>${details}
            <div class="store-actions"><button type="button" data-store-index="${index}">${t("map.showOnMap")}</button>
            <button type="button" data-directions-index="${index}">${t("map.directions")}</button></div></li>`;
            })
            .join("")}</ol>`
        : `<p>${t(offices ? "map.officesEmpty" : "map.storesEmpty")}</p>`;
    } catch {
      if (request !== controller || !container.isConnected) return;
      vendorLayer.clearLayers();
      places = [];
      results.innerHTML = `<p role="alert">${t(offices ? "map.officesFailed" : "map.locationsFailed")}</p>
        <button type="button" data-retry-stores>${t("map.retryStores")}</button>`;
    } finally {
      clearTimeout(timeout);
      if (request === controller) {
        results.removeAttribute("aria-busy");
        stopLoading();
      }
    }
  }

  map.on("moveend", updateNearbyLocations);

  geolocate();
  updateNearbyLocations();
}

/**
 * Add a custom "locate me" control to the map.
 *
 * @param {L.Map} map - The Leaflet map instance.
 * @param {() => void} onClick - Handler invoked when the control is clicked.
 */
function addLocateControl(map, onClick) {
  const LocateControl = L.Control.extend({
    options: { position: "bottomright" },
    onAdd() {
      const container = L.DomUtil.create("button", "locate-control");
      container.type = "button";
      container.setAttribute("aria-label", t("map.locateTitle"));
      container.title = t("map.locateTitle");
      L.DomEvent.on(container, "click", (e) => {
        L.DomEvent.stop(e);
        onClick();
      });
      return container;
    },
  });
  map.addControl(new LocateControl());
}
