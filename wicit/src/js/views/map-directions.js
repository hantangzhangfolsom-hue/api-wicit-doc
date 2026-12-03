import * as L from "leaflet";
import { apiUrl } from "../lib/config.js";
import { getDirection, getLocale, t, tHtml } from "../i18n/index.js";
import { escapeHtml } from "../lib/utility.js";

const defaultRoutingUrl = "https://routing.openstreetmap.de/routed-car/route/v1/driving";
const routingUrl = (import.meta.env.VITE_ROUTING_BASE_URL || defaultRoutingUrl).replace(/\/$/, "");
const routingCredit =
  routingUrl === defaultRoutingUrl
    ? '<a href="https://routing.openstreetmap.de/about.html">FOSSGIS / OSRM</a>'
    : '<a href="https://project-osrm.org/">OSRM</a>';
const routingAttribution =
  `Routing ${routingCredit} · ` +
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · ' +
  '<a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>';
const instructionLanguages = { ar: "ar", es: "es", ko: "ko", ru: "ru", vi: "vi", zh: "zh-Hans" };
let lastRouteRequest = -Infinity;

export function MapDirectionsView() {
  return `
    <section class="map-directions" aria-labelledby="map-directions-heading" hidden>
      <button type="button" class="directions-back">${t("directions.back")}</button>
      <h2 id="map-directions-heading">${t("directions.heading")}</h2>
      <p class="directions-destination">
        <strong data-destination-name></strong>
        <span data-destination-address></span>
      </p>
      <form>
        <label for="directions-address">${t("directions.start")}</label>
        <input class="form-control" id="directions-address" name="address" type="text"
          maxlength="200" autocomplete="off" placeholder="${escapeHtml(t("directions.placeholder"))}"
          aria-describedby="directions-privacy" required />
        <div class="directions-matches" hidden>
          <label for="directions-match">${t("directions.selectAddress")}</label>
          <select class="form-select" id="directions-match"></select>
        </div>
        <p id="directions-privacy">${t("directions.privacy")}</p>
        <button type="submit">${t("directions.submit")}</button>
      </form>
      <p class="directions-status" role="status"></p>
      <div class="directions-result"></div>
      <a class="directions-external" target="_blank" rel="noopener noreferrer">${t("directions.googleMaps")}</a>
    </section>`;
}

async function lookupAddress(address, signal) {
  const response = await fetch(apiUrl("/api/directions/address"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ address }),
    signal,
  });
  if (!response.ok) throw new Error("directions.addressFailed");
  return response.json();
}

async function drivingRoute(start, destination, signal) {
  const now = performance.now();
  if (now - lastRouteRequest < 1000) throw new Error("directions.rateLimited");
  lastRouteRequest = now;
  const points = [start, destination]
    .map(({ latitude, longitude }) => `${longitude.toFixed(6)},${latitude.toFixed(6)}`)
    .join(";");
  const options =
    "overview=full&geometries=geojson&steps=true&generate_hints=false&radiuses=1000;1000";
  const response = await fetch(`${routingUrl}/${points}?${options}`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal,
  });
  if (response.status === 429) throw new Error("directions.rateLimited");
  const payload = await response.json();
  if (payload.code === "NoRoute" || payload.code === "NoSegment") {
    throw new Error("directions.noRoute");
  }
  if (!response.ok || !payload.routes?.[0]) throw new Error("directions.routeFailed");
  return payload.routes[0];
}

function displayDistance(meters) {
  const locale = getLocale();
  const smallDistance = meters < 161;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: smallDistance ? "foot" : "mile",
    maximumFractionDigits: smallDistance ? 0 : 1,
  }).format(smallDistance ? Math.round(meters / 0.3048 / 10) * 10 : meters / 1609.344);
}

async function routeInstructions(route, destination) {
  const { default: createCompiler } = await import("osrm-text-instructions");
  const compiler = createCompiler("v5");
  const locale = getLocale();
  const language = Object.hasOwn(instructionLanguages, locale)
    ? instructionLanguages[locale]
    : "en";
  const steps = route.legs.flatMap((leg, legIndex) =>
    leg.steps.map((step) => ({
      instruction: compiler.compile(language, step, {
        legIndex,
        legCount: route.legs.length,
        waypointName: destination.name,
      }),
      distance: step.distance > 0 ? displayDistance(step.distance) : "",
    })),
  );
  return `
    <h3>${t("directions.steps")}</h3>
    <ol class="directions-steps" lang="${language}" dir="${language === "en" ? "ltr" : getDirection()}">
      ${steps
        .map(
          ({ instruction, distance }) =>
            `<li>${escapeHtml(instruction)}${distance ? `<span>${escapeHtml(distance)}</span>` : ""}</li>`,
        )
        .join("")}
    </ol>`;
}

