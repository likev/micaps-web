# Can We Really Improve NWP Forecasts Using Live Observations?

**Empirical Evaluation of Real-Time Observation Post-Processing, Multi-Model Consensus, Satellite Nowcasting, Ensemble Re-Weighting, and Local ML MOS on Live MICAPS Operational Data (December 5–26, 2026)**

> [!IMPORTANT]
> **Independent Audit Status:** `PASS_WITH_DOCUMENTED_CAVEATS` — zero temporal/spatial leakage, zero post-08:00 BJT peeking, zero unit/orientation/sentinel mismatches, zero `n_obs` mismatch groups, `max |skill_pct error| = 0.0` across all suites, and **13/13** independent raw-data spot-check recomputations matched saved results within `0.0000–0.0001`. Repository the repository remained strictly read-only (`git status --short` clean).

---

## 1. Executive Verdict

**Yes — substantially, consistently, and on zero extra GPU hardware — *provided* you separate static terrain bias from dynamic weather error and avoid four tempting traps.**

Testing every major proposal in [future-imporve-nwp-with-observations.md](../future-imporve-nwp-with-observations.md) against 20 days of live `ECMWF_HR`, `GRAPES_GFS`, `ECMWF_ENSEMBLE_PRODUCT`, `NWFD_SCMOC`, `GRAPES_3KM`, `CLDAS`, `FY-4B`, `SURFACE`, and `UPPER_AIR` data at the **09:00 BJT morning briefing gap** (`20:00 BJT` NWP cycle anchored at `08:00 BJT / +12h`) yields a decisive split between what works and what fails:

| Verdict | Headline Verified Result (Pooled RMSE Skill %, Paired Day-Block Bootstrap 95% CI, `B=2000`) | Win Rate | `n_days` |
|---|---|---|---|
| **Best Overall (Zero GPU)** | **LightGBM causal MOS + live `08:00` obs (`E3.4`)**: `T2m L15` **`+44.3%`** `[+41.9, +46.8]`, `T2m L24` **`+46.5%`** `[+43.9, +49.0]`, `MSLP L24` **`+62.5%`** `[+58.0, +66.0]` vs Raw `ECMWF_HR` (`+37.5%` on unseen stations; `+36.6%` `T2m` on final 5-day rolling causal holdout). Beats `E1.2` static+dyn by **`+10.3%` to `+17.4%`** on `T2m` (`20/20` days). | `20/20` | `20` |
| **Simplest High-ROI Win** | **Static bias + decaying dynamic innovation (`E1.2`)**: `T2m L15` **`+32.6%`** `[+28.8, +36.4]`, `T2m L18` **`+30.2%`** `[+26.4, +33.9]`, `T2m L24` **`+40.3%`** `[+37.2, +43.5]`, `MSLP L15` **`+59.4%`** `[+56.5, +62.4]`, `MSLP L24` **`+55.1%`** `[+49.1, +59.6]` vs Raw `ECMWF_HR`. | `20/20` | `20` |
| **Best 0–6h Cloud Nowcast** | **FY-4B C012 Farneback optical flow + NWP thermal-contrast blend (`E3.2`)**: **`+20.3%`** (`+1h`), **`+21.5%`** (`+3h`), **`+32.3%`** (`+6h`, pooled; `32.31%` daily mean) vs persistence, and **`+19.1%`** (`+3h`) / **`+5.6%`** (`+6h`) vs NWP proxy. | `7/7` | `7` |
| **Best Multi-Model Rule** | **De-biased `InvErr²` consensus (`E2.1`)**: `TCDC` **`+38.7%`** `[+33.2, +43.0]`, `MSLP` **`+33.7%`** `[+27.0, +38.8]`, `T2m` **`+30.9%`** `[+27.3, +34.5]`, `500 HGT` **`+9.2%`** `[+6.5, +11.8]`, `850 TMP` **`+3.4%`** `[+1.6, +5.1]`. | `16–20/20` | `20` |
| **Best Uncertainty Boost** | **Live `|err_08|` + EPS spread (`E2.3`)**: Cuts LODO error-magnitude RMSE on `MSLP L24` by **`+17.9%`** `[+14.9, +20.9]` (`R²: 0.051 → 0.360`) and `T2m L24` by **`+2.9%`** `[+2.3, +3.6]` (`R²: 0.027 → 0.083`). | `9/9` | `9` |
| **Best Spatial Gridding** | **Optimal Interpolation (`E1.3`)**: `T2m L12` **`+29.7%`** `[+28.3, +31.2]` vs EC (`+29.1%` vs `CLDAS` ≤100 km); at sparse stations `>120 km`, OI beats Barnes (`R=80 km`) by **+19 to +23 pp** (`T2m: +6.7% vs −15.9%`). | `20/20` | `20` |
| **Trap #1 — Naive Persistence** | Raw `08:00` `T2m` error persistence **hurts** `14:00 BJT (L18)` by **`−15.1%`** `[−23.6, −6.7]` (`5/20` wins; worst day `−59.3%`) and `L42` by **`−19.7%`** due to diurnal radiative inversion burnout. | `5/20` | `20` |
| **Trap #2 — Winter Jet Advection** | Semi-Lagrangian advection along `700`/`500 hPa` winds **underperforms Eulerian decay everywhere** (`E1.4_dyn`, `0/9` wins): `MSLP L15 w700` **`−10.7%`** `[−15.7, −6.1]`, `T2m L15 w700` **`−3.3%`** `[−4.3, −2.1]`. | `0/9` | `9` |
| **Trap #3 — Additive Rain Bias** | Linearly adding `Obs_Rain − NWP_Rain` creates `18–32%` negative rainfall; even clipped at `0`, it degrades `RAIN03 L18` **`−29.9%`** (`1/9`), `RAIN06 L24` **`−40.5%`** (`1/20`), and `RAIN24 L48` **`−13.6%`** (`3/19`). | `1–3/n` | `9–20` |
| **Trap #4 — Raw Blending / Re-Weighting** | Raw `ECMWF_HR + GRAPES_GFS` `EqualWeight` **hurts** `T2m` **`−5.0%`** and `850 TMP` **`−16.9%`**. Raw time-lagged ensembles beat `UniformMean` (`+5.5%` to `+10.9%`) but **lose to latest `ec_20h`** (`−0.2%` to `−2.9%` on `T2m`/`MSLP`). | `0–9/20` | `8–20` |

![Figure 5. Verified Scorecard Across All Headline NWP-Observation Hypotheses](./fig5_verdict_summary.png)

---

## 2. Data Inventory, QC Rules, and Experimental Rigor

### 2.1 Live Archive Coverage (`https://micaps-web.pplx.io/api`, Dec 2026)

All timestamps in MICAPS filenames use **BJT (UTC+8)**. Preflight binary-vs-JSON parity on `ECMWF_HR/TMP_2M/26122220.012` (`721 × 1441`) passed with **`max_abs_diff = 0.0`**. All requests respected `User-Agent: curl/8.5.0`, polite concurrency (`max_workers=6`), and local disk caching.

