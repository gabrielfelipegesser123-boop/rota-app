const originInput = document.getElementById('originInput');
const destinationInput = document.getElementById('destinationInput');
const stopsList = document.getElementById('stopsList');
const addStopBtn = document.getElementById('addStopBtn');
const calcBtn = document.getElementById('calcBtn');
const formHint = document.getElementById('formHint');

const plannerView = document.getElementById('plannerView');
const routeView = document.getElementById('routeView');
const backBtn = document.getElementById('backBtn');
const editBtn = document.getElementById('editBtn');

const loadingOverlay = document.getElementById('loadingOverlay');
const loadingText = document.getElementById('loadingText');

const timelineEl = document.getElementById('timeline');
const totalDistanceEl = document.getElementById('totalDistance');
const totalTimeEl = document.getElementById('totalTime');
const totalStopsEl = document.getElementById('totalStops');
const routeSubtitleEl = document.getElementById('routeSubtitle');
const sourceBadgeEl = document.getElementById('sourceBadge');
const gmapsBtn = document.getElementById('gmapsBtn');

let stopSeq = 0;
const stops = []; // { id, li, input }
let lastRoute = null;

/* ---------- Stops management ---------- */

function createStopRow() {
  const id = ++stopSeq;
  const li = document.createElement('li');
  li.className = 'stop-row';
  li.dataset.id = id;
  li.innerHTML = `
    <span class="dot dot-stop">•</span>
    <input type="text" placeholder="Cidade no meio do caminho" autocomplete="off">
    <div class="stop-actions">
      <button type="button" class="remove" title="Remover">
        <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
  `;

  const input = li.querySelector('input');
  input.addEventListener('input', validateForm);
  input.addEventListener('paste', (e) => handleStopPaste(e, id));
  li.querySelector('.remove').addEventListener('click', () => removeStop(id));

  return { id, li, input };
}

function addStop() {
  const stop = createStopRow();
  stops.push(stop);
  stopsList.appendChild(stop.li);
  stop.input.focus();
  validateForm();
  return stop;
}

function insertStopAfter(afterId, name) {
  const index = stops.findIndex(s => s.id === afterId);
  const stop = createStopRow();
  stop.input.value = name;
  stops.splice(index + 1, 0, stop);
  stops[index].li.after(stop.li);
  return stop;
}

function removeStop(id) {
  const index = stops.findIndex(s => s.id === id);
  if (index === -1) return;
  stops[index].li.remove();
  stops.splice(index, 1);
  validateForm();
}

/* ---------- Colar lista de cidades de uma vez ---------- */

function splitCityList(text) {
  return text
    .split(/[\n,;\t]+/)
    .map(s => s.trim().replace(/^(\d+[.)-]|[-•*])\s*/, '').trim())
    .filter(s => s.length > 0);
}

function handleStopPaste(e, id) {
  const text = (e.clipboardData || window.clipboardData).getData('text');
  const cities = splitCityList(text);
  if (cities.length <= 1) return; // colagem normal de uma cidade só, não intercepta

  e.preventDefault();
  const stop = stops.find(s => s.id === id);
  stop.input.value = cities[0];

  let afterId = id;
  for (let i = 1; i < cities.length; i++) {
    const inserted = insertStopAfter(afterId, cities[i]);
    afterId = inserted.id;
  }
  validateForm();
}

addStopBtn.addEventListener('click', addStop);

/* ---------- Form validation ---------- */

function validateForm() {
  const ready = originInput.value.trim().length > 0 && destinationInput.value.trim().length > 0;
  calcBtn.disabled = !ready;
  formHint.textContent = ready
    ? 'Tudo pronto! Adicione cidades no meio do caminho se quiser.'
    : 'Informe pelo menos a saída e a chegada.';
}

originInput.addEventListener('input', validateForm);
destinationInput.addEventListener('input', validateForm);

