# WindPVsource · Solar & Wind Resource Assessment

A browser-based tool for site selection, solar and 100 m wind resource assessment, and CSV export. No installation, account, or API key required.

> **Performance**: the chart library and demo data load on demand (on first chart render / when clicking "Load Sample"), keeping the first screen light and fast.

## Quick Start

- **Online**: open the published web address (for example GitHub Pages: `https://<username>.github.io/<repo>/`).
- **Local**: unzip all files and double-click `index.html`. The folder can also be served by any static web server; no build step or backend is needed.
- **Browser**: Chrome / Edge or another modern browser, preferred width ≥ 1280 px.

> Live weather data requires internet access from the browser. If external access is restricted, use **Load Sample File** or import a local CSV / EPW / TMY3 file.

## Interface Overview

The left sidebar has four pages: **Site Selection → Solar Analysis → Wind Analysis → Export Data**. You can switch pages at any time; entered parameters and loaded data are kept.

**Important**: opening **Solar Analysis**, **Wind Analysis** or **Export Data**, or loading a file, does not fetch data or run calculations automatically. Run **Start Assessment** on Site Selection first; Solar/Wind pages then use **Start Calculation** / **Calculate Wind Resources**. Export Data builds its grouped columns from the completed assessment without extra requests.

### 1. Site Selection

- **Map**: click to pick a site; scroll to zoom, drag to pan, or use `+` / `−` and **Locate Current Coordinates**. The current coordinate badge updates in real time.
- **Map Source**: AMap Vector (default, no key), AMap Satellite (no key), China Offline Vector, Tencent Map (proxy, no key), Tianditu (your own key), AMap JS API (your own key). For key-based sources, a key input with **Apply** and **Apply for Key** appears. If a basemap fails to load, switch sources; coordinate input and preset sites still work.
- **Site Location**: choose from 12 preset sites or **Custom Coordinates**, or type latitude / longitude directly (north and east are positive; default `37.70°N, 118.80°E`). The statistical time zone is shown automatically.
- **Period**: pick start and end dates, or use **Last Full Year**, **Last 3 Years**, **Year 2024**. Online sources support up to 5 years per request.
- **Weather Data Source**: choose one of four cards — **Open-Meteo** (default, free online), **NASA POWER** (free online), **SolarGIS** (file import), **Meteonorm** (file import).
- **Import Panel** (for file sources): drag and drop or select a CSV / TSV / EPW / TMY3 hourly file; parsed locally in the browser. Includes **Load Sample File**, **Clear File**, and expandable import settings (timestamp meaning, time basis, radiation unit).
- **Start Assessment**: fetches hourly data and shows the site overview, with shortcuts to the analysis and export pages.

### 2. Solar Analysis

Left panel: two tabs — **Array & Orientation** and **Losses & Model**. Right side: results.

- **Array & Orientation**: editable DC capacity (default `1.20 MWp`) and DC/AC ratio (default `1.20`), with AC rated capacity shown automatically (default `1.00 MW`); tilt slider / input (0°–90°, default `30°`); azimuth slider / input (−180°–180°, default `0°` = due south, east negative, west positive) plus E / S / W / N shortcuts and a live compass graphic. **Optimize Tilt & Azimuth** searches for the best fixed orientation over the selected period and can apply it in one click.
- **Losses & Model**: switch between **Itemized Losses** (soiling & shading, mismatch & DC wiring, low irradiance & spectral, IAM, availability, AC wiring) and **Composite Loss Rate** (default `11.0%`); temperature coefficient, albedo, and transposition model selector.
- **Start Calculation**: generates KPI cards (net equivalent hours, annual net energy, PR, annual GTI, capacity factor, gross and AC-side equivalent hours), monthly and typical-day charts, and a monthly summary table.

### 3. Wind Analysis

Left panel: wind parameters; fixed 100 m hub height. Right side: results.

- **Reference Turbine**: choose a preset (5.0 MW / 6.25 MW / 8.0 MW) or **Custom** and enter rated power, rotor diameter, cut-in, rated, and cut-out wind speeds; a live summary updates below.
- **Losses**: composite loss rate (default `12.0%`).
- **Calculate Wind Resources**: generates KPI cards (net equivalent hours, mean 100 m wind speed, mean wind power density, Weibull parameters, reference turbine annual energy), monthly charts, a 16-direction wind rose with **Frequency / Energy Share** toggle, wind speed distribution, turbine power curve, and a monthly summary table.

### 4. Export Data

- Without a completed site assessment the page stays empty with a hint to run **Start Assessment** on Site Selection first. Once assessed, entering the page builds the grouped columns and preview from the existing data without extra requests. Columns are always grouped as **Time → Solar (GHI) → Wind (100 m) → Other**.
- Each field has a checkbox for the hourly CSV. **Default selection (5): Local Time, GHI (W/m²), 100 m Wind Speed (m/s), Grid Purchase Price (CNY/kWh), Feed-in Tariff (CNY/kWh)**. Both price fields include an editable number input (0–100, default **0.50 / 0.00**); changing a price updates all hourly rows, the preview, and the hourly CSV immediately. Use **Select All** or **Reset to Default 5** (resets only the checked columns, keeping your prices). Hourly export is blocked when nothing is selected.
- **Export Hourly CSV**: all hourly rows for the selected period, containing only checked columns in preview order.
- **Export Summary CSV**: fixed four-group layout with site information, resource metrics, parameters, and monthly tables; unaffected by checkbox selection.
- **Data Preview** shows the first 8 rows and total row count.

## Typical Workflow

1. On **Site Selection**, pick a site on the map (or enter coordinates / choose a preset), set the period and weather source, then click **Start Assessment**.
2. On **Solar Analysis**, set DC capacity, DC/AC ratio, tilt, azimuth, and losses, then click **Start Calculation**; optionally run **Optimize Tilt & Azimuth**.
3. On **Wind Analysis**, pick or customize the reference turbine and loss rate, then click **Calculate Wind Resources**.
4. After the site assessment, open **Export Data**, choose the hourly columns, and download the hourly or summary CSV.

## FAQ

- **No data after opening Solar or Wind Analysis?** Expected. Click that page's calculation button to fetch and compute, avoiding unnecessary API calls. Export Data shows empty placeholders until the site assessment is completed.
- **Blank or slow map?** Switch the map source to **AMap Vector (default, no key)** or **China Offline Vector**, or enter coordinates directly; calculations are unaffected.
- **Cannot fetch online data?** Check browser access to external weather APIs. Use file import or **Load Sample File** in restricted networks.
- **Do I need to re-fetch data after changing tilt, azimuth, or losses?** No. If the site, period, and data source are unchanged, clicking **Start Calculation** reuses the fetched weather data.
- **Which file formats are supported?** Hourly CSV / TSV (comma, tab, or semicolon separated), EPW, and TMY3. CSV needs at least a time column and a GHI column.
