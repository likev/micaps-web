# Can We Really Improve Precipitation Forecasts — and Why Is It Fundamentally Different from T2m/MSLP?

**Empirical Evaluation of Multi-Model QPF Blending, Empirical QMAP, Ensemble Probability Calibration, Two-Stage Hurdle & Tweedie LightGBM Post-Processing, and 0–6h CLDAS QPE Nowcasting on Live MICAPS Operational Data (December 5–26, 2026)**

> [!IMPORTANT]
> **Independent Audit Status:** `PASS` — zero temporal or spatial leakage, zero `eval_set`/`valid_sets`/early stopping, zero `station_id`/`stn_bias` features, zero `n_obs` or shared-mask violations, and **31/31** independent raw-data parity recomputations passed within tolerance `0.001` (`max |diff| = 4.96e-5`, metadata rounding only). Paired day-block bootstrap uses `B = 2,000`, `seed = 42`. Repository the repository remained strictly read-only (`git status --short` empty, HEAD `553a4e5`).

---

## 1. Executive Verdict & Why Precipitation Is Fundamentally Different

**Yes — precipitation forecasts *can* be improved substantially (+11% to +29% RMSE skill, +0.05 to +0.09 ETS, +0.11 to +0.48 BSS, and +0.18 to +0.23 FSS 5×5) on zero extra GPU hardware — *but* almost every intuition that worked for continuous surface fields (`T2m`, `MSLP`, `Td2m`) reverses or fails for precipitation.**

In Study 1 ([nwp_improvement_research_report.md](./nwp_improvement_research_report.md), testing proposals in [future-imporve-nwp-with-observations.md](../future-imporve-nwp-with-observations.md)), half of `ECMWF_HR`'s `08:00 BJT` surface error was stationary terrain bias, raw multi-model blending *hurt* `T2m`/`MSLP`, and `700 hPa` steering-wind advection degraded *every* surface variable (`0/9` wins). **Study 2 (`P1–P3`) flips that physics upside down:** precipitation is zero-inflated, heavy-tailed, spatially displaced, and driven by free-tropospheric moisture bands rather than boundary-layer elevation biases.

### Study 1 (Continuous Fields) vs Study 2 (Precipitation) — Side-by-Side Contrast

| Dimension | Study 1: Continuous Fields (`T2m`, `MSLP`, `Td2m`, `FY-4B C012`) | Study 2: Precipitation (`QPF`, Probabilities, `0–6h QPE Nowcasting`) |
|---|---|---|
| **Best Headline Gain (Zero GPU)** | `LGBM M2_stn` (`E3.4`): `T2m L15` **`+44.3%`**, `L24` **`+46.5%`**, `MSLP L24` **`+62.5%`** (`20/20`d); `E1.2 static+dyn`: `T2m +30.2% to +40.3%`, `MSLP +35.1% to +59.4%`. `FY-4B C012 +3h`: **`+21.5%`** vs persist. | `P3` gauge `R03_L15`: **`+28.65%`** (`+12.52%` `R06_L18`); `P1.2_det` 3-way QPF blend (`8d`): **`+16.33%` / `+17.07%`** (`8/8`d); `P2` `Q3 Tweedie`: **`+13.54%` / `+13.04%`** (`spatial_lodo` holds at `+12.98% / +12.65%`); `P1.2_prob` drizzle `ΔBSS`: **`+0.145 / +0.112`** (`ECE 0.099 → 0.007`). |
| **Primary Error Driver** | **Stationary local terrain/elevation bias** explains **`48.3%`** (`T2m`), **`49.5%`** (`Td2m`), and **`53.1%`** (`MSLP`) of `L12` MSE, plus diurnal radiative-inversion burnout (`L18`). | **Spatial phase/timing displacement & zero-inflation/drizzle over-prediction**: `nwp_neighborhood_rain` (`3×3`/`5×5` mean & max) captures **`43.3–82.1%`** of LightGBM gain, while raw EPS over-forecasts `≥0.1 mm` drizzle (`ECE = 0.0994`). |
| **Raw Multi-Model Blending** | **Hurts badly** before de-biasing (`E2.1` `EqualWeight` vs `ECMWF_HR`: `T2m` **`−4.99%`**, `MSLP` **`−8.19%`**, `850 TMP` **`−16.87%`**, `500 HGT` **`−10.06%`**). Requires static bias removal first (`+30.9%` / `+33.7%`). | **Works immediately out of the box** (`P1.1` raw `equal_blend`: `RAIN06` **`+11.79%`** `14/16`d, `RAIN24 L48+60` **`+11.19%–+11.44%`** `17–18/19`d; adding `ENS_AVG` hits **`+16.33%–+17.07%`** `8/8`d) because double-penalty smoothing cuts displacement MSE without needing station bias tables. |
| **Live `08:00` Obs Bias Correction** | **Dominates** (`static+dyn` captures `+30%` to `+59%` RMSE reduction; `obs_08` is the core lever). | **Additive rain bias fails badly** (`E1.5`: clipped persist **`−29.9%`** `R03 L18`, **`−40.5%`** `R06 L24`, **`−13.6%`** `R24 L48`). In `P2`, `live_08h_sfc_obs` adds modest value (`4.5–8.8%` clf gain; `Q3 vs Q1 ΔETS = +0.021` at `0.1 mm`). |
| **`700 hPa` Steering-Wind Advection** | **Fails everywhere (`E1.4_dyn`, `0/9` wins)**: `MSLP L15 w700` **`−10.65%`**, `T2m L15 w700` **`−3.25%`**. Winter jet moves far faster than terrain-locked surface cold pools. | **Works for rainbands (`P3`)**: matches/beats Farneback optical flow on full `CLDAS` grid (`R03_L15`: `adv700 +18.24%` vs `optflow_1h +15.32%`, `10/10`d; `R06_L18`: **`+22.17%`** vs `+18.60%`) and boosts 3-way `FSS 5×5` (`+0.227 / +0.181`, `10/10`d), though on inland China gauges `optflow_1h` beats `adv700` (`+22.77%` vs `+12.24%` `R03_L15`). |
| **`FY-4B` Satellite Marginal Value** | **Strong for cloud nowcast & missed-cloud `T_max` (`E3.1/E3.2`)**: `+19.1%` (`+3h`) vs NWP proxy; flips `missed_cloud` `T_max` from `−1.5%` to **`+19.2%`** (`n=6`). Marginal on top of full obs/NWP in `E3.4`: `+0.1% to +0.6%` (`LGBM`), `+1.3% to +3.1%` (`Ridge Td2m`). | **Near-zero marginal QPF lift (`P2 Q4 vs Q3`, `n=5–6d`)**: `fy4b_r06` `Q4` Tweedie **`+0.04%`** `[−0.75, +0.32]` (`3/6`d); `fy4b_r24 L48` `Q4` Hurdle **`+0.87%`** `[−1.17, +2.49]` (`2/5`d). `fy4b_cloud` takes only **`1.2–2.3%`** gain share. |
| **Unseen-Station Generalization** | Drops noticeably without station bias (`T2m L24`: `+46.5%` seen → `+37.5%` unseen). | **Holds nearly unchanged**: `P2` `spatial_lodo` drops only `0.4–0.6 pp` (`RAIN06`: `+13.54% → +12.98%`; `RAIN24`: `+13.04% → +12.65%`) because gain comes from gridded spatial NWP fields, not station memorization. |

