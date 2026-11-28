# TerraMind

### Autonomous IoT Smart Irrigation, Climate-Aware Control & Multilingual AI Farming Agent

![Python](https://img.shields.io/badge/Backend-Python%203.10%2B%20Stdlib-21845a?style=flat-square)
![React](https://img.shields.io/badge/Frontend-React%2019%20%2B%20Vite-2577b8?style=flat-square)
![Hardware](https://img.shields.io/badge/Hardware-ESP32%20%2B%20DHT11%20%2B%20Soil%20Probe-d97706?style=flat-square)
![AI](https://img.shields.io/badge/AI-Groq%20LLM%20%2B%20Web%20Speech-7c3aed?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-4b5563?style=flat-square)

**TerraMind** is an end-to-end **hardware-first smart irrigation and soil intelligence system**. Built around an **ESP32 sensor & relay node**, a **zero-dependency Python + SQLite backend**, and a **mobile-accessible React Command Center**, it automates watering using real-time root-zone moisture, ambient temperature/humidity (DHT11), hardware safety lockouts, scheduled pump timers, instant phone push alerts (`ntfy.sh`), and a voice-enabled multilingual AI assistant.

---

## Dashboard & Hardware Showcase

![TerraMind Live Command Center](docs/screenshots/01-command-center-live.jpg)
*Live Command Center receiving real-time ESP32 soil moisture, temperature, humidity, VPD stress (`2.92 kPa`), rolling average window (`Last 6 / 12 / 24`), and threshold-marked trend chart.*

| Real ESP32 Hardware Prototype | AI Farming Agent (Voice + Actions) |
| :---: | :---: |
| ![ESP32 Hardware Setup](docs/screenshots/08-hardware-setup.jpg) | ![AI Farming Agent](docs/screenshots/03-ai-farming-agent.png) |
| *ESP32 Dev Module + Capacitive Soil Moisture V2.0 + DHT11 + Relay + Submersible Pump* | *Context-aware Groq AI with multilingual voice (`EN / HI / Hinglish`), Daily Brief & confirmable actions* |

| Smart Water & Pump Runtime Solver | Irrigation Control & Hysteresis Guardrails |
| :---: | :---: |
| ![Smart Water Solver](docs/screenshots/04-water-solver.jpg) | ![Irrigation Control](docs/screenshots/06-irrigation-control.png) |
| *Area/pot presets, 10s cup test calibration, tank check & rain-skip savings* | *AUTO ON/OFF hysteresis (`35%–60%`), manual override, 5s pulse & emergency stop* |

<details>
<summary><strong>More Views: Hardware Standby, Irrigation Planner &amp; 1,000-Reading Analytics</strong></summary>

| Hardware Standby Mode | Irrigation Planner &amp; Pump Timers |
| :---: | :---: |
| ![Hardware Standby](docs/screenshots/02-command-center-standby.jpg) | ![Irrigation Planner](docs/screenshots/05-irrigation-planner.jpg) |
| *Zero fake numbers — shows explicit STANDBY until live ESP32 packets arrive* | *Daily/one-time `HH:MM` timers with auto moisture-skip & tank/rain planner* |

![Advanced Analytics](docs/screenshots/07-analytics.jpg)
*Full historical telemetry timeline across 1,000+ SQLite readings with CSV export.*

</details>

---

## System Architecture

```mermaid
flowchart LR
    subgraph Hardware["ESP32 Field Node"]
        S1["Capacitive Soil Probe (GPIO 34)"]
        S2["DHT11 Temp & RH (GPIO 4)"]
        A1["Relay + Drip Pump (GPIO 26)"]
        A2["Buzzer Alerts (GPIO 25)"]
        O1["Optional OLED (GPIO 21/22)"]
    end

    subgraph Backend["Python Backend + SQLite (Port 8000)"]
        API["HTTP REST API (/api/*)"]
        ENG["Auto-Irrigation & Safety Engine"]
        DB[("SQLite: telemetry, pump_logs, pump_schedules, app_settings")]
        AI["Groq AI Agent + Action Parser"]
    end

    subgraph Clients["Dashboard & Mobile Alerts"]
        WEB["React + Vite Command Center (Port 5173)"]
        MOB["Mobile Browser Sync (Same Wi-Fi / LAN)"]
        NTFY["Phone Push Alerts (ntfy.sh)"]
    end

    S1 & S2 -->|"POST /api/telemetry (5s)"| API
    API -->|"pump_enabled, mode, fault_locked"| A1 & A2
    API <--> ENG <--> DB
    API <--> AI
    ENG -->|"Async HTTP Push"| NTFY
    WEB & MOB <-->|"Live 2.5s Sync"| API
```

---

## Key Features

### 1. Live Hardware-Only Telemetry & Out-of-Soil `0%` Calibration
* **Zero fake/demo numbers:** Metrics, charts, and soil intelligence activate only when fresh ESP32 packets are arriving (`<= 60s`). When offline, the UI cleanly shows `HARDWARE STANDBY` / `--`.
* **10-Sample ADC Smoothing + 1-Click `Set Air = 0%`:** Averages 10 analog soil readings on ESP32 and lets you calibrate any residual dry-air reading to `0.0%` directly from the dashboard (`POST /api/calibration/zero`).
* **Selectable Rolling Average (`Last 6` / `Last 12` / `Last 24`):** Displays the exact reading count, time span, and min–max range.

### 2. Climate-Aware Auto-Irrigation & Hardware Safety Guardrails
* **Hysteresis Pump Control (`AUTO` / `MANUAL`):** Switches the pump **ON** below `dry_threshold` (default `35%`) and **OFF** at `wet_target` (default `60%`), visualized directly on the moisture trend chart.
* **DHT11 Climate Intelligence:**
  * **Heat Boost (`>= 32°C`):** Automatically raises the effective `Start ON` threshold by `+5%` to prevent heat wilt.
  * **High-Humidity Guard (`>= 85% RH`):** Holds non-critical watering (`>= 22%` moisture) to reduce fungal/root-rot risk.
* **Multi-Layer Safety Lockouts:**
  * **Pulled-Probe Lock (`<= 2%`):** Automatically locks the pump OFF (`PROBE_FAULT`) if the sensor is out of soil.
  * **`60s` Safety Timeout (`PUMP_TIMEOUT`):** Detects empty water tanks or disconnected tubes if moisture fails to rise by `+3%` within `60s`, locks the pump OFF, triggers a **triple-beep buzzer alarm**, and requires a manual **Reset Safety Lock**.
  * **Pulsed Watering + Offline Fallback:** ESP32 runs `5s` pulses with `15s` soak pauses and continues safe autonomous operation if Wi-Fi drops.

### 3. Timed Pump Scheduler & Real-Life Water Solver
* **Irrigation Planner & Pump Timers:** Schedule daily or one-time `HH:MM` runs for exact durations (`2–300s`) with optional **"Skip if soil already ≥ wet target"**, plus a live real-world clock in the header.
* **Water Estimation (Soil & Pump Runtime Solver):** Presets for **Balcony Pot (`0.15 m²`)**, **Terrace Bed (`2 m²`)**, **Kitchen Garden (`25 m²`)**, and **Farm Zone (`250 m²`)**, `10s Cup Test` flow calibration, tank sufficiency warning, rain-skip savings, and 1-click **`Run pump for Xs`**.

### 4. Multilingual Voice & Actionable AI Farming Agent
* **Full Live Context:** Sees live VPD (`kPa`), 24-reading trends, `pump_logs`, `pump_schedules`, and active safety locks.
* **Chat-to-Action Control:** Say *"Water for 10 seconds"* or *"Set auto ON below 30% and OFF at 55%"* and confirm via an in-chat **`Confirm`** button.
* **Voice & Multilingual:** Hands-free browser **Mic input** + **Listen / Auto-Speak** in **English**, **हिंदी (Hindi)**, or **Hinglish**, plus 1-click **`Daily Brief`**.

### 5. Mobile Dashboard Sync & Phone Push Alerts
* **LAN Mobile Access:** Responsive React UI accessible from any phone on the same Wi-Fi/hotspot (`http://<YOUR_PC_IP>:5173`).
* **Real-Time Push Alerts (`ntfy.sh`):** Instant notifications on your phone for **Pump ON/OFF**, **Soil Probe Out (`0%`)**, and **60s Safety Timeout**.

---

## Hardware Wiring (ESP32)

| Component | ESP32 Pin | Notes |
| :--- | :--- | :--- |
| Capacitive Soil Moisture (`AO`) | `GPIO 34` (ADC1) | 12-bit averaged (`DRY_RAW 3200`, `WET_RAW 1800`) |
| DHT11 Temp & Humidity (`DATA`) | `GPIO 4` | Polled every `2.5s` |
| Relay Module (`IN`) → Water Pump | `GPIO 26` | Active `HIGH` (`RELAY_ON HIGH`) |
| Buzzer Module (`I/O`) | `GPIO 25` | Active `LOW`; 1 beep start, 3 beeps on fault |
| Optional SSD1306 OLED (`SDA`/`SCL`) | `GPIO 21` / `GPIO 22` | Set `#define USE_OLED true` in sketch |

---

## Project Structure

```text
TerraMind/
├── backend/
│   ├── main.py              # Zero-dependency Python HTTP server, SQLite, auto-irrigation & Groq AI
│   ├── crop_catalog.py      # Reference agricultural catalogue
│   ├── test_backend.py      # Automated unittest suite
│   └── requirements.txt     # Python stdlib only (no pip install needed)
├── frontend/
│   ├── src/
│   │   ├── App.jsx          # React dashboard, live charts, timers, voice/action AI chat
│   │   ├── main.jsx
│   │   └── styles.css       # Light/Dark/System themes + command-center styling
│   ├── index.html
│   ├── package.json
│   └── vite.config.js       # LAN-enabled Vite dev server (host: true)
├── esp32/
│   └── terramind_esp32/
│       └── terramind_esp32.ino
├── docs/
│   └── screenshots/         # Dashboard & hardware prototype images
├── .env.example
├── .gitignore
└── LICENSE
```

---

## Quick Start

### 1. Start the Backend (`Python 3.10+`)
```powershell
cd backend
$env:TERRAMIND_HOST="0.0.0.0"
$env:GROQ_API_KEY="YOUR_GROQ_API_KEY"   # Optional: enables Groq AI chat & brief
python main.py
```
Backend runs at `http://0.0.0.0:8000`.

### 2. Start the Frontend (`Node.js 18+`)
```powershell
cd frontend
npm install
npm run dev
```
* **Laptop:** `http://localhost:5173`
* **Mobile Phone (same Wi-Fi/hotspot):** `http://<YOUR_LAPTOP_IP>:5173`

### 3. Flash the ESP32 Firmware
1. Open `esp32/terramind_esp32/terramind_esp32.ino` in Arduino IDE.
2. Update `WIFI_SSID`, `WIFI_PASSWORD`, and `SERVER_URL` (`http://<YOUR_LAPTOP_IP>:8000/api/telemetry`).
3. Install the **DHT sensor library** (Adafruit) and upload to your **ESP32 Dev Module**.

### 4. Enable Phone Push Notifications (Optional)
1. Install the free **ntfy** app on Android or iOS and subscribe to a unique topic (e.g., `terramind-field-2026`).
2. In the TerraMind dashboard, open **System Health**, enter your topic, and click **Send Test Phone Alert**.

---

## Key API Endpoints

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/dashboard` | Live telemetry, pump status, logs, schedules, and alert config |
| `POST` | `/api/telemetry` | Ingest ESP32 reading & return `pump_enabled`, `mode`, `fault_locked` |
| `POST` | `/api/pump` / `/api/pump/pulse` / `/api/pump/stop` | Manual switch, timed pulse (`2–300s`), emergency stop |
| `POST` | `/api/pump/config` / `/api/pump/reset-fault` | Update hysteresis thresholds / clear 60s timeout lock |
| `GET/POST` | `/api/schedules` | Manage `HH:MM` timed pump schedules |
| `POST` | `/api/calibration/zero` | 1-click out-of-soil `0%` baseline calibration |
| `POST` | `/api/water/estimate` & `/api/irrigation/schedule` | Soil/pump runtime solver & tank/rain planner |
| `POST` | `/api/chat` & `/api/chat/brief` | Multilingual Groq AI assistant with confirmable actions |
| `POST` | `/api/notifications/config` & `/api/notifications/test` | Configure & test `ntfy.sh` mobile push alerts |

---

## Running Tests & Build Verification
```powershell
# Backend unit tests
cd backend
python -m unittest -v test_backend.py

# Frontend production build
cd ../frontend
npm run build
```