export function initMapDirections(map, mapContainer, browse, onClose) {
  const panel = document.querySelector(".map-directions");
  const form = panel.querySelector("form");
  const input = form.elements.address;
  const submit = form.querySelector('button[type="submit"]');
  const matchPanel = form.querySelector(".directions-matches");
  const matchSelect = panel.querySelector("#directions-match");
  const status = panel.querySelector(".directions-status");
  const result = panel.querySelector(".directions-result");
  const externalLink = panel.querySelector(".directions-external");
  const browseZoom = map.getMinZoom();
  const layers = L.layerGroup().addTo(map);
  let destination;
  let matches = [];
  let currentRequest;
  let browseView;

  const isOpen = () => !panel.hidden;

  function clearRoute() {
    currentRequest?.abort();
    currentRequest = null;
    submit.disabled = false;
    status.textContent = "";
    result.replaceChildren();
    layers.clearLayers();
  }

  function clearRequest() {
    clearRoute();
    matches = [];
    matchPanel.hidden = true;
    matchSelect.replaceChildren();
  }

  function open(place) {
    if (!isOpen()) browseView = { center: map.getCenter(), zoom: map.getZoom() };
    clearRequest();
    destination = place;
    panel.querySelector("[data-destination-name]").textContent = place.name;
    panel.querySelector("[data-destination-address]").textContent = place.address;
    const query = new URLSearchParams({
      api: "1",
      destination: `${place.latitude},${place.longitude}`,
    });
    externalLink.href = `https://www.google.com/maps/dir/?${query}`;
    browse.hidden = true;
    panel.hidden = false;
    map.closePopup();
    input.focus();
  }

  panel.querySelector(".directions-back").addEventListener("click", () => {
    clearRequest();
    form.reset();
    map.setMinZoom(browseZoom);
    map.setView(browseView.center, browseView.zoom);
    panel.hidden = true;
    browse.hidden = false;
    browse.querySelector("select").focus();
    onClose();
  });

  input.addEventListener("input", clearRequest);
  matchSelect.addEventListener("change", clearRoute);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (currentRequest) return;
    const address = input.value.trim();
    if (!address) {
      status.textContent = t("directions.enterAddress");
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const active = () => currentRequest === controller && mapContainer.isConnected;
    const timer = setTimeout(() => controller.abort(), 20000);
    currentRequest = controller;
    submit.disabled = true;
    result.replaceChildren();
    layers.clearLayers();
    try {
      if (!matches.length) {
        status.textContent = t("directions.findingAddress");
        const found = await lookupAddress(address, signal);
        if (!active()) return;
        if (!found.length) throw new Error("directions.addressMissing");
        matches = found;
        if (matches.length > 1) {
          matches.forEach((match, index) =>
            matchSelect.add(new Option(match.label, String(index))),
          );
          matchPanel.hidden = false;
          status.textContent = t("directions.chooseMatch");
          matchSelect.focus();
          return;
        }
      }

      const start = matches[Number(matchSelect.value)];
      status.textContent = t("directions.calculating");
      const route = await drivingRoute(start, destination, signal);
      const instructions = await routeInstructions(route, destination);
      if (!active()) return;
      const path = L.geoJSON(route.geometry, {
        attribution: routingAttribution,
        style: { color: "#254eae", weight: 6, opacity: 0.85 },
      }).addTo(layers);
      L.circleMarker([start.latitude, start.longitude], {
        radius: 8,
        color: "#fff",
        fillColor: "#254eae",
        fillOpacity: 1,
      })
        .bindTooltip(t("directions.startMarker"))
        .addTo(layers);
      L.circleMarker([destination.latitude, destination.longitude], {
        radius: 8,
        color: "#fff",
        fillColor: "#a54232",
        fillOpacity: 1,
      })
        .bindTooltip(t("directions.destinationMarker"))
        .addTo(layers);
      map.setMinZoom(2);
      const showRoute = () => {
        map.fitBounds(path.getBounds(), { padding: [34, 34], maxZoom: 16 });
        mapContainer.scrollIntoView({ block: "nearest" });
      };
      const time = new Intl.NumberFormat(getLocale(), {
        style: "unit",
        unit: "minute",
        maximumFractionDigits: 0,
      }).format(Math.max(1, Math.round(route.duration / 60)));
      status.textContent = t("directions.summary", {
        time,
        distance: displayDistance(route.distance),
      });
      result.innerHTML = `
        <p>${tHtml("directions.from", { address: start.label })}</p>
        <button type="button" data-show-route>${t("directions.showRoute")}</button>
        ${instructions}`;
      result.querySelector("[data-show-route]").addEventListener("click", showRoute);
      map.fitBounds(path.getBounds(), { padding: [34, 34], maxZoom: 16 });
    } catch (error) {
      if (!active()) return;
      const key = signal.aborted
        ? "directions.timeout"
        : error.message?.startsWith("directions.")
          ? error.message
          : "directions.routeFailed";
      status.textContent = t(key);
    } finally {
      clearTimeout(timer);
      if (active()) {
        submit.disabled = false;
        currentRequest = null;
      }
    }
  });

  map.on("unload", clearRequest);
  return { open, isOpen };
}
