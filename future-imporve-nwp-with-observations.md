# Future Roadmap: Improving NWP Forecasts Using Real-Time Observations

## Problem Context: The 09:00 BJT Morning Briefing Gap

At **09:00 BJT** (e.g., `2026-12-10 09:00`), forecasters have:
- **Fresh 08:00 BJT (00:00 UTC) observations**:
  - `SURFACE` (AWS / SYNOP: `T2m`, `Td2m`, `MSLP`, `10m wind`, `rain`, visibility)
  - `UPPER_AIR` (radiosondes at `850/700/500/200 hPa`: `HGT`, `TMP`, `Td`, `wind`)
  - `CLOUD` (`FY-4B` satellite IR / VIS / WV brightness temperature & cloud top, 15-min cadence)
- **Latest available NWP cycle**: initialized the previous evening at **20:00 BJT** (e.g., `2026-12-09 20:00`, 12:00 UTC), since the `08:00` NWP run does not arrive until early afternoon.

At `08:00 BJT`, the `20:00` NWP run is already at **+12h lead time** (`valid = 08:00 BJT`), creating a direct observation-vs-model anchor that can be used to diagnose and improve the remaining forecast (`+15h`, `+18h`, `+24h`, `+36h`, `+48h`, …).

---

## Part 1: Observation-Based Post-Processing & Blending (Without Re-Running a Dynamical Core)

While a workstation cannot re-integrate full 3D primitive equations (4D-Var / EnKF), observation-based post-processing and blending can substantially improve **0–24h** (and multi-model **0–72h**) forecast skill.

### 1. Real-Time Innovation / Error Diagnosis (`Obs(08h) − NWP(20h + 12h)`)
Directly compare the `20:00` NWP `+12h` forecast against `08:00` observations:
- **Surface (`T2m`, `Td`, `MSLP`, `10m Wind`)**: Interpolate NWP `+12h` to each station to compute station errors ($\Delta X = X_{\text{obs}} - X_{\text{NWP}}$) and objectively analyze them onto a grid (Barnes / Cressman / OI). Immediately surfaces warm/cold bias, pressure-tendency error, and frontal timing lag.
- **Upper-Air (`500/700/850 hPa HGT, TMP, Wind`)**: Sounding vs. NWP `+12h` reveals **synoptic amplitude error** (trough depth, cold-air intensity) and **phase error** (system ahead/behind by 2–4 hours).
- **Cloud (`FY-4B IR/VIS/WV`)**: Compare actual cloud shields and dry slots against NWP `+12h` RH, cloud fraction, or precipitation to flag **spatial displacement** of fronts/rainbands and **missed low cloud/fog** (critical for afternoon $T_{\max}$).

### 2. Decaying & Advected Bias Correction (0–24h)
Grid the `08:00` error field $\Delta X_{08}$ and apply it to future forecast leads (`+15h`, `+18h`, `+24h`, `+36h`) with exponential decay:

$$X_{\text{corr}}(t) = X_{\text{NWP}}(t) + e^{-\Delta t / \tau}\,\Delta X_{08}$$

- **Typical decorrelation timescales ($\tau$)**:
  - `MSLP`, `850/700/500 hPa HGT & TMP`: $\tau \approx 12\text{–}24\text{h}$
  - `Td` / moisture and `wind`: $\tau \approx 6\text{–}12\text{h}$
- **Lagrangian (advected) upgrade**: Advect $\Delta X_{08}$ downstream along the NWP steering wind (e.g., `700/500 hPa`) so cold pools and moisture errors move *with* the weather system rather than decaying in place.
- **Diurnal cycle & cloud caveat for `T2m`**:
  - A morning cold bias caused by a shallow clear-sky radiative inversion decays rapidly after sunrise ($\tau \sim 3\text{–}4\text{h}$) and does *not* persist linearly into `14:00` $T_{\max}$.
  - Conversely, if `FY-4B` shows thick stratus/fog that NWP missed, daytime solar heating will be suppressed, warranting a *negative* afternoon $T_{\max}$ adjustment.