![Figure 9. Verified Scorecard Across Headline Precipitation Hypotheses (P1–P3)](./fig9_precip_verdict_summary.png)

---

## 2. Data Validity, Coverage & Formal Skip Gate

All timestamps use **BJT (UTC+8)**. Data building (`precip_manifest.json`) completed in `208.5 s` (`1,035` requests, `829` cache hits, `0` retries, `0` errors) and enforced a strict pre-experiment validity gate before any modeling ran.

### 2.1 Gate Decisions & Dataset Inventory

| Dataset / Feed | Decision | Window / Coverage | Key Verified Stats & Quirks |
|---|---|---|---|
| `SWAN_PRODUCT/LOCAL/NCRAD/{QPE60,QPE6MIN,MCR,TDMOSAIC}` | **SKIP** | Starts `2026-12-21 21:36/22:36` (~4–5d) | Local Central China box `[108.00–119.99°E, 28.01–37.99°N]` (`1000×1200`, `0.01°`). Across **12 rainy timestamps** (Dec 22–25, incl. peak Central China rain `2026122420`, 88 stations ≤4.7 mm), mean/max valid pixels were **`QPE60`: `0.048% / 0.517%`**, **`QPE6MIN`: `0.031% / 0.325%`**, **`MCR`: `0.126% / 0.709%`**, **`TDMOSAIC`: `0.003% / 0.010%`**. Unusable for quantitative verification. |
| `ECMWF_ENSEMBLE_PRODUCT` rain (`AVERAGE`, `CONTROL`, `GRID_PROBABILITY`) | **INCLUDE** | `26121720–26122420` (**8 cycles**; `7` at `L48/60`) | Passes `≥7`-day gate. All 11 feeds populated. **`CONTROL/RAIN24` IS valid across all 8 cycles via direct binary fetch** despite transient empty `list_tree`. `GRID_PROBABILITY` thresholds = `0.1/4.0/10.0/13.0/25.0/50.0/60.0/100.0/250.0 MM` (**no `1.0 MM`**); scaled `0..1`, clipped `[0, 1]`. |
| `ECMWF_HR/{RAINC06,RAINC24,TCWV}` | **INCLUDE** | `26121720–26122420` (`8` cycles) | `ec_rainc06/tcwv`: `78/78` grids; `ec_rainc24`: `46/46`. Convective fraction exceeds total by `>0.05 mm` in **`0.0%`** of rows (mean convective fraction `14.8%` `R06` / `13.5%` `R24` where total `≥1 mm`). |
| `precip_station_panel.parquet` | **PRIMARY** | `26120520–26122420` (**20 cycles**, `2,470` stns, `(486634, 149)`, `98.75 MB`) | Leads `[12,15,18,21,24,30,36,42,48,60]` (`26122420` ends at `L42`, 8/10 leads). **`26122520` excluded**: verifying obs at `2026122708` (`L36`) returned `404` as of `2026-12-26 22:39 UTC` (`06:39 BJT`). Zero sentinel violations across all 47 rain/prob columns. |
| `CLDAS` QPE (`cldas_qpe/20261217..20261226.npz`) | **INCLUDE** | **10 mornings** (`20261217–20261226`, `0.10°` S→N, `(401, 701)`) | `[70–140°E, 15–55°N]`, NaN-aware `3×3` tent pooling on exact `0.10°` nodes (mass ratio `0.9917–1.0079`). Verified vs `SURFACE` `rain_3h`: pooled `0.10°` **`r = 0.9315, bias = +0.0028 mm, ETS(0.1/1.0) = 0.549/0.683`** (native `0.05°`: `r = 0.9419, ETS = 0.576/0.723`). **NaN holes**: `20261217` lacks `r01_06` (`281,101` NaNs); **`20261218` has upstream `+9999` hole** in `r01_10` (**`195,390` NaNs, `69.5%`**) and `r01_11` (**`11,882` NaNs, `4.2%`**); `20261226.npz` includes `26122520` `L12/15/18`. Orientation S→N verified normal > flipped on `10/10` days. |
| `NWFD_SCMOC/{RAIN06,RAIN24}` | **DESCRIPTIVE** | `26122320, 26122420` (**`n=2`** primary; `709` Central China stns) | `nwfd_rain06`: `14/14` grids (`9,926` nonnull); `nwfd_rain24`: `3/3` (`2,127` nonnull). `nwfd_rain03` has `3`-cycle sensitivity incl. `26122220`. Too small for fitted weights/thresholds. |
| Neighborhood rain (`3×3`/`5×5` mean & max) | **INCLUDE** | 100% cache hits | `ec_rain03` (`88/88`), `ec_rain06` (`198/198`), `ec_rain24` (`118/118`), `gfs_rain06` (`158/158`), `gfs_rain24` (`112/112`). |
| Causal `08:00 BJT` UA innovations | **INCLUDE** | `20/20` (`T/RH/HGT`), `9/20` (winds) | `k=8, σ=250 km` haversine IDW over China `5xxxx` radiosondes (`0` dropped by QC). |
| `FY-4B` `08:00` merge | **INCLUDE** | `142,639` nonnull rows | Alignment check on `26121920 L12 = 20261220 08:00`: `2,465/2,465` matched, `max_abs_diff = 0.0`. |

### 2.2 Isolated Gauge Spike & Missing-Value Context

