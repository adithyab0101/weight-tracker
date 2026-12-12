const STORAGE_KEY = 'scalesync_standalone_v1';
const KG_TO_LBS = 2.20462262185;
const todayStr = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

let state = loadState();
let selectedPersonId = state.individuals[0]?.id || '';
let logUnit = state.displayUnit;
let ocrUnit = state.displayUnit;
let chartRange = '30';
let chartPersonFilter = 'all';
let chartInstance = null;
let pendingBackup = null;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  const initial = {
    displayUnit: 'kg',
    individuals: [
      { id: 'p1', name: 'Alex', color: '#0A84FF', unit: 'kg' },
      { id: 'p2', name: 'Maya', color: '#30B0C7', unit: 'kg' }
    ],
    entries: []
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
  return initial;
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

const toKg = (w, u) => Math.round((u === 'kg' ? w : w / KG_TO_LBS) * 100) / 100;
const fromKg = (kg, u) => Math.round((u === 'kg' ? kg : kg * KG_TO_LBS) * 10) / 10;

// Navigation
document.querySelectorAll('.tab-bar button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.tab-bar button').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
    document.getElementById('pageTitle').textContent = btn.textContent;
    if (tab === 'trends') renderChart();
  });
});

// Unit toggles
function bindSegmented(containerId, onSelect) {
  const el = document.getElementById(containerId);
  el.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      onSelect(btn);
    });
  });
}
bindSegmented('logUnitToggle', (b) => { logUnit = b.dataset.unit; });
bindSegmented('ocrUnitToggle', (b) => { ocrUnit = b.dataset.unit; });
bindSegmented('displayUnitToggle', (b) => { state.displayUnit = b.dataset.unit; saveState(); renderAll(); });
bindSegmented('rangeToggle', (b) => { chartRange = b.dataset.range; renderChart(); });

// Quick Log
document.getElementById('dateInput').value = todayStr();
document.getElementById('quickLogForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const weight = parseFloat(document.getElementById('weightInput').value);
  const date = document.getElementById('dateInput').value || todayStr();
  const note = document.getElementById('noteInput').value.trim();
  if (!weight || weight <= 0 || !selectedPersonId) return;
  state.entries.unshift({
    id: 'e_' + Date.now(),
    individualId: selectedPersonId,
    date,
    weight: Math.round(weight * 10) / 10,
    unit: logUnit,
    weightKg: toKg(weight, logUnit),
    note,
    source: 'manual'
  });
  saveState();
  document.getElementById('weightInput').value = '';
  document.getElementById('noteInput').value = '';
  renderAll();
});

document.getElementById('historyFilter').addEventListener('change', renderHistory);

function renderAll() {
  if (!state.individuals.some((p) => p.id === selectedPersonId)) {
    selectedPersonId = state.individuals[0]?.id || '';
  }
  renderPersonChips();
  renderFilterOptions();
  renderHistory();
  renderPeopleTab();
  renderChart();
}