- **Precipitation caveat**: Do **not** linearly add `Obs_Rain − NWP_Rain` to future forecast hours; precipitation is highly non-linear. Use optical-flow blending (0–6h), moisture/forcing error diagnosis (`850/500 hPa`), and multi-model/ensemble weighting instead.

### 3. Observation-Weighted Multi-Model Consensus
When multiple NWP models are available (`ECMWF`, `CMA_GFS`, `CMA_MESO`, `GFS`, etc.):
- Score each model's `+12h` forecast against `08:00` surface, upper-air, and cloud observations over the target/upstream region (RMSE, bias, spatial correlation).
- Compute **inverse-error skill weights** ($w_m \propto 1 / \text{RMSE}_m^2$) to blend `+15h..+72h` forecasts, automatically down-weighting models that missed the observed synoptic pattern or boundary layer.

### 4. Cloud/Radar Nowcast Blending & Phase Alignment (0–6h)
- **Optical-flow blending**: Track `FY-4B` cloud (and Doppler radar, if available) motion over consecutive scans (e.g., `07:00 → 08:00`) to extrapolate `0–3h` and smoothly blend into NWP over `3–6h` (STEPS / INCA style).
- **Timing/phase alignment**: Cross-correlate `08:00` cloud/front structure against NWP `+9h`, `+12h`, `+15h` to detect model timing lead/lag (e.g., if `+15h` matches `08:00` best, the model is ~3h fast).

---

## Part 2: Observation-Based Ensemble Subsetting & Re-Weighting

When an **ensemble forecast** (e.g., ECMWF ENS, CMA-GEPS, GEFS, or a time-lagged multi-model ensemble) is available, selecting or re-weighting members using `08:00` observations is often **superior to additive bias correction** because it **preserves full 3D physical and dynamical consistency** (mass–wind balance, frontal structure, moist convection, and terrain precipitation) across all variables simultaneously.

### Two Weighting Schemes

1. **Hard Subsetting (Select Top-$K$ / Drop Outliers)**
   - Compute a normalized multi-variable error score $J_m$ for each member $m = 1 \dots M$ at `+12h` against `08:00` observations:
     $$J_m = \sum_v \alpha_v \frac{\text{RMSE}_{m,v}}{\sigma_v}$$
   - Drop the worst-performing members (e.g., worst 30–50% or outliers with $J_m > \mu + 1.5\sigma$), and recompute the **subset ensemble mean, spread, and exceedance probabilities** (e.g., $P(\text{Rain} > 25\text{ mm})$).
   - Highly interpretable for forecasters in spaghetti / postage-stamp views.

2. **Soft Re-Weighting (Importance Sampling / Particle Filter — Preferred Scientifically)**
   - Assign continuous Bayesian weights instead of a sharp binary cutoff:
     $$w_m \propto \exp\!\left(-\frac{J_m^2}{2\,\sigma_{\text{eff}}^2}\right), \qquad \sum_{m=1}^{M} w_m = 1$$
   - Compute weighted mean $\sum w_m X_m(t)$ and weighted probability $\sum w_m \mathbf{1}[X_m(t) > \theta]$.
   - Avoids abrupt jumps near drop thresholds and preserves tail risk better when tuned properly.

### Critical Guardrails to Avoid Common Traps

