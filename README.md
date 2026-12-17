# AgriSensa BioFertilizer Studio

**Kalkulator Formulasi & Optimasi Pupuk Organik (Padat & Cair)**
*Backend Python (FastAPI), Spectral Projected Gradient Optimizer, dan Validasi SNI 19-7030-2004 & Permentan 261/2019*

**Live Website (Railway):** https://pupuk-organik-production.up.railway.app

---

## Ringkasan Proyek

**AgriSensa BioFertilizer Studio** adalah aplikasi web untuk formulasi, simulasi fermentasi, dan analisis ekonomi (HPP/BEP) pupuk organik padat maupun cair. Aplikasi ini dirancang ringan tanpa dependensi berat dan siap di-deploy ke **Railway** atau **Docker**.

---

## Fitur Utama

### 1. Pupuk Organik Padat (Kompos & Bokashi)
- **Formulator & Analisis C/N:** Menghitung akumulasi karbon (C), nitrogen (N), fosfor (P2O5), kalium (K2O), kadar air, dan rasio C/N berbasis berat kering (*dry weight basis*) dari **24+ bahan baku** (kotoran ternak, sumber karbon/mineral, serta limbah pasar & dapur).
- **Simulasi Fermentasi:** Proyeksi kurva degradasi rasio C/N dan fase suhu (Mesofilik, Termofilik, Pendinginan, hingga Pematangan).
- **Optimasi Takaran Bahan (SPG):** Solver *Spectral Projected Gradient* murni Python untuk membagi takaran bahan baku sesuai target bobot dan rasio C/N.
- **Validasi SNI 19-7030-2004:** Evaluasi otomatis parameter C/N, C-Organik, N-total, P2O5, K2O, dan kadar air.
- **Referensi Resep Bokashi:** Panduan resep kompos dan bokashi terstruktur.

### 2. Pupuk Organik Cair (POC & Bioaktivator)
- **Formulator Batch Drum:** Kalkulator racikan drum dengan ruang aman gas (*headspace* 15%), estimasi NPK, protokol *degassing*, dan HPP per liter.
- **Kalender Aplikasi & Dosis Lapangan (HST):** Jadwal penyemprotan skala lahan maupun kalkulator tangki semprot (14-20 L).
- **Resep POC Spesialis & Skala Volume Dinamis:** 10 formula POC dengan pengali volume otomatis.
- **Bank MOL & Hormon ZPT Nabati:** 8 isolat mikroorganisme lokal.
- **Diagnostik Fermentasi & Campuran Tangki:** Panduan penanganan kendala fermentasi serta kompatibilitas *tank-mix*.
- **Uji Mutu Lab (Permentan 261/2019):** Validasi C-Organik, total NPK, pH, *E. coli*, dan *Salmonella*.
- **Formulator POC Kimia Difermentasi:** Biokonversi pupuk anorganik dengan kontrol batas salinitas aman (< 80 g/L).

### 3. Analisis Bisnis & HPP Produksi
- Menghitung HPP per unit, laba bersih, margin keuntungan, ROI, dan titik impas (*Break-Even Point*) termasuk biaya tetap, overhead, dan penyusutan CAPEX.

---

## Arsitektur Teknologi

- **Backend:** Python 3.12, FastAPI, Uvicorn, Pydantic (pure-Python SPG optimizer).
- **Frontend:** HTML, CSS, Vanilla JavaScript, Chart.js, Plus Jakarta Sans.
- **Deployment:** Railway (`Dockerfile`).

---

## Menjalankan Secara Lokal

```bash
git clone https://github.com/yandri918/pupuk_organik.git
cd pupuk_organik
python -m venv .venv
.\.venv\Scripts\activate   # Windows
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Buka `http://127.0.0.1:8000` (dokumentasi API tersedia di `http://127.0.0.1:8000/docs`).

---

## Deploy ke Railway

```bash
railway up
```

Railway otomatis mendeteksi `Dockerfile` dan menjalankan `uvicorn app.main:app --host 0.0.0.0 --port ${PORT}`.

---
© 2026 **AgriSensa BioFertilizer Studio**
