// AgriSensa BioFertilizer Studio - SPA Application Logic

let availableMaterials = [];
let solidNPKChart = null;
let solidCNDecayChart = null;
let economicsChart = null;
let liquidModuleInitialized = false;
let solidCalcController = null;

// Latest calculated states for Print/PDF export
let lastSolidCalc = null;
let lastSolidOpt = null;
let lastBatchBrew = null;
let lastFieldSchedule = null;
let lastTankDose = null;
let lastLiquidSNI = null;
let lastChemPOC = null;
let lastEconomics = null;

// Firebase Auth state
let firebaseAuthInstance = null;
let firebaseEnabled = false;
let currentFirebaseUser = null;

// Initialize on DOM Loaded
document.addEventListener('DOMContentLoaded', () => {
  checkServerHealth();
  initFirebaseAuth();
  initNavigation();
  initSolidMaterials();
  initSolidPresets();
  initEconomicsModule();
  initPrintButtons();
  initDatabaseHistoryModule();
});

async function getAuthHeaders() {
  if (!currentFirebaseUser) return {};
  try {
    const token = await currentFirebaseUser.getIdToken();
    return { 'Authorization': `Bearer ${token}` };
  } catch {
    return {};
  }
}

async function initFirebaseAuth() {
  const loginBtn = document.getElementById('btn-google-login');
  const logoutBtn = document.getElementById('btn-google-logout');
  const userPill = document.getElementById('auth-user-pill');
  const userName = document.getElementById('auth-user-name');

  loginBtn?.addEventListener('click', signInWithGoogle);
  logoutBtn?.addEventListener('click', async () => {
    if (firebaseAuthInstance) {
      await firebaseAuthInstance.signOut();
    }
  });

  try {
    const res = await fetch('/api/auth/config');
    if (!res.ok) return;
    const cfg = await res.json();
    if (!cfg.enabled || typeof firebase === 'undefined') {
      firebaseEnabled = false;
      loadSavedFormulas();
      return;
    }

    firebaseEnabled = true;
    if (!firebase.apps.length) {
      firebase.initializeApp({
        apiKey: cfg.apiKey,
        authDomain: cfg.authDomain,
        projectId: cfg.projectId,
        appId: cfg.appId
      });
    }
    firebaseAuthInstance = firebase.auth();

    // Handle redirect sign-in result if popup fallback was used
    firebaseAuthInstance.getRedirectResult().catch((err) => {
      showAuthError(err);
    });

    firebaseAuthInstance.onAuthStateChanged(async (user) => {
      currentFirebaseUser = user || null;
      if (user) {
        setBoxError('auth-error-banner', null);
        if (loginBtn) loginBtn.style.display = 'none';
        if (userPill) userPill.style.display = 'inline-flex';
        if (userName) userName.textContent = user.displayName || user.email || 'Pengguna';
        await syncUserPricesFromDB();
        await loadSavedFormulas();
      } else {
        if (loginBtn) loginBtn.style.display = 'inline-flex';
        if (userPill) userPill.style.display = 'none';
        if (userName) userName.textContent = '';
        await loadSavedFormulas();
      }
    });
  } catch (err) {
    console.error('Firebase init error:', err);
    showAuthError(err);
  }
}

function showAuthError(err) {
  if (!err) return;
  const code = err.code || '';
  let msg = '';
  if (code === 'auth/unauthorized-domain') {
    msg = `Domain "${window.location.hostname}" belum diizinkan di Firebase. Tambahkan di Firebase Console > Authentication > Settings > Authorized domains.`;
  } else if (code === 'auth/operation-not-allowed') {
    msg = 'Provider Google belum diaktifkan di Firebase Console > Authentication > Sign-in method > Google > Enable.';
  } else if (code === 'auth/popup-closed-by-user') {
    msg = 'Jendela login Google ditutup sebelum proses selesai.';
  } else if (code === 'auth/configuration-not-found') {
    msg = 'Firebase Authentication belum diinisialisasi. Buka Firebase Console > Authentication > klik Get Started, lalu aktifkan Google.';
  } else {
    msg = `Login Google gagal (${code || 'error'}): ${err.message || 'Periksa pengaturan Firebase Auth.'}`;
  }
  setBoxError('auth-error-banner', msg);
}

async function signInWithGoogle() {
  if (!firebaseAuthInstance || typeof firebase === 'undefined') return null;
  setBoxError('auth-error-banner', null);
  const provider = new firebase.auth.GoogleAuthProvider();
  try {
    const result = await firebaseAuthInstance.signInWithPopup(provider);
    return result.user;
  } catch (err) {
    console.error('Google Sign-In error:', err);
    if (err && (err.code === 'auth/popup-blocked' || err.code === 'auth/cancelled-popup-request')) {
      try {
        await firebaseAuthInstance.signInWithRedirect(provider);
      } catch (redirErr) {
        showAuthError(redirErr);
      }
      return null;
    }
    showAuthError(err);
    return null;
  }
}

async function syncUserPricesFromDB() {
  if (!currentFirebaseUser) return;
  try {
    const authHeaders = await getAuthHeaders();
    const res = await fetch('/api/db/prices', { headers: authHeaders });
    if (!res.ok) return;
    const data = await res.json();
    const dbPrices = data.prices || {};
    if (Object.keys(dbPrices).length === 0) return;

    saveChemPrices(dbPrices);
    document.querySelectorAll('.chem-price-input').forEach(inp => {
      const name = inp.getAttribute('data-chem-name');
      if (name && dbPrices[name] !== undefined) {
        inp.value = dbPrices[name];
        const meta = document.querySelector(`.chem-price-meta[data-chem-name="${CSS.escape(name)}"]`);
        if (meta) meta.textContent = `Rp ${Number(dbPrices[name]).toLocaleString('id-ID')}/kg`;
      }
    });
    if (liquidModuleInitialized) {
      calculateFermentedChemicalPOC();
    }
  } catch {
    // ignore sync errors
  }
}

async function checkServerHealth() {
  const badge = document.getElementById('server-status-badge');
  const text = document.getElementById('server-status-text');
  if (!badge || !text) return;

  try {
    const res = await fetch('/api/health');
    if (res.ok) {
      const data = await res.json();
      badge.classList.remove('status-offline');
      text.textContent = data.database === 'connected' ? 'Server & PostgreSQL Aktif' : 'Server Terhubung';
    } else {
      throw new Error('Health check failed');
    }
  } catch {
    badge.classList.add('status-offline');
    text.textContent = 'Server Terputus';
  }
}

async function parseApiError(res, fallbackMsg) {
  try {
    const err = await res.json();
    if (typeof err.detail === 'string') return err.detail;
    if (Array.isArray(err.detail) && err.detail.length > 0) {
      return err.detail.map(e => e.msg || JSON.stringify(e)).join('; ');
    }
  } catch {
    // ignore JSON parse errors
  }
  return fallbackMsg;
}

function setBoxError(boxId, message) {
  const box = document.getElementById(boxId);
  if (!box) return;
  if (message) {
    box.textContent = message;
    box.style.display = 'block';
  } else {
    box.textContent = '';
    box.style.display = 'none';
  }
}

function syncChipPressed(chips, activeChip) {
  chips.forEach(c => {
    const isActive = c === activeChip;
    c.classList.toggle('active', isActive);
    c.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });
}

// 1. Navigation & Tab Switcher (WAI-ARIA Tabs + Keyboard)
function initNavigation() {
  const mainTabs = Array.from(document.querySelectorAll('.master-tabs .tab-btn'));
  const tabPanels = document.querySelectorAll('.tab-panel');

  function activateMainTab(btn) {
    mainTabs.forEach(b => {
      const isSelected = b === btn;
      b.classList.toggle('active', isSelected);
      b.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      b.setAttribute('tabindex', isSelected ? '0' : '-1');
    });
    tabPanels.forEach(p => p.classList.remove('active'));

    const target = btn.getAttribute('data-target');
    const panel = document.getElementById(target);
    if (panel) panel.classList.add('active');

    if (target === 'tab-liquid' && !liquidModuleInitialized) {
      liquidModuleInitialized = true;
      initLiquidModule();
    }
  }

  mainTabs.forEach((btn, idx) => {
    btn.addEventListener('click', () => activateMainTab(btn));
    btn.addEventListener('keydown', (e) => {
      let nextIdx = null;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % mainTabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + mainTabs.length) % mainTabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = mainTabs.length - 1;
      if (nextIdx !== null) {
        e.preventDefault();
        mainTabs[nextIdx].focus();
        activateMainTab(mainTabs[nextIdx]);
      }
    });
  });

  initSubTabs('solid-sub-tabs', 'solid-sub-panel');
  initSubTabs('liquid-sub-tabs', 'liquid-sub-panel');
}

function initSubTabs(btnContainerClass, panelClass) {
  const buttons = Array.from(document.querySelectorAll(`.${btnContainerClass} .sub-tab-btn`));

  function activateSubTab(btn) {
    const parent = btn.closest('.glass-card') || document;
    const siblingBtns = Array.from(parent.querySelectorAll(`.${btnContainerClass} .sub-tab-btn`));
    siblingBtns.forEach(b => {
      const isSelected = b === btn;
      b.classList.toggle('active', isSelected);
      b.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      b.setAttribute('tabindex', isSelected ? '0' : '-1');
    });
    parent.querySelectorAll(`.${panelClass}`).forEach(p => p.style.display = 'none');

    const targetId = btn.getAttribute('data-subtarget');
    const targetPanel = document.getElementById(targetId);
    if (targetPanel) targetPanel.style.display = 'block';
  }

  buttons.forEach((btn, idx) => {
    btn.addEventListener('click', () => activateSubTab(btn));
    btn.addEventListener('keydown', (e) => {
      let nextIdx = null;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = buttons.length - 1;
      if (nextIdx !== null) {
        e.preventDefault();
        buttons[nextIdx].focus();
        activateSubTab(buttons[nextIdx]);
      }
    });
  });
}

// 2. Solid Fertilizer Module (Fitur 1: Pupuk Padat)
async function initSolidMaterials() {
 const container = document.getElementById('solid-materials-list');
 if (!container) return;

 try {
  const res = await fetch('/api/solid/materials');
  if (!res.ok) throw new Error('Gagal memuat bahan baku');
  const data = await res.json();
  availableMaterials = data.materials || [];

  container.innerHTML = '';
  availableMaterials.forEach((mat, idx) => {
   let defaultVal = 0;
   if (mat.name === 'Kotoran Sapi') defaultVal = 500;
   else if (mat.name === 'Sekam Padi Mentah') defaultVal = 200;
   else if (mat.name === 'Dedak Padi Halus (Katul)') defaultVal = 30;
   else if (mat.name === 'Dolomit (Kapur Pertanian)') defaultVal = 50;

   const row = document.createElement('div');
   row.className = 'material-row';
   row.innerHTML = `
   <div class="material-info">
   <label class="material-name" for="mat-input-${idx}">${mat.name}</label>
   <div class="material-tag">${mat.category} | C/N: ${mat.c_n_ratio} | N: ${mat.n_pct}% P: ${mat.p_pct}% K: ${mat.k_pct}%</div>
   </div>
   <div class="material-input-wrap">
   <input type="number" min="0" step="5" value="${defaultVal}"
   data-name="${mat.name}" class="mat-weight-input" id="mat-input-${idx}">
   <span style="font-size:0.8rem; color:var(--text-muted);">kg</span>
   </div>
   `;
   container.appendChild(row);
  });

 // Trigger first calculation
 calculateSolidFormula();

 // Listen for changes
 container.querySelectorAll('.mat-weight-input').forEach(input => {
 input.addEventListener('input', debounce(calculateSolidFormula, 350));
 });

 // Day slider listener
 const daySlider = document.getElementById('solid-days-input');
 const dayDisplay = document.getElementById('solid-days-display');
 if (daySlider) {
 const debouncedCalculateSolid = debounce(calculateSolidFormula, 120);
 daySlider.addEventListener('input', (e) => {
 if (dayDisplay) dayDisplay.textContent = `Hari ke-${e.target.value}`;
 debouncedCalculateSolid();
 });
 }

 } catch (err) {
 console.error('Failed loading solid materials:', err);
 container.innerHTML = '<p style="color:var(--danger);">Gagal memuat bahan baku dari server.</p>';
 }
}