1. **Match Scoring Region & Variables to Target Lead Time**:
   - **0–18h (today's weather)**: score **local** `SURFACE` (`T2m`, `Td`, `MSLP`, `10m wind`) + `FY-4B` cloud + `850 hPa`.
   - **18–72h (tonight → day 3)**: do **not** drop members based only on local `08:00` `T2m` (boundary-layer noise does not predict tomorrow's trough). Score **upstream synoptic fields** (`500/700/850 hPa HGT, TMP, Wind` + `FY-4B WV/IR` systems `500–2000 km` upstream).
2. **Prevent Ensemble Collapse (Filter Degeneracy)**:
   - Over-aggressive dropping or too-small $\sigma_{\text{eff}}$ lets 1–3 members dominate, creating severe **under-dispersion** and overconfident probabilities.
   - Maintain an **Effective Sample Size** $N_{\text{eff}} = 1 / \sum w_m^2$ of at least **30–50% of ensemble size** (e.g., $\ge 15\text{–}20$ of 50 members) via adaptive inflation of $\sigma_{\text{eff}}$.
   - Gradually relax weights back toward uniform ($1/M$) beyond **48–72h** as initial-condition memory decays.
3. **Separate Systematic Bias from Member Selection**:
   - If *all* members share a systematic bias (e.g., all 2°C too cold at `08:00`), subsetting alone just selects the warmest outliers rather than the best dynamics.
   - Score on **anomalies / spatial pattern correlation / upper-air dynamics** (or de-biased errors), select/weight members, and apply mild bias correction separately if needed.
4. **Works Even Without a 50-Member EPS**:
   - Multiple deterministic models (`ECMWF`, `CMA_GFS`, `CMA_MESO`, `GFS`) combined with recent cycles (`08:00` + `20:00`) form a **Time-Lagged Multi-Model Ensemble** compatible with the exact same scoring and subsetting workflow.

---

## Part 3: Running a Local Weather Model to Improve NWP Forecasts

### 1. Required Data Inputs

| Input | Needed For | Notes |
|---|---|---|
| **Parent NWP 3D fields** (IC / Lateral Boundary Conditions) | WRF / MPAS, AI Downscaling | Physics models need full 3D **GRIB2** (`U, V, T, RH, HGT` on ~25–37 pressure/model levels + surface + soil T/moisture + SST, every 3–6h). Free global sources: **NOAA GFS (0.25°)**, **ECMWF IFS Open Data (0.25°)**. Standard MICAPS Cassandra pressure levels suffice for ML/bias correction, but typically lack full vertical/soil levels required for cold-start WRF. |
| **Local Observations (`08:00`)** | Data Assimilation / ML Conditioning | Dense **AWS surface stations** (`P, T, Td, U, V, Rain`), **radiosondes (`UPPER_AIR`)**, **FY-4B** satellite, and ideally **Doppler radar** reflectivity & radial velocity (crucial for 0–12h convection). |
| **High-Res Static Geography** | Terrain / Urban / Valley Effects | 30m–90m DEM (SRTM), high-res land cover (MODIS / ESA WorldCover), soil type — critical for local wind channeling, valley cold pools, fog, and orographic precipitation. |
| **Historical Archive (1–3 yrs)** | ML / AI Models Only | Paired past `NWP + Obs` for training bias correction or AI downscaling. Not needed for physics-only WRF. |

### 2. Four Practical Architectures (Ranked by ROI vs. Complexity)

#### Option A — Local ML Post-Processing & Downscaling *(Highest ROI, Fastest to Deploy)*
- **Method**: Feed `NWP(20:00)` + `Obs(08:00)` + `(Obs − NWP(+12h))` + `FY-4B` + terrain into **LightGBM / CatBoost** (station/grid) or a **UNet / Diffusion model (e.g., NVIDIA CorrDiff / StormCast)** to generate 1–3 km corrected `T2m`, `10m wind`, `RH`, `fog`, and `rain` for `+1h..+48h`.
- **Hardware**: Standard CPU server (LightGBM runs in seconds) or **1× RTX 4090 / A100** (UNet / CorrDiff).
- **Strengths**: Commonly reduces `T2m` / wind RMSE by **20–40%**, corrects local terrain/urban biases that physics models miss, runs in `< 1 min`.
- **Limitations**: Requires 1–3 years of paired archive; does not simulate unseen synoptic dynamics outside training distribution.

#### Option B — Rapid-Refresh Nowcasting + NWP Blending *(Best for 0–6h Rain & Convection)*
- **Method**: Extrapolate **Radar + FY-4B** (6–15 min cadence) using optical flow (**pySTEPS**) or AI nowcasting (**NowcastNet / Earthformer**), smoothly blending into NWP across `2h → 6h`.
- **Hardware**: 8–16 CPU cores (`pySTEPS`) or 1 mid-range GPU. Runtime: **1–3 minutes**.
- **Strengths**: Dramatic gain for convective rainband timing and location when a `20:00` NWP run is already 12h old at `09:00`.

#### Option C — Local Physics NWP + Data Assimilation (`WRF + WRFDA` or `MPAS-A`) *(True 3D Physical Model)*
- **Method**: Triggered at `08:15–08:30`, take `20:00` GFS/ECMWF `+12h` as the **background (first guess)**, assimilate `08:00` `SURFACE` + `UPPER_AIR` (+ radar / satellite) via **WRFDA 3D-Var** (or **Observation Nudging / FDDA**), and integrate a **3 km convection-permitting domain** (e.g., `500×500 km`) for `+24h..+48h`.
- **Hardware**:
  - **CPU**: 32–64 fast x86 cores (e.g., AMD EPYC / dual Xeon), 64–128 GB RAM, NVMe → a 3 km `200×200×45` 24h run completes in **~15–30 minutes** (available by ~09:00–09:15 BJT).
  - **GPU**: GPU-accelerated **MPAS-A** or **AceCAST (GPU WRF)** on 1–2× RTX 4090 / L40S / A100 → **~3–10 minutes**.
- **Strengths**: Full 3D physical consistency, explicitly resolves terrain/sea breezes/deep convection, requires no historical training archive.
- **Challenges**: Strict **observation QC** (one bad AWS/sounding station can destabilize assimilation), background-error tuning (`gen_be`), convective spin-up (`1–3h` unless radar DA is active), and operational maintenance.

#### Option D — Hybrid: Open Global AI NWP + Local Downscaling / WRF
- Run open-weight global AI NWP (**Aurora / AIFS / GraphCast / GenCast / FuXi**) on **1× 24–80 GB GPU** (~1–2 minutes for a 5-day global rollout) for fast boundary conditions or a fresh ensemble, then feed outputs into **Option A** (ML downscaling) or **Option C** (3 km WRF).

---

## Part 4: Phased Implementation Roadmap for `micaps-web`

Because `micaps-web` already parses `SURFACE`, `UPPER_AIR`, `FY-4B`, and `NWP` grids (with Barnes/IDW interpolation, split-view comparison, and a plugin subsystem), the highest-value phased path is:

1. **Phase 1 — Live Verification & Ensemble/Multi-Model Weighting (Zero Extra Hardware)**
   - Add an `Obs(08h) − NWP(+12h)` verification error overlay (station error plots + gridded bias contours).
   - Add a **08:00 Model / Ensemble Scorecard** ranking available NWP models or ensemble members inside a user-selected (local or upstream) box.
   - Add interactive **Obs-Weighted Mean / Top-$K$ Member Filter** with a live $N_{\text{eff}}$ indicator and Split-View raw-vs-adjusted comparison.
   - Optionally add `pySTEPS` 0–3h cloud/radar optical-flow extrapolation blended into NWP.

2. **Phase 2 — Local ML Post-Processing Pipeline (CPU or Single GPU)**
   - Collect/use paired historical `20:00` NWP + `08:00` AWS/sounding/FY-4B records.
   - Train a **LightGBM** (station) or **UNet** (local 1–3 km grid) model for `T2m`, `10m wind`, `fog`, and `rain`, exposing outputs as a `micaps-web` derived layer or plugin dataset.

3. **Phase 3 — Local Rapid-Refresh Physics Model (`WRF + WRFDA` / `MPAS-A`)**
   - Deploy an automated `08:15` daily 3 km regional run using `ECMWF Open Data` / `GFS` for IC/LBC + local `08:00` obs assimilation.
   - Convert NetCDF forecast outputs into MICAPS grid files (Type-4 / Type-11) served by `micaps-server` for direct side-by-side comparison with `ECMWF_HR` and `CMA_MESO` in `micaps-web`.