/* ---------- Geocoding (Nominatim / OpenStreetMap) ---------- */

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function geocodeCity(rawName) {
  const query = rawName.trim().replace('/', ', ') + ', Brasil';
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&accept-language=pt-BR&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Falha ao buscar "${rawName}"`);
  const data = await res.json();
  if (!data.length) throw new Error(`Cidade não encontrada: "${rawName}"`);
  return { name: rawName.trim(), lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon) };
}

async function geocodeAll(names, onProgress) {
  const results = [];
  for (let i = 0; i < names.length; i++) {
    onProgress(i + 1, names.length, names[i]);
    results.push(await geocodeCity(names[i]));
    if (i < names.length - 1) await sleep(1100); // respeita limite de 1 req/s do Nominatim
  }
  return results;
}

/* ---------- Distance matrix: rota real (OSRM) com fallback geométrico ---------- */

function haversineKm(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.asin(Math.sqrt(h));
}

const ROAD_FACTOR = 1.3; // estrada real costuma ser ~30% mais longa que linha reta
const FALLBACK_SPEED_KMH = 75;

function fallbackMatrix(points) {
  const n = points.length;
  const distances = Array.from({ length: n }, () => new Array(n).fill(0));
  const durations = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const km = haversineKm(points[i], points[j]) * ROAD_FACTOR;
      distances[i][j] = km * 1000;
      durations[i][j] = (km / FALLBACK_SPEED_KMH) * 3600;
    }
  }
  return { distances, durations, real: false };
}

async function getDistanceMatrix(points) {
  try {
    const coords = points.map(p => `${p.lon},${p.lat}`).join(';');
    const url = `https://router.project-osrm.org/table/v1/driving/${coords}?annotations=distance,duration`;
    const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
    if (!res.ok) throw new Error('OSRM indisponível');
    const data = await res.json();
    if (data.code !== 'Ok') throw new Error('OSRM não retornou rota');
    return { distances: data.distances, durations: data.durations, real: true };
  } catch (e) {
    return fallbackMatrix(points);
  }
}

/* ---------- Otimização de ordem (TSP com origem/destino fixos) ---------- */

function pathDistance(distances, path) {
  let total = 0;
  for (let i = 0; i < path.length - 1; i++) total += distances[path[i]][path[i + 1]];
  return total;
}

function permutations(arr) {
  if (arr.length <= 1) return [arr];
  const result = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = arr.slice(0, i).concat(arr.slice(i + 1));
    for (const p of permutations(rest)) result.push([arr[i], ...p]);
  }
  return result;
}

function bruteForceOrder(distances, waypointIdx, startIdx, endIdx) {
  let best = null;
  let bestDist = Infinity;
  for (const perm of permutations(waypointIdx)) {
    const path = [startIdx, ...perm, endIdx];
    const d = pathDistance(distances, path);
    if (d < bestDist) { bestDist = d; best = path; }
  }
  return best;
}

function nearestNeighborOrder(distances, waypointIdx, startIdx, endIdx) {
  const remaining = new Set(waypointIdx);
  const path = [startIdx];
  let current = startIdx;
  while (remaining.size) {
    let closest = null;
    let closestDist = Infinity;
    for (const idx of remaining) {
      if (distances[current][idx] < closestDist) { closestDist = distances[current][idx]; closest = idx; }
    }
    path.push(closest);
    remaining.delete(closest);
    current = closest;
  }
  path.push(endIdx);
  return path;
}

function twoOptImprove(distances, path) {
  let improved = true;
  const n = path.length;
  while (improved) {
    improved = false;
    for (let i = 1; i < n - 2; i++) {
      for (let j = i + 1; j < n - 1; j++) {
        const before = distances[path[i - 1]][path[i]] + distances[path[j]][path[j + 1]];
        const after = distances[path[i - 1]][path[j]] + distances[path[i]][path[j + 1]];
        if (after < before - 1e-6) {
          const segment = path.slice(i, j + 1).reverse();
          path.splice(i, segment.length, ...segment);
          improved = true;
        }
      }
    }
  }
  return path;
}