async function calculateSolidFormula() {
 const inputs = document.querySelectorAll('.mat-weight-input');
 const materials = [];

 inputs.forEach(inp => {
 const val = parseFloat(inp.value) || 0;
 if (val > 0) {
 materials.push({
 name: inp.getAttribute('data-name'),
 weight_kg: val
 });
 }
 });

 if (materials.length === 0) {
  setBoxError('solid-calc-error', null);
  document.getElementById('solid-weight-metric').textContent = '0 kg';
  document.getElementById('solid-npk-metric').textContent = '0% - 0% - 0%';
  document.getElementById('solid-cn-metric').textContent = '0:1';
  document.getElementById('solid-cn-sub').textContent = 'Awal: -';
  document.getElementById('solid-phase-metric').textContent = '-';
  document.getElementById('solid-phase-sub').textContent = 'Belum ada bahan';
  const suitElem = document.getElementById('solid-suitability-note');
  if (suitElem) suitElem.innerHTML = '<strong>Karakter Pupuk:</strong> Masukkan berat minimal satu bahan baku (&gt; 0 kg) untuk mulai menghitung.';
  const sniTbody = document.getElementById('solid-sni-tbody');
  if (sniTbody) sniTbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:var(--text-muted);">Masukkan berat bahan baku untuk melihat validasi SNI.</td></tr>';
  renderSolidNPKChart(0, 0, 0, 0);
  return;
 }

 const days = parseInt(document.getElementById('solid-days-input')?.value || '0', 10);

 if (solidCalcController) solidCalcController.abort();
 solidCalcController = new AbortController();
 setBoxError('solid-calc-error', null);

 try {
  const res = await fetch('/api/solid/calculate', {
   method: 'POST',
   headers: { 'Content-Type': 'application/json' },
   signal: solidCalcController.signal,
   body: JSON.stringify({
    materials: materials,
    fermentation_days: days
   })
  });

  if (!res.ok) {
   const msg = await parseApiError(res, 'Gagal menghitung formulasi pupuk padat.');
   setBoxError('solid-calc-error', msg);
   return;
  }
  const result = await res.json();
  renderSolidCalculation(result);

 } catch (err) {
  if (err.name === 'AbortError') return;
  console.error('Solid calculation error:', err);
  setBoxError('solid-calc-error', 'Koneksi ke server gagal saat menghitung formula pupuk padat.');
 }
}

function renderSolidCalculation(data) {
 lastSolidCalc = data;
 // 1. Metric Cards
 document.getElementById('solid-weight-metric').textContent = `${data.total_wet_weight_kg.toLocaleString()} kg`;
    const weightSub = document.getElementById('solid-weight-sub');
    if (weightSub) weightSub.textContent = `Basis Kering: ${data.total_dry_weight_kg.toLocaleString()} kg (Kadar Air: ${data.initial_moisture_pct}%)`;
 document.getElementById('solid-npk-metric').textContent = `${data.dry_basis_n_pct}% - ${data.dry_basis_p2o5_pct}% - ${data.dry_basis_k2o_pct}%`;
 document.getElementById('solid-cn-metric').textContent = `${data.estimated_current_c_n_ratio}:1`;
 document.getElementById('solid-cn-sub').textContent = `Awal: ${data.initial_c_n_ratio}:1`;
 document.getElementById('solid-phase-metric').textContent = data.temperature_range;
 document.getElementById('solid-phase-sub').textContent = data.fermentation_phase;

 // 2. Suitability note
 const suitElem = document.getElementById('solid-suitability-note');
 if (suitElem) suitElem.innerHTML = `<strong>Karakter Pupuk:</strong> ${data.suitability}`;

 // 3. SNI Table
 const sniTbody = document.getElementById('solid-sni-tbody');
 if (sniTbody) {
 sniTbody.innerHTML = '';
 data.sni_evaluation.forEach(item => {
 const badgeClass = item.status.includes('Lolos') ? 'pass' : (item.status.includes('Kurang') ? 'fail' : 'warning');
 const tr = document.createElement('tr');
 tr.innerHTML = `
 <td><strong>${item.parameter}</strong></td>
 <td>${item.measured_value} ${item.unit}</td>
 <td>${item.standard_range} ${item.unit}</td>
 <td><span class="status-badge ${badgeClass}">${item.status}</span></td>
 `;
 sniTbody.appendChild(tr);
 });
 }

 // 4. Update NPK Bar Chart
 renderSolidNPKChart(data.dry_basis_n_pct, data.dry_basis_p2o5_pct, data.dry_basis_k2o_pct, data.dry_basis_c_pct);

 // 5. Update C/N Decay Curve
 renderSolidCNDecayChart(data.initial_c_n_ratio, parseInt(document.getElementById('solid-days-input')?.value || '0'));
}

function renderSolidNPKChart(n, p, k, c) {
 const ctx = document.getElementById('solid-npk-canvas');
 if (!ctx) return;

 if (solidNPKChart) {
 solidNPKChart.data.datasets[0].data = [n, p, k, c];
 solidNPKChart.update('none');
 return;
 }

 solidNPKChart = new Chart(ctx, {
 type: 'bar',
 data: {
 labels: ['Nitrogen (N)', 'Fosfat (P₂O₅)', 'Kalium (K₂O)', 'C-Organik (%)'],
 datasets: [{
 label: 'Kandungan Hara Terhitung (%)',
 data: [n, p, k, c],
 backgroundColor: [
 'rgba(16, 185, 129, 0.8)',
 'rgba(59, 130, 246, 0.8)',
 'rgba(245, 158, 11, 0.8)',
 'rgba(148, 163, 184, 0.8)'
 ],
 borderRadius: 6
 }]
 },
 options: {
 responsive: true,
 maintainAspectRatio: false,
 plugins: {
 legend: { display: false }
 },
 scales: {
 y: {
 beginAtZero: true,
 grid: { color: 'rgba(0, 0, 0, 0.06)' },
 ticks: { color: '#475569' }
 },
 x: {
 grid: { display: false },
 ticks: { color: '#0f172a' }
 }
 }
 }
 });
}

function renderSolidCNDecayChart(initialCN, currentDay) {
 const ctx = document.getElementById('solid-cn-canvas');
 if (!ctx) return;

 const days = [0, 3, 7, 10, 14, 18, 21, 28];
 const targetStable = 12.5;
 const cnValues = days.map(d => {
 const decay = Math.exp(-0.035 * d);
 return Math.max(10.0, targetStable + (initialCN - targetStable) * decay);
 });

 if (solidCNDecayChart) {
 solidCNDecayChart.data.datasets[0].data = cnValues;
 solidCNDecayChart.options.scales.y.max = Math.max(40, initialCN + 5);
 solidCNDecayChart.update('none');
 return;
 }

 solidCNDecayChart = new Chart(ctx, {
 type: 'line',
 data: {
 labels: days.map(d => `H-${d}`),
 datasets: [
 {
 label: 'Proyeksi Rasio C/N',
 data: cnValues,
 borderColor: '#0369a1',
 backgroundColor: 'rgba(3, 105, 161, 0.1)',
 fill: true,
 tension: 0.35,
 borderWidth: 2
 },
 {
 label: 'Batas Ideal SNI (10-20)',
 data: days.map(() => 20),
 borderColor: 'rgba(16, 185, 129, 0.6)',
 borderDash: [5, 5],
 fill: false,
 pointRadius: 0
 }
 ]
 },
 options: {
 responsive: true,
 maintainAspectRatio: false,
 plugins: {
 legend: {
 labels: { color: '#334155' }
 }
 },
 scales: {
 y: {
 min: 5,
 max: Math.max(40, initialCN + 5),
 grid: { color: 'rgba(0, 0, 0, 0.06)' },
 ticks: { color: '#475569' }
 },
 x: {
 grid: { display: false },
 ticks: { color: '#0f172a' }
 }
 }
 }
 });
}

// Solid Optimizer Handler
async function runSolidOptimizer() {
 const targetWeight = parseFloat(document.getElementById('opt-target-weight')?.value || '1000');
 const targetCN = parseFloat(document.getElementById('opt-target-cn')?.value || '28');
 const priority = document.getElementById('opt-priority')?.value || 'balanced';

 const checked = [];
 document.querySelectorAll('.opt-mat-checkbox:checked').forEach(cb => {
  checked.push(cb.value);
 });

 if (checked.length < 2) {
  setBoxError('opt-validation-error', 'Pilih minimal 2 bahan baku yang tersedia untuk dioptimasi.');
  return;
 }
 if (isNaN(targetWeight) || targetWeight <= 10) {
  setBoxError('opt-validation-error', 'Target berat total harus lebih besar dari 10 kg.');
  return;
 }
 setBoxError('opt-validation-error', null);

 const btn = document.getElementById('btn-run-optimizer');
 if (btn) {
  btn.disabled = true;
  btn.textContent = 'Menghitung takaran optimal...';
 }

 try {
  const res = await fetch('/api/solid/optimize', {
   method: 'POST',
   headers: { 'Content-Type': 'application/json' },
   body: JSON.stringify({
    target_total_weight_kg: targetWeight,
    target_c_n_ratio: targetCN,
    available_materials: checked,
    priority: priority
   })
  });

  if (!res.ok) {
   const msg = await parseApiError(res, 'Gagal mengoptimasi takaran bahan.');
   setBoxError('opt-validation-error', msg);
   return;
  }

  const data = await res.json();
  renderOptimizationResult(data);

 } catch (err) {
  console.error('Optimizer error:', err);
  setBoxError('opt-validation-error', 'Koneksi ke server gagal saat menjalankan optimasi.');
 } finally {
  if (btn) {
   btn.disabled = false;
   btn.textContent = 'Hitung Takaran Optimal';
  }
 }
}

function renderOptimizationResult(data) {
 lastSolidOpt = data;
 const resBox = document.getElementById('opt-results-box');
 const placeholder = document.getElementById('opt-placeholder');
 if (!resBox) return;

 if (placeholder) placeholder.style.display = 'none';
 resBox.style.display = 'block';
 resBox.innerHTML = `
 <div class="info-callout" style="margin-top:0; margin-bottom:14px;">
 <h3 style="color:var(--primary-dark); font-size:0.95rem; margin-bottom:4px;">Takaran Optimal Berhasil Dihitung</h3>
 <p style="font-size:0.88rem; color:var(--text-main);">Target C/N: <strong>${data.target_c_n_ratio}:1</strong> | Tercapai: <strong>${data.estimated_achieved_c_n}:1</strong> | Estimasi NPK: <strong>${data.estimated_npk}</strong></p>
 </div>
 <div class="table-responsive" style="margin-bottom:14px;">
 <table class="sni-table">
 <thead>
 <tr>
 <th>Bahan Baku Rekomendasi</th>
 <th>Takaran Optimal</th>
 <th>Proporsi</th>
 <th>Peran Agroteknis</th>
 </tr>
 </thead>
 <tbody>
 ${data.materials.map(m => `
 <tr>
 <td><strong>${m.name}</strong></td>
 <td style="color:var(--primary); font-weight:700;">${m.recommended_wet_kg} kg</td>
 <td>${m.percentage}%</td>
 <td style="font-size:0.82rem; color:var(--text-muted);">${m.role}</td>
 </tr>
 `).join('')}
 </tbody>
 </table>
 </div>
 <div style="display:flex; gap:8px; flex-wrap:wrap;">
 <button type="button" class="btn btn-secondary btn-sm" id="btn-apply-opt-formula">
 Terapkan Takaran Ini ke Formulator Utama
 </button>
 <button type="button" class="btn btn-secondary btn-sm" id="btn-print-solid-opt">
 Cetak / PDF
 </button>
 </div>
 `;

 document.getElementById('btn-apply-opt-formula')?.addEventListener('click', () => {
  applyOptimizedToInputs(data.materials);
 });
 document.getElementById('btn-print-solid-opt')?.addEventListener('click', printSolidOptReport);
}

function applyOptimizedToInputs(materials) {
 // Reset all inputs to 0
 document.querySelectorAll('.mat-weight-input').forEach(inp => inp.value = 0);

 // Apply new values
 materials.forEach(m => {
 const inp = document.querySelector(`.mat-weight-input[data-name="${m.name}"]`);
 if (inp) inp.value = m.recommended_wet_kg;
 });

 // Switch to first subtab
 const firstSubTab = document.querySelector('.solid-sub-tabs .sub-tab-btn[data-subtarget="solid-sub-calc"]');
 if (firstSubTab) firstSubTab.click();

 calculateSolidFormula();
}

// Preset Solid Recipes
async function initSolidPresets() {
 const listContainer = document.getElementById('solid-recipes-container');
 if (!listContainer) return;

 try {
  const res = await fetch('/api/solid/recipes');
  if (!res.ok) throw new Error('Gagal memuat resep bokashi');
  const data = await res.json();
  const recipes = data.recipes || [];

  if (recipes.length === 0) {
   listContainer.innerHTML = '<div class="empty-state">Belum ada resep bokashi yang tersedia.</div>';
  } else {
   listContainer.innerHTML = '';
   recipes.forEach(rc => {
    const card = document.createElement('div');
    card.className = 'recipe-card';
    card.innerHTML = `
    <div class="recipe-header">
    <div class="recipe-title">${rc.title}</div>
    <span class="recipe-tag">Waktu: ${rc.fermentation_time}</span>
    </div>
    <div class="recipe-summary">${rc.summary}</div>
    <div style="font-size:0.85rem; font-weight:700; color:var(--accent-sky); margin-bottom:8px;">Komposisi Bahan:</div>
    <div class="ingredient-pills">
    ${rc.materials.map(m => `<span class="pill"><strong>${m.name}:</strong> ${m.qty}</span>`).join('')}
    </div>
    <div style="font-size:0.85rem; font-weight:700; color:var(--text-main); margin-bottom:8px;">Tahapan Pembuatan:</div>
    <ol class="step-list">
    ${rc.steps.map(s => `<li>${s}</li>`).join('')}
    </ol>
    `;
    listContainer.appendChild(card);
   });
  }

 } catch (err) {
  console.error('Failed loading solid recipes:', err);
  listContainer.innerHTML = '<div class="alert-error" role="alert">Gagal memuat referensi resep bokashi dari server.</div>';
 }

 // Attach optimizer trigger button
 document.getElementById('btn-run-optimizer')?.addEventListener('click', runSolidOptimizer);
}