- **Station `57044` spike (`valid_time = 2026122314`)**: Appears in `26122120 L42` and `26122220 L18` reporting **`101.7 mm`** for both `rain_6h` and `rain_24h` with `weather_code = 5.0`, `cloud_cover = 0.0`, and `0.0 mm` at `ECMWF_HR` and all neighboring stations. Primary evaluations keep the panel **unmodified**; `P1` reports `*_no57044_sens`, confirming conclusions *strengthen* without it (`P1.1 RAIN06 equal_blend`: `+11.79% → +11.98%`; `P1.2_det RAIN06 blend_ec_gfs_ens`: `+16.33% → +18.13%`).
- **Inherited parser behavior**: As documented in Study 1, [station_parser.go:95,165-166](../server/parser/station_parser.go#L95-L166) defaults missing `rain_*h` to `0` and [grid_data.go:133-135](../server/parser/grid_data.go#L133-L135) has a latent Diamond 11 wind-direction sign bug (`cos/sin` vs meteorological `−sin/−cos`). Study 2 verified all wind signs independently and merged `RAIN{03,06,24}_NATIONAL` directly.

---

## 3. Independent Verification & Audit Summary

Independent verifier `precip-verifier` executed `verify_precip.py` and wrote `precip_verified_summary.parquet` (`(248, 19)`) and `precip_verification_audit.json` (`218.5 KB`):

- **Overall verdict:** **`PASS`** (zero blocking defects).
- **Zero leakage checks (`P2`):** Confirmed zero `valid_sets=`, zero `eval_set=`, zero `early_stopping` callbacks, zero `station_id` or `stn_bias` features, strict `lead_h > 12` anchor assertion, strict `spatial_lodo` fold assertions, strict rolling-causal assertions, `dMSLP_08` masked NaN for `elev ≥ 1500 m`, fixed `100` LightGBM rounds, and train-fold-only `lgb.Dataset` binning.
- **Zero leakage checks (`P1`, `P3`):** All `P1` blend weights, QMAP, power transforms, Platt/Isotonic/logit calibrators, imputers, winsorizers, and `FBias≈1.0` thresholds fit strictly inside training folds; `RAIN24 L24` (anchor) and `L36` (`12h` overlap with `L24`) strictly separated from non-overlapping `L48/60`. All `P3` LODO `α(dt)` blends fit strictly on `G_tr = G_tot − day_G[hold_i]` on the `CLDAS` grid and transferred out-of-sample to China gauges; `cv2.remap` verified strictly NaN-propagating.
- **Schema & hygiene:** `0` infinities, `0` duplicate keys, and `0` `n_obs` or shared-mask violations across `p1_per_day.parquet` (`63,362×25`), `p2_per_day.parquet` (`59,140×26`), `p3_per_day.parquet` (`9,468×22`), and `p3_fss.parquet` (`27,060×15`).
- **31/31 raw-data parity recomputations:** Every independent check from raw parquet/npz/grid inputs matched saved outputs within `< 0.001` — **`max |diff| = 4.96e-5`** (rounded to `5e-5` in audit JSON, pure `meta_json` 4-decimal rounding). Exact `0.0` diffs on `P1.2_prob` Brier/AUC, `P1.3 NWFD` AUC, `P2 long_r24 L48` `ec_raw` RMSE/ETS/AUC, and `P3` `20261219 R03_L15` raw gauge RMSE (`EC 1.56655`, blend `1.140184`).
- **Anti-gaming audit:** Automated screening flagged **`44` low-`FBias` (`<0.5`)** cases and **`67` `wet_rmse_1mm` divergence** cases (where pooled RMSE improved while `wet_rmse_1mm` worsened). Crucially, **zero headline `0.1/1.0/5.0 mm` long-window models triggered `LOW_FBIAS`** (`P2 long_r06/r24 Q3:lgbm_clf_fb1` stay at `FBias = 0.93–1.01`). Full breakdown appears in §5.4.
- **Repository hygiene:** the repository `git status --short` empty; HEAD `553a4e5 docs(research): add NWP observation research figures`.

---

## 4. Full Hypothesis-by-Hypothesis Verdict Matrix (`P1–P3` + Study 1 `E1.5`)

All intervals are paired day-block bootstrap 95% CIs (`B = 2,000`, `seed = 42`). `dBSS` values from `precip_verified_summary.parquet` use causal train-fold climatology (pooled-climatology `bss_clim_pooled` figures are also noted in §5.1).

| ID | Hypothesis / Method | Verdict | Primary Metric [95% CI] | `wet_1mm` / `FBias` | Wins | `n_days` |
|---|---|---|---|---|---|---|
| **S1 `E1.5`** | Additive rain bias (`Obs−NWP`, clipped at `0`, persist) | **Fails (Do Not Ship)** | `R03 L18`: **`−29.93%`** `[−41.75, −16.55]`; `R06 L24`: **`−40.51%`** `[−64.19, −24.75]`; `R24 L48`: **`−13.64%`** `[−25.21, −6.18]` | `18–32%` neg. unclipped | `1–3/n` | `9–20` |
| **`P1.1`** | Raw `ECMWF_HR + GRAPES_GFS` `equal_blend` | **Strong Win** | `R06`: **`+11.79%`** `[+8.14, +15.42]`; `R24 L48+60`: **`+11.44%`** `[+5.12, +21.01]`; `R24 pooled`: `+11.19%` `[+6.56, +17.79]` | `wet +5.93%` / `+9.77%` | `14/16`, `17/18` | `16`, `18` |
| **`P1.1`** | Causal `past_only` `equal_blend` | **Strong Win** | `R06`: **`+9.85%`** `[+5.07, +13.74]`; `R24`: **`+12.18%`** `[+6.25, +20.73]` | `wet +5.66%` / `+11.24%` | `11/13`, `15/16` | `13`, `16` |
| **`P1.1`** | `obs_weighted_08` (rain / comb) vs `raw_ec` | **Strong Win** | `R06 comb`: **`+11.31%`** `[+8.05, +14.29]`; `R24 rain`: **`+11.36%`** `[+6.92, +17.95]` | `wet +6.22%` / `+9.84%` | `14/16`, `19/19` | `16`, `19` |
| **`P1.1`** | `equal_blend_fbi1` `0.1 mm` wet-bias fix (`ΔETS`) | **Strong Win** | `R24 ≥0.1`: **`+0.069`** `[+0.044, +0.094]`; `R06 ≥0.1`: **`+0.026`** `[+0.004, +0.044]` | `FB=1.001 / 1.002` | `16/19`, `9/16` | `19`, `16` |
| **`P1.1`** | Empirical quantile mapping (`ec_qmap` vs `raw_ec`) | **Fails (Do Not Ship)** | `R06`: **`−14.27%`** `[−21.76, −4.11]`; `R24`: **`−12.99%`** `[−22.95, −3.42]` | `wet −17.29%` / `−14.25%` | `2/16`, `5/19` | `16`, `19` |
| **`P1.2_det`** | `ENS_AVG` & 3-way `blend_ec_gfs_ens` vs `raw_ec` | **Strong Win** | `R06 3-way`: **`+16.33%`** `[+1.95, +22.63]`; `R24 3-way`: **`+17.07%`** `[+2.29, +21.04]` (`ens_avg`: `+14.23% / +14.28%`) | `wet +11.43%` / `+17.28%` | `8/8`, `8/8` | `8` |
| **`P1.2_det`** | 3-way blend vs `equal_blend_ec_gfs` | **Modest / Borderline** | `R06`: **`+3.76%`** `[+0.52, +6.47]`; `R24`: **`+4.84%`** `[−0.13, +6.53]` | `wet +3.09%` / `+4.91%` | `6/8`, `5/8` | `8` |
| **`P1.2_prob`** | Drizzle recalibration (`≥0.1 mm`, `Platt` / `Iso`) | **Strong Win** | `R24 Platt ΔBSS`: **`+0.145`** `[+0.125, +0.158]`; `R06 Iso ΔBSS`: **`+0.112`** `[+0.074, +0.154]` | `ECE 0.099→0.008` / `0.055→0.007` | `8/8`, `8/8` | `8` |
| **`P1.2_prob`** | Moderate rain recalibration (`R24 ≥4 / ≥10 mm`) | **Modest Win** | `R24 ≥4 Iso ΔBSS`: **`+0.030`** `[+0.013, +0.043]`; `R24 ≥10 Platt ΔBSS`: **`+0.013`** `[+0.001, +0.016]` | `ECE 0.021→0.006` / `0.009→0.002` | `6/8`, `5/8` | `8` |
| **`P1.2_prob`** | Rare-tail recalib / `obs08_logit` (`R24 ≥25`, `R06 ≥10`) | **Overfits (Do Not Ship)** | `R24 ≥25 obs08`: **`−0.276`** `[−0.388, −0.016]` (`Platt −0.023`); `R06 ≥10 obs08`: **`−0.157`** (`Platt −0.038`) | tail overfit | `0–1/8` | `8` |
| **`P1.3`** | Central China `NWFD_SCMOC` vs `EC`/`blend_ec_gfs` | **Descriptive Only (`n=2`)** | `R03`: `+1.34%`; `R06`: **`−10.26%`**; `R24`: **`−28.95%`** (vs `blend_ec_gfs +9.7%/+10.0%/+1.9%`) | `94.9%` exact 0 `R06`, `AUC=0.75` | — | `2` |
| **`P2`** | `long_r06/r24 Q3 Tweedie` vs `ec_raw` (`lodo`) | **Strong Win** | `R06`: **`+13.54%`** `[+4.93, +20.91]`; `R24 L48+60`: **`+13.04%`** `[+3.19, +25.16]` | `wet +2.84%` / `+8.54%` | `14/16`, `17/18` | `16`, `18` |
| **`P2`** | `Q3 Tweedie` unseen stations (`spatial_lodo`) | **Strong Win** | `R06`: **`+12.98%`** `[+3.58, +20.83]`; `R24 L48+60`: **`+12.65%`** `[+3.04, +24.93]` | `wet +2.23%` / `+8.12%` | `14/16`, `17/18` | `16`, `18` |
| **`P2`** | Duan smearing (`hurdle_lgbm` vs unsmeared) | **Strong Win** | `R24 L48+60`: **`+4.24%`** `[+0.91, +6.35]` (vs `ec_raw`: `+11.50%` vs `+7.58%`) | `wet +5.04%` | `15/18` | `18` |
| **`P2`** | `Q3 lgbm_clf_fb1` vs `ec_raw_fb1` (`ΔETS` / `ΔBSS`) | **Strong Win** | `R06 ≥0.1`: **`ΔETS +0.062` / `ΔBSS +0.484`**; `R24 ≥0.1/1/5`: **`ΔETS +0.053/+0.051/+0.048`** (`ΔBSS +0.441/+0.372/+0.300`) | `FB = 0.93–1.01` | `14–18/18` | `16`, `18` |
| **`P2`** | `Q3 vs Q1` live `08h` obs marginal lift (`R06`) | **Modest (Clf) / Null (Reg)** | `Clf ≥0.1 ΔETS`: **`+0.021`** `[+0.014, +0.028]`; `Tweedie`: `+0.96%` `[−2.55, +5.34]` | `FB=0.990`, `wet −0.31%` | `15/16`, `12/16` | `16` |
| **`P2`** | `Q4 (+FY-4B)` vs `Q3` (`fy4b_r06/r24`) | **Null / Noise (`n=5–6`)** | `R06 Tweedie`: `+0.04%` `[−0.75, +0.32]`; `R24 L48 Hurdle`: `+0.87%` `[−1.17, +2.49]` | `fy4b_cloud 1.2–2.3%` gain | `3/6`, `2/5` | `6`, `5` |
| **`P2`** | `hurdle_lin` (`exp` of Ridge on `log1p`) | **Explodes (Do Not Ship)** | **`−59% to −291%`** RMSE (`ens8_r24 L60`: `−290.9%`; `long_r06 L18`: `−272.7%`) | unbounded `exp(linear)` | — | `7–18` |
| **`P2`** | `ens8_r24 Q3_ens Tweedie` / `clf ≥10` vs raw EPS | **Fails (Small-n Tree)** | RMSE: **`−48.28%`** `[−69.39, −0.57]`; `≥10 ΔETS`: **`−0.461`** `[−0.526, 0.0]` | `wet −60.80%`; `FB=0.209` | `3/7`, `0/7` | `7` |
| **`P3`** | Independent gauges `R03_L15` (`08–11 BJT`) | **Strong Win** | `blend_of_ec_log1p`: **`+28.65%`** `[+11.17, +31.83]`; `3-way`: **`+26.23%`** `[+16.73, +27.93]` | `wet +18.63%` / `+15.57%` | `6/9`, `8/9` | `9` |
| **`P3`** | Independent gauges `R06_L18` (`08–14 BJT`) | **Strong Win** | `3-way`: **`+12.52%`** `[+3.11, +18.99]` (`+37.72%` vs persist; `log1p +12.45%`) | `wet +4.44%`, `ΔETS(0.1)+0.060` | `7/9` (`9/9`) | `9` |
| **`P3`** | Independent gauges `R03_L18` (`11–14 BJT`) | **Conditional / Weak** | `3-way`: `+4.31%` `[−1.92, +8.71]`; pure `optflow_1h`: **`−21.85%`**, `adv700`: **`−23.56%`** | **`wet −11.79%`** (flagged!) | `6/9`, `1/9` | `9` |
| **`P3`** | `CLDAS` `FSS 5×5 (~50 km, 1.0 mm)` `3-way vs ec` | **Strong Win** | `R03_L15`: **`+0.227`** `[+0.170, +0.301]`; `R06_L18`: **`+0.181`** `[+0.132, +0.234]`; `R03_L18`: `+0.122` | `0.510→0.737`, `0.492→0.673` | `10/10`, `10/10` | `10` |

---

## 5. Deep-Dive Results & Figures

### 5.1 Multi-Model QPF Blending, Empirical QMAP Failure & EPS Calibration (`P1.1–P1.3`)

![Figure 6. Multi-Model QPF Blending, Empirical QMAP Failure & EPS Probability Calibration](./fig6_precip_multimodel_calib.png)

Three decisive operational findings emerge from **Figure 6**:

1. **Raw multi-model QPF blending is the simplest high-ROI win (`P1.1 / P1.2_det`):**
   - Unlike `T2m`/`MSLP`, **equal-weighting raw `ECMWF_HR` and `GRAPES_GFS` immediately cuts `RMSE` by `+11.79%` on `RAIN06` (`1.8823 → 1.6604 mm`, `wet_1mm +5.93%`, `14/16`d) and `+11.44%` on non-overlapping `RAIN24 L48+60` (`5.1145 → 4.5295 mm`, `wet_1mm +9.77%`, `17/18`d)** — beating `raw_gfs` (`+1.71%` `R06`, `−2.22%` `R24 L48+60`) and even beating spatial neighborhood smoothing (`ec_m5`: `+6.65%` `R06`, `+4.93%` `R24`). Causal `past_only` holds (`+9.85%` `R06`, `+12.18%` `R24`).
   - Adding `ECMWF_ENSEMBLE_PRODUCT/AVERAGE` (`8d`) pushes skill higher still: `ens_avg` alone beats `raw_ec` by **`+14.23%`** (`R06`) and **`+14.28%`** (`R24`), while the LODO simplex 3-way blend (`w ≈ [0.00–0.03 EC, 0.30–0.31 GFS, 0.67–0.70 ENS_AVG]`) reaches **`+16.33%`** (`R06`, `wet +11.43%`, `8/8`d; `+18.13%` without station `57044`) and **`+17.07%`** (`R24`, `wet +17.28%`, `8/8`d). Notably, zero-parameter `equal_blend_3` captures nearly the whole gain (`+15.32% / +15.56%`, `8/8`d).
   - **Simple `FBias ≈ 1.0` threshold calibration** fixes `ECMWF_HR`'s chronic `0.1 mm` drizzle over-forecasting (`FBias 1.433 → 1.004` `R06`, `1.401 → 1.001` `R24`), lifting `equal_blend_fbi1` `0.1 mm` ETS by **`+0.069`** (`R24`) and **`+0.026`** (`R06`).
2. **Why empirical quantile mapping (`ec_qmap`) fails (`−14.27%` `R06`, `−12.99%` `R24`):**
   - Pointwise QMAP forces the `ECMWF_HR` marginal CDF to match the harsher, heavier-tailed gauge distribution. Because `ECMWF_HR` grid cells have spatial smoothing and timing uncertainty, mapping a slightly displaced moderate value upward onto the gauge extreme tail **amplifies double-penalty errors** (`wet_rmse_1mm`: **`−17.29%`** `R06`, **`−14.25%`** `R24`, winning only `2/16` and `5/19` days) and collapses zero-tie drizzle ranking (`AUC 0.924 → 0.832`).
3. **EPS probability recalibration fixes drizzle massively — and overfits rare tails (`P1.2_prob`):**
   - Raw `ECMWF_ENSEMBLE_PRODUCT` probabilities are **sharply wet-biased at `≥0.1 mm`**: `RAIN24` over-forecasts `20–60%` bins by `+10–18 pp` (`ECE = 0.0994`, pooled `BSS = 0.365`; train-fold `BSS = 0.381`). Out-of-day **Platt** and **Isotonic** regression slash `ECE` by **>12×** (`0.0994 → 0.0081 / 0.0070`), lifting `RAIN24 ≥0.1 mm` `BSS` to **`0.513 / 0.512`** pooled (`ΔBSS = +0.145 [+0.125, +0.158]`, `8/8`d, `ΔAUC ≈ 0.000`) and `RAIN06 ≥0.1 mm` `Iso` from `0.374 → 0.488` pooled (`ΔBSS = +0.112`, `8/8`d, `ECE 0.0550 → 0.0066`).
   - **Moderate thresholds (`RAIN24 ≥4.0 / ≥10.0 mm`)** see modest gains (`ΔBSS = +0.030` `Iso`, `+0.013` `Platt`).
   - **Rare tails (`RAIN24 ≥25 mm`, `n_pos=254`; `RAIN06 ≥10 mm`, `n_pos=466`) overfit** because the raw EPS is already well-calibrated (`ECE = 0.0019` and `0.0014`). Fitting `Platt` drops `ΔBSS` to **`−0.023` / `−0.038`** (`0/8` wins), and fitting extra `08:00` innovation covariates (`calib_obs08_logit_lodo`, `n=8` cycles) collapses `RAIN24 ≥25 mm` `ΔBSS` to **`−0.276`** (`bss_clim_pooled: 0.203 → −0.074`) and `RAIN06 ≥10 mm` to **`−0.157`**. (`obs08_logit` only showed a lift on the overlapping `L24` anchor lead — excluded from primary verification.)
4. **Central China `NWFD_SCMOC` (`P1.3`, `n=2` descriptive only):** Over `709` Central China stations (`26122320, 26122420`, low wet rates `3.2%/4.6%/14.6%`), **`nwfd_rain06` is `94.9%` exact zero** (vs `ECMWF_HR` `85.8%`), producing dry bias (`−0.022 mm` `R06`, `−0.100 mm` `R24`), degraded RMSE (`R03 +1.34%`, `R06 −10.26%`, `R24 −28.95%`), and collapsed ranking (`AUC = 0.750–0.758` vs `EC 0.919–0.930` and `blend_ec_gfs 0.949–0.960`). Keep out of precipitation blends until verified over a wet, multi-week sample.

---

### 5.2 Two-Stage Hurdle & Tweedie LightGBM QPF Post-Processing (`P2`)

![Figure 7. Two-Stage Hurdle & Tweedie LightGBM QPF Post-Processing](./fig7_precip_ml_twostage.png)

**Figure 7** answers *where* ML QPF skill actually comes from — and exposes two sharp failure modes:

1. **Consistent, unbiased skill on both seen and unseen stations (`Q0 → Q3`):**
   - **Tweedie LightGBM (`Q3_live_obs`)** reduces pooled RMSE by **`+13.54%`** `[+4.93, +20.91]` on `long_r06` (`1.8797 → 1.6253 mm`, `wet +2.84%`, `14/16`d) and **`+13.04%`** `[+3.19, +25.16]` on non-overlapping `long_r24 L48+60` (`5.1145 → 4.4478 mm`, `wet +8.54%`, `17/18`d). Unlike continuous `T2m`, **`spatial_lodo` holds virtually unchanged**: **`+12.98%`** (`R06`) and **`+12.65%`** (`R24`).
   - **Calibrated exceedance classifier (`lgbm_clf_fb1`, train-fold `FBias≈1.0` threshold)** beats `ec_raw_fb1` decisively across `0.1–5.0 mm` while staying unbiased (`FBias = 0.93–1.01`):
     - `long_r06`: `0.1 mm` **`ETS 0.469 → 0.532` (`Δ+0.062`), `BSS 0.095 → 0.579` (`Δ+0.484`)**, `1.0 mm` `0.462 → 0.509` (`Δ+0.046`), `5.0 mm` `0.418 → 0.465` (`Δ+0.044`).
     - `long_r24 L48+60`: `0.1 mm` **`ETS 0.513 → 0.566` (`Δ+0.053`), `BSS 0.168 → 0.609` (`Δ+0.441`)**, `1.0 mm` `0.497 → 0.548` (`Δ+0.051`), `5.0 mm` `0.500 → 0.548` (`Δ+0.048`), `10.0 mm` `0.485 → 0.513` (`Δ+0.027`, CI spans `0`, `FB=0.962`).
   - **Duan smearing matters for two-stage hurdle models:** Re-transforming `log1p` conditional wet predictions via `exp(z) · clip(mean(exp(r)), 1, 2.5) − 1` (observed range `[1.046, 1.222]` for LGBM, never hitting cap) cuts `long_r24 L48+60` RMSE by **`+4.24%`** `[+0.91, +6.35]` (`15/18`d, `wet +5.04%`), closing most of the gap between unsmeared `hurdle_lgbm_raw` (`+7.58%`) and `hurdle_lgbm` (`+11.50%`) — though single-stage `tweedie_lgbm` (`+13.04%`) remains simpler and better.
2. **Why spatial NWP rain dominates (`43–82%` of gain!):** Panel **(d)** exposes the physical mechanism behind both `P1` and `P2`. Averaged across leads on `Q3_live_obs`, **`nwp_neighborhood_rain` (`3×3`/`5×5` mean & max)** accounts for **`49.7%`** (`R06 clf 0.1`), **`78.6%`** (`R06 Tweedie`), **`43.3%`** (`R24 clf 0.1`), and **`82.1%`** (`R24 Tweedie`) of total LightGBM gain! Adding `nwp_point_rain` and `multimodel_gfs` accounts for **`83–91%`** of gain — explaining why `Q1_ec_mos` already grabs most of the jump (`R06 +12.70%`, `R24 +10.52%`) and why `spatial_lodo` generalizes cleanly. Live `08:00` surface obs (`4.5–8.8%` clf `0.1`, `1.9–3.3%` Tweedie), UA obs (`0.9–3.2%` long; `4.5–7.6%` rich), and **`FY-4B` (`1.2–2.3%`, `Q4 vs Q3` ≈ `0%`)** play secondary roles.
3. **Two sharp ML failure modes — do NOT ignore:**
   - **Log-linear hurdle (`hurdle_lin`) explodes (`−59% to −291%` RMSE):** Exponentiating `Ridge` predictions on `log1p` extrapolates catastrophically in wet regimes (`ens8_r24 L60`: **`−290.9%`**; `long_r06 L18 Q2`: **`−272.7%`**; `long_r24 L36 Q3`: **`−163.2%`**). Never deploy `exp(linear)`.
   - **Small-`n` tree non-extrapolation (`ens8_r24`, `7d`):** On the tiny 7-day `L48+60` ensemble overlap, `Q3_ens Tweedie` loses to `ens_avg_raw` by **`−48.28%`** `[−69.39, −0.57]` (`wet −60.80%`, `3/7`d) because shallow trees cannot extrapolate the wettest day `26121720` (`6.446` vs `ens_avg_raw 3.666`; on `long_r24 L48` with 17 wet training days, `tweedie` scored **`4.157`** vs EC `4.948`!). Likewise, shallow `lgbm_clf` shrinks `ens8_r24 ≥10 mm` probabilities below the train-fold threshold (`FBias = 0.209`, **`ΔETS = −0.461`** vs `ens_prob_raw`). Note: on the last 5 dry late-December cycles (`rolling_causal`), `Q3` still stays positive (`R06 +2.34%` hurdle `6/6`d; `R24 Q2 +5.15%` Tweedie `5/5`d), though `FBias` dips to `0.68–0.78` under regime shift.

---

### 5.3 0–6h CLDAS QPE Nowcasting, `700 hPa` Advection & Honest Land Skill (`P3`)

![Figure 8. 0–6h CLDAS QPE Nowcasting Case Study, Gauge Verification & FSS](./fig8_precip_qpe_nowcast.png)

**Figure 8** delivers the study's cleanest physical reversal of Study 1:

1. **Real rainband case (`2026-12-19 R03_L15`, `08:00–11:00 BJT`, top row):** Over South/Central China (`[103–126°E, 20–35°N]`), `ECMWF_HR` placed an overly sharp, slightly displaced band (`full-grid RMSE = 1.17`, `r = 0.335`, `ETS1 = 0.368`, `FSS5 = 0.699`). Farneback `optflow_1h` (mean wet speed `28.5 km/h`, direction cosine `+0.502` vs `EC 700 hPa`) cuts RMSE in half (`0.59`, `r = 0.643`, `ETS1 = 0.396`, `FSS5 = 0.723`); **`700 hPa` steering-wind advection (`50.7 km/h`) achieves `RMSE = 0.62`, `r = 0.600`, `FSS5 = 0.705`** — confirming mid-tropospheric steering works for **rainbands** (unlike surface `T2m` cold pools in Study 1 `E1.4`!). Combining both with `ECMWF_HR` (`3-Way Blend`, LODO simplex weights `0.32 OF / 0.53 Adv / 0.15 EC`) keeps `RMSE = 0.61` while jumping to **`ETS1 = 0.460` and `FSS5 = 0.791`**.
2. **Crucial ocean wet-bias audit & honest China land gauge skill (bottom-left panel a):**
   - Full-grid `CLDAS` and even `CHINA_BOX [100–124°E, 18–42°N]` include coastal ocean cells (SCS/ECS/Yellow Sea) where `ECMWF_HR` carries a **`+0.078 to +0.171 mm`** wet bias vs `CLDAS` — artificially inflating grid-only skill vs `ECMWF_HR`.
   - **Independent `SURFACE/PLOT_NATIONAL` China gauges (`9d`, inland `EC` bias only `−0.002 to +0.012 mm`) provide the honest land benchmark**, applying CLDAS-fitted LODO weights strictly out-of-sample (never touching gauges!):
     - **`R03_L15` (`08–11 BJT`, `+0..+3h`)**: `blend_of_ec_log1p` **`+28.65%`** `[+11.17, +31.83]` (`0.862 → 0.615 mm`, `wet +18.63%`, `6/9`d); `3-way blend` **`+26.23%`** `[+16.73, +27.93]` (`wet +15.57%`, `8/9`d); `optflow_1h` `+22.77%` (`4/9`d); `adv700` `+12.24%` (`5/9`d, `wet −1.21%`); `persist` **`−9.71%`**.
     - **`R06_L18` (`08–14 BJT`, `+0..+6h`)**: `3-way blend` **`+12.52%`** `[+3.11, +18.99]` (`1.467 → 1.284 mm`, `wet +4.44%`, `7/9`d, **`+37.72%` vs `persist`**, `9/9`d, `ΔETS 0.1 = +0.060`); `blend_of_ec_log1p` **`+12.45%`**.
     - **`R03_L18` (`11–14 BJT`, `+3..+6h`)**: Pure nowcasts **lose badly** (`optflow_1h −21.85%`, `adv700 −23.56%`, `persist −63.76%`). Blending rescues pooled RMSE only modestly (`3-way +4.31%` `[−1.92, +8.71]`, `log1p +4.89%` `[−0.56, +17.46]`) while **worsening `wet_rmse_1mm` by `−11.79%`** — so pure extrapolation should taper rapidly toward NWP beyond `+3h`!
3. **Hourly `+1..+6h` curves & spatial `FSS 5×5` (panels b & c):** On `CLDAS` (`10d`, excl. `20261218` for `+2/+3h`), the `3-way blend` beats both `ECMWF_HR` and `persistence` at **every single lead `+1..+6h`** (`0.271/0.339/0.328/0.287/0.237/0.244` vs `EC 0.384/0.424/0.394/0.361/0.314/0.322 mm/h`) and lifts `FSS 5×5 (~50 km, 1.0 mm)` by **`+0.227`** (`R03_L15`, `0.510 → 0.737`, `10/10`d), **`+0.181`** (`R06_L18`, `0.492 → 0.673`, `10/10`d), and **`+0.122`** (`R03_L18`, `0.459 → 0.581`, `9/10`d). Notice on `r01` at `+6h`, pure `optflow_1h` (`0.176`) and `adv700` (`0.150`) drop below `EC` (`0.243`), confirming the `+3..+6h` skill handoff.

---

### 5.4 Worst-Day Failure Cases & Anti-Gaming Audit Table

| Stream / Case | Date / Cycle | Cand vs Base (RMSE or Score) | Skill / `Δ` | `wet_1mm` / `FBias` Flag | Root Cause / Diagnostic |
|---|---|---|---|---|---|
| **`P1.1 RAIN06` `equal_blend`** | `26122120` | `0.435` vs `0.428` mm | `−1.58%` | OK (dry cycle) | Very light rain day; tiny difference (`+0.007 mm`). |
| **`P1.1 RAIN06` `ec_qmap`** | `26121020` | `4.497` vs `3.412` mm | **`−31.81%`** | `wet −17.29%` pooled | QMAP tail amplification on displaced rainband. |
| **`P1.2_det RAIN06/24` `blend_3`** | `26122220` | `1.137/2.027` vs `1.143/2.029` mm | `+0.47% / +0.12%` | OK (`8/8` wins!) | Even worst day stayed positive (`26122220` includes `57044` `101.7 mm`). |
| **`P2 long_r06/r24` `Q3 Tweedie`** | `26121120` | `R06`: `3.249/3.182`; `R24`: `7.523/6.846` | `−2.10% / −9.89%` | OK pooled | Outlier heavy-rain setup degraded vs raw EC. |
| **`P2 long_r06 L36` `Q3 Tweedie`** | `L36` pooled | — | `+2.92%` | **`wet −5.84%` (flag)** | Light-rain smoothing beat dry cells while missing convective peak. |
| **`P2 ens8_r24` `Q3_ens Tweedie`** | `26121720` | `6.446` vs `ens_avg 3.666` (`EC 4.344`) | **`−48.40%`** vs EC | `wet −60.80%` pooled | Tree non-extrapolation on wettest of `7` cycles (`long_r24 L48` w/ 17d scored `4.157`). |
| **`P2 ens8_r24` `Q3_ens clf ≥10`** | `26121720` | `ETS 0.164` vs `0.625` | **`Δ−0.461`** | **`FB = 0.209` (flag)** | Shallow LGBM shrinks rare `10 mm` tail below train-fold threshold. |
| **`P1.1/P1.2_det` `R06 ≥10 mm`** | pooled | raw blends | — | **`FB = 0.30–0.48` (flag)** | Multi-model averaging damps rare extremes (fixed to `0.98–1.01` by `_fbi1`). |
| **`P3 gauge R03_L18` `optflow_1h`** | `20261225` | `0.250` vs `0.161` mm | **`−55.69%`** | `wet −40.64%` pooled | Extrapolation error dominates `+3..+6h` lead window. |
| **`P3 gauge R03_L18` `3-way`** | `20261224` | `0.407` vs `0.348` mm | `−16.96%` | **`wet −11.79%` (flag)** | Pooled `+4.31%` (CI spans 0) masks wet-station degradation. |
| **`P3 gauge R06_L18` `3-way`** | `20261224` | `0.602` vs `0.504` mm | `−19.33%` | OK pooled (`+4.44%`) | Morning rain decay over Central China (`7/9` days won). |
| **`P3 cldas_obs_ref` `R03_L18`** | `20261220–22` | `0.593/0.183` (Dec 20) | **`−165% to −245%`** | **`FB = 4.6–24.0`** | Dry-day artifact: only `4–8` gauges `≥1 mm` amplified CLDAS-to-gauge mismatch. |

*Summary of automated anti-gaming flags (`precip_verification_audit.json`):* **`44` `LOW_FBIAS` (`<0.5`)** flags occur strictly in `P1.1/P1.2_det` uncalibrated `10 mm` raw blends (`15` flags) and `P2` small-`n` `ens8`/`fy4b` `1–5–10 mm` shallow classifiers (`29` flags). **`67` `wet_rmse_1mm` divergence** flags concentrate in `P2` small-`n` `fy4b`/`ens8` (`46` flags), `P2 long_r06 L36` (`8`), `P2 long_r06/r24` unsmeared/Q1 (`8`), and `P3 gauge R03_L18`/pure `adv700`/`optflow` (`5`).

---

## 6. Documented Caveats & Limitations

All **11 caveats** recorded in `precip_verification_audit.json` apply to interpretation of this report:

1. **`SWAN_PRODUCT` formally skipped:** Radar mosaics (`QPE60/QPE6MIN/MCR/TDMOSAIC`) start ~Dec 21, cover only a local Central China box, and have `0.003%–0.126%` mean valid pixels (max `0.71%`).
2. **`ECMWF_ENSEMBLE_PRODUCT` short window & missing `1.0 mm`:** Rain archive starts `26121708` → `8` overlapping `20 BJT` cycles (`7` at `L48/60`); `GRID_PROBABILITY` lacks `1.0 mm` (`0.1/4/10/13/25/...` only).
3. **`CLDAS` QPE holes & 9-day gauge match:** `10` mornings (`20261217–20261226`); `20261217` lacks `r01_06`; `20261218` has `69.5%` NaN hole in `r01_10` (`195,390` px) and `4.2%` in `r01_11` (`11,882` px). Independent `SURFACE` gauge verification covers `9` mornings (`20261217–20261225`) because `26122520` is absent from `precip_station_panel.parquet`.
4. **Station `57044` isolated spike:** `2026122314` (`26122220 L18`, `26122120 L42`) reported `101.7 mm` with `weather_code = 5`, `cloud_cover = 0`. Kept unmodified in primary panels; `P1 *_no57044_sens` confirms slightly *higher* skill without it.
5. **`NWFD_SCMOC` tiny sample:** Primary overlap `n = 2` cycles (`26122320, 26122420`, `709` Central China stns; `n = 3` sensitivity on `RAIN03` incl. `26122220`); descriptive only. `nwfd_rain06` is `94.9%` exact zero (vs `EC 85.8%`), collapsing AUC to `~0.75`.
6. **`RAIN24 L36` overlap separation:** `L36` shares `12 h` with the `L24` anchor (`0 h` overlap with `L12` anchor); `L24` and `L36` were strictly separated from non-overlapping `L48/60` in `P1.2_prob` and `P2`.
7. **`P1 past_only` cycle chronology:** Cycle `i−1`'s `L48/60` finishes verifying `12–24 h` after cycle `i`'s `08:00 BJT` briefing (so `past_only` is a cycle-chronological sensitivity, not strictly real-time `t < 08:00` for `L48/60`).
8. **`P2 hurdle_lin` & small-`n` `ens8_r24` failures:** `hurdle_lin` explodes (`−59% to −291%` RMSE) on wet regimes; on `ens8_r24` (`n=7d`), Tweedie trees fail to extrapolate `26121720` (`−48.28%` vs `ens_avg`) and shallow classifiers shrink `10 mm` probabilities (`FBias = 0.209`).
9. **`P3` coastal-ocean wet bias:** Both full-grid and `CHINA_BOX [100–124°E, 18–42°N]` include SCS/ECS/Yellow Sea ocean cells where `ECMWF_HR` is wet-biased vs `CLDAS` (`+0.08 to +0.17 mm`), inflating grid-only skill vs `EC`; independent China inland gauges (`EC` bias `−0.002 to +0.012 mm`) give the honest land benchmark.
10. **`P3 R03_L18` gauge caveat:** Pure nowcasts degrade heavily (`−21.85%` to `−23.56%`); blends improve pooled RMSE slightly (`+4.31%` to `+4.89%`, CI spans `0`) while worsening `wet_rmse_1mm` (`−11.79%` to `−14.64%`).
11. **`P3 cldas_obs_ref` dry-day artifact:** On `20261220–20261222 R03_L18` (only `4–8` gauges `≥1 mm`), CLDAS-to-gauge mismatch inflates `FBias` to `4.6–24.0` and drops skill to `−165% to −245%`. Additionally, this entire study spans **20 winter days (Dec 2026)** — convective **Meiyu / summer monsoon** performance remains unverified and requires multi-season archiving.

---

## 7. Updated Precipitation Engineering Roadmap for `micaps-web`

### Tier 1 — Ship Now (Zero GPU, Low Risk, Proven Daily Gains)
1. **3-Way Equal-Weight Raw QPF Consensus (`ECMWF_HR + GRAPES_GFS + ECMWF_ENSEMBLE_PRODUCT/AVERAGE`)**: Zero tuned parameters; delivers **`+15.3% to +15.6%`** (`+16.3% to +17.1%` simplex-weighted, `8/8`d) vs `ECMWF_HR` immediately — and falls back cleanly to `equal_blend(EC, GFS)` (**`+11.4% to +11.8%`**, `14–18/19`d) beyond ensemble coverage. Pair with a rolling `FBias ≈ 1.0` threshold lookup for categorical `0.1 mm` rain/no-rain displays (`ΔETS +0.026 to +0.069`).
2. **Platt / Isotonic Recalibration for Light-Rain EPS Probabilities (`≥0.1 mm` and `≥4 mm` only)**: Tiny 1D lookup/sigmoid per lead cuts drizzle `ECE` from `0.099 → 0.007` and lifts `BSS` by **`+0.112 to +0.145`** (`8/8`d) with zero AUC loss. Leave rare heavy tails (`≥10 mm` `R06`, `≥25 mm` `R24`) **uncalibrated raw EPS** until a multi-season sample exists.
3. **0–3h Blended QPE Nowcast (`CLDAS` `optflow_1h` + `700 hPa` Advection + `ECMWF_HR`, tapering after `+3h`)**: Delivers **`+26.2% to +28.6%`** China land gauge RMSE skill at `0–3h` (`R03_L15`), **`+12.5%`** at `0–6h` (`R06_L18`), and **`+0.18 to +0.23` `FSS 5×5`** (`10/10`d) using CPU OpenCV Farneback + `EC 700 hPa` winds already fetched by `micaps-web`. Hard-code an aggressive taper toward multi-model QPF past `+3h` (`R03_L18` safe floor) and skip `20261218`-style `+9999` NaN-hole timestamps automatically.
4. **Fix Parser Bugs Before Productionizing**: Patch the Diamond 11 wind-direction sign bug in [grid_data.go:133-135](../server/parser/grid_data.go#L133-L135), distinguish missing vs `0.0 mm` rain in [station_parser.go:95](../server/parser/station_parser.go#L95), and preserve explicit `d_lat` orientation metadata (`N→S` vs `S→N`).

### Tier 2 — Do NOT Ship (Proven Traps)
- **Additive rain bias correction (`Obs − NWP`)** — creates negative rainfall and degrades `RMSE` by `−14% to −41%` even clipped at `0`.
- **Empirical quantile mapping (`ec_qmap`)** — amplifies displacement errors (`−13.0% to −14.3%` RMSE) and ruins drizzle AUC.
- **Log-linear two-stage hurdle (`exp(Ridge)` on `log1p`)** — explodes `−59% to −291%` in wet regimes.
- **`obs08_logit` or Platt recalibration on rare tails (`≥10 mm R06`, `≥25 mm R24`)** — overfits severely (`ΔBSS −0.023 to −0.276`).
- **LightGBM trained on `<10` days** (e.g., `ens8_r24` `7d`) — fails to extrapolate wet peaks (`−48.3%`) and collapses heavy-tail `FBias` (`0.21`).
- **`SWAN_PRODUCT` mosaic ingestion** (until upstream sparsity `<99%` is fixed) and **pure `0–6h` nowcast extrapolation at `+3..+6h`** (`R03_L18 −22% to −24%`).
- **`NWFD_SCMOC` QPF blending** (until validated beyond `n=2` dry winter cycles).

### Tier 3 — Wait for Multi-Season Archive + Full 51-Member Raw EPS
- **Spatial-feature LightGBM Tweedie + `lgbm_clf_fb1` MOS** (`P2`: `+13.0–13.5%` RMSE, `ΔETS +0.048–0.062`, `ΔBSS +0.44–0.48`, holds on unseen stations): Deploy once `≥90–180` continuous archived days (spanning winter stratiform + spring/summer convection) are collected, including **3-model `EC + GFS + ENS_AVG` neighborhood (`3×3`/`5×5`) features**, `Duan`-smeared or Tweedie heads, and **minimum-event-count guards** so rare tails never collapse.
- **51-Member `ECMWF_ENSEMBLE/RAW` Decoding & Member-Level Calibration**: Extend [grid_data.go:62-93](../server/parser/grid_data.go#L62-L93) to expose all 51 members instead of member 0, enabling true EMOS/rank-histogram calibration, ensemble-shift phase alignment, and heavy-tail `≥1.0 mm` / `≥25 mm` probability products missing from `GRID_PROBABILITY`.
- **Re-evaluate `FY-4B`, `NWFD_SCMOC`, and `GRAPES_3KM` in Summer Convection**: Winter stratiform rainbands gave `FY-4B` only `1.2–2.3%` QPF gain share; convective initiation during Meiyu/summer monsoon is where geostationary IR cooling rates and `3 km` convection-permitting models (`GRAPES_3KM`) could materially surpass `ECMWF_HR`.