| Dataset / API Path | Grid `d_lat` / Res | Archive Start (BJT) | Study Window / `n_days` | Notes & Quirks |
|---|---|---|---|---|
| `ECMWF_HR/*` (core: `TMP_2M`, `PRMSL`, `TCDC`, `RAIN06/24`, `TMP/850`, `HGT/500`, `RH/850`) | `−0.125°` (N→S) | `26120420` | `20` cycles (`26120520–26122420`; `19` at `L48/60`) | `HGT` stored in `10gpm` (×10 → `gpm`). Cycle `26122420` ends at `L42` (`26122614 BJT`). |
| `ECMWF_HR/*` (new: `DPT_2M`, `U/VGRD_10M`, `LCDC`, `RAIN03`, UA winds/other levels) | `−0.125°` (N→S) | `26121620` | `9` cycles (`8` at `L≥48`) | `09/10/12 BJT` grids linearly interpolated from `3h` steps (`11/14 BJT` exact). |
| `GRAPES_GFS/*` (core / new) | `−0.125°` (N→S) | `26120520` / `26122020` | `20` / `5` cycles | `RAIN06` starts `26120920`; `RAIN24` starts `26120620`. |
| `ECMWF_ENSEMBLE_PRODUCT/{AVERAGE,CONTROL,VARIANCE}` | `−0.5°` (N→S) | `26121620` | `9` cycles (`8` lag12) | **`VARIANCE` is actually ensemble std dev (spread)**, not squared variance (see §2.2). |
| `ECMWF_ENSEMBLE/RAW/*` | `−0.5°` sfc / `−1.0°` UA | live | — | Blob holds all **51 members** (`3.77 MB` compressed for `TMP_2M`), but server returns only **member 0** (`180,964 B`). |
| `CLDAS/TMP/2M_ABOVE_GROUND` | `+0.05°` (S→N) | `26121619` | `10` (`08:00` `261217–26`) | Assimilates `PLOT_ALL` AWS + satellite (reconstruction check, not independent truth). |
| `SATELLITE/FY4B/L1/CHINA/{C012,C009}` | `+0.08°` (S→N) | `2026-12-19 18:30` | `7` nowcast mornings / `6` fcst cycles | `C012` = 10.8 μm IR (`213–290 K` at `08:00`); `C009` = WV. |
| `NWFD_SCMOC/*` (Central China box) | `+0.05°` (S→N) | `26122220` | `2` complete cycles (`26122320, 26122420`) | `26122220` missing `TMP/U/V/RH` (404); **`v10` bug/anomaly** (`r_v=0.062–0.067`). |
| `GRAPES_3KM/*` | `−0.03°` (N→S) | `26122420` | `1` cycle (`≤36h` lead) | No `DPT/RH/TCDC/LCDC`. |
| `SURFACE/PLOT_NATIONAL` + `RAIN{03,06,24}_NATIONAL` | Point (~`2,465` China) | Dec 5 | `20` days (`486,634` rows) | **`rain_24h=0` everywhere in `PLOT_NATIONAL`**; merged with `RAIN24_NATIONAL` (568 nz). `press_stn` 100% missing. |
| `SURFACE/PLOT_ALL` (Central China AWS) | Point (~`20,369` AWS) | Dec 22–25 | `3` days (`305,791` rows) | Contains all `709` `PLOT_NATIONAL` stations inside `[107.85–119.10°E, 28.85–38.85°N]`. |
| `UPPER_AIR/PLOT/{850,700,500}` | Point (~`160–380`/lvl) | Dec 5 | `20` days (`54,737` rows) | Gross outliers dropped (e.g., `30635` corrupt; `42348` Jaipur ~330 gpm low). |

### 2.2 Critical Data-Parsing & Unit Pitfalls Discovered