// Global states for POC
let allPocRecipes = [];
let allMols = [];
let troubleshootData = [];
let tankMixData = [];
let currentGlobalRecipeVol = 20;

// 3. Enriched Liquid Fertilizer Module (Fitur 2: Pupuk Organik Cair)
function initLiquidModule() {
  initPOCBatchBrewModule();
  initPOCFieldScheduleModule();
  initPOCRecipesModule();
  initMOLModule();
  initPOCTroubleshootModule();
  initFermentedChemicalPOCModule();

  // SNI Check
  document.getElementById('btn-check-liquid-sni')?.addEventListener('click', checkLiquidSNI);
}

// 3.1 Smart POC Batch Brew Formulator
function initPOCBatchBrewModule() {
  const volInput = document.getElementById('brew-vol-input');
  const purposeSelect = document.getElementById('brew-purpose-select');
  const ftypeSelect = document.getElementById('brew-ftype-select');
  const calcBtn = document.getElementById('btn-calc-batch-brew');

  // Quick Preset Chips for Drum Volume
  const volChips = document.querySelectorAll('#brew-vol-chips .chip-btn');
  volChips.forEach(chip => {
    chip.addEventListener('click', () => {
      syncChipPressed(volChips, chip);
      const vol = chip.getAttribute('data-vol');
      if (volInput) {
        volInput.value = vol;
        calculatePOCBatchBrew();
      }
    });
  });

  calcBtn?.addEventListener('click', calculatePOCBatchBrew);
  purposeSelect?.addEventListener('change', calculatePOCBatchBrew);
  ftypeSelect?.addEventListener('change', calculatePOCBatchBrew);

  // Initial calculation
  calculatePOCBatchBrew();
}

async function calculatePOCBatchBrew() {
  const vol = parseFloat(document.getElementById('brew-vol-input')?.value || '100');
  const purpose = document.getElementById('brew-purpose-select')?.value || 'all_purpose';
  const ftype = document.getElementById('brew-ftype-select')?.value || 'anaerob';

  if (isNaN(vol) || vol < 1) {
    setBoxError('brew-error-box', 'Volume drum minimal 1 Liter.');
    return;
  }
  setBoxError('brew-error-box', null);

  const btn = document.getElementById('btn-calc-batch-brew');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Menghitung formulasi batch...';
  }

  try {
    const res = await fetch('/api/liquid/batch-brew', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drum_volume_liters: vol,
        purpose: purpose,
        fermentation_type: ftype
      })
    });

    if (!res.ok) {
      const msg = await parseApiError(res, 'Gagal menghitung formulasi batch POC.');
      setBoxError('brew-error-box', msg);
      return;
    }
    const data = await res.json();
    renderPOCBatchBrewResult(data);
  } catch (err) {
    console.error('Batch brew error:', err);
    setBoxError('brew-error-box', 'Koneksi ke server gagal saat menghitung formulasi batch.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Hitung Takaran Batch & Panduan Fermentasi';
    }
  }
}

function renderPOCBatchBrewResult(data) {
  lastBatchBrew = data;
  const placeholder = document.getElementById('brew-placeholder');
  const resultsBox = document.getElementById('brew-results-box');
  const badgePurpose = document.getElementById('brew-badge-purpose');

  if (placeholder) placeholder.style.display = 'none';
  if (resultsBox) resultsBox.style.display = 'block';
  if (badgePurpose) badgePurpose.textContent = data.fermentation_type;

  // 1. Metrics
  document.getElementById('brew-metric-eff').textContent = `${data.effective_liquid_liters} L`;
  document.getElementById('brew-metric-headspace').textContent = `${data.headspace_liters} L (15%)`;
  document.getElementById('brew-metric-npk').textContent = data.estimated_npk;
  document.getElementById('brew-metric-cost').textContent = `Rp ${data.estimated_cost_per_liter.toLocaleString()} / L`;

  // 2. Ingredients Table
  const tbody = document.getElementById('brew-ingredients-tbody');
  if (tbody) {
    tbody.innerHTML = '';
    data.ingredients.forEach(item => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${item.name}</strong></td>
        <td style="color:var(--primary); font-weight:700;">${item.amount} ${item.unit}</td>
        <td><span class="status-badge pass">${item.category}</span></td>
        <td style="font-size:0.82rem; color:var(--text-muted);">${item.role}</td>
        <td style="font-size:0.85rem; color:var(--text-main);">Rp ${item.cost_est.toLocaleString()}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  // 3. Degas text
  const degasText = document.getElementById('brew-degas-text');
  if (degasText) degasText.textContent = data.degassing_protocol;

  // 4. Preparation steps
  const stepsList = document.getElementById('brew-steps-list');
  if (stepsList) {
    stepsList.innerHTML = '';
    data.preparation_steps.forEach(step => {
      const li = document.createElement('li');
      li.textContent = step;
      stepsList.appendChild(li);
    });
  }

  // 5. Indicators
  const indList = document.getElementById('brew-indicators-list');
  if (indList) {
    indList.innerHTML = '';
    data.maturation_indicators.forEach(ind => {
      const li = document.createElement('li');
      li.style.marginBottom = '4px';
      li.textContent = ind;
      indList.appendChild(li);
    });
  }
}

// 3.2 Field Scale Scheduler & Dosing
function initPOCFieldScheduleModule() {
  const modeBtnField = document.getElementById('mode-btn-field');
  const modeBtnTank = document.getElementById('mode-btn-tank');
  const fieldInputs = document.getElementById('schedule-field-inputs');
  const tankInputs = document.getElementById('schedule-tank-inputs');
  const fieldResults = document.getElementById('field-schedule-results');
  const tankResults = document.getElementById('dose-result-box');
  const placeholder = document.getElementById('schedule-placeholder');

  // Mode Toggle
  modeBtnField?.addEventListener('click', () => {
    modeBtnField.className = 'btn btn-sm btn-primary';
    modeBtnTank.className = 'btn btn-sm btn-secondary';
    modeBtnField.setAttribute('aria-pressed', 'true');
    modeBtnTank.setAttribute('aria-pressed', 'false');
    setBoxError('schedule-error-box', null);
    if (fieldInputs) fieldInputs.style.display = 'block';
    if (tankInputs) tankInputs.style.display = 'none';
    if (tankResults) tankResults.style.display = 'none';
    calculateFieldSchedule();
  });

  modeBtnTank?.addEventListener('click', () => {
    modeBtnTank.className = 'btn btn-sm btn-primary';
    modeBtnField.className = 'btn btn-sm btn-secondary';
    modeBtnTank.setAttribute('aria-pressed', 'true');
    modeBtnField.setAttribute('aria-pressed', 'false');
    setBoxError('schedule-error-box', null);
    if (fieldInputs) fieldInputs.style.display = 'none';
    if (tankInputs) tankInputs.style.display = 'block';
    if (fieldResults) fieldResults.style.display = 'none';
    if (placeholder) placeholder.style.display = 'block';
  });

  // Area chips
  const areaChips = document.querySelectorAll('#field-area-chips .chip-btn');
  const areaInput = document.getElementById('field-area-input');
  areaChips.forEach(chip => {
    chip.addEventListener('click', () => {
      syncChipPressed(areaChips, chip);
      const area = chip.getAttribute('data-area');
      if (areaInput) {
        areaInput.value = area;
        calculateFieldSchedule();
      }
    });
  });

  document.getElementById('btn-calc-field-schedule')?.addEventListener('click', calculateFieldSchedule);
  document.getElementById('field-crop-select')?.addEventListener('change', calculateFieldSchedule);
  document.getElementById('field-tank-cap-select')?.addEventListener('change', calculateFieldSchedule);

  // Tank calc button
  document.getElementById('btn-calc-dose')?.addEventListener('click', calculateLiquidDose);

  // Initial field schedule run
  calculateFieldSchedule();
}

async function calculateFieldSchedule() {
  const crop = document.getElementById('field-crop-select')?.value || 'Padi Sawah';
  const area = parseFloat(document.getElementById('field-area-input')?.value || '1000');
  const tankCap = parseFloat(document.getElementById('field-tank-cap-select')?.value || '16');

  if (isNaN(area) || area <= 0) {
    setBoxError('schedule-error-box', 'Luas lahan harus lebih besar dari 0 m².');
    return;
  }
  setBoxError('schedule-error-box', null);

  const btn = document.getElementById('btn-calc-field-schedule');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Menyusun jadwal...';
  }

  try {
    const res = await fetch('/api/liquid/field-schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        crop_name: crop,
        land_area_sqm: area,
        tank_capacity_liters: tankCap
      })
    });

    if (!res.ok) {
      const msg = await parseApiError(res, 'Gagal menyusun jadwal aplikasi lapangan.');
      setBoxError('schedule-error-box', msg);
      return;
    }
    const data = await res.json();
    renderFieldScheduleResult(data);
  } catch (err) {
    console.error('Schedule error:', err);
    setBoxError('schedule-error-box', 'Koneksi ke server gagal saat menyusun jadwal.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Susun Kalender Aplikasi & Kebutuhan Musim';
    }
  }
}

function renderFieldScheduleResult(data) {
  lastFieldSchedule = data;
  const placeholder = document.getElementById('schedule-placeholder');
  const resultsBox = document.getElementById('field-schedule-results');
  const badge = document.getElementById('schedule-output-badge');

  if (placeholder) placeholder.style.display = 'none';
  if (resultsBox) resultsBox.style.display = 'block';
  if (badge) badge.textContent = `${data.crop_name} (${data.land_area_desc})`;

  // Metrics
  document.getElementById('field-metric-poc').textContent = `${data.total_seasonal_poc_liters} L`;
  document.getElementById('field-metric-poc-sub').textContent = `Lahan ${data.land_area_desc}`;
  document.getElementById('field-metric-water').textContent = `${data.total_seasonal_water_liters} L`;
  document.getElementById('field-metric-water-sub').textContent = `± ${Math.round(data.total_seasonal_water_liters / data.tank_capacity_liters)} Tangki Total`;
  document.getElementById('field-metric-rounds').textContent = `${data.total_spraying_rounds} Fase`;

  // Savings
  const savingsText = document.getElementById('field-savings-text');
  if (savingsText) savingsText.textContent = data.economic_savings_est;

  // Timeline
  const container = document.getElementById('field-timeline-container');
  if (container) {
    container.innerHTML = '';
    data.stages.forEach(st => {
      const item = document.createElement('div');
      item.className = 'timeline-item';
      item.innerHTML = `
        <div class="timeline-header">
          <div class="timeline-stage-title">${st.stage_name}</div>
          <span class="timeline-timing">${st.timing}</span>
        </div>
        <p style="font-size:0.84rem; color:var(--text-muted); margin-bottom:6px;"><strong>Target Fokus:</strong> ${st.target_focus}</p>
        <div style="display:flex; flex-wrap:wrap; gap:10px; font-size:0.84rem; background:var(--bg-main); padding:8px 10px; border-radius:6px; margin-bottom:6px;">
          <span><strong>Dosis per Tangki:</strong> <span style="color:var(--primary); font-weight:700;">${st.dose_per_tank}</span></span>
          <span><strong>Metode:</strong> ${st.method}</span>
          <span><strong>Volume Musim Ini:</strong> ${st.poc_volume_est} L POC / ${st.water_volume_est} L Air</span>
        </div>
        <div style="font-size:0.82rem; color:var(--text-muted);"><em>Catatan: ${st.notes}</em></div>
      `;
      container.appendChild(item);
    });
  }

  // Rules list
  const rulesList = document.getElementById('field-rules-list');
  if (rulesList) {
    rulesList.innerHTML = '';
    data.application_rules.forEach(rule => {
      const li = document.createElement('li');
      li.style.marginBottom = '4px';
      li.textContent = rule;
      rulesList.appendChild(li);
    });
  }
}