function renderPersonChips() {
  const row = document.getElementById('personChips');
  row.innerHTML = '';
  state.individuals.forEach((p) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip ${p.id === selectedPersonId ? 'active' : ''}`;
    btn.textContent = p.name;
    btn.onclick = () => { selectedPersonId = p.id; renderPersonChips(); };
    row.appendChild(btn);
  });
}

function renderFilterOptions() {
  const sel = document.getElementById('historyFilter');
  const prev = sel.value || 'all';
  sel.innerHTML = '<option value="all">All</option>' +
    state.individuals.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  sel.value = state.individuals.some((p) => p.id === prev) ? prev : 'all';

  const personOptions = state.individuals.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  document.getElementById('ocrPersonSelect').innerHTML = personOptions;
  document.getElementById('editEntryPerson').innerHTML = personOptions;
}

function renderHistory() {
  const filter = document.getElementById('historyFilter').value || 'all';
  const list = document.getElementById('historyList');
  const map = new Map(state.individuals.map((p) => [p.id, p]));
  const items = state.entries
    .filter((e) => filter === 'all' || e.individualId === filter)
    .sort((a, b) => b.date.localeCompare(a.date));

  if (!items.length) {
    list.innerHTML = '<p class="muted">No weight entries yet.</p>';
    return;
  }
  list.innerHTML = '';
  items.forEach((entry) => {
    const p = map.get(entry.individualId);
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'list-row';
    const val = fromKg(entry.weightKg, state.displayUnit).toFixed(1);
    row.innerHTML = `
      <div>
        <strong>${p ? p.name : 'Unknown'}</strong>
        <div class="muted">${entry.date}${entry.source === 'ocr' ? ' · Photo OCR' : ''}${entry.note ? ' · ' + entry.note : ''}</div>
      </div>
      <strong>${val} ${state.displayUnit}</strong>`;
    row.onclick = () => openEditEntry(entry);
    list.appendChild(row);
  });
}

function renderPeopleTab() {
  const list = document.getElementById('peopleList');
  list.innerHTML = '';
  state.individuals.forEach((p) => {
    const count = state.entries.filter((e) => e.individualId === p.id).length;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'list-row';
    row.innerHTML = `<div><strong>${p.name}</strong><div class="muted">${count} entries · prefers ${p.unit}</div></div><span style="color:#0A84FF;font-weight:600">Edit</span>`;
    row.onclick = () => openPersonModal(p);
    list.appendChild(row);
  });
}

// Chart.js Group Trend
function renderChart() {
  const chips = document.getElementById('chartFilterChips');
  chips.innerHTML = '';
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `chip ${chartPersonFilter === 'all' ? 'active' : ''}`;
  allBtn.textContent = 'All Group';
  allBtn.onclick = () => { chartPersonFilter = 'all'; renderChart(); };
  chips.appendChild(allBtn);

  state.individuals.forEach((p) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `chip ${chartPersonFilter === p.id ? 'active' : ''}`;
    b.textContent = p.name;
    b.onclick = () => { chartPersonFilter = p.id; renderChart(); };
    chips.appendChild(b);
  });

  let minDate = '';
  if (chartRange !== 'all') {
    const d = new Date();
    d.setDate(d.getDate() - parseInt(chartRange, 10));
    minDate = d.toISOString().slice(0, 10);
  }
  const filtered = state.entries.filter((e) => (!minDate || e.date >= minDate) && (chartPersonFilter === 'all' || e.individualId === chartPersonFilter));
  const dates = Array.from(new Set(filtered.map((e) => e.date))).sort();
  const visiblePeople = chartPersonFilter === 'all' ? state.individuals : state.individuals.filter((p) => p.id === chartPersonFilter);

  const datasets = visiblePeople.map((p) => {
    const byDate = new Map(filtered.filter((e) => e.individualId === p.id).map((e) => [e.date, fromKg(e.weightKg, state.displayUnit)]));
    return {
      label: p.name,
      data: dates.map((d) => byDate.get(d) ?? null),
      borderColor: p.color,
      backgroundColor: p.color,
      tension: 0.3,
      spanGaps: true
    };
  });

  if (chartInstance) chartInstance.destroy();
  chartInstance = new Chart(document.getElementById('trendChart'), {
    type: 'line',
    data: { labels: dates, datasets },
    options: { responsive: true, maintainAspectRatio: false }
  });
}

// OCR Scanner
const ocrModal = document.getElementById('ocrModal');
document.getElementById('openScanBtn').onclick = () => {
  document.getElementById('ocrDateInput').value = todayStr();
  document.getElementById('ocrPersonSelect').value = selectedPersonId;
  ocrModal.classList.remove('hidden');
};
document.getElementById('closeOcrBtn').onclick = () => ocrModal.classList.add('hidden');
document.getElementById('takePhotoBtn').onclick = () => document.getElementById('ocrCameraInput').click();
document.getElementById('pickPhotoBtn').onclick = () => document.getElementById('ocrFileInput').click();

async function handleOcrFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const img = document.getElementById('ocrPreview');
  img.src = URL.createObjectURL(file);
  img.classList.remove('hidden');
  const status = document.getElementById('ocrStatus');
  status.textContent = 'Reading scale digits...';

  const worker = await Tesseract.createWorker('eng');
  try {
    const { data: { text } } = await worker.recognize(file);
    const cleaned = text.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/,/g, '.');
    const match = cleaned.match(/\b\d{2,3}\.\d{1,2}\b/) || cleaned.match(/\b\d{2,3}\b/);
    if (match) {
      document.getElementById('ocrWeightInput').value = parseFloat(match[0]).toFixed(1);
      status.textContent = `Detected "${match[0]}". Confirm or edit below.`;
    } else {
      status.textContent = 'Could not read a number clearly. Please enter it manually.';
    }
  } finally {
    await worker.terminate();
  }
}
document.getElementById('ocrCameraInput').onchange = handleOcrFile;
document.getElementById('ocrFileInput').onchange = handleOcrFile;

document.getElementById('ocrForm').onsubmit = (e) => {
  e.preventDefault();
  const weight = parseFloat(document.getElementById('ocrWeightInput').value);
  const individualId = document.getElementById('ocrPersonSelect').value;
  const date = document.getElementById('ocrDateInput').value;
  if (!weight || !individualId) return;
  state.entries.unshift({
    id: 'e_' + Date.now(), individualId, date, weight, unit: ocrUnit,
    weightKg: toKg(weight, ocrUnit), note: '', source: 'ocr'
  });
  saveState();
  ocrModal.classList.add('hidden');
  renderAll();
};

// Edit / Delete Entry
const editModal = document.getElementById('editEntryModal');
function openEditEntry(entry) {
  document.getElementById('editEntryId').value = entry.id;
  document.getElementById('editEntryWeight').value = entry.weight.toFixed(1);
  document.getElementById('editEntryUnit').value = entry.unit;
  document.getElementById('editEntryPerson').value = entry.individualId;
  document.getElementById('editEntryDate').value = entry.date;
  document.getElementById('editEntryNote').value = entry.note || '';
  editModal.classList.remove('hidden');
}
document.getElementById('closeEditEntryBtn').onclick = () => editModal.classList.add('hidden');
document.getElementById('editEntryForm').onsubmit = (e) => {
  e.preventDefault();
  const id = document.getElementById('editEntryId').value;
  const weight = parseFloat(document.getElementById('editEntryWeight').value);
  const unit = document.getElementById('editEntryUnit').value;
  state.entries = state.entries.map((entry) => entry.id === id ? {
    ...entry,
    individualId: document.getElementById('editEntryPerson').value,
    date: document.getElementById('editEntryDate').value,
    weight, unit, weightKg: toKg(weight, unit),
    note: document.getElementById('editEntryNote').value.trim()
  } : entry);
  saveState();
  editModal.classList.add('hidden');
  renderAll();
};
document.getElementById('deleteEntryBtn').onclick = () => {
  const id = document.getElementById('editEntryId').value;
  state.entries = state.entries.filter((e) => e.id !== id);
  saveState();
  editModal.classList.add('hidden');
  renderAll();
};

// Add / Edit Person
const personModal = document.getElementById('personModal');
function openPersonModal(person = null) {
  document.getElementById('personModalTitle').textContent = person ? 'Edit Person' : 'Add Person';
  document.getElementById('personIdInput').value = person ? person.id : '';
  document.getElementById('personNameInput').value = person ? person.name : '';
  document.getElementById('personUnitInput').value = person ? person.unit : 'kg';
  document.getElementById('personColorInput').value = person ? person.color : '#0A84FF';
  document.getElementById('deletePersonBtn').classList.toggle('hidden', !person || state.individuals.length <= 1);
  personModal.classList.remove('hidden');
}
document.getElementById('openAddPersonBtn').onclick = () => openPersonModal(null);
document.getElementById('addPersonTabBtn').onclick = () => openPersonModal(null);
document.getElementById('closePersonModalBtn').onclick = () => personModal.classList.add('hidden');
document.getElementById('personForm').onsubmit = (e) => {
  e.preventDefault();
  const id = document.getElementById('personIdInput').value;
  const name = document.getElementById('personNameInput').value.trim();
  const unit = document.getElementById('personUnitInput').value;
  const color = document.getElementById('personColorInput').value;
  if (!name) return;
  if (id) {
    state.individuals = state.individuals.map((p) => p.id === id ? { ...p, name, unit, color } : p);
  } else {
    state.individuals.push({ id: 'p_' + Date.now(), name, unit, color });
  }
  saveState();
  personModal.classList.add('hidden');
  renderAll();
};
document.getElementById('deletePersonBtn').onclick = () => {
  const id = document.getElementById('personIdInput').value;
  state.individuals = state.individuals.filter((p) => p.id !== id);
  state.entries = state.entries.filter((e) => e.individualId !== id);
  saveState();
  personModal.classList.add('hidden');
  renderAll();
};

// JSON / CSV Backup & Restore
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
document.getElementById('exportJsonBtn').onclick = () => {
  downloadBlob(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }), `scalesync-backup-${todayStr()}.json`);
};
document.getElementById('exportCsvBtn').onclick = () => {
  const map = new Map(state.individuals.map((p) => [p.id, p.name]));
  const rows = ['Date,Person,Weight,Unit,Weight_kg,Source,Note',
    ...state.entries.map((e) => [e.date, map.get(e.individualId) || '', e.weight, e.unit, e.weightKg, e.source, `"${(e.note || '').replace(/"/g, '""')}"`].join(','))
  ].join('\n');
  downloadBlob(new Blob([rows], { type: 'text/csv' }), `scalesync-weights-${todayStr()}.csv`);
};
document.getElementById('importJsonBtn').onclick = () => document.getElementById('importJsonInput').click();
document.getElementById('importJsonInput').onchange = async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const parsed = JSON.parse(await file.text());
  if (!Array.isArray(parsed.individuals) || !Array.isArray(parsed.entries)) return;
  pendingBackup = parsed;
  document.getElementById('restoreSummary').textContent = `Found ${parsed.individuals.length} people and ${parsed.entries.length} entries.`;
  document.getElementById('restoreConfirmBox').classList.remove('hidden');
};
document.getElementById('restoreMergeBtn').onclick = () => {
  if (!pendingBackup) return;
  const pMap = new Map([...state.individuals, ...pendingBackup.individuals].map((p) => [p.id, p]));
  const eMap = new Map([...state.entries, ...pendingBackup.entries].map((e) => [e.id, e]));
  state.individuals = Array.from(pMap.values());
  state.entries = Array.from(eMap.values());
  pendingBackup = null;
  document.getElementById('restoreConfirmBox').classList.add('hidden');
  saveState(); renderAll();
};
document.getElementById('restoreOverwriteBtn').onclick = () => {
  if (!pendingBackup) return;
  state = { displayUnit: pendingBackup.displayUnit || 'kg', individuals: pendingBackup.individuals, entries: pendingBackup.entries };
  pendingBackup = null;
  document.getElementById('restoreConfirmBox').classList.add('hidden');
  saveState(); renderAll();
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
renderAll();