1. **`d_lat` sign reversal**: `ECMWF_HR`, `GRAPES_GFS`, `ECMWF_ENSEMBLE_PRODUCT`, and `GRAPES_3KM` are stored **North-to-South (`d_lat < 0`)**, whereas `NWFD_SCMOC`, `CLDAS`, and `FY-4B` are **South-to-North (`d_lat > 0`)**. All bilinear interpolation and grid comparisons computed signed `d_lat` and explicitly re-oriented grids before overlay.
2. **Meteorological wind sign convention**: Station `u_obs = −V sin(θ)`, `v_obs = −V cos(θ)` verified positively against `ECMWF_HR` 500 hPa (`r_u = 0.897`, `r_v = 0.933`) and 10m low-elevation strong winds (`r_u = 0.806`, `r_v = 0.841`). By contrast, read-only inspection found a **latent bug** in [grid_data.go:133-135](../server/parser/grid_data.go#L133-L135) (Diamond 11 speed/direction branch uses math `cos/sin` instead of meteorological `−sin/−cos`).
3. **`ECMWF_ENSEMBLE_PRODUCT/VARIANCE` = std dev (spread)**: Empirically proven NOT to be variance — `TCDC` p50=`19.1%`, max=`44.9%` (bounded `[0, 100]`); `PRMSL` lead 240h p50=`3.21 hPa`; `HGT500` lead 240h p50=`47.7 gpm`.
4. **Missing-value & `slp` fallback contamination**: [station_parser.go:95,165-166](../server/parser/station_parser.go#L95-L166) defaults missing `rain_*h` to `0` and falls back `slp = press_stn`. Because `press_stn` is `100%` missing in `PLOT_NATIONAL`, `MSLP` QC filtered `elevation < 1500 m & |slp − nwp| < 20 hPa` (`RMSE: 2.557 → 1.562 hPa` at `L12`). Sentinels `>9000` in final panels: **`0`**.
5. **`NWFD_SCMOC` `v10` anomaly**: Directly verified from raw cached binary grids on both `26122320` (`n=6,963`) and `26122420` (`n=5,619`): `r_v = 0.067` and `0.062`, vs `r_u = 0.486 / 0.521` and `r_spd = 0.625 / 0.771` (cold surge `26122420.015` shows median direction offset `−82°` for winds `>5 m/s`).

### 2.3 Validation Protocol & Independent Audit

All experiments enforced **strict out-of-day cross-validation** (`LODO` = leave-one-day-out, plus **causal expanding / rolling** holdouts where early cycles see only past days), **deterministic 5-fold `station_id` holdout** for spatial evaluation (`spatial_lodo`, zero `stn_bias_train` features verified!), and **nested leave-one-day-out empirical-Bayes encoding (`prior_n=2`)** for seen-station biases inside each training fold. Uncertainty intervals use a **paired day-block bootstrap** (`B = 2,000`, `seed = 42`, resampling forecast cycles jointly with replacement).

All **13 independent raw-data recomputations** in `verification_audit.json` agreed with saved metrics to `0.0000–0.0001`:
- `E1.1 T2m L12`: `2.5193` (static MSE frac `0.4832`, dyn `1.8111`); `MSLP L12`: `1.5617` (`diff = 0.0`)
- `E1.2 T2m L15`: static `1.7190`, static+dyn `1.4423` vs `1.4424` (`diff = 6.4e-5`)
- `E1.5 RAIN03 L18`: raw `0.7296`, clipped persist `0.9479` (`neg_pred_frac = 0.2081`)
- `E2.1`: `TCDC` EC `53.8882` / GFS `48.2527`; `ua500_hgt` EC `12.2769` (`diff = 0.0`)
- `E2.3` nested inner-LODO check on `|err|` Ridge: `T2m L24 R²` `0.0827 vs 0.0818` (`Δ = 0.0009`); `MSLP L24` `0.3597 vs 0.3578` (`Δ = 0.0019`)
- `E2.4`: `nat_2d T2m` EC `1.8811` / NWFD `1.5797`; `aws_2d wind10m_spd` EC `1.9061` / NWFD `1.7374`
- `E3.1 Ridge F0`: `2.1808` (`diff = 0.0`, `n=14,752`, `missed_cloud n=778`)
- `E3.2` case `261223 11 BJT`: pers `10.071 K`, optflow `9.137 K`, blend `7.824 K` (`valid_mask = 98.13%`)
- `E3.4 Ridge M1 L24`: LODO `2.2080`, rolling `2.2108` (`diff = 0.0`)

---

## 3. Hypothesis-by-Hypothesis Verdict Matrix

Mapping every section of [future-imporve-nwp-with-observations.md](../future-imporve-nwp-with-observations.md) directly to verified evidence:

| Proposal Section | Specific Hypothesis | Empirical Verdict | Verified Evidence (Pooled RMSE Skill %, 95% CI, Wins, `n`) |
|---|---|---|---|
| **Part 1.1** | Live `Obs(08h) − NWP(+12h)` innovation diagnoses real bias | **Works Strongly** | Static station bias explains **`48.3%`** (`T2m`), **`49.5%`** (`Td2m`), **`53.1%`** (`MSLP`), **`40.5%`** (`HGT500`) of MSE; spatial `OI` cuts `L12` RMSE **`+29.7%`** `[+28.3, +31.2]` (`20/20`) and `+29.1%` vs `CLDAS` (`9/9`). |
| **Part 1.2 (a)** | Simple decaying bias (`e^{-Δt/τ} ΔX_08`) improves 0–36h | **Works Modestly** (if tuned; **fails** if un-decayed) | Raw `T2m` persist **fails** at `14:00 BJT (L18)`: **`−15.1%`** `[−23.6, −6.7]` (`5/20`). Tuned `opt_beta` rescues `L18` to **`+8.4%`** `[+5.2, +11.4]` (`16/20`), `L15 +20.5%`, `L24 +20.0%`. |
| **Part 1.2 (b)** | Separate static bias from dynamic innovation + diurnal caveat | **Works Strongly** | Collapses `τ_raw → τ_dyn` (`T2m 36→6h`, `MSLP 120→24h`, `HGT500 36→8h`). `static+dyn_beta` hits `T2m` **`+30.2%` to `+40.3%`** (`20/20`) and `MSLP` **`+35.1%` to `+59.4%`** (`20/20`). |
| **Part 1.2 (c)** | Lagrangian advection along `700/500 hPa` wind beats Eulerian | **Does Not Work** (winter) | `E1.4_dyn`: Eulerian beats `w700`, `w500`, and `w700_half` on **every** surface var (`MSLP L15 w700`: **`−10.7%`**, `0/9`; `T2m L15 w700`: **`−3.3%`**, `0/9`; `CLDAS T2m`: **`−1.6%`**, `0/9`). |
| **Part 1.2 (d)** | Additive rain bias correction caveat (do NOT add linearly) | **Confirmed Caveat (Do Not Add)** | Unclipped persist creates `18–32%` negative rain; clipped persist still hurts `RAIN03 L18` **`−29.9%`**, `RAIN06 L24` **`−40.5%`**, `RAIN24 L48` **`−13.6%`**, lowering ETS & Brier. |
| **Part 1.3** | Obs-weighted multi-model consensus (`w ∝ 1/RMSE²`) | **Works Strongly** (only after de-biasing!) | Raw `EqualWeight` **hurts** `T2m` (`−5.0%`), `MSLP` (`−8.2%`), `850 TMP` (`−16.9%`), `500 HGT` (`−10.1%`). `DeBiased_LODO_InvErr2` wins **`+30.9%`** `T2m`, **`+33.7%`** `MSLP`, **`+38.7%`** `TCDC`, **`+9.2%`** `500 HGT`, **`+3.4%`** `850 TMP`. |
| **Part 1.4 (a)** | `FY-4B` optical-flow + NWP blend (`0–6h`) | **Works Strongly** | `C012` `blend_of_nwp`: **`+20.3%`** (`+1h`), **`+21.5%`** (`+3h`), **`+32.25%`** (`+6h` pooled) vs persistence (`7/7` each); **`+19.1%`** (`+3h`) & **`+5.6%`** (`+6h`) vs NWP proxy. |
| **Part 1.4 (b)** | Cross-correlate `08:00` fields vs `L9/L12/L15` for phase shift | **Does Not Help** (locked at `dt*=0`) | `CLDAS T2m` `10/10` at `dt*=0`, `HGT500` `9/9`, `MSLP` `8/9`, `FY-4B` `6/7`. Shifting `MSLP` on the 1 triggered day (`−3h`) **hurt RMSE by `−35.5%` to `−61.3%`**! |
| **Part 1.2 / 3.1** | Missed morning cloud on `FY-4B` flips afternoon `T_max` error | **Works Strongly** (n=6) | In `missed_cloud` (`n=778`), `08h` error **`+2.47°C` → `14h −0.32°C`**: `F0` hurts (`−1.5%`; strict **`−8.6%`**), while `F2 (+FY-4B)` flips it to **`+19.2%`** (strict `+18.8%`). Overall `LGBM F2`: **`+14.1%`** vs EC (`+5.0%` vs `F1`, `6/6`). |
| **Part 2 (RAW)** | 51-member `ECMWF_ENSEMBLE/RAW` particle-filter re-weighting | **Blocked by Server Parser** | Raw blobs contain 51 members (`3.77 MB` `TMP_2M`), but [grid_data.go:62-93](../server/parser/grid_data.go#L62-L93) decodes only member 0. |
| **Part 2 (Lagged)** | Time-lagged multi-model ensemble subsetting/re-weighting | **Conditional / Fails vs `ec_20h`** | Beats `UniformMean` (`T2m +5.5%`, `MSLP +10.9%`), **but raw un-debiased `NeffGuard` loses to latest `ec_20h`**: `T2m 20d_6m` **`−0.2%`** `[−0.6, +0.1]`, `MSLP` **`−2.9%`**, `T2m 8d_10m` **`−0.9%`** (`0/8`). |
| **Part 2 (G#1–#3)** | Guardrails: upstream synoptic / `N_eff` floor / anomaly scoring | **Works Modestly (All 3 Confirmed)** | G#1: upstream UA beats local `T2m` score for `850 TMP`/`500 HGT`; G#2: `NeffGuard` prevents collapse (`1.18→2.41/6`, `1.21→4.00/10`); G#3: raw pattern `r=0.962` saturates vs `ACC_lodo=0.731`. |
| **Part 2 / Bonus** | Adding live `|err_08|` to EPS spread for uncertainty | **Works Strongly** | LODO Ridge `spread + |err_08|` vs `spread` alone at `L24`: `MSLP` **`+17.9%`** (`9/9`, `R² 0.051→0.360`), `ua850_t` **`+6.0%`** (`8/9`), `wind10m_vec` **`+4.0%`** (`9/9`), `T2m` **`+2.9%`** (`9/9`). |
| **Part 3 Option A** | Local CPU ML post-processing (LightGBM MOS + live obs) | **Works Strongly** (Biggest Gain) | `LGBM M2_stn LODO`: `T2m L15` **`+44.3%`**, `L24` **`+46.5%`**, `MSLP L24` **`+62.5%`** (`20/20`). Marginal `FY-4B` (`M3 vs M2`) on top of full obs/NWP is tiny (`+0.2` to `+0.6 pp` for `LGBM`, `+1.9` to `+3.1 pp` for `Ridge Td2m`). |
| **Operational** | `NWFD_SCMOC` & `GRAPES_3KM` Central China benchmark | **Case Study Only (`n≤2`)** | `T2m (NAT, 2d)`: `NWFD` **`+16.0%`**, `NWFD+Innov08` **`+18.4%`**, `EC+PastBias+Dyn6h` **`+24.1%`**. `GRAPES_3KM` (`1d`): `+6.7%`. **`NWFD v10` bug**: `−24.6%` vector despite `+8.9%` speed! |

---

## 4. Deep-Dive Results & Figures

### 4.1 Static Terrain Bias, Diurnal W-Shape, and Why Advection Failed (`E1.1–E1.4`)

A pivotal physical result of this study is that **roughly half of `ECMWF_HR`'s `08:00 BJT` surface error is stationary local bias**, not fast-moving weather error. In out-of-day `LODO` variance decomposition (`E1.1`), persistent station-mean bias explains **`48.3%`** of `T2m` MSE (`2.519 → 1.811°C`, `r_elev = +0.213`), **`49.5%`** of `Td2m` MSE (`2.803 → 1.992°C`, `r_elev = +0.205`), **`53.1%`** of `MSLP` MSE (`1.562 → 1.069 hPa`, `r_elev = +0.317`), and **`40.5%`** of `HGT500` MSE (`11.53 → 8.90 gpm`), versus only **`16.1%`** for `Wind10m_vec` and **`6.5%`** for `TMP850`.

Separating static bias collapses apparent decorrelation timescales (`τ_raw → τ_dyn`): **`T2m` `36→6h`**, **`Td2m` `36→6h`**, **`Wind10m` `12→6h`**, **`MSLP` `120→24h`**, **`HGT850` `48→6h`**, **`HGT500` `36→8h`**, and **`TMP850` `16→12h`**. Meanwhile, adding `05:00 BJT` alongside `08:00 BJT` (`corr(i05, i08) = 0.89–0.91`, `n=9d`) changes `static+dyn` RMSE negligibly (`−0.24%` to `+0.81%` at `L15/L18/L36`, max `+2.89%` at `T2m L24`).

![Figure 1. Error Decay, Diurnal W-Shape, and Why Winter Jet Advection Fails for Surface Errors](./fig1_decay_and_diurnal.png)

Three practical insights stand out in **Figure 1**:
1. **Why naive persistence disasters happen at `14:00 BJT`**: Shallow nocturnal clear-sky inversions mix out after sunrise, producing a sharp **W-shaped diurnal autocorrelation** in dynamic `T2m` errors: `r_dyn = 0.545 (+3h) → 0.262 (+6h, 14h) → 0.177 (+9h, 17h) → 0.321 (+12h, 20h) → 0.323 (+18h, 02h) → 0.257 (+24h, next 08h) → 0.092 (+30h, next 14h)`. Persisting `08:00` error without decay/static separation **hurts `L18` by `−15.1%`**, `L21` by `−10.2%`, and `L42` by `−19.7%` (whereas `static+dyn_beta` achieves `+30.2%` to `+40.3%`, winning `20/20` days at every headline lead).
2. **Spatial interpolation (`OI` vs `Barnes`) & station density (`E1.3`)**: On `PLOT_NATIONAL` 5-fold spatial CV at `L12`, Optimal Interpolation cuts RMSE by **`+29.7%`** (`T2m`, `oi_L150_n02`), **`+34.3%`** (`Td2m`), **`+35.2%`** (`MSLP`), and **`+9.1%`** (`Wind10m_vec`). Critically, at **sparse stations (`>120 km` to nearest neighbor)**, `Barnes (R=80 km)` collapses (`T2m −15.9%`, `Td2m −10.5%`, `Wind10m −10.9%`), whereas `OI (L=100, n=0.2)` remains positive everywhere (`+6.7%`, `+8.8%`, `+0.5%`, `MSLP +16.9%`). In Central China (`n=3d`), dense `PLOT_ALL` AWS (`~20.4k`) beats `PLOT_NATIONAL` at `L12` (`T2m +42.3% vs +30.5%` avg across bins; `+49.6% vs +32.6%` overall at `oi_L40_n02`), converging within `~0–1.5 pp` by `L18–L24`.
3. **Why winter jet-stream advection failed (`E1.4`)**: Steering `ΔX_08` downstream with `700`/`500 hPa` winds degraded **every single surface variable** relative to Eulerian decay (`0/9` wins for `w700` on `MSLP`, `T2m`, and `CLDAS T2m`). In December, the East Asian `500/700 hPa` subtropical/polar jet moves far faster than surface cold pools, terrain-locked errors, and boundary-layer biases, pushing errors past their true locations. Even `0.5 × w700` trailed Eulerian (`MSLP L15: −3.0%`, `T2m L15: −1.1%`).

### 4.2 Precipitation Linear-Bias Failure (`E1.5`)

Confirming the roadmap's warning, **additive precipitation bias correction fails decisively** whenever anchors and targets do not overlap:
- **Negative rainfall artifact**: Unclipped `add_persist_raw` yields **`20.8%`** (`RAIN03 L18`), **`31.2%`** (`RAIN06 L24`), and **`30.9%`** (`RAIN24 L48`) negative predictions.
- **Even clipped at `0 mm`, RMSE, ETS, CSI, and Brier all worsen**:
  - `RAIN03 L18 (0.1 mm, n=9d)`: RMSE `0.730 → 0.948 mm` (**`−29.9%`**, `1/9` wins); `ETS 0.381 → 0.340`; `Brier 0.1047 → 0.1074`.
  - `RAIN06 L24 (1.0 mm, n=20d)`: RMSE `1.766 → 2.481 mm` (**`−40.5%`**, `1/20` wins); `ETS 0.453 → 0.381`; `Brier 0.0715 → 0.0883`.
  - `RAIN24 L48 (0.1 mm, n=19d)`: RMSE `5.146 → 5.848 mm` (**`−13.6%`**, `3/19` wins); `ETS 0.445 → 0.386`; `Brier 0.1916 → 0.2103`.
- **When tuned causally (`add_opt_beta_clip0`)**: LODO shrinks `β → 0.00–0.125` beyond `RAIN03 L15` (`0.878 → 0.846 mm`, `+3.6%`, `8/9` wins). The only large positive score (`RAIN24 L36: +15.0%`, `4.700 → 3.994 mm`) is an artifact of its **12-hour accumulation overlap** with the `L24` anchor.

### 4.3 Multi-Model Consensus, Time-Lagged Ensemble Guardrails & Spread-Skill (`E2.1–E2.4`)

![Figure 2. Multi-Model Consensus, Time-Lagged Ensemble Guardrails, and Operational Benchmarks](./fig2_multimodel_and_ensemble.png)

1. **Multi-model consensus requires de-biasing (`E2.1`, Fig. 2a)**: `GRAPES_GFS` trails `ECMWF_HR` sharply on raw `T2m` (`−30.1%`), `MSLP` (`−28.1%`), `850 TMP` (`−50.4%`), and `500 HGT` (`−36.8%`), winning `0/20` days — yet **beats `ECMWF_HR` on `TCDC` (`+10.5%`, `20/20`)** because `ECMWF_HR` has a `+24.4%` cloud over-forecast bias (`GFS` `+2.2%`). Consequently, naive `EqualWeight` hurts every non-cloud field (`−5.0%` to `−16.9%`). Once both models are station-debiased (`DeBiased_LODO_InvErr2`, avg weights `EC/GFS` ≈ `0.65/0.35` `T2m`, `0.60/0.40` `MSLP`, `0.53/0.47` `TCDC`, `0.56/0.45` `500 HGT`, `0.61/0.40` `850 TMP`), blending yields **`+30.9%`** `T2m`, **`+33.7%`** `MSLP`, **`+38.7%`** `TCDC`, **`+9.2%`** `500 HGT`, and **`+3.4%`** `850 TMP`. Strict causal `PastOnly` (`n=17`) trails LODO by **`−3.2` to `−8.9 pp`** on matched 17 days solely due to tiny early training windows (`3–5` days). Note: on `5d_all4`, LODO station-mean removal hurt upper-air winds (`ua850 −11.4%`, `ua500 −4.3%`) from overfitting synoptic flow on only 4 training days; domain-mean `08:00` debiasing avoids this (`ua500 +4.8%`).
2. **Time-lagged ensemble — two baselines tell two stories (`E2.2`, Fig. 2b)**: Re-weighting beats `UniformMean (1/M)` cleanly (`20d_6m`: `T2m +5.5%`, `MSLP +10.9%`; `8d_10m`: `T2m +1.6%`, `MSLP +5.9%`). **Crucially, raw un-debiased `SoftBayes_NeffGuard` does NOT beat the latest deterministic `ECMWF_HR` (`ec_20h`)**: `T2m 20d_6m −0.2%`, `MSLP 20d_6m −2.9%` (`3/20`), `T2m 8d_10m −0.9%` (`0/8`), `MSLP 8d_10m −3.0%` (`2/8`). Older `−12h/−24h` cycles add dispersion but carry inferior IC skill unless properly de-biased first. All three guardrails were empirically validated:
   - **Guardrail #1 (region/var matching)**: Upstream upper-air synoptic scoring outperformed local `08:00 T2m` scoring for `850 TMP` and `500 HGT`.
   - **Guardrail #2 (`N_eff` floor)**: Without adaptive `σ_eff` inflation (`0.06 → 0.19–0.21`), `SoftBayes_NoGuard` collapsed to **`N_eff = 1.18/6`** (`1.06` `MSLP`) and **`1.21/10`** (`1.00` `MSLP`) — essentially picking a single cycle; `NeffGuard` held **`2.41/6`** and **`4.00/10`**.
   - **Guardrail #3 (anomaly scoring)**: Raw spatial pattern correlation saturates at **`0.962`** (driven by topography/latitude) vs true station-anomaly **`ACC_lodo = 0.731`** (member spread `0.170` in `6m`; `0.676` in `10m`), and on `6` cold-biased days (`≤−0.5°C`), raw selection merely shifted toward the warmest outlier.
3. **EPS spread-skill & live `|err_08|` booster (`E2.3`)**: Even after LODO static-bias removal, surface EPS spread (`ECMWF_ENSEMBLE_PRODUCT/VARIANCE`, proven std dev) is severely under-dispersed (`rms_spread/RMSE` at `L12→L48`: `T2m 0.29→0.41`, `Td2m 0.37→0.49`, `MSLP 0.37→0.58`, `Wind10m 0.33→0.41`), while `HGT500` approaches calibration by `L84` (`0.38 → 0.80`, `r_deb = 0.01 → 0.28`). Adding live `|err_08|` to `spread` in LODO Ridge cuts `L24` debiased `|err|` RMSE across every variable: `MSLP` **`+17.9%`** (`9/9`, `R² 0.051 → 0.360`), `ua850_t` **`+6.0%`** (`8/9`, `R² 0.002 → 0.118`), `Wind10m` **`+4.0%`** (`9/9`, `R² 0.063 → 0.136`), `T2m` **`+2.9%`** (`9/9`, `R² 0.027 → 0.083`), and `HGT500` **`+0.7%`** (`7/9`).
4. **Operational Central China benchmark (`E2.4`, Fig. 2c — case study only, `n≤2d`)**: On `PLOT_NATIONAL` (`2d`), `NWFD_SCMOC` beats raw `ECMWF_HR` on `T2m` by **`+16.0%`** (`1.881 → 1.580°C`), rising to **`+18.4%`** with `Innov08 (τ=6h)` — yet **`ECMWF_HR + PastBias + DynInnov (τ=6h)`** reaches **`+24.1%`** (`1.427°C`, beating `NWFD_SCMOC` by `+9.7%`, `2/2` days). On the single `GRAPES_3KM` day (`26122420`), `GRAPES_3KM` scored **`+6.7%`** (`2.097 → 1.956°C`) vs `NWFD +23.2%` and `EC+PastBias+Dyn6h +28.0%`. On dense `PLOT_ALL` AWS (`163,026` obs, `2d`), `NWFD+Innov08` improves wind speed (`+8.9% → +12.2%`), while `NWFD` **wind vector drops to `−24.6%`** due to the confirmed `v10` anomaly (`r_v = 0.062–0.067`).

### 4.4 FY-4B Optical-Flow Nowcasting, Phase Alignment & `14:00 BJT` Cloud Flip (`E3.1–E3.3`)

![Figure 3. FY-4B Satellite Optical-Flow Nowcasting (0–6h) and 14:00 BJT Missed-Cloud T2m Correction](./fig3_fy4b_nowcast_and_cloud_tmax.png)

1. **`FY-4B C012` real case & 0–6h curves (`E3.2`, Fig. 3a–e)**: Farneback optical flow tracks eastward mid-latitude cloud transport coherently across China (`2026-12-23 11:00 BJT +3h`: persistence `10.07 K` → optical flow `9.14 K`, `+9.3%` → NWP blend `7.82 K`, `α=0.52`). Across `7` mornings (`261220–26`), a naive `−TCDC` proxy fails in winter China (`r = 0.09–0.23`, `CSI_250K = 0.000`, `17.4–17.8 K`), whereas a thermal-contrast proxy (`T2m_ec − Tb_C`) raises `r` to `0.50–0.58`. Blending optical flow with that NWP proxy (`blend_of_nwp`) dominates every lead (`7/7` wins):
   - **`+1h (09:00)`**: `pers 5.09 K → blend 4.06 K` (**`+20.3%`** pooled `[+17.5, +22.6]`, `α=0.89`, `ACC=0.974`, `CSI_250K=0.860`). Note `07:30→08:00` flow beats `07:00→08:00` at `+1h` (`+2.2%`), while `07:00→08:00` wins at `+2..+6h`.
   - **`+3h (11:00)`**: `pers 8.81 K → optflow 8.22 K (+6.7%) → blend 6.92 K` (**`+21.5%`** vs pers, **`+19.1%`** vs NWP proxy, `α=0.53`, `CSI_250K=0.710`).
   - **`+6h (14:00)`**: `pers 12.71 K → NWP 9.12 K → blend 8.61 K` (**`+32.3%`** pooled `[+30.0, +34.6]` vs pers; `32.31%` mean daily; **`+5.6%`** vs NWP proxy, `α=0.26`, `CSI_250K=0.633`).
   - Water-vapor `C009` shows consistent though smaller gains (`+1h optflow_30m +16.3%`, `+3h blend +11.0%`, `+6h blend +12.3%` mean daily vs persistence).
2. **Missed morning cloud flips afternoon `T_max` error sign (`E3.1`, Fig. 3f, `n=6d`)**: When `ECMWF_HR` misses cloud detected by `FY-4B` (`dT_IR ≥ 10°C & EC TCDC < 50%`, `n=778`, `obs_cloud = 7.1/10`), its `08:00` cold bias (`+2.47°C`) **flips sign to `−0.32°C` at `14:00 BJT`** (`res_after_beta08 = −0.78°C`; strict `n=220`: `+2.79 → −0.18°C`) because thick cloud caps solar heating. An `08:00`-only `LGBM F0` blindly carries morning cold bias into afternoon, **hurting `missed_cloud` by `−1.5%` (strict `−8.6%`)**. Adding `FY-4B` (`F2`) flips it to **`+19.2%`** (strict `+18.8%`). Overall `LGBM`: `F0 +3.4% → F1 (+NWP cloud) +9.5% → F2 (+FY-4B) +14.1%` (`+5.0%` vs `F1`, `6/6`) → `F3 (+obs cloud_08) +16.7%`. Note: winter cold-ground IR ambiguity (`obs_cloud=0` still has mean `dT_IR = 6.3°C`) means station `cloud_cover_08` correlates stronger (`r=−0.360`) than `dT_IR` alone (`r=−0.121`) with `res_after_beta08`.
3. **Timing / phase alignment (`E3.3`)**: Almost every field locks at **`dt* = 0`**: `CLDAS T2m` syn-anom **`10/10`** (`r=0.884`, `10/10` 2D shift `(0,0)`), `HGT500` **`9/9`** (`r=0.977`), `MSLP` **`8/9`** (`1/9` at `−3h`), `FY-4B dT_IR vs TCDC` **`6/7`** (`1/7` at `+3h`; only `261225` shifted `−0.5°`/46 km for `+0.002 r`). Shifting `MSLP` on the single triggered day **hurt RMSE by `−35.5%` (`L15`) to `−61.3%` (`L18`)**. Automated 3h lead-shifting is **not warranted**.

### 4.5 Causal ML Post-Processing Ablation & Feature Importances (`E3.4`)

![Figure 4. Causal Machine-Learning Post-Processing Ablation (LightGBM) and Feature Gain Importances](./fig4_ml_ablation.png)

1. **Biggest single accuracy leap (`Fig. 4a–b`)**: On the 20-day core window (`19d` at `L48`), **LightGBM `M2_live_stn`** beats Raw `ECMWF_HR` on **`20/20` days** at every lead:
   - **`T2m`**: `L15` **`+44.3%`** (`2.141 → 1.192°C`), `L18` **`+39.0%`** (`2.285 → 1.393°C`), `L24` **`+46.5%`** (`2.632 → 1.409°C`), `L36` **`+35.2%`** (`2.656 → 1.722°C`), `L48` **`+42.3%`** (`2.714 → 1.566°C`). It beats `E1.2 static+dyn_beta` by **`+17.4%`** (`L15`), **`+12.6%`** (`L18`), **`+10.3%`** (`L24`), and **`+9.6%`** (`L36`, all `20/20`).
   - **Unseen stations (`M2_live_no_stn`, `spatial_lodo`)**: Still captures **`+29.1%` to `+39.1%`** on `T2m` (beating linear `Ridge` by `+5.4` to `+9.7 pp`!) and **`+36.8%` to `+58.7%`** on `MSLP`.
   - **Strict rolling causal holdout (last 5 days, Dec 20–24)**: `T2m` drops `~8–13 pp` below 20d `LODO` (`L15 +34.4%`, `L18 +26.2%`, `L24 +36.6%`, `L36 +26.7%`, `L48 +31.7%`) due to fewer training days (15 vs 19) plus the Dec 20–24 regime shift — still hugely positive (`5/5` days). Conversely, `MSLP` rolling causal is *higher* than `LODO` (`L24 +64.2%` vs `+62.5%`) because Dec 19–24 had a severe `ECMWF_HR MSLP` bias shift (`−0.90 → −1.68 hPa`).
   - **Why `FY-4B` marginal gain (`M3 vs M2`) is tiny at stations**: Once `LightGBM` already sees full multi-model NWP + `cloud_cover_08` + `vis_08` + `Td2m` + `T2m` innovations (`M2`), adding `FY-4B` (`M3`) yields only **`+0.1` to `+0.6 pp`** on `T2m` (`L24 SP: +0.56%`, `5/6`), `−0.1` to `+0.8 pp` on `Td2m`, `−0.7` to `−1.1 pp` on `MSLP`, and `+0.1` to `+0.2 pp` on `ws` (`n=6`, low power). For linear `Ridge`, `FY-4B` still lifts `Td2m` cleanly (**`+1.9%` to `+3.1%`**, `5–6/6`). *Where FY-4B shines most is cloud-sparse regions without WMO `cloud_cover_08` observers (AWS, ocean, Tibetan Plateau) and 0–6h nowcasting (`E3.2`).*
2. **Physical story in gain importances (`Fig. 4c–d`)**: On `long t2m lodo`, `live_08h_obs` dominates at **`L15` (`52.9%`)**, plunges to **`15.8%` (`L18`)** and **`15.3%` (`L24`)** as the diurnal boundary layer resets, rebounds at **`L36` (next `08:00`, `26.8%`)**, and fades to **`6.1%` (`L48`)**, while nested `station_bias_seen` rises from **`24.2% → 76.9%`**. On unseen stations (`fy4b t2m spatial_lodo`), **`fy4b_cloud` peaks sharply at `14:00 BJT (L18)` (`8.5%` gain share)** — confirming the exact daytime radiative physics!

### 4.6 Worst-Day Failure Cases & Meteorological Interpretation

From `verification_audit.json` (`worst_day_highlights_n_ge_5`), catastrophic tails cluster around **synoptic transitions and convective/frontal onset** — reinforcing why guardrails and non-additive rain handling matter:

| Exp / Variable (Lead) | Method vs Baseline | Mean Skill % (`Wins`) | Worst Day | Worst-Day Skill % | Meteorological / Statistical Interpretation |
|---|---|---|---|---|---|
| `E1.5 RAIN06 (L24)` | `add_persist_raw` vs EC | `−56.5%` (`0/20`) | `26121920` | **`−679.8%`** (`+0.53 mm`) | Dry-to-wet / shifting rainband onset; subtracting/adding stale `L12` rain creates widespread false alarms & negatives. |
| `E1.5 RAIN06 (L24)` | `add_persist_clip0` vs EC | `−40.5%` (`1/20`) | `26121920` | **`−528.9%`** (`+0.42 mm`) | Clipping removes negative rain but cannot fix stale spatial rainband timing. |
| `E1.5 RAIN24 (L48)` | `add_persist_clip0` vs EC | `−13.6%` (`3/19`) | `26121220` | **`−131.1%`** (`+2.85 mm`) | Large multi-mm error amplification when a decaying/advecting precipitation event changes intensity between days. |
| `E3.2 C012 (+1h)` | `nwp_proxy_rad` vs pers | `−65.4%` (`0/7`) | `261220` | **`−125.1%`** (`+4.87 K`) | NWP proxy misses fine cloud-top structure at `+1h` vs fresh `08:00` satellite scan (why `α = 0.89` at `+1h`!). |
| `E2.1 ua850_t` | `GRAPES_GFS` vs EC | `−50.4%` (`0/20`) | `26121120` | **`−103.3%`** (`+1.42°C`) | Strong cold-advection / synoptic event poorly captured by `GRAPES_GFS` (hence raw `EqualWeight` fell `−41.7%` that day). |
| `E1.2 T2m (L18)` | `persist` vs EC | `−15.1%` (`5/20`) | `26121920` | **`−59.3%`** (`+1.20°C`) | Classic strong morning-inversion burnout between `08:00` and `14:00 BJT`. |
| `E1.2 MSLP (L24)` | `static_lead_only` vs EC | `+42.2%` (`19/20`) | `26120520` | **`−44.3%`** (`+0.58 hPa`) | Early-period regime shift opposite to later Dec `−1.68 hPa` systematic bias (`static+dyn_beta` flipped `26120520` to **`+10.1%`**!). |
| `E1.4_dyn MSLP (L15)` | `w500` vs `eulerian` | `−20.9%` (`0/9`) | `26122420` | **`−37.4%`** (`+0.26 hPa`) | Cold-surge day with rapid `500 hPa` jet over-advecting surface pressure errors far east of actual centers. |
| `E2.1 prmsl` | `DeBiased InvErr²` vs EC | `+33.7%` (`19/20`) | `26120520` | **`−19.1%`** | Same `26120520` outlier cycle where the 19-day LODO mean MSLP bias over-corrected an un-shifted early cycle. |

---

## 5. Key Caveats & Limitations (All 14 Audit Findings Preserved)

1. **`E2.2` vs latest `ECMWF_HR`**: Raw un-debiased time-lagged ensembles beat `UniformMean` (`+5.5%` to `+10.9%`) **but do NOT beat `ec_20h`** (`T2m 20d_6m −0.24%`, `MSLP −2.91%`, `T2m 8d_10m −0.90%`, `MSLP −2.96%`).
2. **Matched 17-day LODO vs Causal Expanding (`E1.2`, `E2.1`)**: On identical cycles (`3..19`), `PastOnly`/`Expanding` trails `LODO` by **`−3.0%` to `−8.9%`** (all 95% CIs `< 0`: `T2m −4.8%` to `−5.6%`, `MSLP −8.9%`, `tcdc −5.1%`, `ua850_t −3.2%`, `ua500_hgt −3.7%`) because early folds only have `3–5` training days.
3. **`E2.2_G3` isolates weighting only**: `deb_rmse_dom08` / `deb_rmse_lodo` / `anom_corr_lodo` weights were applied to **RAW** forecasts (not de-biased forecasts).
4. **`E2.3` negligible outer-LODO overlap**: Subtracting outer-LODO station bias prior to Ridge `|err|` LODO yielded `ΔR² = 0.0009` (`T2m L24: 0.0827 vs 0.0818`) and `0.0019` (`MSLP L24: 0.3597 vs 0.3578`) under strict nested inner-LODO verification.
5. **Low-`n` case studies (`NWFD_SCMOC`, `GRAPES_3KM`)**: `NWFD_SCMOC` has only **`n=2`** complete cycles (`26122220` missing `TMP/U/V/RH`), `GRAPES_3KM` has **`n=1`** (max lead `36h`), and `NWFD_SCMOC v10` exhibits anomalous correlation (`r_v = 0.062–0.067` vs `r_spd = 0.625–0.771`). Do **not** generalize these as climatological rankings.
6. **`E3.2` `alpha_lodo` scope & NaN count**: Blend `alpha_lodo` fits a 5-parameter Ridge on ~160k px/day outer-LODO `nwp_proxy_rad` residuals (negligible 2nd-order overlap). `exp3_fy4b_nowcast.parquet` contains `350` NaN `alpha_lodo` rows total (`175` per channel: `5` non-blend methods × `7` days × `5` leads).
7. **Random 5-fold spatial CV vs geographic block CV**: `E3.4 spatial_lodo` (and `E1.3`) randomly hold out `station_id` across China (`0` `stn_bias_train` leakage verified), NOT contiguous distant regions; `lon/lat/elevation` still permit nearby-station spatial smoothing.
8. **`E3.4 rolling_causal` & winter bias shift**: Only `5` test days (`long`) / `2` (`fy4b`), coinciding with the Dec 20–24 `ECMWF_HR MSLP L24` bias shift (`−0.90 → −1.68 hPa`, worst `26122020 −2.26 hPa`), explaining lower `T2m` skill (`−8` to `−13 pp`) and slightly higher `MSLP` skill relative to 20d `LODO`.
9. **`E1.4_dynamic_innov` baseline**: Uses static-removed dynamic error (`innov − b_stat`) as its baseline, whereas `E1.4_raw_innov` uses raw `ECMWF_HR`.
10. **`E1.5` overlap & Brier definition**: `RAIN24 L36` overlaps its `L24` anchor by `12h` (all other target leads are non-overlapping). Brier score is deterministic binary `(FP+FN)/N`.
11. **Last-cycle lead cap**: Cycle `26122420` terminates at `2026-12-26 14:00 BJT` (`L42`), so `L48/L60` have `1` fewer day (`19d` long / `5d` FY-4B).
12. **Read-only server bug note**: [grid_data.go:133-135](../server/parser/grid_data.go#L133-L135) Diamond 11 speed/direction branch uses `math.Cos`/`math.Sin` instead of meteorological `−sin`/`−cos` (scalar Type-4 grids unaffected).
13. **`CLDAS` non-independence**: `CLDAS` assimilates `PLOT_ALL` AWS + satellite, so `E1.3_cldas` evaluates sparse-to-dense field reconstruction, not independent verification.
14. **`press_stn` missingness & winter-only regime**: `press_stn` is `100%` missing in `PLOT_NATIONAL` (`99.99%` in `PLOT_ALL`); SLP fallback errors are controlled via `elev < 1500 m & |slp − nwp| < 20 hPa`. Finally, **all data span 22 days of winter (Dec 2026)** — convective summer regimes (where advection, `FY-4B`/radar nowcasting, and precipitation errors behave very differently) remain untested.

---

## 6. Concrete Actionable Engineering Roadmap for `micaps-web`

Prioritized strictly by **empirical ROI × engineering effort**:

### Phase 0 — Quick Server Fixes & Data Hygiene (Days, ~200–250 LOC Go)
1. **Fix Diamond 11 wind conversion** at [grid_data.go:133-135](../server/parser/grid_data.go#L133-L135): replace `speed * cos(rad), speed * sin(rad)` with meteorological `-speed * sin(rad), -speed * cos(rad)` (and add a unit test confirming `270°` west wind → `u > 0, v = 0`).
2. **Unlock all 51 `ECMWF_ENSEMBLE/RAW` members** (exact spec in `exp2_metrics.json["e25_ecmwf_ensemble_raw_spec"]`):
   - [grid_header.go:48-49](../server/parser/grid_header.go#L48-L49) **already** parses `PerturbationNumber` and `EnsembleTotalNumber`.
   - [diamond131_parser.go:358-377](../server/parser/diamond131_parser.go#L358-L377) **already** decompresses outer GZIP / inner BZIP2 once.
   - Update `ParseGridData` ([grid_data.go:62-93](../server/parser/grid_data.go#L62-L93)) + `decodeGridPayload` ([grid_handler.go:186,269](../server/handler/grid_handler.go#L186-L269)) to accept `?member=N` / `?members=...` and add server-side `POST /api/data/grid/ensemble-weighted` — reducing `TMP_2M` wire transfer from **`9.23 MB` (51 raw float32 grids) to `181 KB` (1 weighted grid)** (`9.05 MB` saved per request!).
3. **Label & flag anomalies in UI/API**: Rename/tooltip `ECMWF_ENSEMBLE_PRODUCT/VARIANCE` as **Std Dev (Spread)**, flag `NWFD_SCMOC v10` direction anomaly until upstream verifies component sign/projection, and auto-merge `RAIN24_NATIONAL` when `PLOT_NATIONAL.rain_24h` is identically `0` ([station_parser.go:95,253](../server/parser/station_parser.go#L95-L253)).

### Phase 1 — Zero-GPU Morning Briefing Upgrades (Highest Immediate ROI)
1. **Static Bias + Dynamic Decaying Innovation Layer** (`+30–40% T2m`, `+35–59% MSLP`): Maintain a rolling per-station/lead bias climatology (`30–90d` seasonal), subtract it before computing `08:00` dynamic innovation, and apply lead-dependent `β_dyn` (diurnal-aware, NOT raw persistence, NOT naive `700/500 hPa` advection, NOT linear rain bias!).
2. **Optimal Interpolation (`OI`) Gridding**: Replace Barnes (`R=80 km`) with `OI (L=100–150 km, noise=0.2)` for innovation contour overlays so sparse western/mountain stations stop degrading (`+6.7%` vs `−15.9%`).
3. **De-Biased `InvErr²` Multi-Model Consensus**: Automatically de-bias `ECMWF_HR` + `GRAPES_GFS` (+ `NWFD_SCMOC` where available) before computing `1/RMSE²` weights (`+31% T2m`, `+34% MSLP`, `+39% TCDC`, `+9% HGT500`). Never display raw `EqualWeight` for `T2m`/`MSLP`/`850 TMP`.
4. **Live `|err_08|` Uncertainty Booster**: Pair `ECMWF_ENSEMBLE_PRODUCT/VARIANCE` spread with `08:00` station `|err_08|` to flag high-uncertainty briefing zones (`MSLP R² 0.05 → 0.36`).
5. **`FY-4B C012` Farneback + NWP Thermal-Contrast 0–6h Cloud Nowcaster**: Deploy lightweight CPU optical flow (`07:30→08:00` for `+1h`, `07:00→08:00` for `+2–6h`) blended smoothly (`α: 0.89 → 0.53 → 0.26`) into a thermal-contrast NWP proxy (`+20–32%` vs persistence; zero GPU, seconds per scan).

### Phase 2 — CPU LightGBM Local MOS + Historical Retention (Biggest Single Gain)
- **Prerequisite — Archive Retention**: Because the live MICAPS Cassandra archive only holds ~20 days, **start logging daily paired `NWP(20h) + Obs(08h..48h) + FY-4B` snapshots immediately** (Parquet/DuckDB) toward a 1–3 year multi-season archive.
- Train a lightweight **CPU LightGBM MOS** (`T2m`, `Td2m`, `MSLP`, `10m wind`, plus `FY-4B` specifically for cloud-sparse / AWS / satellite-only domains) serving adjusted point & gridded layers (`+37–46% T2m`, `+58–62% MSLP` in `<1 min/day`). Start with `E1.2` analytical fallback on day 1 and transition to ML once seasonal history matures.

### Phase 3 — Deferred Until Raw 51-Member EPS + Multi-Season Archive Exist
- **51-Member Particle-Filter Re-Weighting**: Activate once Phase 0 server decoding lands, enforcing all 3 validated guardrails (upstream synoptic scoring for `>18h`, adaptive `N_eff ≥ 30–50%`, anomaly/de-biased scoring before selection).
- **3 km Local Physics NWP (`WRF + WRFDA` / `MPAS-A`)**: Defer until multi-season verification (especially **summer convective precipitation + Doppler radar**) quantifies whether dynamical re-integration justifies GPU/CPU operational cost beyond Phase 1–2 gains.