// 3.3 Enriched POC Recipes with Filtering, Search & Dynamic Volume Scaling
async function initPOCRecipesModule() {
  const container = document.getElementById('liquid-recipes-container');
  const searchInput = document.getElementById('recipe-search-input');
  const filterChips = document.querySelectorAll('#recipe-filter-chips .chip-btn');
  const scaleChips = document.querySelectorAll('#recipe-global-scale-chips .chip-btn');
  const scaleInput = document.getElementById('recipe-global-scale-input');

  scaleChips.forEach(chip => {
    chip.addEventListener('click', () => {
      syncChipPressed(scaleChips, chip);
      const val = parseFloat(chip.getAttribute('data-rvol') || '20');
      currentGlobalRecipeVol = val;
      if (scaleInput) scaleInput.value = val;
      filterPOCRecipes();
    });
  });

  scaleInput?.addEventListener('input', () => {
    const val = parseFloat(scaleInput.value);
    if (!isNaN(val) && val > 0) {
      currentGlobalRecipeVol = val;
      scaleChips.forEach(c => {
        const match = parseFloat(c.getAttribute('data-rvol')) === val;
        c.classList.toggle('active', match);
        c.setAttribute('aria-pressed', match ? 'true' : 'false');
      });
      filterPOCRecipes();
    }
  });

  try {
    const res = await fetch('/api/liquid/recipes');
    if (!res.ok) throw new Error('Gagal memuat resep POC');
    const data = await res.json();
    allPocRecipes = data.poc_recipes || [];
    allMols = data.mol_collection || [];

    renderPOCRecipes(allPocRecipes);
    renderMOLCollection(allMols);
  } catch (err) {
    console.error('Failed to load POC recipes:', err);
    if (container) container.innerHTML = '<div class="alert-error" role="alert">Gagal memuat resep POC dari server.</div>';
    const molContainer = document.getElementById('mol-collection-container');
    if (molContainer) molContainer.innerHTML = '<div class="alert-error" role="alert">Gagal memuat bank MOL dari server.</div>';
  }

  searchInput?.addEventListener('input', () => {
    filterPOCRecipes();
  });

  filterChips.forEach(chip => {
    chip.addEventListener('click', () => {
      syncChipPressed(filterChips, chip);
      filterPOCRecipes();
    });
  });
}

function filterPOCRecipes() {
  const query = document.getElementById('recipe-search-input')?.value.toLowerCase().trim() || '';
  const activeChip = document.querySelector('#recipe-filter-chips .chip-btn.active');
  const category = activeChip?.getAttribute('data-filter') || 'all';

  const filtered = allPocRecipes.filter(r => {
    const matchQuery = !query || r.title.toLowerCase().includes(query) || r.materials.some(m => m.toLowerCase().includes(query)) || r.highlights.toLowerCase().includes(query);
    let matchCat = true;
    if (category === 'vegetatif') matchCat = r.category.toLowerCase().includes('vegetatif') || r.title.toLowerCase().includes('vegetatif') || r.title.toLowerCase().includes('urine') || r.title.toLowerCase().includes('amino');
    else if (category === 'generatif') matchCat = r.category.toLowerCase().includes('generatif') || r.category.toLowerCase().includes('bunga') || r.title.toLowerCase().includes('kalium');
    else if (category === 'proteksi') matchCat = r.category.toLowerCase().includes('proteksi') || r.category.toLowerCase().includes('imun') || r.title.toLowerCase().includes('empon') || r.title.toLowerCase().includes('silika');
    else if (category === 'spesialis') matchCat = r.title.toLowerCase().includes('psb') || r.title.toLowerCase().includes('eco enzyme') || r.title.toLowerCase().includes('jakaba') || r.category.toLowerCase().includes('enzim');

    return matchQuery && matchCat;
  });

  renderPOCRecipes(filtered);
}

function renderPOCRecipes(recipes) {
  const container = document.getElementById('liquid-recipes-container');
  if (!container) return;

  if (recipes.length === 0) {
    container.innerHTML = '<p style="text-align:center; padding:30px; color:var(--text-muted);">Tidak ada resep POC yang cocok dengan filter pencarian.</p>';
    return;
  }

  container.innerHTML = '';
  recipes.forEach(poc => {
    const baseLiters = poc.base_batch_liters || 10.0;
    const scaleFactor = currentGlobalRecipeVol / baseLiters;
    const isScaled = Math.abs(scaleFactor - 1.0) > 0.001;

    // Render scaled ingredients if structured data is available
    let ingredientsHtml = '';
    if (poc.ingredients_structured && poc.ingredients_structured.length > 0) {
      ingredientsHtml = poc.ingredients_structured.map(ing => {
        const scaledQty = ing.amount * scaleFactor;
        let formattedQty;
        if (scaledQty >= 10) {
          formattedQty = Number.isInteger(scaledQty) ? scaledQty : scaledQty.toFixed(1);
        } else if (scaledQty >= 1) {
          formattedQty = Number.isInteger(scaledQty) ? scaledQty : scaledQty.toFixed(2).replace(/\.?0+$/, '');
        } else {
          formattedQty = scaledQty.toFixed(2).replace(/\.?0+$/, '');
        }
        return `<span class="pill" style="background:#ecfdf5; border-color:#a7f3d0; color:#064e3b; font-size:0.83rem; padding:4px 10px;"><strong>${ing.name}:</strong> <span style="font-weight:700; color:#047857;">${formattedQty}</span> ${ing.unit}</span>`;
      }).join('');
    } else {
      // Fallback
      ingredientsHtml = poc.materials.map(m => `<span class="pill">${m}</span>`).join('');
    }

    const card = document.createElement('div');
    card.className = 'recipe-card';
    card.innerHTML = `
      <div class="recipe-header">
        <div class="recipe-title">${poc.title}</div>
        <span class="recipe-tag">Fermentasi: ${poc.fermentation_days}</span>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
        <span style="color:var(--accent-amber); font-size:0.85rem; font-weight:600;">Kategori: ${poc.category}</span>
        <span class="status-badge ${isScaled ? 'warning' : 'pass'}">
          Skala: ${currentGlobalRecipeVol} L (${isScaled ? scaleFactor.toFixed(2) + 'x Resep Acuan ' + baseLiters + 'L' : 'Formula Acuan'})
        </span>
      </div>
      <p style="color:var(--text-muted); font-size:0.88rem; margin-bottom:12px;">${poc.highlights}</p>

      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <div style="font-size:0.85rem; font-weight:700; color:var(--primary);">Takaran Bahan Dinamis (${currentGlobalRecipeVol} Liter):</div>
        <span style="font-size:0.78rem; color:var(--text-muted); font-style:italic;">Proporsional otomatis</span>
      </div>
      <div class="ingredient-pills" style="margin-bottom:12px;">
        ${ingredientsHtml}
      </div>

      <div style="font-size:0.85rem; font-weight:700; color:var(--text-main); margin-bottom:6px;">Cara Pembuatan:</div>
      <ol class="step-list">
        ${poc.steps.map(s => `<li>${s}</li>`).join('')}
      </ol>

      ${poc.upgrade_zpt ? `
        <div class="info-callout" style="margin-top:12px; font-size:0.85rem;">
          <strong>Panduan Upgrade ZPT &amp; Dosis:</strong><br>
          ${poc.upgrade_zpt.vegetatif ? `• Vegetatif: ${poc.upgrade_zpt.vegetatif}<br>` : ''}
          ${poc.upgrade_zpt.generatif ? `• Generatif: ${poc.upgrade_zpt.generatif}<br>` : ''}
          ${poc.upgrade_zpt.all_purpose ? `• Dosis Umum: ${poc.upgrade_zpt.all_purpose}` : ''}
        </div>
      ` : ''}

      <div style="margin-top:14px; padding-top:12px; border-top:1px dashed var(--border-subtle); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <span style="font-size:0.84rem; color:var(--text-muted);">Ingin meracik formula ini dalam drum besar?</span>
        <button type="button" class="btn btn-sm btn-secondary btn-load-to-brew"
          data-recipe-title="${poc.title}"
          data-recipe-cat="${poc.category}">
          Muat ke Formulator Drum (${currentGlobalRecipeVol} L)
        </button>
      </div>
    `;

    // Add listener to the "Muat ke Formulator Drum" button
    const loadBtn = card.querySelector('.btn-load-to-brew');
    loadBtn?.addEventListener('click', () => {
      loadRecipeToDrumFormulator(poc, currentGlobalRecipeVol);
    });

    container.appendChild(card);
  });
}

function loadRecipeToDrumFormulator(poc, vol) {
  // 1. Switch to sub-tab 1 (liquid-sub-brew)
  const brewSubTabBtn = document.querySelector('.liquid-sub-tabs .sub-tab-btn[data-subtarget="liquid-sub-brew"]');
  if (brewSubTabBtn) {
    brewSubTabBtn.click();
  }

  // 2. Set drum volume input and sync preset chips
  const volInput = document.getElementById('brew-vol-input');
  if (volInput) {
    volInput.value = vol;
  }
  const volChips = document.querySelectorAll('#brew-vol-chips .chip-btn');
  volChips.forEach(c => {
    const match = parseFloat(c.getAttribute('data-vol')) === vol;
    c.classList.toggle('active', match);
    c.setAttribute('aria-pressed', match ? 'true' : 'false');
  });

  // Map recipe category/title to valid #brew-purpose-select option values
  const purposeSelect = document.getElementById('brew-purpose-select');
  if (purposeSelect) {
    const cat = (poc.category || '').toLowerCase();
    const title = (poc.title || '').toLowerCase();
    if (title.includes('ikan') || title.includes('faa') || title.includes('amino')) {
      purposeSelect.value = 'fish_amino';
    } else if (title.includes('psb') || title.includes('fotosintesis')) {
      purposeSelect.value = 'psb';
    } else if (cat.includes('vegetatif') || title.includes('urine') || title.includes('daun')) {
      purposeSelect.value = 'vegetatif_n';
    } else if (cat.includes('generatif') || cat.includes('bunga') || title.includes('kalium') || title.includes('buah')) {
      purposeSelect.value = 'generatif_pk';
    } else {
      purposeSelect.value = 'all_purpose';
    }
  }

  calculatePOCBatchBrew();

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById('liquid-sub-brew')?.scrollIntoView({
    behavior: reduceMotion ? 'auto' : 'smooth',
    block: 'start'
  });
}

// 3.4 MOL Collection & ZPT Bank
function initMOLModule() {
  const molFilterChips = document.querySelectorAll('#mol-filter-chips .chip-btn');
  molFilterChips.forEach(chip => {
    chip.addEventListener('click', () => {
      syncChipPressed(molFilterChips, chip);
      const cat = chip.getAttribute('data-molfilter') || 'all';

      const filtered = allMols.filter(m => {
        if (cat === 'all') return true;
        if (cat === 'sitokinin') return m.hormone.toLowerCase().includes('sitokinin');
        if (cat === 'giberelin') return m.hormone.toLowerCase().includes('giberelin');
        if (cat === 'kalium') return m.hormone.toLowerCase().includes('kalium');
        if (cat === 'nitrogen') return m.hormone.toLowerCase().includes('nitrogen') || m.hormone.toLowerCase().includes('amino');
        if (cat === 'proteksi') return m.hormone.toLowerCase().includes('fungisida') || m.hormone.toLowerCase().includes('enzim') || (m.category && m.category.toLowerCase().includes('proteksi'));
        return true;
      });

      renderMOLCollection(filtered);
    });
  });
}

function renderMOLCollection(mols) {
  const molContainer = document.getElementById('mol-collection-container');
  if (!molContainer) return;

  if (!mols || mols.length === 0) {
    molContainer.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">Tidak ada isolat MOL yang cocok dengan filter ini.</div>';
    return;
  }

  molContainer.innerHTML = '';
  mols.forEach(mol => {
    const div = document.createElement('div');
    div.className = 'recipe-card';
    div.innerHTML = `
      <div class="recipe-header">
        <strong style="color:var(--primary-dark); font-size:1.02rem;">${mol.name}</strong>
        <span class="status-badge pass">${mol.hormone}</span>
      </div>
      <p style="font-size:0.88rem; color:var(--text-muted); margin-bottom:10px;">${mol.function}</p>
      <div class="surface-subtle" style="font-size:0.85rem; color:var(--text-main);">
        <strong style="color:var(--primary-dark);">Resep &amp; Cara Biakan:</strong><br>
        ${mol.recipe}
      </div>
    `;
    molContainer.appendChild(div);
  });
}

// 3.5 Doctor POC & Tank-Mix Module
async function initPOCTroubleshootModule() {
  const symptomSelect = document.getElementById('trouble-symptom-select');
  const mixContainer = document.getElementById('tank-mix-container');

  try {
    const [resT, resM] = await Promise.all([
      fetch('/api/liquid/troubleshooting'),
      fetch('/api/liquid/tank-mix-guide')
    ]);
    if (!resT.ok || !resM.ok) throw new Error('Gagal memuat data diagnostik POC');
    troubleshootData = await resT.json();
    tankMixData = await resM.json();

    symptomSelect?.addEventListener('change', () => {
      displayTroubleshootDetail(symptomSelect.value);
    });

    if (troubleshootData.length > 0) {
      displayTroubleshootDetail(troubleshootData[0].id);
    }

    if (mixContainer) {
      mixContainer.innerHTML = '';
      tankMixData.forEach(item => {
        let badgeClass = 'risk-safe';
        if (item.status.includes('DILARANG')) badgeClass = 'risk-danger';
        else if (item.status.includes('Syarat')) badgeClass = 'risk-warning';

        const card = document.createElement('div');
        card.className = 'recipe-card';
        card.style.marginBottom = '8px';
        card.style.padding = '12px 14px';
        card.innerHTML = `
          <div class="recipe-header" style="margin-bottom:6px;">
            <strong style="font-size:0.9rem; color:var(--text-main);">${item.partner_material}</strong>
            <span class="risk-badge ${badgeClass}">${item.status}</span>
          </div>
          <div style="font-size:0.84rem; color:var(--primary-dark); font-weight:600; margin-bottom:4px;">Aturan: ${item.rule}</div>
          <div style="font-size:0.82rem; color:var(--text-muted);"><em>Alasan Sains: ${item.scientific_reason}</em></div>
        `;
        mixContainer.appendChild(card);
      });
    }

  } catch (err) {
    console.error('Failed to load troubleshooting data:', err);
    if (mixContainer) mixContainer.innerHTML = '<div class="alert-error" role="alert">Gagal memuat panduan campuran tangki dari server.</div>';
    const titleEl = document.getElementById('trouble-title');
    if (titleEl) titleEl.textContent = 'Gagal memuat data diagnostik dari server.';
  }
}