function optimizeOrder(distances, n) {
  const startIdx = 0;
  const endIdx = n - 1;
  const waypointIdx = [];
  for (let i = 1; i < n - 1; i++) waypointIdx.push(i);

  if (waypointIdx.length === 0) return [startIdx, endIdx];
  if (waypointIdx.length <= 7) return bruteForceOrder(distances, waypointIdx, startIdx, endIdx);

  const initial = nearestNeighborOrder(distances, waypointIdx, startIdx, endIdx);
  return twoOptImprove(distances, initial);
}

/* ---------- Formatação ---------- */

function formatDuration(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  if (h === 0) return `${m}min`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}min`;
}

function markerContent(kind, index) {
  if (kind === 'origin') return '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/></svg>';
  if (kind === 'destination') return '<svg viewBox="0 0 24 24"><path d="M12 2C7.6 2 4 5.6 4 10c0 6 8 12 8 12s8-6 8-12c0-4.4-3.6-8-8-8zm0 11a3 3 0 110-6 3 3 0 010 6z"/></svg>';
  return index;
}

/* ---------- Fluxo principal ---------- */

function setLoading(text) {
  loadingText.textContent = text;
  loadingOverlay.classList.remove('hidden');
}

function hideLoading() {
  loadingOverlay.classList.add('hidden');
}

async function calculateRoute() {
  const cityNames = [
    originInput.value.trim(),
    ...stops.map(s => s.input.value.trim()).filter(v => v.length > 0),
    destinationInput.value.trim(),
  ];

  calcBtn.disabled = true;
  setLoading('Localizando cidades...');

  let points;
  try {
    points = await geocodeAll(cityNames, (i, total, name) => {
      loadingText.textContent = `Localizando cidade ${i} de ${total}: ${name}`;
    });
  } catch (err) {
    hideLoading();
    calcBtn.disabled = false;
    formHint.textContent = err.message + ' — confira o nome e tente novamente.';
    formHint.style.color = '#f87171';
    return;
  }

  setLoading('Calculando a rota mais rápida...');
  const { distances, durations, real } = await getDistanceMatrix(points);

  const order = optimizeOrder(distances, points.length);
  const orderedPoints = order.map(idx => points[idx]);

  let cumulativeKm = 0;
  let cumulativeMin = 0;
  const legs = orderedPoints.map((point, i) => {
    const kind = i === 0 ? 'origin' : i === orderedPoints.length - 1 ? 'destination' : 'stop';
    if (i === 0) return { name: point.name, kind, lat: point.lat, lon: point.lon, legKm: 0, legMin: 0, cumulativeKm: 0 };
    const fromIdx = order[i - 1];
    const toIdx = order[i];
    const km = distances[fromIdx][toIdx] / 1000;
    const min = durations[fromIdx][toIdx] / 60;
    cumulativeKm += km;
    cumulativeMin += min;
    return { name: point.name, kind, lat: point.lat, lon: point.lon, legKm: km, legMin: min, cumulativeKm };
  });

  lastRoute = { legs, totalKm: cumulativeKm, totalMin: cumulativeMin, real };
  renderRoute(legs, cumulativeKm, cumulativeMin, real);
  hideLoading();
  calcBtn.disabled = false;

  plannerView.classList.add('hidden');
  routeView.classList.remove('hidden');
}

function renderRoute(legs, totalKm, totalMin, real) {
  const stopCount = legs.length - 2;

  totalDistanceEl.textContent = `${Math.round(totalKm)} km`;
  totalTimeEl.textContent = formatDuration(totalMin);
  totalStopsEl.textContent = stopCount;
  routeSubtitleEl.textContent = `${legs.length} cidades · ordem otimizada automaticamente`;

  sourceBadgeEl.className = `source-badge ${real ? 'real' : 'estimate'}`;
  sourceBadgeEl.textContent = real
    ? '● Rota real calculada (OSRM)'
    : '● Estimativa geográfica (serviço de rota indisponível no momento)';

  timelineEl.innerHTML = '';
  let stopIndex = 0;
  legs.forEach((leg, i) => {
    if (leg.kind === 'stop') stopIndex++;
    const li = document.createElement('li');
    li.className = `tl-item is-${leg.kind}`;

    const metaText = i === 0
      ? 'Ponto de partida'
      : `<span class="leg-distance">${Math.round(leg.legKm)} km</span> desde a cidade anterior · ${formatDuration(leg.legMin)} · ${Math.round(leg.cumulativeKm)} km acumulados`;

    li.innerHTML = `
      <span class="tl-marker">${markerContent(leg.kind, stopIndex)}</span>
      <div class="tl-city">${leg.name}</div>
      <div class="tl-meta">${metaText}</div>
    `;
    timelineEl.appendChild(li);
  });

  const waypointsParam = legs.slice(1, -1).map(l => `${l.lat},${l.lon}`).join('|');
  const originParam = `${legs[0].lat},${legs[0].lon}`;
  const destParam = `${legs[legs.length - 1].lat},${legs[legs.length - 1].lon}`;
  let gmapsUrl = `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${originParam}&destination=${destParam}`;
  if (waypointsParam) gmapsUrl += `&waypoints=${encodeURIComponent(waypointsParam)}`;
  gmapsBtn.href = gmapsUrl;
}

/* ---------- Navegação ---------- */

calcBtn.addEventListener('click', () => {
  if (calcBtn.disabled) return;
  formHint.style.color = '';
  calculateRoute();
});

function goBackToPlanner() {
  routeView.classList.add('hidden');
  plannerView.classList.remove('hidden');
}

backBtn.addEventListener('click', goBackToPlanner);
editBtn.addEventListener('click', goBackToPlanner);

/* ---------- Exportar ---------- */

function csvEscape(value) {
  const str = String(value);
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportCsv() {
  if (!lastRoute) return;
  const rows = [
    ['Etapa', 'Origem', 'Destino', 'Distância (km)', 'Tempo estimado', 'Distância acumulada (km)'],
  ];
  const { legs } = lastRoute;
  for (let i = 1; i < legs.length; i++) {
    rows.push([
      i,
      legs[i - 1].name,
      legs[i].name,
      Math.round(legs[i].legKm),
      formatDuration(legs[i].legMin),
      Math.round(legs[i].cumulativeKm),
    ]);
  }
  rows.push([]);
  rows.push(['TOTAL', '', '', Math.round(lastRoute.totalKm), formatDuration(lastRoute.totalMin), '']);

  const csv = '﻿' + rows.map(r => r.map(csvEscape).join(';')).join('\r\n');
  downloadFile('rota-plus-plano.csv', csv, 'text/csv;charset=utf-8');
}

function exportPdf() {
  if (!lastRoute) return;
  const { legs, totalKm, totalMin, real } = lastRoute;

  let rowsHtml = '';
  for (let i = 1; i < legs.length; i++) {
    rowsHtml += `<tr>
      <td>${i}</td>
      <td>${legs[i - 1].name}</td>
      <td>${legs[i].name}</td>
      <td>${Math.round(legs[i].legKm)} km</td>
      <td>${formatDuration(legs[i].legMin)}</td>
      <td>${Math.round(legs[i].cumulativeKm)} km</td>
    </tr>`;
  }

  const printReport = document.getElementById('printReport');
  printReport.innerHTML = `
    <h1>Plano de rota — Rota+</h1>
    <p class="print-sub">${legs[0].name} → ${legs[legs.length - 1].name} · ${legs.length} cidades · ${real ? 'distâncias reais (OSRM)' : 'estimativa geográfica'}</p>
    <table>
      <thead>
        <tr><th>Etapa</th><th>Origem</th><th>Destino</th><th>Distância</th><th>Tempo</th><th>Acumulado</th></tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <p class="print-total">Total: ${Math.round(totalKm)} km · ${formatDuration(totalMin)}</p>
  `;

  window.print();
}

document.getElementById('exportCsvBtn').addEventListener('click', exportCsv);
document.getElementById('exportPdfBtn').addEventListener('click', exportPdf);

/* ---------- PWA: instalar no celular e manter atualizado ---------- */

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}

/* ---------- Init ---------- */

addStop();
validateForm();