function displayTroubleshootDetail(id) {
  const item = troubleshootData.find(t => t.id === id);
  if (!item) return;

  document.getElementById('trouble-title').textContent = item.symptom;
  const badge = document.getElementById('trouble-risk-badge');
  if (badge) {
    badge.textContent = `Tingkat Bahaya: ${item.risk_level}`;
    badge.className = 'risk-badge ' + (item.risk_level.includes('Aman') ? 'risk-safe' : (item.risk_level.includes('Waspada') ? 'risk-warning' : 'risk-danger'));
  }

  document.getElementById('trouble-cause-text').textContent = item.cause;

  const solList = document.getElementById('trouble-solutions-list');
  if (solList) {
    solList.innerHTML = '';
    item.solution.forEach(s => {
      const li = document.createElement('li');
      li.style.marginBottom = '4px';
      li.textContent = s;
      solList.appendChild(li);
    });
  }

  document.getElementById('trouble-prevention-text').textContent = item.prevention;
}

// 3.6 Quick Tank Dosing & SNI Check
async function calculateLiquidDose() {
  const pocType = document.getElementById('dose-poc-type')?.value || 'POC ROTAN Premium';
  const crop = document.getElementById('dose-crop')?.value || 'Sayuran Daun';
  const method = document.getElementById('dose-method')?.value || 'Semprot Daun (Spraying)';
  const vol = parseFloat(document.getElementById('dose-vol')?.value || '16');

  if (isNaN(vol) || vol <= 0) {
    setBoxError('schedule-error-box', 'Kapasitas tangki harus lebih besar dari 0 Liter.');
    return;
  }
  setBoxError('schedule-error-box', null);

  const btn = document.getElementById('btn-calc-dose');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Menghitung takaran...';
  }

  try {
    const res = await fetch('/api/liquid/calculate-dose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        poc_type: pocType,
        crop_category: crop,
        application_method: method,
        volume_liters: vol
      })
    });

    if (!res.ok) {
      const msg = await parseApiError(res, 'Gagal menghitung takaran tangki.');
      setBoxError('schedule-error-box', msg);
      return;
    }

    const data = await res.json();
    renderDoseResult(data);
  } catch (err) {
    console.error('Dose calc error:', err);
    setBoxError('schedule-error-box', 'Koneksi ke server gagal saat menghitung takaran tangki.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Hitung Takaran Tangki & Konsentrasi';
    }
  }
}

function renderDoseResult(data) {
  lastTankDose = data;
  const resBox = document.getElementById('dose-result-box');
  const placeholder = document.getElementById('schedule-placeholder');
  if (!resBox) return;

  if (placeholder) placeholder.style.display = 'none';
  resBox.style.display = 'block';
  resBox.innerHTML = `
    <div class="grid-3" style="margin-bottom:14px;">
      <div class="metric-box metric-primary">
        <div class="metric-label">Kebutuhan POC</div>
        <div class="metric-value metric-emerald">${data.recommended_poc_cc} cc/ml</div>
        <div class="metric-sub info">Untuk ${data.water_volume_liters} Liter Air</div>
      </div>
      <div class="metric-box">
        <div class="metric-label">Rasio Pengenceran</div>
        <div class="metric-value metric-sky">${data.dilution_ratio}</div>
        <div class="metric-sub">Standar Aman Daun</div>
      </div>
      <div class="metric-box">
        <div class="metric-label">Waktu Optimal</div>
        <div class="metric-value metric-amber" style="font-size:1.0rem;">Pagi / Sore</div>
        <div class="metric-sub">Stomata Terbuka</div>
      </div>
    </div>
    <div class="surface-subtle">
      <p style="margin-bottom:6px;"><strong>Frekuensi Aplikasi:</strong> ${data.application_frequency}</p>
      <p style="font-size:0.86rem; color:var(--text-muted); margin-bottom:8px;"><strong>Petunjuk Teknis:</strong></p>
      <ul style="padding-left:18px; font-size:0.86rem; color:var(--text-main);">
        ${data.special_tips.map(t => `<li style="margin-bottom:4px;">${t}</li>`).join('')}
      </ul>
    </div>
  `;
}

async function checkLiquidSNI() {
  const cOrg = parseFloat(document.getElementById('sni-c-organic')?.value || '12.5');
  const npk = parseFloat(document.getElementById('sni-npk')?.value || '3.5');
  const ph = parseFloat(document.getElementById('sni-ph')?.value || '6.8');
  const salm = document.getElementById('sni-salmonella')?.value || 'Negatif';
  const ecoli = parseFloat(document.getElementById('sni-ecoli')?.value || '10');

  const btn = document.getElementById('btn-check-liquid-sni');
  const resBox = document.getElementById('liquid-sni-result-box');
  const placeholder = document.getElementById('liquid-sni-placeholder');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Memvalidasi standar mutu...';
  }

  try {
    const res = await fetch('/api/liquid/sni-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        c_organic_pct: cOrg,
        total_npk_pct: npk,
        ph: ph,
        pathogen_salmonella: salm,
        pathogen_ecoli_cfu: ecoli
      })
    });

    if (!res.ok) {
      const msg = await parseApiError(res, 'Input uji lab tidak valid.');
      if (placeholder) placeholder.style.display = 'none';
      if (resBox) {
        resBox.style.display = 'block';
        resBox.innerHTML = `<div class="alert-error" role="alert">${msg}</div>`;
      }
      return;
    }

    const data = await res.json();
    renderLiquidSNIResult(data);
  } catch (err) {
    console.error('SNI Check error:', err);
    if (placeholder) placeholder.style.display = 'none';
    if (resBox) {
      resBox.style.display = 'block';
      resBox.innerHTML = '<div class="alert-error" role="alert">Koneksi ke server gagal saat validasi mutu POC.</div>';
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Validasi Standar Baku Mutu POC';
    }
  }
}

function renderLiquidSNIResult(data) {
  lastLiquidSNI = data;
  const resBox = document.getElementById('liquid-sni-result-box');
  const placeholder = document.getElementById('liquid-sni-placeholder');
  if (!resBox) return;

  if (placeholder) placeholder.style.display = 'none';
  resBox.style.display = 'block';
  const isPass = data.overall_status.includes('Memenuhi');

  resBox.innerHTML = `
    <div style="padding:14px; border-radius:var(--radius-md); background:${isPass ? 'var(--primary-tint)' : '#fef2f2'}; border:1px solid ${isPass ? 'var(--primary-border)' : '#fecaca'}; margin-bottom:14px;">
      <h3 style="color:${isPass ? 'var(--primary-dark)' : 'var(--danger)'}; font-size:0.95rem;">${data.overall_status}</h3>
    </div>
    <div class="table-responsive" style="margin-bottom:14px;">
      <table class="sni-table">
        <thead>
          <tr>
            <th>Parameter Mutu POC</th>
            <th>Hasil Uji</th>
            <th>Baku Mutu (Permentan 261/2019)</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${data.details.map(d => `
            <tr>
              <td><strong>${d.parameter}</strong></td>
              <td>${d.measured_value} ${d.unit}</td>
              <td>${d.standard_range} ${d.unit}</td>
              <td><span class="status-badge ${d.status.includes('Lolos') ? 'pass' : 'fail'}">${d.status}</span></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    <div class="surface-subtle" style="font-size:0.86rem; color:var(--text-main); margin-bottom:12px;">
      <strong style="color:var(--primary-dark);">Catatan &amp; Saran Perbaikan Formula:</strong><br>
      ${data.improvement_advice.map(a => `• ${a}`).join('<br>')}
    </div>
    <button type="button" class="btn btn-secondary btn-sm" id="btn-print-liquid-sni">Cetak / PDF Hasil Uji Lab</button>
  `;
  document.getElementById('btn-print-liquid-sni')?.addEventListener('click', printLiquidSNIReport);
}


// 4. Economics & HPP Module
function initEconomicsModule() {
  document.getElementById('btn-calc-economics')?.addEventListener('click', calculateEconomics);
}

async function calculateEconomics() {
  const type = document.getElementById('eco-type')?.value || 'Padat (kg)';
  const vol = parseFloat(document.getElementById('eco-volume')?.value || '1000');
  const rawCost = parseFloat(document.getElementById('eco-raw-cost')?.value || '250000');
  const bioCost = parseFloat(document.getElementById('eco-bio-cost')?.value || '80000');
  const labor = parseFloat(document.getElementById('eco-labor-cost')?.value || '300000');
  const packCost = parseFloat(document.getElementById('eco-pack-cost')?.value || '150000');
  const capex = parseFloat(document.getElementById('eco-capex')?.value || '10000000');
  const depMonths = parseInt(document.getElementById('eco-dep-months')?.value || '36', 10);
  const batchesPerMonth = parseFloat(document.getElementById('eco-batches-month')?.value || '2.0');
  const fixedOverhead = parseFloat(document.getElementById('eco-overhead-cost')?.value || '100000');
  const sellPrice = parseFloat(document.getElementById('eco-price')?.value || '2500');

  if (isNaN(vol) || vol <= 0) {
    setBoxError('eco-error-box', 'Target volume batch harus lebih besar dari 0.');
    return;
  }
  setBoxError('eco-error-box', null);

  const btn = document.getElementById('btn-calc-economics');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Menghitung HPP...';
  }

  try {
    const res = await fetch('/api/economics/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fertilizer_type: type,
        batch_volume: vol,
        raw_material_cost: rawCost,
        bioactivator_cost: bioCost,
        labor_cost: labor,
        energy_packaging_cost: packCost,
        capex_equipment: capex,
        depreciation_months: depMonths,
        batches_per_month: batchesPerMonth,
        fixed_overhead_cost: fixedOverhead,
        target_selling_price: sellPrice
      })
    });

    if (!res.ok) {
      const msg = await parseApiError(res, 'Gagal menghitung HPP & kelayakan usaha.');
      setBoxError('eco-error-box', msg);
      return;
    }

    const data = await res.json();
    renderEconomicsResult(data);

  } catch (err) {
    console.error('Economics calc error:', err);
    setBoxError('eco-error-box', 'Koneksi ke server gagal saat menghitung HPP.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Hitung HPP & Kelayakan Usaha';
    }
  }
}

function renderEconomicsResult(data) {
  lastEconomics = data;
  const resBox = document.getElementById('eco-results-box');
  const placeholder = document.getElementById('eco-placeholder');
  if (!resBox) return;

  if (placeholder) placeholder.style.display = 'none';
  resBox.style.display = 'block';
  const unitName = data.fertilizer_type.includes('Padat') ? 'kg' : 'Liter/Botol';

  document.getElementById('eco-hpp-val').textContent = `Rp ${Math.round(data.unit_cost_hpp).toLocaleString('id-ID')}`;
  document.getElementById('eco-profit-val').textContent = `Rp ${Math.round(data.net_profit).toLocaleString('id-ID')}`;
  document.getElementById('eco-margin-val').textContent = `Margin: ${data.profit_margin_pct}%`;
  document.getElementById('eco-bep-val').textContent = data.break_even_units < 0
    ? 'Tidak Tercapai'
    : `${data.break_even_units.toLocaleString('id-ID')} ${unitName}`;

  const insightElem = document.getElementById('eco-insights-list');
  if (insightElem) {
    insightElem.innerHTML = data.insights.map(i => `<li style="margin-bottom:4px;">${i}</li>`).join('');
  }

  renderEconomicsChart(data);
}

function renderEconomicsChart(data) {
 const ctx = document.getElementById('eco-chart-canvas');
 if (!ctx) return;

 if (economicsChart) {
 economicsChart.data.datasets[0].data = [data.total_production_cost, Math.max(0, data.net_profit)];
 economicsChart.update('none');
 return;
 }

 economicsChart = new Chart(ctx, {
 type: 'doughnut',
 data: {
 labels: ['Total Biaya Produksi (HPP)', 'Keuntungan Bersih (Laba)'],
 datasets: [{
 data: [data.total_production_cost, Math.max(0, data.net_profit)],
 backgroundColor: [
 'rgba(239, 68, 68, 0.8)',
 'rgba(16, 185, 129, 0.8)'
 ],
 borderColor: '#ffffff',
 borderWidth: 2
 }]
 },
 options: {
 responsive: true,
 maintainAspectRatio: false,
 plugins: {
 legend: {
 position: 'bottom',
 labels: { color: '#334155' }
 }
 }
 }
 });
}

// 3.6 Fermented Chemical POC (Organo-Kimia) Formulator
function initFermentedChemicalPOCModule() {
  const presetSelect = document.getElementById('chem-preset-select');
  const customBox = document.getElementById('chem-custom-box');
  const volInput = document.getElementById('chem-vol-input');
  const volChips = document.querySelectorAll('#chem-vol-chips .chip-btn');
  const calcBtn = document.getElementById('btn-calc-chem-poc');

  // Toggle custom box
  presetSelect?.addEventListener('change', () => {
    if (presetSelect.value === 'custom') {
      if (customBox) customBox.style.display = 'block';
    } else {
      if (customBox) customBox.style.display = 'none';
    }
    calculateFermentedChemicalPOC();
  });

  // Volume Chips
  volChips.forEach(chip => {
    chip.addEventListener('click', () => {
      syncChipPressed(volChips, chip);
      const vol = parseFloat(chip.getAttribute('data-cvol') || '100');
      if (volInput) {
        volInput.value = vol;
        calculateFermentedChemicalPOC();
      }
    });
  });

  volInput?.addEventListener('input', debounce(calculateFermentedChemicalPOC, 400));
  document.getElementById('chem-starter-select')?.addEventListener('change', calculateFermentedChemicalPOC);
  calcBtn?.addEventListener('click', calculateFermentedChemicalPOC);

  loadChemicalCatalogInputs();
  calculateFermentedChemicalPOC();
}

const CHEM_PRICES_STORAGE_KEY = 'agrisensa_chem_prices_v1';
let chemicalCatalogItems = [];

function getSavedChemPrices() {
  try {
    const raw = localStorage.getItem(CHEM_PRICES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch {
    return {};
  }
}

function saveChemPrices(pricesObj) {
  try {
    localStorage.setItem(CHEM_PRICES_STORAGE_KEY, JSON.stringify(pricesObj));
  } catch {
    // ignore storage quota errors
  }
}

function getCurrentCustomPrices() {
  const prices = {};
  document.querySelectorAll('.chem-price-input').forEach(inp => {
    const name = inp.getAttribute('data-chem-name');
    const val = parseFloat(inp.value);
    if (name && !isNaN(val) && val >= 0) {
      prices[name] = val;
    }
  });
  return prices;
}

async function loadChemicalCatalogInputs() {
  const grid = document.getElementById('chem-custom-grid');
  const priceGrid = document.getElementById('chem-price-grid');
  const resetBtn = document.getElementById('btn-reset-chem-prices');
  if (!grid && !priceGrid) return;

  const defaultWeights = {
    'NPK Mutiara 16-16-16': 3.0,
    'Urea (46-0-0)': 2.0,
    'SP-36 (0-36-0)': 1.0,
    'KCl / MOP (0-0-60)': 1.0
  };

  try {
    const authHeaders = await getAuthHeaders();
    const [res, dbPricesRes] = await Promise.all([
      fetch('/api/liquid/chemical-fertilizers'),
      currentFirebaseUser ? fetch('/api/db/prices', { headers: authHeaders }).catch(() => null) : Promise.resolve(null)
    ]);
    if (!res.ok) throw new Error('Gagal memuat katalog pupuk kimia');
    const data = await res.json();
    const chemicals = data.chemicals || [];
    chemicalCatalogItems = chemicals;

    if (chemicals.length === 0) {
      if (grid) grid.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">Katalog pupuk kimia kosong.</div>';
      if (priceGrid) priceGrid.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">Daftar harga kosong.</div>';
      return;
    }

    let dbPrices = {};
    if (dbPricesRes && dbPricesRes.ok) {
      const dbData = await dbPricesRes.json();
      dbPrices = dbData.prices || {};
    }
    const savedPrices = Object.keys(dbPrices).length > 0 ? dbPrices : getSavedChemPrices();
    if (Object.keys(dbPrices).length > 0) saveChemPrices(dbPrices);
    const debouncedCalc = debounce(calculateFermentedChemicalPOC, 350);
    const debouncedSyncPrices = debounce(async () => {
      const currentPrices = getCurrentCustomPrices();
      saveChemPrices(currentPrices);
      if (!currentFirebaseUser) return;
      try {
        const headers = await getAuthHeaders();
        await fetch('/api/db/prices', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ prices: currentPrices })
        });
      } catch {
        // localStorage fallback already saved
      }
    }, 600);

    if (grid) {
      grid.innerHTML = '';
      chemicals.forEach((chem, idx) => {
        const wrap = document.createElement('div');
        const defVal = defaultWeights[chem.name] ?? 0.0;
        const activePrice = (savedPrices[chem.name] !== undefined) ? savedPrices[chem.name] : chem.price_per_kg;
        const npkInfo = `N:${chem.n_pct}% P:${chem.p2o5_pct}% K:${chem.k2o_pct}%` + (chem.s_pct > 0 ? ` S:${chem.s_pct}%` : '');
        wrap.innerHTML = `
          <label for="chem-input-${idx}" class="form-label" style="font-size:0.82rem; margin-bottom:2px;">${chem.name} (kg)</label>
          <div style="font-size:0.74rem; color:var(--text-muted); margin-bottom:4px;">
            ${npkInfo} · <span class="chem-price-meta" data-chem-name="${chem.name}">Rp ${Number(activePrice).toLocaleString('id-ID')}/kg</span>
          </div>
          <input type="number" id="chem-input-${idx}" class="form-input chem-custom-input"
            data-chem-name="${chem.name}" value="${defVal.toFixed(1)}" min="0" step="0.5">
        `;
        grid.appendChild(wrap);
      });

      grid.querySelectorAll('.chem-custom-input').forEach(inp => {
        inp.addEventListener('input', debouncedCalc);
      });
    }

    if (priceGrid) {
      priceGrid.innerHTML = '';
      chemicals.forEach((chem, idx) => {
        const wrap = document.createElement('div');
        const activePrice = (savedPrices[chem.name] !== undefined) ? savedPrices[chem.name] : chem.price_per_kg;
        wrap.innerHTML = `
          <label for="chem-price-${idx}" class="form-label" style="font-size:0.8rem; margin-bottom:4px;">${chem.name} (Rp/kg)</label>
          <input type="number" id="chem-price-${idx}" class="form-input chem-price-input"
            data-chem-name="${chem.name}" data-default-price="${chem.price_per_kg}"
            value="${activePrice}" min="0" step="500">
        `;
        priceGrid.appendChild(wrap);
      });

      priceGrid.querySelectorAll('.chem-price-input').forEach(inp => {
        inp.addEventListener('input', () => {
          const name = inp.getAttribute('data-chem-name');
          const val = parseFloat(inp.value);
          if (name && !isNaN(val) && val >= 0) {
            const meta = document.querySelector(`.chem-price-meta[data-chem-name="${CSS.escape(name)}"]`);
            if (meta) meta.textContent = `Rp ${val.toLocaleString('id-ID')}/kg`;
            debouncedSyncPrices();
            debouncedCalc();
          }
        });
      });
    }

    resetBtn?.addEventListener('click', async () => {
      try { localStorage.removeItem(CHEM_PRICES_STORAGE_KEY); } catch {}
      if (currentFirebaseUser) {
        try {
          const headers = await getAuthHeaders();
          await fetch('/api/db/prices', { method: 'DELETE', headers });
        } catch {}
      }
      document.querySelectorAll('.chem-price-input').forEach(inp => {
        const defPrice = parseFloat(inp.getAttribute('data-default-price') || '0');
        const name = inp.getAttribute('data-chem-name');
        inp.value = defPrice;
        if (name) {
          const meta = document.querySelector(`.chem-price-meta[data-chem-name="${CSS.escape(name)}"]`);
          if (meta) meta.textContent = `Rp ${defPrice.toLocaleString('id-ID')}/kg`;
        }
      });
      calculateFermentedChemicalPOC();
    });

    // Recalculate once saved prices are loaded so preset mode reflects saved prices immediately
    if (Object.keys(savedPrices).length > 0) {
      calculateFermentedChemicalPOC();
    }
  } catch (err) {
    console.error('Failed loading chemical catalog:', err);
    if (grid) grid.innerHTML = '<div class="alert-error" role="alert" style="grid-column: 1 / -1;">Gagal memuat katalog pupuk kimia dari server.</div>';
    if (priceGrid) priceGrid.innerHTML = '<div class="alert-error" role="alert" style="grid-column: 1 / -1;">Gagal memuat daftar harga pupuk dari server.</div>';
  }
}

async function calculateFermentedChemicalPOC() {
  const preset = document.getElementById('chem-preset-select')?.value || 'npk_mutiara_balanced';
  const vol = parseFloat(document.getElementById('chem-vol-input')?.value || '100');
  const starter = document.getElementById('chem-starter-select')?.value || 'ROTAN Rumen Sapi';

  let customChemicals = null;
  if (preset === 'custom') {
    customChemicals = Array.from(document.querySelectorAll('.chem-custom-input'))
      .map(inp => ({
        name: inp.getAttribute('data-chem-name'),
        weight_kg: parseFloat(inp.value || '0')
      }))
      .filter(item => item.name && item.weight_kg > 0);

    if (customChemicals.length === 0) {
      setBoxError('chem-error-box', 'Masukkan minimal 1 pupuk kimia dengan berat lebih dari 0 kg untuk mode kustom.');
      return;
    }
  }
  if (isNaN(vol) || vol < 1) {
    setBoxError('chem-error-box', 'Kapasitas wadah drum minimal 1 Liter.');
    return;
  }
  setBoxError('chem-error-box', null);

  const btn = document.getElementById('btn-calc-chem-poc');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Menghitung formulasi organo-kimia...';
  }

  try {
    const customPrices = getCurrentCustomPrices();
    const res = await fetch('/api/liquid/fermented-chemical-poc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drum_volume_liters: vol,
        recipe_preset: preset,
        chemical_fertilizers: customChemicals,
        custom_prices: Object.keys(customPrices).length > 0 ? customPrices : null,
        starter_bioactivator: starter,
        fermentation_days: 10
      })
    });

    if (!res.ok) {
      const msg = await parseApiError(res, 'Gagal menghitung POC kimia terfermentasi.');
      setBoxError('chem-error-box', msg);
      return;
    }
    const data = await res.json();
    renderFermentedChemicalPOCResult(data);
  } catch (err) {
    console.error('Chemical POC error:', err);
    setBoxError('chem-error-box', 'Koneksi ke server gagal saat menghitung POC organo-kimia.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Hitung Resep Organo-Kimia & Protokol Fermentasi';
    }
  }
}

function renderFermentedChemicalPOCResult(data) {
  lastChemPOC = data;
  const placeholder = document.getElementById('chem-poc-placeholder');
  const results = document.getElementById('chem-poc-results');
  if (placeholder) placeholder.style.display = 'none';
  if (results) results.style.display = 'block';

  // Title & badge
  const titleEl = document.getElementById('chem-res-title');
  if (titleEl) titleEl.textContent = data.recipe_title;
  const badgeEl = document.getElementById('chem-res-badge');
  if (badgeEl) badgeEl.textContent = `${data.drum_volume_liters} L Drum`;

  // Osmotic banner
  const banner = document.getElementById('chem-osmotic-banner');
  if (banner) {
    if (data.is_osmotic_safe) {
      banner.style.background = '#ecfdf5';
      banner.style.color = '#065f46';
      banner.style.border = '1px solid #a7f3d0';
      banner.innerHTML = `<strong>Status Biologis:</strong> ${data.osmotic_safety_status}`;
    } else {
      banner.style.background = '#fef2f2';
      banner.style.color = '#991b1b';
      banner.style.border = '1px solid #fecaca';
      banner.innerHTML = `<strong>Peringatan Salinitas:</strong> ${data.osmotic_safety_status}`;
    }
  }

  // Metrics
  document.getElementById('chem-metric-vol').textContent = `${data.effective_liquid_liters} L`;
  document.getElementById('chem-metric-headspace').textContent = `Headspace: ${data.headspace_liters} L (15%)`;
  document.getElementById('chem-metric-salinity').textContent = `${data.salinity_grams_per_liter} g/L`;
  document.getElementById('chem-metric-npk').textContent = `${data.dissolved_nutrients.n_pct}% - ${data.dissolved_nutrients.p2o5_pct}% - ${data.dissolved_nutrients.k2o_pct}%`;
  document.getElementById('chem-metric-cost').textContent = `Rp ${data.estimated_cost_per_liter.toLocaleString()}`;
  document.getElementById('chem-metric-savings').textContent = `Hemat ${data.conventional_comparison.cost_savings_pct}%`;

  // Ingredients table
  const tbody = document.getElementById('chem-ingredients-tbody');
  if (tbody) {
    tbody.innerHTML = '';
    
    // Chemicals
    data.chemical_ingredients.forEach(c => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong style="color:var(--text-main);">${c.name}</strong> <span style="font-size:0.78rem; color:var(--text-muted);">(Pupuk Kimia)</span></td>
        <td style="color:var(--accent-sky); font-weight:700;">${c.weight_kg} kg</td>
        <td style="font-size:0.82rem; color:var(--text-muted);">Suplai hara N: ${c.n_pct}%, P2O5: ${c.p2o5_pct}%, K2O: ${c.k2o_pct}%</td>
        <td style="font-size:0.84rem; color:var(--text-main);">Rp ${c.cost.toLocaleString()}</td>
      `;
      tbody.appendChild(tr);
    });

    data.biological_ingredients.forEach(b => {
      const tr = document.createElement('tr');
      tr.style.background = 'var(--bg-main)';
      tr.innerHTML = `
        <td><strong style="color:var(--primary-dark);">${b.name}</strong></td>
        <td style="color:var(--primary); font-weight:700;">${b.amount} ${b.unit}</td>
        <td style="font-size:0.82rem; color:var(--text-muted);">${b.role}</td>
        <td style="font-size:0.84rem; color:var(--text-main);">${b.cost > 0 ? 'Rp ' + b.cost.toLocaleString() : 'Gratis / Murah'}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  // Protocols
  const protocolList = document.getElementById('chem-protocol-list');
  if (protocolList) {
    protocolList.innerHTML = '';
    data.fermentation_protocol.forEach(step => {
      const li = document.createElement('li');
      li.style.marginBottom = '4px';
      li.textContent = step;
      protocolList.appendChild(li);
    });
  }

  // Maturation text
  const matText = document.getElementById('chem-maturation-text');
  if (matText) {
    matText.innerHTML = `<strong>Tanda Fermentasi Berhasil:</strong> ${data.maturation_indicators.join(' | ')}`;
  }

  // Dosing
  const doseKocor = document.getElementById('chem-dose-kocor');
  if (doseKocor) doseKocor.textContent = data.application_guide.root_drench.dose;
  const doseSemprot = document.getElementById('chem-dose-semprot');
  if (doseSemprot) doseSemprot.textContent = data.application_guide.foliar_spray.dose;
}

// Print / PDF Export Engine
function initPrintButtons() {
  document.getElementById('btn-print-solid-calc')?.addEventListener('click', printSolidCalcReport);
  document.getElementById('btn-print-brew')?.addEventListener('click', printBatchBrewReport);
  document.getElementById('btn-print-schedule')?.addEventListener('click', printScheduleReport);
  document.getElementById('btn-print-chem-poc')?.addEventListener('click', printChemPOCReport);
  document.getElementById('btn-print-economics')?.addEventListener('click', printEconomicsReport);
}

function openPrintReport(title, subtitle, bodyHtml) {
  const root = document.getElementById('print-report-root');
  if (!root) return;

  const now = new Date().toLocaleString('id-ID', {
    dateStyle: 'long',
    timeStyle: 'short'
  });

  root.innerHTML = `
    <div class="print-header">
      <div>
        <div class="print-brand">AgriSensa BioFertilizer Studio</div>
        <div class="print-subtitle">${title} · ${subtitle}</div>
      </div>
      <div class="print-meta">
        <div>Dicetak: ${now}</div>
        <div>SNI 19-7030-2004 &amp; Permentan 261/2019</div>
      </div>
    </div>
    ${bodyHtml}
    <div class="print-footer">
      <span>AgriSensa BioFertilizer Studio</span>
      <span>pupuk-organik-production.up.railway.app</span>
    </div>
  `;

  window.print();
}

function printSolidCalcReport() {
  if (!lastSolidCalc) return;
  const d = lastSolidCalc;
  const rows = (d.materials_breakdown || []).map(m => `
    <tr>
      <td>${m.name}</td>
      <td>${m.weight_wet_kg} kg</td>
      <td>${m.weight_dry_kg} kg</td>
      <td>${m.moisture_pct}%</td>
      <td>${m.c_n_ratio}:1</td>
    </tr>
  `).join('');
  const sniRows = (d.sni_evaluation || []).map(s => `
    <tr>
      <td>${s.parameter}</td>
      <td>${s.measured_value} ${s.unit}</td>
      <td>${s.standard_range} ${s.unit}</td>
      <td>${s.status}</td>
    </tr>
  `).join('');

  openPrintReport('Laporan Formulasi Pupuk Organik Padat', d.fermentation_phase, `
    <div class="print-kpi-grid">
      <div class="print-kpi-box"><div class="print-kpi-label">Total Berat Basah</div><div class="print-kpi-value">${d.total_wet_weight_kg} kg</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Berat Kering (DW)</div><div class="print-kpi-value">${d.total_dry_weight_kg} kg</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Profil N-P-K</div><div class="print-kpi-value">${d.dry_basis_n_pct}% - ${d.dry_basis_p2o5_pct}% - ${d.dry_basis_k2o_pct}%</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Rasio C/N</div><div class="print-kpi-value">${d.estimated_current_c_n_ratio}:1</div></div>
    </div>
    <div class="print-callout"><strong>Karakter Pupuk:</strong> ${d.suitability}</div>
    <div class="print-section">
      <h2>Komposisi Bahan Baku</h2>
      <table class="print-table">
        <thead><tr><th>Bahan Baku</th><th>Berat Basah</th><th>Berat Kering</th><th>Kadar Air</th><th>C/N</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>Validasi Standar Mutu Kompos (SNI 19-7030-2004)</h2>
      <table class="print-table">
        <thead><tr><th>Parameter</th><th>Hasil Hitung</th><th>Baku Mutu SNI</th><th>Status</th></tr></thead>
        <tbody>${sniRows}</tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>Rekomendasi Teknis</h2>
      <ul class="print-list">${(d.recommendations || []).map(r => `<li>${r}</li>`).join('')}</ul>
    </div>
  `);
}

function printSolidOptReport() {
  if (!lastSolidOpt) return;
  const d = lastSolidOpt;
  const rows = (d.materials || []).map(m => `
    <tr><td>${m.name}</td><td><strong>${m.recommended_wet_kg} kg</strong></td><td>${m.percentage}%</td><td>${m.role}</td></tr>
  `).join('');

  openPrintReport('Laporan Optimasi Takaran Bahan (SPG)', d.feasibility_status, `
    <div class="print-kpi-grid">
      <div class="print-kpi-box"><div class="print-kpi-label">Target Berat</div><div class="print-kpi-value">${d.target_total_weight_kg} kg</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Target C/N</div><div class="print-kpi-value">${d.target_c_n_ratio}:1</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">C/N Tercapai</div><div class="print-kpi-value">${d.estimated_achieved_c_n}:1</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Estimasi NPK</div><div class="print-kpi-value" style="font-size:9.5pt;">${d.estimated_npk}</div></div>
    </div>
    <div class="print-section">
      <h2>Takaran Optimal Bahan Baku</h2>
      <table class="print-table">
        <thead><tr><th>Bahan Baku</th><th>Takaran Optimal</th><th>Proporsi</th><th>Peran Agroteknis</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>Catatan Optimasi</h2>
      <ul class="print-list">${(d.notes || []).map(n => `<li>${n}</li>`).join('')}</ul>
    </div>
  `);
}

function printBatchBrewReport() {
  if (!lastBatchBrew) return;
  const d = lastBatchBrew;
  const rows = (d.ingredients || []).map(i => `
    <tr><td>${i.name}</td><td><strong>${i.amount} ${i.unit}</strong></td><td>${i.category}</td><td>${i.role}</td><td>Rp ${i.cost_est.toLocaleString('id-ID')}</td></tr>
  `).join('');

  openPrintReport('Resep Batch Pupuk Organik Cair (POC)', `${d.purpose_title} (${d.drum_volume_liters} L)`, `
    <div class="print-kpi-grid">
      <div class="print-kpi-box"><div class="print-kpi-label">Volume Efektif</div><div class="print-kpi-value">${d.effective_liquid_liters} L</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Headspace (15%)</div><div class="print-kpi-value">${d.headspace_liters} L</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Estimasi NPK</div><div class="print-kpi-value" style="font-size:10pt;">${d.estimated_npk}</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">HPP / Liter</div><div class="print-kpi-value">Rp ${Math.round(d.estimated_cost_per_liter).toLocaleString('id-ID')}</div></div>
    </div>
    <div class="print-callout"><strong>Protokol Degassing:</strong> ${d.degassing_protocol}</div>
    <div class="print-section">
      <h2>Takaran Bahan Baku</h2>
      <table class="print-table">
        <thead><tr><th>Bahan</th><th>Takaran</th><th>Kategori</th><th>Fungsi</th><th>Est. Biaya</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>Prosedur Pembuatan &amp; Fermentasi</h2>
      <ol class="print-list">${(d.preparation_steps || []).map(s => `<li>${s}</li>`).join('')}</ol>
    </div>
    <div class="print-section">
      <h2>Tanda POC Matang Siap Panen</h2>
      <ul class="print-list">${(d.maturation_indicators || []).map(i => `<li>${i}</li>`).join('')}</ul>
    </div>
  `);
}

function printScheduleReport() {
  const tankVisible = document.getElementById('dose-result-box')?.style.display === 'block';
  if (tankVisible && lastTankDose) {
    const d = lastTankDose;
    openPrintReport('Panduan Dosis Tangki Semprot POC', `${d.poc_type} · ${d.crop_category}`, `
      <div class="print-kpi-grid">
        <div class="print-kpi-box"><div class="print-kpi-label">Kebutuhan POC</div><div class="print-kpi-value">${d.recommended_poc_cc} cc/ml</div></div>
        <div class="print-kpi-box"><div class="print-kpi-label">Volume Air</div><div class="print-kpi-value">${d.water_volume_liters} L</div></div>
        <div class="print-kpi-box"><div class="print-kpi-label">Pengenceran</div><div class="print-kpi-value">${d.dilution_ratio}</div></div>
        <div class="print-kpi-box"><div class="print-kpi-label">Metode</div><div class="print-kpi-value" style="font-size:9.5pt;">${d.application_method}</div></div>
      </div>
      <div class="print-callout"><strong>Frekuensi Aplikasi:</strong> ${d.application_frequency}</div>
      <div class="print-section">
        <h2>Petunjuk Teknis</h2>
        <ul class="print-list">${(d.special_tips || []).map(t => `<li>${t}</li>`).join('')}</ul>
      </div>
    `);
    return;
  }

  if (!lastFieldSchedule) return;
  const d = lastFieldSchedule;
  const rows = (d.stages || []).map(st => `
    <tr>
      <td><strong>${st.stage_name}</strong><br><small>${st.timing}</small></td>
      <td>${st.target_focus}</td>
      <td>${st.dose_per_tank}</td>
      <td>${st.method}</td>
      <td>${st.poc_volume_est} L POC / ${st.water_volume_est} L Air</td>
    </tr>
  `).join('');

  openPrintReport('Kalender Aplikasi POC Lapangan (HST)', `${d.crop_name} (${d.land_area_desc})`, `
    <div class="print-kpi-grid">
      <div class="print-kpi-box"><div class="print-kpi-label">Luas Lahan</div><div class="print-kpi-value" style="font-size:10pt;">${d.land_area_desc}</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Total POC Semusim</div><div class="print-kpi-value">${d.total_seasonal_poc_liters} L</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Air Pelarut Total</div><div class="print-kpi-value">${d.total_seasonal_water_liters} L</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Putaran Semprot</div><div class="print-kpi-value">${d.total_spraying_rounds} Fase</div></div>
    </div>
    <div class="print-callout"><strong>Efisiensi Pupuk:</strong> ${d.economic_savings_est}</div>
    <div class="print-section">
      <h2>Jadwal Aplikasi per Fase (HST)</h2>
      <table class="print-table">
        <thead><tr><th>Fase / Waktu</th><th>Target Fokus</th><th>Dosis / Tangki</th><th>Metode</th><th>Kebutuhan</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>Aturan Aplikasi Lapangan</h2>
      <ul class="print-list">${(d.application_rules || []).map(r => `<li>${r}</li>`).join('')}</ul>
    </div>
  `);
}

function printLiquidSNIReport() {
  if (!lastLiquidSNI) return;
  const d = lastLiquidSNI;
  const rows = (d.details || []).map(item => `
    <tr><td>${item.parameter}</td><td>${item.measured_value} ${item.unit}</td><td>${item.standard_range} ${item.unit}</td><td>${item.status}</td></tr>
  `).join('');

  openPrintReport('Laporan Uji Mutu POC (Permentan 261/2019)', d.overall_status, `
    <div class="print-callout"><strong>Status Keseluruhan:</strong> ${d.overall_status}</div>
    <div class="print-section">
      <h2>Rincian Parameter Uji Laboratorium</h2>
      <table class="print-table">
        <thead><tr><th>Parameter</th><th>Hasil Uji</th><th>Baku Mutu</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>Catatan &amp; Saran Perbaikan</h2>
      <ul class="print-list">${(d.improvement_advice || []).map(a => `<li>${a}</li>`).join('')}</ul>
    </div>
  `);
}

function printChemPOCReport() {
  if (!lastChemPOC) return;
  const d = lastChemPOC;
  const chemRows = (d.chemical_ingredients || []).map(c => `
    <tr><td>${c.name} (Pupuk Kimia)</td><td><strong>${c.weight_kg} kg</strong></td><td>N:${c.n_pct}% P:${c.p2o5_pct}% K:${c.k2o_pct}%</td><td>Rp ${c.cost.toLocaleString('id-ID')}</td></tr>
  `).join('');
  const bioRows = (d.biological_ingredients || []).map(b => `
    <tr><td>${b.name}</td><td><strong>${b.amount} ${b.unit}</strong></td><td>${b.role}</td><td>${b.cost > 0 ? 'Rp ' + b.cost.toLocaleString('id-ID') : 'Gratis'}</td></tr>
  `).join('');

  openPrintReport('Resep POC Kimia Difermentasi (Organo-Kimia)', `${d.recipe_title} (${d.drum_volume_liters} L)`, `
    <div class="print-kpi-grid">
      <div class="print-kpi-box"><div class="print-kpi-label">Volume Efektif</div><div class="print-kpi-value">${d.effective_liquid_liters} L</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Salinitas</div><div class="print-kpi-value">${d.salinity_grams_per_liter} g/L</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">NPK Terlarut</div><div class="print-kpi-value" style="font-size:10pt;">${d.dissolved_nutrients.n_pct}-${d.dissolved_nutrients.p2o5_pct}-${d.dissolved_nutrients.k2o_pct}%</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">HPP / Liter</div><div class="print-kpi-value">Rp ${Math.round(d.estimated_cost_per_liter).toLocaleString('id-ID')}</div></div>
    </div>
    <div class="print-callout"><strong>Status Salinitas:</strong> ${d.osmotic_safety_status}</div>
    <div class="print-section">
      <h2>Komposisi Pupuk Kimia &amp; Biologis (Total Biaya: Rp ${Math.round(d.estimated_total_cost).toLocaleString('id-ID')})</h2>
      <table class="print-table">
        <thead><tr><th>Bahan Formulasi</th><th>Takaran</th><th>Peran / Kandungan</th><th>Estimasi Biaya</th></tr></thead>
        <tbody>${chemRows}${bioRows}</tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>SOP Fermentasi &amp; Degassing</h2>
      <ol class="print-list">${(d.fermentation_protocol || []).map(s => `<li>${s}</li>`).join('')}</ol>
    </div>
    <div class="print-section">
      <h2>Dosis Aplikasi Lapangan</h2>
      <ul class="print-list">
        <li><strong>Kocor Akar:</strong> ${d.application_guide.root_drench.dose}</li>
        <li><strong>Semprot Daun:</strong> ${d.application_guide.foliar_spray.dose}</li>
      </ul>
    </div>
  `);
}

function printEconomicsReport() {
  if (!lastEconomics) return;
  const d = lastEconomics;
  const unitName = d.fertilizer_type.includes('Padat') ? 'kg' : 'Liter/Botol';
  const bepText = d.break_even_units < 0 ? 'Tidak Tercapai' : `${d.break_even_units.toLocaleString('id-ID')} ${unitName}`;

  openPrintReport('Laporan Analisis Bisnis & HPP Produksi', `${d.fertilizer_type} · ${d.feasibility_status}`, `
    <div class="print-kpi-grid">
      <div class="print-kpi-box"><div class="print-kpi-label">HPP Satuan</div><div class="print-kpi-value">Rp ${Math.round(d.unit_cost_hpp).toLocaleString('id-ID')}</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Harga Jual</div><div class="print-kpi-value">Rp ${Math.round(d.target_selling_price).toLocaleString('id-ID')}</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">Laba Bersih / Batch</div><div class="print-kpi-value">Rp ${Math.round(d.net_profit).toLocaleString('id-ID')}</div></div>
      <div class="print-kpi-box"><div class="print-kpi-label">BEP</div><div class="print-kpi-value" style="font-size:10pt;">${bepText}</div></div>
    </div>
    <div class="print-section">
      <h2>Rincian Struktur Biaya &amp; Pendapatan (${d.batch_volume.toLocaleString('id-ID')} ${unitName})</h2>
      <table class="print-table">
        <thead><tr><th>Komponen</th><th>Nilai (Rp)</th></tr></thead>
        <tbody>
          <tr><td>Biaya Variabel Operasional (OPEX)</td><td>Rp ${Math.round(d.variable_opex).toLocaleString('id-ID')}</td></tr>
          <tr><td>Biaya Tetap per Batch (Tenaga Kerja + Overhead)</td><td>Rp ${Math.round(d.fixed_batch_cost).toLocaleString('id-ID')}</td></tr>
          <tr><td>Penyusutan CAPEX per Batch</td><td>Rp ${Math.round(d.batch_depreciation).toLocaleString('id-ID')}</td></tr>
          <tr><td><strong>Total Biaya Produksi (COGS)</strong></td><td><strong>Rp ${Math.round(d.total_production_cost).toLocaleString('id-ID')}</strong></td></tr>
          <tr><td>Total Pendapatan Kotor</td><td>Rp ${Math.round(d.total_revenue).toLocaleString('id-ID')}</td></tr>
          <tr><td><strong>Laba Bersih (Margin ${d.profit_margin_pct}% | ROI ${d.roi_pct}%)</strong></td><td><strong>Rp ${Math.round(d.net_profit).toLocaleString('id-ID')}</strong></td></tr>
        </tbody>
      </table>
    </div>
    <div class="print-section">
      <h2>Kesimpulan Finansial</h2>
      <ul class="print-list">${(d.insights || []).map(i => `<li>${i}</li>`).join('')}</ul>
    </div>
  `);
}

// Database Saved Formula History (PostgreSQL)
function initDatabaseHistoryModule() {
  document.getElementById('btn-refresh-history')?.addEventListener('click', loadSavedFormulas);
  document.getElementById('btn-save-solid-calc')?.addEventListener('click', (e) => {
    if (!lastSolidCalc) return;
    saveFormulaToDB(
      'Kompos & Bokashi',
      `Kompos ${lastSolidCalc.total_wet_weight_kg} kg (C/N ${lastSolidCalc.estimated_current_c_n_ratio}:1)`,
      `NPK ${lastSolidCalc.dry_basis_n_pct}%-${lastSolidCalc.dry_basis_p2o5_pct}%-${lastSolidCalc.dry_basis_k2o_pct}% · ${lastSolidCalc.fermentation_phase}`,
      lastSolidCalc,
      e.currentTarget
    );
  });
  document.getElementById('btn-save-brew')?.addEventListener('click', (e) => {
    if (!lastBatchBrew) return;
    saveFormulaToDB(
      'Batch POC',
      `${lastBatchBrew.purpose_title} (${lastBatchBrew.drum_volume_liters} L)`,
      `Vol Efektif ${lastBatchBrew.effective_liquid_liters} L · HPP Rp ${Math.round(lastBatchBrew.estimated_cost_per_liter).toLocaleString('id-ID')}/L`,
      lastBatchBrew,
      e.currentTarget
    );
  });
  document.getElementById('btn-save-chem-poc')?.addEventListener('click', (e) => {
    if (!lastChemPOC) return;
    saveFormulaToDB(
      'POC Organo-Kimia',
      `${lastChemPOC.recipe_title} (${lastChemPOC.drum_volume_liters} L)`,
      `Salinitas ${lastChemPOC.salinity_grams_per_liter} g/L · HPP Rp ${Math.round(lastChemPOC.estimated_cost_per_liter).toLocaleString('id-ID')}/L`,
      lastChemPOC,
      e.currentTarget
    );
  });
  document.getElementById('btn-save-economics')?.addEventListener('click', (e) => {
    if (!lastEconomics) return;
    saveFormulaToDB(
      'Analisis HPP',
      `HPP ${lastEconomics.fertilizer_type} (${lastEconomics.batch_volume} unit)`,
      `HPP Rp ${Math.round(lastEconomics.unit_cost_hpp).toLocaleString('id-ID')} · Laba Rp ${Math.round(lastEconomics.net_profit).toLocaleString('id-ID')} (${lastEconomics.profit_margin_pct}%)`,
      lastEconomics,
      e.currentTarget
    );
  });

  loadSavedFormulas();
}

async function saveFormulaToDB(moduleType, title, summary, resultJson, btn) {
  if (!currentFirebaseUser) {
    if (firebaseEnabled) {
      const user = await signInWithGoogle();
      if (!user) return;
    } else {
      const panel = document.getElementById('saved-history-panel');
      if (panel) panel.open = true;
      return;
    }
  }

  const originalText = btn ? btn.textContent : 'Simpan';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Menyimpan...';
  }
  try {
    const authHeaders = await getAuthHeaders();
    const res = await fetch('/api/db/formulas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        module_type: moduleType,
        title: title,
        summary: summary,
        result_json: resultJson
      })
    });
    if (!res.ok) {
      const msg = await parseApiError(res, 'Gagal menyimpan ke PostgreSQL.');
      if (btn) btn.textContent = 'Gagal';
      console.error(msg);
      return;
    }
    if (btn) btn.textContent = 'Tersimpan';
    await loadSavedFormulas();
  } catch (err) {
    console.error('Save formula error:', err);
    if (btn) btn.textContent = 'Gagal';
  } finally {
    setTimeout(() => {
      if (btn) {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    }, 1500);
  }
}

async function loadSavedFormulas() {
  const listEl = document.getElementById('saved-history-list');
  const countEl = document.getElementById('saved-history-count');
  if (!listEl) return;

  if (!firebaseEnabled) {
    if (countEl) countEl.textContent = 'Menunggu Firebase';
    listEl.innerHTML = '<div class="empty-state">Firebase Auth belum dikonfigurasi di server Railway. Tambahkan variabel <code>FIREBASE_API_KEY</code>, <code>FIREBASE_AUTH_DOMAIN</code>, dan <code>FIREBASE_PROJECT_ID</code> agar login Google &amp; penyimpanan per akun aktif.</div>';
    return;
  }

  if (!currentFirebaseUser) {
    if (countEl) countEl.textContent = 'Perlu Login';
    listEl.innerHTML = `
      <div class="empty-state">
        <p style="margin-bottom:10px;">Masuk dengan akun Google untuk menyimpan formula dan menyinkronkan harga pupuk pribadi Anda ke PostgreSQL.</p>
        <button type="button" class="btn btn-primary btn-sm" id="btn-history-google-login">Masuk dengan Google</button>
      </div>
    `;
    document.getElementById('btn-history-google-login')?.addEventListener('click', signInWithGoogle);
    return;
  }

  try {
    const authHeaders = await getAuthHeaders();
    const res = await fetch('/api/db/formulas', { headers: authHeaders });
    if (!res.ok) throw new Error('Gagal memuat riwayat');
    const data = await res.json();
    const formulas = data.formulas || [];
    if (countEl) countEl.textContent = `${formulas.length} tersimpan`;

    if (formulas.length === 0) {
      listEl.innerHTML = '<div class="empty-state">Belum ada formula tersimpan di akun Anda. Klik tombol <strong>Simpan</strong> pada hasil perhitungan untuk menyimpan ke database.</div>';
      return;
    }

    listEl.innerHTML = '';
    formulas.forEach(item => {
      const dateStr = item.created_at ? new Date(item.created_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '';
      const row = document.createElement('div');
      row.className = 'recipe-card';
      row.style.padding = '12px 14px';
      row.style.marginBottom = '10px';
      row.innerHTML = `
        <div class="recipe-header" style="margin-bottom:4px;">
          <div>
            <span class="status-badge pass" style="margin-right:6px;">${item.module_type}</span>
            <strong style="color:var(--text-main); font-size:0.92rem;">${item.title}</strong>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="font-size:0.78rem; color:var(--text-muted);">${dateStr}</span>
            <button type="button" class="btn btn-secondary btn-sm btn-del-formula" data-id="${item.id}">Hapus</button>
          </div>
        </div>
        <div style="font-size:0.84rem; color:var(--text-muted);">${item.summary}</div>
      `;
      row.querySelector('.btn-del-formula')?.addEventListener('click', () => deleteSavedFormula(item.id));
      listEl.appendChild(row);
    });
  } catch (err) {
    console.error('Failed loading saved formulas:', err);
    listEl.innerHTML = '<div class="alert-error" role="alert">Gagal memuat riwayat formula dari PostgreSQL.</div>';
  }
}

async function deleteSavedFormula(id) {
  if (!currentFirebaseUser) return;
  try {
    const authHeaders = await getAuthHeaders();
    const res = await fetch(`/api/db/formulas/${id}`, { method: 'DELETE', headers: authHeaders });
    if (res.ok) {
      loadSavedFormulas();
    }
  } catch (err) {
    console.error('Delete formula error:', err);
  }
}

// Utility: Debounce function for live reactive inputs
function debounce(func, wait) {
 let timeout;
 return function executedFunction(...args) {
 const later = () => {
 clearTimeout(timeout);
 func(...args);
 };
 clearTimeout(timeout);
 timeout = setTimeout(later, wait);
 };
}
