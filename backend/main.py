import json
import math
import os
import random
import re
import sqlite3
import threading
import urllib.error
import urllib.request

from contextlib import contextmanager
from pathlib import Path
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from crop_catalog import CROPS, KC_GROUPS, GROWTH_STAGES, SOURCES, public_crop_profile


# ============================================================
# TERRAMIND AI - BACKEND CONFIGURATION
# ============================================================

DB = Path(os.getenv("TERRAMIND_DB_PATH", str(Path(__file__).with_name("terramind.db")))).expanduser()
# Keep localhost as the safe default. Set TERRAMIND_HOST=0.0.0.0 only when
# an ESP32/other device must reach this backend over the local network.
HOST = os.getenv("TERRAMIND_HOST", "127.0.0.1")
PORT = int(os.getenv("TERRAMIND_PORT", "8000"))

GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")
GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"

pump = {
    "enabled": False,
    "mode": "AUTO",
    "dry_threshold": float(os.getenv("TERRAMIND_DRY_THRESHOLD", "35")),
    "effective_dry_threshold": float(os.getenv("TERRAMIND_DRY_THRESHOLD", "35")),
    "wet_target": float(os.getenv("TERRAMIND_WET_TARGET", "60")),
    "reason": "Waiting for live hardware telemetry.",
    "climate_note": None,
    "safety_lock": "HARDWARE_OFFLINE",
    "fault_locked": False,
    "auto_run_started_at": None,
    "baseline_moisture": None,
    "last_auto_change_at": None,
    "pulse_until": None,
    "scheduled_label": None,
    "dry_floor_pct": float(os.getenv("TERRAMIND_DRY_FLOOR_PCT", "3.0")),
    "last_raw_moisture": None,
}
PROBE_FAULT_FLOOR = 2.0


def calibrate_moisture(raw_moisture):
    """Snap out-of-soil dry-air readings cleanly to 0% and rescale active range."""
    floor = float(pump.get("dry_floor_pct", 3.0))
    if raw_moisture <= floor:
        return 0.0
    if floor <= 0:
        return round(max(0.0, min(100.0, raw_moisture)), 1)
    scaled = ((raw_moisture - floor) / (100.0 - floor)) * 100.0
    return round(max(0.0, min(100.0, scaled)), 1)
SAFETY_TIMEOUT_SECONDS = int(os.getenv("TERRAMIND_PUMP_TIMEOUT_SECONDS", "60"))


# A sensor is considered connected only while a recent, valid hardware
# telemetry reading is arriving. The browser's backend connection is separate.
SENSOR_FRESHNESS_SECONDS = int(os.getenv("TERRAMIND_SENSOR_FRESHNESS_SECONDS", "60"))
HARDWARE_SOURCES = {"esp32", "hardware"}


# ============================================================
# CROP DATA
# Reference profiles and FAO crop coefficients are defined in crop_catalog.py.
# These are reference values, not locally calibrated prescriptions.
# ============================================================

# ============================================================
# DATABASE
# ============================================================

@contextmanager
def connect():
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    try:
        yield con
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def initialize():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with connect() as con:
        con.execute("""
            CREATE TABLE IF NOT EXISTS telemetry (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                moisture REAL NOT NULL,
                temperature REAL NOT NULL,
                humidity REAL NOT NULL,
                source TEXT DEFAULT 'esp32',
                created_at TEXT NOT NULL
            )
        """)

        con.execute("""
            CREATE INDEX IF NOT EXISTS idx_telemetry_created
            ON telemetry(created_at)
        """)

        con.execute("""
            CREATE TABLE IF NOT EXISTS pump_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                state TEXT NOT NULL,
                mode TEXT NOT NULL,
                trigger_type TEXT NOT NULL,
                moisture REAL,
                reason TEXT,
                created_at TEXT NOT NULL
            )
        """)

        con.execute("""
            CREATE TABLE IF NOT EXISTS pump_schedules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                label TEXT NOT NULL,
                run_time TEXT NOT NULL,
                duration_sec INTEGER NOT NULL,
                repeat_daily INTEGER NOT NULL DEFAULT 1,
                skip_if_wet INTEGER NOT NULL DEFAULT 1,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_triggered_date TEXT,
                created_at TEXT NOT NULL
            )
        """)

        con.execute("""
            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
        """)


def get_setting(key, default=""):
    with connect() as con:
        row = con.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def set_setting(key, value):
    with connect() as con:
        con.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, str(value)),
        )


def get_notification_config():
    topic = get_setting("ntfy_topic", os.getenv("TERRAMIND_NTFY_TOPIC", "")).strip()
    enabled_raw = get_setting("ntfy_enabled", "1").strip()
    return {
        "ntfy_topic": topic,
        "ntfy_enabled": enabled_raw != "0" and bool(topic),
        "ntfy_server": "https://ntfy.sh",
    }


def _post_ntfy(topic, title, message, priority="default", tags="seedling"):
    url = f"https://ntfy.sh/{urllib.request.quote(topic, safe='')}"
    req = urllib.request.Request(
        url,
        data=message.encode("utf-8"),
        headers={
            "Title": title,
            "Priority": priority,
            "Tags": tags,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        return resp.status


def send_phone_notification(title, message, priority="default", tags="seedling", sync=False):
    cfg = get_notification_config()
    topic = cfg["ntfy_topic"]
    if not topic or not cfg["ntfy_enabled"]:
        return False

    if sync:
        _post_ntfy(topic, title, message, priority=priority, tags=tags)
        return True

    def _worker():
        try:
            _post_ntfy(topic, title, message, priority=priority, tags=tags)
        except Exception as err:
            print(f"[TerraMind] Phone push alert failed: {err}")

    threading.Thread(target=_worker, daemon=True).start()
    return True


def get_pump_schedules():
    with connect() as con:
        rows = con.execute("""
            SELECT id, label, run_time, duration_sec, repeat_daily,
                   skip_if_wet, enabled, last_triggered_date, created_at
            FROM pump_schedules
            ORDER BY run_time ASC, id DESC
        """).fetchall()
    return [dict(row) for row in rows]


def create_pump_schedule(data):
    label = str(data.get("label", "Scheduled Watering")).strip()[:50] or "Scheduled Watering"
    run_time = str(data.get("run_time", "")).strip()
    if len(run_time) != 5 or run_time[2] != ":":
        raise ValueError("Start time must be in HH:MM format (e.g. 06:30).")
    try:
        hh, mm = int(run_time[:2]), int(run_time[3:])
        if not (0 <= hh <= 23 and 0 <= mm <= 59):
            raise ValueError()
    except ValueError:
        raise ValueError("Start time must be a valid 24-hour HH:MM time.")

    try:
        duration_sec = int(data.get("duration_sec", 15))
        if not 2 <= duration_sec <= 300:
            raise ValueError()
    except (ValueError, TypeError):
        raise ValueError("Pump ON duration must be between 2 and 300 seconds.")

    repeat_daily = 1 if data.get("repeat_daily", True) else 0
    skip_if_wet = 1 if data.get("skip_if_wet", True) else 0
    ts = datetime.now(timezone.utc).isoformat()

    with connect() as con:
        cur = con.execute("""
            INSERT INTO pump_schedules
            (label, run_time, duration_sec, repeat_daily, skip_if_wet, enabled, last_triggered_date, created_at)
            VALUES (?, ?, ?, ?, ?, 1, NULL, ?)
        """, (label, run_time, duration_sec, repeat_daily, skip_if_wet, ts))
        new_id = cur.lastrowid

    with connect() as con:
        row = con.execute("SELECT * FROM pump_schedules WHERE id = ?", (new_id,)).fetchone()
    return dict(row)


def toggle_pump_schedule(data):
    sched_id = int(data.get("id", 0))
    enabled = 1 if data.get("enabled", True) else 0
    with connect() as con:
        cur = con.execute("UPDATE pump_schedules SET enabled = ? WHERE id = ?", (enabled, sched_id))
        if cur.rowcount == 0:
            raise ValueError("Schedule not found.")
    return get_pump_schedules()


def delete_pump_schedule(data):
    sched_id = int(data.get("id", 0))
    with connect() as con:
        cur = con.execute("DELETE FROM pump_schedules WHERE id = ?", (sched_id,))
        if cur.rowcount == 0:
            raise ValueError("Schedule not found.")
    return get_pump_schedules()


def check_due_pump_schedules(moisture_val, local_now=None):
    """Trigger any enabled schedule matching current local HH:MM once per day."""
    now_local = local_now or datetime.now()
    hhmm = now_local.strftime("%H:%M")
    today_str = now_local.strftime("%Y-%m-%d")
    skipped_logs = []
    due_sched = None

    with connect() as con:
        rows = con.execute("""
            SELECT * FROM pump_schedules
            WHERE enabled = 1 AND run_time = ?
              AND (last_triggered_date IS NULL OR last_triggered_date != ?)
            ORDER BY id ASC
        """, (hhmm, today_str)).fetchall()

        for row in rows:
            sched = dict(row)
            next_enabled = 1 if sched["repeat_daily"] else 0
            con.execute(
                "UPDATE pump_schedules SET last_triggered_date = ?, enabled = ? WHERE id = ?",
                (today_str, next_enabled, sched["id"]),
            )
            if moisture_val <= PROBE_FAULT_FLOOR:
                skipped_logs.append((
                    "schedule_skip",
                    f"Skipped '{sched['label']}' ({hhmm}): probe fault <= {PROBE_FAULT_FLOOR:.0f}%.",
                ))
                continue
            if sched["skip_if_wet"] and moisture_val >= float(pump["wet_target"]):
                skipped_logs.append((
                    "schedule_skip",
                    f"Skipped '{sched['label']}' ({hhmm}): moisture {moisture_val:.1f}% >= {pump['wet_target']:.0f}% target.",
                ))
                continue
            due_sched = sched
            break

    for trigger_type, reason in skipped_logs:
        log_pump_event(False, pump["mode"], trigger_type, moisture_val, reason)

    return due_sched


def log_pump_event(enabled, mode, trigger_type, moisture, reason):
    ts = datetime.now(timezone.utc).isoformat()
    with connect() as con:
        con.execute("""
            INSERT INTO pump_logs (state, mode, trigger_type, moisture, reason, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, ("ON" if enabled else "OFF", mode, trigger_type, moisture, reason, ts))


def get_pump_logs(limit=20):
    limit = max(1, min(int(limit), 100))
    with connect() as con:
        rows = con.execute("""
            SELECT id, state, mode, trigger_type, moisture, reason, created_at
            FROM pump_logs
            ORDER BY id DESC
            LIMIT ?
        """, (limit,)).fetchall()
    return [dict(row) for row in rows]


def save_reading(moisture, temperature, humidity, source="esp32"):
    timestamp = datetime.now(timezone.utc).isoformat()

    with connect() as con:
        con.execute("""
            INSERT INTO telemetry
            (moisture, temperature, humidity, source, created_at)
            VALUES (?, ?, ?, ?, ?)
        """, (
            moisture,
            temperature,
            humidity,
            source,
            timestamp
        ))

    return timestamp


def get_history(limit=100):
    limit = max(1, min(int(limit), 1000))
    placeholders = ",".join("?" for _ in HARDWARE_SOURCES)

    with connect() as con:
        rows = con.execute(f"""
            SELECT moisture, temperature, humidity, source, created_at
            FROM telemetry
            WHERE lower(source) IN ({placeholders})
            ORDER BY id DESC
            LIMIT ?
        """, (*HARDWARE_SOURCES, limit)).fetchall()

    return [dict(row) for row in reversed(rows)]


def latest_hardware_reading():
    """Return the newest ESP32/hardware reading, if one has been received."""
    placeholders = ",".join("?" for _ in HARDWARE_SOURCES)
    with connect() as con:
        row = con.execute(
            f"SELECT * FROM telemetry WHERE lower(source) IN ({placeholders}) ORDER BY id DESC LIMIT 1",
            tuple(HARDWARE_SOURCES)
        ).fetchone()
    return dict(row) if row else None


def reading_age_seconds(reading):
    try:
        created_at = reading.get("created_at")
        if not created_at:
            return None
        timestamp = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
        if timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
        return max(0.0, (datetime.now(timezone.utc) - timestamp).total_seconds())
    except (ValueError, TypeError, AttributeError):
        return None


def sensor_status():
    hardware_reading = latest_hardware_reading()
    age = reading_age_seconds(hardware_reading) if hardware_reading else None
    connected = age is not None and age <= SENSOR_FRESHNESS_SECONDS
    return {
        "mode": "hardware" if connected else "disconnected",
        "label": "HARDWARE CONNECTED" if connected else "WAITING FOR HARDWARE",
        "connected": connected,
        "last_hardware_reading_age_seconds": round(age, 1) if age is not None else None,
        "freshness_limit_seconds": SENSOR_FRESHNESS_SECONDS,
        "hardware_reading": hardware_reading if connected else None,
        "message": (
            "Recent sensor telemetry is being received from connected hardware."
            if connected else
            "No live hardware telemetry. Connect the ESP32 sensor node to view real-time readings."
        )
    }


def evaluate_auto_irrigation(trigger_hint=None):
    """Update pump state safely from live hardware telemetry, timers, DHT11 climate, and timeout."""
    global pump
    sensor = sensor_status()
    reading = current_reading()
    prev_enabled = pump["enabled"]
    prev_lock = pump.get("safety_lock")
    now = datetime.now(timezone.utc)
    moisture_val = float(reading["moisture"]) if reading is not None else None
    temp_val = float(reading["temperature"]) if reading is not None else None
    rh_val = float(reading["humidity"]) if reading is not None else None
    trigger = trigger_hint or ("auto" if pump["mode"] == "AUTO" else "manual")

    if not sensor["connected"] or reading is None:
        pump["enabled"] = False
        pump["pulse_until"] = None
        pump["scheduled_label"] = None
        pump["auto_run_started_at"] = None
        pump["baseline_moisture"] = None
        pump["climate_note"] = None
        pump["effective_dry_threshold"] = float(pump["dry_threshold"])
        pump["safety_lock"] = "PUMP_TIMEOUT" if pump["fault_locked"] else "HARDWARE_OFFLINE"
        pump["reason"] = "Hardware offline: pump safety shutoff active."
        trigger = "safety"
    elif pump["fault_locked"]:
        pump["enabled"] = False
        pump["pulse_until"] = None
        pump["scheduled_label"] = None
        pump["auto_run_started_at"] = None
        pump["safety_lock"] = "PUMP_TIMEOUT"
        pump["reason"] = (
            f"Safety timeout ({SAFETY_TIMEOUT_SECONDS}s): pump ran without moisture rising — "
            "check water tank or pipe, then click Reset Safety Lock."
        )
        trigger = "safety_timeout"
    elif moisture_val <= PROBE_FAULT_FLOOR and pump["mode"] == "AUTO":
        pump["enabled"] = False
        pump["pulse_until"] = None
        pump["scheduled_label"] = None
        pump["auto_run_started_at"] = None
        pump["safety_lock"] = "PROBE_FAULT"
        pump["reason"] = f"Safety lock: moisture ({moisture_val:.1f}%) indicates disconnected soil probe."
        trigger = "safety"
    else:
        pump["safety_lock"] = None
        dry = float(pump["dry_threshold"])
        wet = float(pump["wet_target"])

        # DHT11 climate adjustment
        effective_dry = dry
        climate_note = None
        if temp_val is not None and temp_val >= 32.0:
            effective_dry = min(wet - 5.0, dry + 5.0)
            climate_note = f"+5% heat boost active ({temp_val:.1f}°C)"
        elif rh_val is not None and rh_val >= 85.0:
            climate_note = f"High-humidity guard active ({rh_val:.0f}% RH)"
        pump["effective_dry_threshold"] = round(effective_dry, 1)
        pump["climate_note"] = climate_note

        # 1) Check if any saved HH:MM schedule is due right now (if no timer active)
        if not pump.get("pulse_until"):
            due = check_due_pump_schedules(moisture_val)
            if due:
                dur = int(due["duration_sec"])
                pump["enabled"] = True
                pump["pulse_until"] = (now + timedelta(seconds=dur)).isoformat()
                pump["scheduled_label"] = f"Schedule '{due['label']}' ({due['run_time']})"
                trigger = "schedule"

        # 2) Handle active timed pump duration (works in both AUTO and MANUAL)
        if pump.get("pulse_until"):
            try:
                until = datetime.fromisoformat(pump["pulse_until"])
                label = pump.get("scheduled_label") or "Timed pump run"
                if now >= until:
                    pump["enabled"] = False
                    pump["pulse_until"] = None
                    pump["scheduled_label"] = None
                    pump["reason"] = f"{label} completed (auto OFF)."
                    trigger = "timer_off"
                else:
                    rem = max(1, int(round((until - now).total_seconds())))
                    pump["enabled"] = True
                    pump["reason"] = f"{label}: pump ON ({rem}s remaining)."
                    trigger = trigger_hint or "timer_on"
            except ValueError:
                pump["pulse_until"] = None
                pump["scheduled_label"] = None
        elif pump["mode"] == "MANUAL":
            pump["auto_run_started_at"] = None
            pump["reason"] = "Manual mode: pump ON." if pump["enabled"] else "Manual mode: pump OFF."
            trigger = trigger_hint or "manual"
        else:
            trigger = trigger_hint or "auto"

            if rh_val is not None and rh_val >= 85.0 and moisture_val >= 22.0 and not pump["enabled"]:
                pump["enabled"] = False
                pump["reason"] = f"DHT11 Humidity Guard: {rh_val:.0f}% RH slows drying — holding watering."
            elif moisture_val < effective_dry:
                pump["enabled"] = True
                heat_tag = f" ({climate_note})" if temp_val is not None and temp_val >= 32.0 else ""
                pump["reason"] = f"Auto-watering ON: moisture {moisture_val:.1f}% < {effective_dry:.0f}%{heat_tag}."
            elif moisture_val >= wet:
                pump["enabled"] = False
                pump["auto_run_started_at"] = None
                pump["baseline_moisture"] = None
                pump["reason"] = f"Target reached (pump OFF): moisture {moisture_val:.1f}% >= {wet:.0f}% stop target."
            else:
                if pump["enabled"]:
                    pump["reason"] = f"Auto-watering ON: {moisture_val:.1f}% (stopping at {wet:.0f}%)."
                else:
                    pump["reason"] = f"Monitoring: {moisture_val:.1f}% is within {effective_dry:.0f}%–{wet:.0f}% target."

            # 3) Safety timeout: if pump stays ON >= SAFETY_TIMEOUT_SECONDS without +3% moisture rise
            if pump["enabled"]:
                if not pump.get("auto_run_started_at"):
                    pump["auto_run_started_at"] = now.isoformat()
                    pump["baseline_moisture"] = moisture_val
                else:
                    base = pump.get("baseline_moisture")
                    if base is not None and moisture_val >= float(base) + 3.0:
                        pump["auto_run_started_at"] = now.isoformat()
                        pump["baseline_moisture"] = moisture_val
                    else:
                        started = datetime.fromisoformat(pump["auto_run_started_at"])
                        if (now - started).total_seconds() >= SAFETY_TIMEOUT_SECONDS:
                            pump["enabled"] = False
                            pump["fault_locked"] = True
                            pump["safety_lock"] = "PUMP_TIMEOUT"
                            pump["auto_run_started_at"] = None
                            pump["reason"] = (
                                f"Safety timeout ({SAFETY_TIMEOUT_SECONDS}s): moisture did not rise — "
                                "check water tank or pipe, then reset safety lock."
                            )
                            trigger = "safety_timeout"
            else:
                pump["auto_run_started_at"] = None
                pump["baseline_moisture"] = None

    if pump["enabled"] != prev_enabled:
        pump["last_auto_change_at"] = now.isoformat()
        log_pump_event(pump["enabled"], pump["mode"], trigger, moisture_val, pump["reason"])
        if pump["enabled"] and trigger in ("auto", "schedule", "timer_on"):
            send_phone_notification(
                "TerraMind Pump ON",
                f"{pump['reason']} (Moisture: {moisture_val:.1f}%)" if moisture_val is not None else pump["reason"],
                priority="default",
                tags="droplet",
            )
        elif not pump["enabled"] and trigger in ("auto", "timer_off"):
            send_phone_notification(
                "TerraMind Pump OFF",
                pump["reason"],
                priority="default",
                tags="white_check_mark",
            )

    if pump.get("safety_lock") != prev_lock:
        if pump.get("safety_lock") == "PROBE_FAULT":
            send_phone_notification(
                "Soil Probe Out of Soil (0%)",
                "Moisture dropped to 0% — auto-irrigation locked OFF for safety.",
                priority="high",
                tags="warning",
            )
        elif pump.get("safety_lock") == "PUMP_TIMEOUT":
            send_phone_notification(
                "TerraMind Pump Safety Timeout!",
                pump["reason"],
                priority="urgent",
                tags="rotating_light",
            )

    return dict(pump)


def current_reading():
    status = sensor_status()
    if status["connected"] and status["hardware_reading"]:
        return status["hardware_reading"]
    return None


# ============================================================
# BASIC STATUS AND RECOMMENDATIONS
# ============================================================

def ai_configured():
    return bool(os.getenv("GROQ_API_KEY"))


def recommendation(moisture, temperature, humidity):
    if moisture <= PROBE_FAULT_FLOOR:
        return {
            "level": "critical",
            "title": "Soil probe out of soil (0%)",
            "message": "Moisture reads 0.0% — sensor appears out of soil or disconnected. Auto-irrigation is safety-locked OFF.",
            "action": "Insert the soil probe firmly into soil to resume auto-irrigation.",
        }

    if moisture < 25:
        level = "critical"
        title = "Soil moisture is critically low"
        message = "Verify the reading with a soil check and assess irrigation needs."
        action = "Inspect the root zone and confirm irrigation needs."

    elif moisture < 45:
        level = "warning"
        title = "Moisture is trending low"
        message = "Soil moisture is relatively low. Recheck before watering."
        action = "Recheck moisture soon."

    elif moisture > 80:
        level = "warning"
        title = "Soil may be too wet"
        message = "Pause irrigation and check soil drainage."
        action = "Keep irrigation off and inspect drainage."

    else:
        level = "good"
        title = "Soil moisture looks balanced"
        message = "Moisture is within the prototype comfort range."
        action = "Continue monitoring."

    if temperature >= 32:
        message += " High temperature may increase water loss."

    if humidity >= 80:
        message += " High air humidity may slow surface drying."

    return {
        "level": level,
        "title": title,
        "message": message,
        "action": action
    }


# ============================================================
# SMART IRRIGATION PREDICTION
# ============================================================

def irrigation_prediction(reading, history):
    if not reading:
        return {
            "urgency": "Unavailable",
            "trend": "Waiting for hardware",
            "moisture_change": None,
            "next_action": "Connect ESP32 hardware sensors to view live irrigation predictions.",
            "reasons": ["No live hardware telemetry is currently arriving."],
            "automatic_action": False,
            "note": "Real-time hardware readings are required for irrigation prediction."
        }

    moisture = float(reading["moisture"])
    temperature = float(reading["temperature"])
    humidity = float(reading["humidity"])

    actual_history = [
        item for item in history
        if str(item.get("source", "")).lower() in HARDWARE_SOURCES
    ]

    if len(actual_history) < 3:
        trend = "Insufficient history"
        change = None
    else:
        recent = actual_history[-3:]
        change = round(
            float(recent[-1]["moisture"]) -
            float(recent[0]["moisture"]),
            2
        )

        if change < -3:
            trend = "Drying"
        elif change > 3:
            trend = "Improving"
        else:
            trend = "Stable"

    if moisture < 25:
        urgency = "Critical"
        next_action = "Inspect soil immediately and assess irrigation needs."
    elif moisture < 35:
        urgency = "High"
        next_action = "Check the soil and consider irrigation."
    elif moisture < 45:
        urgency = "Moderate"
        next_action = "Recheck moisture and plan irrigation if needed."
    else:
        urgency = "Low"
        next_action = "Continue monitoring before watering."

    reasons = []

    if temperature >= 32:
        reasons.append("High temperature may increase water loss.")

    if humidity >= 80:
        reasons.append("High humidity may slow surface drying.")

    if trend == "Drying":
        reasons.append("Recent stored readings indicate decreasing moisture.")

    if trend == "Improving":
        reasons.append("Recent stored readings indicate increasing moisture.")

    if trend == "Insufficient history":
        reasons.append("More actual sensor readings are needed to identify a trend.")

    return {
        "urgency": urgency,
        "trend": trend,
        "moisture_change": change,
        "next_action": next_action,
        "reasons": reasons,
        "automatic_action": False,
        "note": "Prototype guidance only. Moisture thresholds require calibration."
    }


# ============================================================
# REAL-LIFE SOIL WATER SOLVER & IRRIGATION PLANNER
# ============================================================

SOIL_PROFILES = {
    "loamy": {
        "label": "Loamy / Garden Soil",
        "awc_mm_per_m": 170.0,
        "loss_factor": 1.0,
        "drain_note": "Balanced water retention; standard single-pulse watering absorbs cleanly.",
    },
    "sandy": {
        "label": "Sandy Soil",
        "awc_mm_per_m": 95.0,
        "loss_factor": 1.25,
        "drain_note": "Drains rapidly; split into smaller, more frequent pulses to prevent deep leaching.",
    },
    "clay": {
        "label": "Clay Soil",
        "awc_mm_per_m": 200.0,
        "loss_factor": 0.85,
        "drain_note": "Absorbs slowly; split larger waterings into 2 pulses with a soak gap to prevent runoff.",
    },
    "potting": {
        "label": "Potting Mix / Coco-Coir",
        "awc_mm_per_m": 150.0,
        "loss_factor": 1.15,
        "drain_note": "Containers dry faster in warm wind; stop watering before excess drains out the bottom.",
    },
}

WATERING_METHODS = {
    "drip": {"label": "Drip Irrigation", "efficiency": 90.0},
    "sprinkler": {"label": "Sprinkler / Mist", "efficiency": 75.0},
    "flood": {"label": "Flood / Hand Hose", "efficiency": 60.0},
}


def compute_vpd_kpa(temp_c, rh_pct):
    svp = 0.61078 * math.exp((17.27 * temp_c) / (temp_c + 237.3))
    return round(max(0.0, svp * (1.0 - (rh_pct / 100.0))), 2)


def format_runtime(minutes):
    total_sec = max(0, int(round(minutes * 60)))
    if total_sec == 0:
        return "0 sec (no watering needed)"
    mins, secs = divmod(total_sec, 60)
    if mins == 0:
        return f"{secs} sec"
    if secs == 0:
        return f"{mins} min"
    return f"{mins} min {secs} sec"


def estimate_water(data, reading=None):
    soil_key = str(data.get("soil_type", "loamy")).strip().lower()
    if soil_key not in SOIL_PROFILES:
        raise ValueError("Choose a valid soil type: loamy, sandy, clay, or potting.")

    method_key = str(data.get("method", "drip")).strip().lower()
    if method_key not in WATERING_METHODS:
        raise ValueError("Choose a valid watering method: drip, sprinkler, or flood.")

    area = float(data.get("area_m2", 0))
    root_depth_cm = float(data.get("root_depth_cm", 20))
    target_moisture = float(data.get("target_moisture", pump["wet_target"]))
    pump_flow_lpm = float(data.get("pump_flow_lpm", 2.0))
    efficiency = float(data.get("efficiency", WATERING_METHODS[method_key]["efficiency"]))
    tank_available = data.get("tank_litres")
    rain_today = bool(data.get("rain_today", False))

    if not math.isfinite(area) or not 0.05 <= area <= 100_000:
        raise ValueError("Area must be between 0.05 m² (single pot) and 100,000 m².")
    if not math.isfinite(root_depth_cm) or not 5 <= root_depth_cm <= 100:
        raise ValueError("Root depth must be between 5 cm and 100 cm.")
    if not math.isfinite(target_moisture) or not 20 <= target_moisture <= 90:
        raise ValueError("Target moisture must be between 20% and 90%.")
    if not math.isfinite(pump_flow_lpm) or not 0.1 <= pump_flow_lpm <= 500:
        raise ValueError("Pump flow rate must be between 0.1 and 500 L/min.")
    if not math.isfinite(efficiency) or not 30 <= efficiency <= 100:
        raise ValueError("Irrigation efficiency must be between 30% and 100%.")
    tank_litres = None
    if tank_available not in (None, ""):
        tank_litres = float(tank_available)
        if not math.isfinite(tank_litres) or not 0 <= tank_litres <= 50_000:
            raise ValueError("Available tank water must be between 0 and 50,000 L.")

    if reading is not None:
        current_moisture = float(reading["moisture"])
        moisture_source = "live_hardware"
        vpd = compute_vpd_kpa(float(reading["temperature"]), float(reading["humidity"]))
        temp_c = float(reading["temperature"])
        rh_pct = float(reading["humidity"])
    else:
        raw_curr = data.get("current_moisture")
        if raw_curr is None or raw_curr == "":
            raise ValueError("Hardware is offline — enter current soil moisture (%) to calculate deficit.")
        current_moisture = float(raw_curr)
        if not math.isfinite(current_moisture) or not 0 <= current_moisture <= 100:
            raise ValueError("Current moisture must be between 0% and 100%.")
        moisture_source = "manual_input"
        vpd = 1.0
        temp_c = None
        rh_pct = None

    soil = SOIL_PROFILES[soil_key]
    deficit_pct = max(0.0, target_moisture - current_moisture)
    # 1 mm over 1 m² = 1 litre
    root_zone_capacity_litres = area * (soil["awc_mm_per_m"] * (root_depth_cm / 100.0))
    net_litres = root_zone_capacity_litres * (deficit_pct / 100.0)
    gross_litres = 0.0 if rain_today else (net_litres / (efficiency / 100.0))
    flood_litres = net_litres / 0.60
    saved_vs_flood = (net_litres / 0.60) if rain_today else max(0.0, flood_litres - gross_litres)

    runtime_min = gross_litres / pump_flow_lpm if gross_litres > 0 else 0.0
    runtime_sec = int(round(runtime_min * 60))
    daily_evap_mm = max(1.5, min(9.0, (2.2 + vpd * 1.9) * soil["loss_factor"]))
    daily_loss_litres = (daily_evap_mm * area) / (efficiency / 100.0)
    tank_sufficient = None if tank_litres is None else (tank_litres >= gross_litres)
    weekly_saved_litres = round(saved_vs_flood * 3.5, 1)

    if rain_today:
        action_summary = f"Rain-skip active: hold watering today and save {flood_litres:.1f} L."
    elif deficit_pct <= 0.5:
        action_summary = f"Skip watering — soil ({current_moisture:.1f}%) is already at or above your {target_moisture:.0f}% target."
    elif tank_sufficient is False:
        action_summary = (
            f"Refill tank first: need {gross_litres:.1f} L (~{format_runtime(runtime_min)}), "
            f"but only {tank_litres:.1f} L available."
        )
    elif temp_c is not None and temp_c >= 32 and (rh_pct or 0) < 45:
        action_summary = f"Deliver {gross_litres:.1f} L (~{format_runtime(runtime_min)}) early morning or after sunset to avoid midday evaporation."
    else:
        action_summary = f"Deliver {gross_litres:.1f} L (~{format_runtime(runtime_min)}) to restore soil from {current_moisture:.1f}% to {target_moisture:.0f}%."

    return {
        "soil_type": soil["label"],
        "method": WATERING_METHODS[method_key]["label"],
        "area_m2": area,
        "root_depth_cm": root_depth_cm,
        "efficiency_percent": round(efficiency, 1),
        "current_moisture": round(current_moisture, 1),
        "target_moisture": round(target_moisture, 1),
        "moisture_deficit_percent": round(deficit_pct, 1),
        "moisture_source": moisture_source,
        "net_litres_needed": round(net_litres, 2),
        "gross_litres_needed": round(gross_litres, 2),
        "gross_ml_needed": int(round(gross_litres * 1000)),
        "pump_flow_lpm": round(pump_flow_lpm, 2),
        "pump_runtime_minutes": round(runtime_min, 2),
        "pump_runtime_seconds": runtime_sec,
        "pump_runtime_label": format_runtime(runtime_min),
        "water_saved_vs_flood_litres": round(saved_vs_flood, 2),
        "weekly_saved_litres": weekly_saved_litres,
        "estimated_daily_loss_litres": round(daily_loss_litres, 2),
        "tank_litres": round(tank_litres, 1) if tank_litres is not None else None,
        "tank_sufficient": tank_sufficient,
        "rain_today": rain_today,
        "vpd_kpa": vpd if reading is not None else None,
        "action_summary": action_summary,
        "soil_note": soil["drain_note"],
    }


# ============================================================
# REAL-LIFE IRRIGATION PLANNER (RAIN-SKIP, HEAT & TANK BUDGET)
# ============================================================

def create_schedule(data, reading):
    estimate = estimate_water(data, reading)
    rain_forecast = str(data.get("rain_forecast", "none")).strip().lower()
    window_pref = str(data.get("window_pref", "morning")).strip().lower()
    tank_litres = float(data.get("tank_litres", 50))

    if rain_forecast not in ("none", "cloudy", "rain"):
        raise ValueError("Rain forecast must be none, cloudy, or rain.")
    if window_pref not in ("morning", "evening", "split"):
        raise ValueError("Window preference must be morning, evening, or split.")
    if not math.isfinite(tank_litres) or not 1 <= tank_litres <= 50_000:
        raise ValueError("Tank capacity must be between 1 and 50,000 L.")

    curr = estimate["current_moisture"]
    dry_t = float(pump["dry_threshold"])
    daily_loss = max(0.1, estimate["estimated_daily_loss_litres"])
    tank_days = round(tank_litres / daily_loss, 1)

    history = get_history(24)
    rate_drop_per_hr = None
    if len(history) >= 2:
        t0 = history[0].get("created_at")
        t1 = history[-1].get("created_at")
        try:
            dt0 = datetime.fromisoformat(t0.replace("Z", "+00:00"))
            dt1 = datetime.fromisoformat(t1.replace("Z", "+00:00"))
            hrs = (dt1 - dt0).total_seconds() / 3600.0
            if hrs >= 0.02:
                delta = float(history[-1]["moisture"]) - float(history[0]["moisture"])
                if delta < -0.1:
                    rate_drop_per_hr = abs(delta) / hrs
        except (ValueError, TypeError, AttributeError):
            pass

    if curr <= dry_t:
        hours_until_dry = 0.0
    elif rate_drop_per_hr:
        hours_until_dry = round((curr - dry_t) / rate_drop_per_hr, 1)
    else:
        vpd_est = estimate["vpd_kpa"] if estimate["vpd_kpa"] is not None else 1.0
        est_drop_hr = max(0.35, vpd_est * 0.9 * SOIL_PROFILES[str(data.get("soil_type", "loamy")).strip().lower()]["loss_factor"])
        hours_until_dry = round((curr - dry_t) / est_drop_hr, 1)

    recommended_litres = estimate["gross_litres_needed"]
    saved_litres = estimate["water_saved_vs_flood_litres"]
    notes = [estimate["soil_note"]]

    if rain_forecast == "rain":
        priority = "Hold — Rain Expected"
        recommended_litres = 0.0
        saved_litres = round(saved_litres + estimate["gross_litres_needed"], 2)
        next_check = "Skip scheduled pump run and recheck moisture 2 hours after rainfall."
        best_window = "Rain-skip active (0 min pump runtime)"
        notes.append("Rainfall in the next 24h replaces manual/auto irrigation and prevents waterlogging.")
    elif curr > 80:
        priority = "Hold — Over-saturated"
        recommended_litres = 0.0
        next_check = "Do not water; check pot/bed drainage and wait for moisture to drop below 65%."
        best_window = "Pause watering until drainage stabilizes"
    elif curr < dry_t:
        priority = "Water Now"
        next_check = f"Trigger {estimate['pump_runtime_label']} run now ({recommended_litres:.1f} L)."
        best_window = "Immediate pulse (or switch Pump Control to AUTO)"
    elif estimate["moisture_deficit_percent"] <= 2:
        priority = "Optimal — No Water Needed"
        recommended_litres = 0.0
        next_check = f"Soil is well hydrated; estimated ~{hours_until_dry} hrs until dry threshold ({dry_t:.0f}%)."
        best_window = "Monitor only"
    else:
        priority = "Schedule Next Window"
        next_check = f"Estimated ~{hours_until_dry} hrs until dry threshold ({dry_t:.0f}%)."
        if window_pref == "evening":
            best_window = "5:30 PM – 7:30 PM (after peak afternoon sun)"
        elif window_pref == "split":
            best_window = "Split: 50% at 6:30 AM + 50% at 6:00 PM"
        else:
            best_window = "6:00 AM – 8:30 AM (lowest evaporation loss)"

    if reading is not None:
        temp_c = float(reading["temperature"])
        rh_pct = float(reading["humidity"])
        if temp_c >= 32 and rh_pct < 45:
            notes.append(f"High heat/evaporation load ({temp_c:.1f}°C, {rh_pct:.0f}% RH) — never water between 11 AM and 4 PM.")
        if rh_pct >= 85:
            notes.append(f"High air humidity ({rh_pct:.0f}%) — avoid late-night watering to reduce fungal/root-rot risk.")

    if recommended_litres > 0 and str(data.get("soil_type", "loamy")).strip().lower() in ("clay", "sandy", "potting"):
        half_l = round(recommended_litres / 2.0, 1)
        half_time = format_runtime(estimate["pump_runtime_minutes"] / 2.0)
        pulse_plan = f"2 split pulses of {half_l} L ({half_time} each) with a 15-min soak gap"
    elif recommended_litres > 0:
        pulse_plan = f"Single pass of {recommended_litres:.1f} L ({estimate['pump_runtime_label']})"
    else:
        pulse_plan = "0 L — No pump run needed"

    return {
        "soil_type": estimate["soil_type"],
        "method": estimate["method"],
        "area_m2": estimate["area_m2"],
        "priority": priority,
        "hours_until_dry": hours_until_dry,
        "next_check": next_check,
        "best_window": best_window,
        "recommended_litres": round(recommended_litres, 2),
        "pulse_plan": pulse_plan,
        "tank_litres": round(tank_litres, 1),
        "tank_days_remaining": tank_days,
        "water_saved_litres": round(saved_litres, 2),
        "automatic_execution": False,
        "notes": notes,
    }


# ============================================================
# ADVANCED ANALYTICS
# ============================================================

def analytics_summary(history):
    if not history:
        return {
            "count": 0,
            "message": "No stored sensor readings are available."
        }

    moisture_values = [float(x["moisture"]) for x in history]
    temperature_values = [float(x["temperature"]) for x in history]
    humidity_values = [float(x["humidity"]) for x in history]

    return {
        "count": len(history),
        "moisture": {
            "average": round(sum(moisture_values) / len(moisture_values), 2),
            "minimum": round(min(moisture_values), 2),
            "maximum": round(max(moisture_values), 2)
        },
        "temperature": {
            "average": round(sum(temperature_values) / len(temperature_values), 2),
            "minimum": round(min(temperature_values), 2),
            "maximum": round(max(temperature_values), 2)
        },
        "humidity": {
            "average": round(sum(humidity_values) / len(humidity_values), 2),
            "minimum": round(min(humidity_values), 2),
            "maximum": round(max(humidity_values), 2)
        },
        "source": "Stored telemetry readings only."
    }


# ============================================================
# SYSTEM HEALTH MONITOR
# ============================================================

def system_health():
    try:
        reading = current_reading()
        with connect() as con:
            con.execute("SELECT 1")
        database_status = "Available"
    except sqlite3.Error:
        database_status = "Unavailable"
        reading = None

    age_seconds = reading_age_seconds(reading) if reading else None
    sensor = sensor_status()
    live_pump = evaluate_auto_irrigation()

    return {
        "backend": "Online",
        "database": database_status,
        "ai_provider": "Groq",
        "ai_configured": ai_configured(),
        "ai_model": GROQ_MODEL,
        "sensor_source": reading.get("source", "none") if reading else "disconnected",
        "last_reading_age_seconds": round(age_seconds, 1) if age_seconds is not None else None,
        "sensor_status": sensor["label"],
        "sensor_connected": sensor["connected"],
        "sensor_mode": sensor["mode"],
        "last_hardware_reading_age_seconds": sensor["last_hardware_reading_age_seconds"],
        "sensor_freshness_limit_seconds": SENSOR_FRESHNESS_SECONDS,
        "pump_hardware_connected": sensor["connected"],
        "pump_mode": live_pump["mode"],
        "pump_state": live_pump["enabled"],
        "pump_reason": live_pump["reason"],
        "hardware_status": sensor["label"],
        "note": sensor["message"]
    }


# ============================================================
# GROQ AI FARMING AGENT
# ============================================================

def extract_proposed_action(raw_answer):
    """Extract and validate an optional [[ACTION:{...}]] block from AI output."""
    text = str(raw_answer or "").strip()
    match = re.search(r"\[\[ACTION:(\{.*?\})\]\]\s*$", text, flags=re.DOTALL)
    if not match:
        return text, None

    clean_text = text[:match.start()].strip()
    try:
        raw_obj = json.loads(match.group(1))
        if not isinstance(raw_obj, dict):
            return clean_text, None
        action_type = str(raw_obj.get("type", "")).strip().lower()
        payload = raw_obj.get("payload") if isinstance(raw_obj.get("payload"), dict) else {}
        label = str(raw_obj.get("label", "")).strip()[:80]

        if action_type == "pulse":
            sec = max(2, min(300, int(payload.get("duration_sec", 10))))
            return clean_text, {
                "type": "pulse",
                "label": label or f"Run timed pump pulse ({sec}s)",
                "endpoint": "/api/pump/pulse",
                "payload": {"duration_sec": sec},
            }
        if action_type == "stop":
            return clean_text, {
                "type": "stop",
                "label": label or "Emergency Stop Pump",
                "endpoint": "/api/pump/stop",
                "payload": {},
            }
        if action_type == "mode":
            mode = str(payload.get("mode", "AUTO")).strip().upper()
            if mode not in ("AUTO", "MANUAL"):
                return clean_text, None
            return clean_text, {
                "type": "mode",
                "label": label or f"Switch pump mode to {mode}",
                "endpoint": f"/api/mode/{mode}",
                "payload": {},
            }
        if action_type == "config":
            dry = float(payload.get("dry_threshold", pump["dry_threshold"]))
            wet = float(payload.get("wet_target", pump["wet_target"]))
            if not (5 <= dry <= 75 and 15 <= wet <= 95 and wet >= dry + 5):
                return clean_text, None
            return clean_text, {
                "type": "config",
                "label": label or f"Set Auto ON < {dry:.0f}% & OFF ≥ {wet:.0f}%",
                "endpoint": "/api/pump/config",
                "payload": {"dry_threshold": round(dry, 1), "wet_target": round(wet, 1)},
            }
        if action_type == "schedule":
            run_time = str(payload.get("run_time", "06:30")).strip()
            dur = max(2, min(300, int(payload.get("duration_sec", 15))))
            sched_label = str(payload.get("label", "AI Scheduled Watering")).strip()[:50] or "AI Scheduled Watering"
            if len(run_time) != 5 or run_time[2] != ":":
                return clean_text, None
            return clean_text, {
                "type": "schedule",
                "label": label or f"Schedule '{sched_label}' at {run_time} ({dur}s)",
                "endpoint": "/api/schedules",
                "payload": {
                    "label": sched_label,
                    "run_time": run_time,
                    "duration_sec": dur,
                    "repeat_daily": bool(payload.get("repeat_daily", True)),
                    "skip_if_wet": bool(payload.get("skip_if_wet", True)),
                },
            }
        if action_type == "reset_fault":
            return clean_text, {
                "type": "reset_fault",
                "label": label or "Reset Pump Safety Lock",
                "endpoint": "/api/pump/reset-fault",
                "payload": {},
            }
    except (ValueError, TypeError, json.JSONDecodeError):
        return clean_text, None

    return clean_text, None


def build_agent_context():
    """Assemble live sensors, trend, VPD, pump logs, and schedules for AI Agent."""
    reading = current_reading()
    sensor = sensor_status()
    live_pump = evaluate_auto_irrigation()
    history = get_history(24) if sensor["connected"] else get_history(12)
    advice = (
        recommendation(reading["moisture"], reading["temperature"], reading["humidity"])
        if reading else None
    )
    pred = irrigation_prediction(reading, history)
    summary = analytics_summary(history)
    logs = get_pump_logs(8)
    schedules = get_pump_schedules()
    vpd = (
        compute_vpd_kpa(float(reading["temperature"]), float(reading["humidity"]))
        if reading else None
    )
    return {
        "reading": reading,
        "sensor": sensor,
        "pump": live_pump,
        "advice": advice,
        "prediction": pred,
        "summary": summary,
        "logs": logs,
        "schedules": schedules,
        "vpd": vpd,
    }


def generate_offline_brief(ctx, language="english"):
    """Fallback Daily Farm Brief when GROQ_API_KEY is not configured."""
    r = ctx["reading"]
    p = ctx["pump"]
    s = ctx["summary"]
    logs = ctx["logs"]
    schedules = ctx["schedules"]

    if language == "hindi":
        header = "## दैनिक फार्म रिपोर्ट (Daily Brief)"
    elif language == "hinglish":
        header = "## Aaj Ki Farm Brief"
    else:
        header = "## Daily Farm Brief"

    lines = [header]
    if r:
        lines.append(
            f"- **Live Sensors:** Soil **{r['moisture']}%**, Temp **{r['temperature']}°C**, "
            f"Humidity **{r['humidity']}%** (VPD **{ctx['vpd']} kPa**)"
        )
    else:
        lines.append("- **Hardware Status:** ESP32 is currently **offline / waiting for telemetry**.")

    if s.get("count", 0) > 0:
        lines.append(
            f"- **Recent Range ({s['count']} readings):** Moisture **{s['moisture']['minimum']}–{s['moisture']['maximum']}%**, "
            f"Trend **{ctx['prediction'].get('trend')}**"
        )
    lines.append(
        f"- **Pump & Safety:** Mode **{p['mode']}**, State **{'ON' if p['enabled'] else 'OFF'}**, "
        f"Band **{p.get('effective_dry_threshold', p['dry_threshold'])}%–{p['wet_target']}%** — {p['reason']}"
    )
    lines.append(f"- **Recent Pump Switches:** {len(logs)} logged events | **Saved Timers:** {len(schedules)}")
    return "\n".join(lines)


def ask_groq(message, history, reading, advice, language="english", ctx=None):
    api_key = os.getenv("GROQ_API_KEY")

    if not api_key:
        raise RuntimeError("Groq API key is missing.")

    ctx = ctx or build_agent_context()
    live_pump = ctx["pump"]
    pred = ctx["prediction"]
    summary = ctx["summary"]
    logs = ctx["logs"]
    schedules = ctx["schedules"]
    vpd = ctx["vpd"]

    lang_key = str(language or "english").strip().lower()
    if lang_key == "hindi":
        lang_rule = "Respond in clear, simple Hindi (Devanagari script). Keep units like %, °C, s, kPa standard."
    elif lang_key == "hinglish":
        lang_rule = "Respond in clear, natural Hinglish (simple Hindi written in English/Roman letters)."
    else:
        lang_rule = "Respond in clear, concise English."

    sensor_block = (
        f"- Soil moisture: {reading.get('moisture', 'Unavailable')}%\n"
        f"- Ambient temperature: {reading.get('temperature', 'Unavailable')} C\n"
        f"- Relative humidity: {reading.get('humidity', 'Unavailable')}%\n"
        f"- Vapor Pressure Deficit (VPD): {vpd} kPa\n"
        f"- Moisture trend: {pred.get('trend')} (urgency: {pred.get('urgency')}, change: {pred.get('moisture_change')})\n"
        f"- Soil status: {advice.get('title', 'Unavailable') if advice else 'Unavailable'}"
        if reading else
        "- Hardware sensor status: DISCONNECTED (no live moisture, temperature, or humidity readings available right now)"
    )

    stats_block = (
        f"- Stored hardware readings analyzed: {summary.get('count', 0)}, "
        f"Moisture min/avg/max: {summary['moisture']['minimum']}% / {summary['moisture']['average']}% / {summary['moisture']['maximum']}%, "
        f"Temp avg: {summary['temperature']['average']} C, RH avg: {summary['humidity']['average']}%"
        if summary.get("count", 0) > 0 else
        "- No recent stored hardware history."
    )

    logs_block = "\n".join(
        f"  * {item['created_at'][:19]} | Pump {item['state']} ({item['mode']}/{item['trigger_type']}) "
        f"@ {item['moisture']}% — {item['reason']}"
        for item in logs[:6]
    ) or "  * No recent pump switch events logged."

    sched_block = "\n".join(
        f"  * {s['run_time']} | {s['label']} ({s['duration_sec']}s, {'Daily' if s['repeat_daily'] else 'Once'}, "
        f"{'Active' if s['enabled'] else 'Paused'})"
        for s in schedules[:6]
    ) or "  * No timed schedules saved."

    system_instruction = f"""
You are TerraMind AI, an intelligent smart-farming and micro-irrigation assistant.
{lang_rule}

LIVE SENSOR & TREND CONTEXT:
{sensor_block}
{stats_block}

PUMP & AUTOMATION STATUS:
- Pump state: {'ON' if live_pump.get('enabled') else 'OFF'} | Mode: {live_pump.get('mode')}
- Auto ON threshold: {live_pump.get('dry_threshold')}% (effective: {live_pump.get('effective_dry_threshold')}%)
- Auto OFF wet target: {live_pump.get('wet_target')}%
- Climate note: {live_pump.get('climate_note') or 'None'}
- Safety lock: {live_pump.get('safety_lock') or 'None'} | Fault locked: {live_pump.get('fault_locked')}
- Status reason: {live_pump.get('reason')}

RECENT PUMP LOGS (newest first):
{logs_block}

SAVED PUMP TIMERS:
{sched_block}

ACTION CONTROL CAPABILITY:
If the user explicitly asks to turn on/pulse the pump, stop the pump, switch mode (AUTO/MANUAL),
change moisture thresholds, reset a safety lock, or create a timed watering schedule, explain what
you recommend and append EXACTLY ONE action tag at the very end of your response on its own line:
- Pulse: [[ACTION:{{"type":"pulse","label":"Run pump for 10s","payload":{{"duration_sec":10}}}}]]
- Stop: [[ACTION:{{"type":"stop","label":"Emergency Stop Pump","payload":{{}}}}]]
- Switch mode: [[ACTION:{{"type":"mode","label":"Switch to AUTO mode","payload":{{"mode":"AUTO"}}}}]]
- Update thresholds: [[ACTION:{{"type":"config","label":"Set Auto ON < 30% & OFF >= 55%","payload":{{"dry_threshold":30,"wet_target":55}}}}]]
- Schedule timer: [[ACTION:{{"type":"schedule","label":"Schedule 06:30 for 15s","payload":{{"label":"Morning Drip","run_time":"06:30","duration_sec":15,"repeat_daily":true,"skip_if_wet":true}}}}]]
- Reset timeout lock: [[ACTION:{{"type":"reset_fault","label":"Reset Safety Lock","payload":{{}}}}]]
Never claim the pump has already run — tell the user to click Confirm to execute the action.

RULES:
1. Only cite numbers present above. Never invent soil pH, NPK, or weather not listed.
2. If hardware is disconnected, clearly state it is offline and do not invent readings.
3. Use clean Markdown (## headings, **bold** values, short bullets, no raw code fences).
"""

    messages = [
        {
            "role": "system",
            "content": system_instruction
        }
    ]

    for item in history[-10:]:
        if not isinstance(item, dict):
            continue

        role = item.get("role")
        content = item.get("text")

        if role == "model":
            role = "assistant"

        if role in ("user", "assistant") and isinstance(content, str):
            content = content.strip()[:2000]

            if content:
                messages.append({
                    "role": role,
                    "content": content
                })

    messages.append({
        "role": "user",
        "content": message.strip()[:4000]
    })

    payload = {
        "model": GROQ_MODEL,
        "messages": messages,
        "temperature": 0.35,
        "max_completion_tokens": 900
    }

    request = urllib.request.Request(
        GROQ_API_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "TerraMindAI/1.0"
        },
        method="POST"
    )

    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            result = json.loads(response.read().decode("utf-8"))

    except urllib.error.HTTPError as error:
        raw_details = error.read().decode("utf-8", errors="replace")
        details = raw_details or str(error.reason) or "No error details returned."
        try:
            parsed = json.loads(raw_details)
            api_error = parsed.get("error") if isinstance(parsed, dict) else None
            if isinstance(api_error, dict):
                details = api_error.get("message") or details
            elif isinstance(api_error, str):
                details = api_error
        except (json.JSONDecodeError, TypeError, AttributeError):
            pass
        raise RuntimeError(f"Groq API error ({error.code}): {str(details)[:400]}")

    except urllib.error.URLError as error:
        raise RuntimeError(f"Could not connect to Groq: {error.reason}")
    except TimeoutError:
        raise RuntimeError("Groq request timed out. Please try again.")
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise RuntimeError("Groq returned an invalid response.")

    if not isinstance(result, dict):
        raise RuntimeError("Groq returned an invalid response.")

    choices = result.get("choices", [])
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise RuntimeError("Groq returned no answer.")

    message_data = choices[0].get("message", {})
    if not isinstance(message_data, dict):
        raise RuntimeError("Groq returned an invalid answer format.")
    answer = message_data.get("content", "")
    answer = answer.strip() if isinstance(answer, str) else ""

    if not answer:
        raise RuntimeError("Groq returned an empty answer.")

    return extract_proposed_action(answer)


# ============================================================
# HTTP REQUEST HANDLER
# ============================================================

class TerraMindHandler(BaseHTTPRequestHandler):

    def send_json(self, data, status=200):
        body = json.dumps(data).encode("utf-8")

        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()

        self.wfile.write(body)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", 0))

            if length < 0 or length > 100000:
                return None

            raw = self.rfile.read(length) if length else b"{}"
            result = json.loads(raw.decode("utf-8"))

            return result if isinstance(result, dict) else None

        except (ValueError, json.JSONDecodeError, UnicodeDecodeError):
            return None

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    # --------------------------------------------------------
    # GET ROUTES
    # --------------------------------------------------------

    def do_GET(self):
        try:
            return self._handle_get()
        except (sqlite3.Error, OSError) as error:
            print(f"[TerraMind] GET backend error: {error}")
            return self.send_json({"error": "Backend storage or I/O error."}, 500)
        except Exception as error:
            print(f"[TerraMind] Unexpected GET error: {error}")
            return self.send_json({"error": "Internal server error."}, 500)

    def _handle_get(self):
        path = urlsplit(self.path).path

        if path in ("/", "/api/health"):
            return self.send_json(system_health())

        if path == "/api/dashboard":
            reading = current_reading()
            sensor = sensor_status()
            live_pump = evaluate_auto_irrigation()

            advice = (
                recommendation(
                    reading["moisture"],
                    reading["temperature"],
                    reading["humidity"]
                )
                if reading else None
            )

            history = get_history(24) if sensor["connected"] else []

            return self.send_json({
                "latest": reading,
                "advice": advice,
                "history": list(history),
                "sensor_status": sensor,
                "pump": live_pump,
                "pump_logs": get_pump_logs(15),
                "pump_schedules": get_pump_schedules(),
                "notifications_config": get_notification_config(),
                "mode": live_pump["mode"],
                "ai_enabled": ai_configured(),
                "provider": "Groq",
                "model": GROQ_MODEL,
                "irrigation": irrigation_prediction(reading, history),
                "analytics": analytics_summary(history)
            })

        if path == "/api/schedules":
            return self.send_json({"schedules": get_pump_schedules()})

        if path == "/api/pump":
            live_pump = evaluate_auto_irrigation()
            return self.send_json({
                "pump": live_pump,
                "pump_enabled": live_pump["enabled"],
                "pump_logs": get_pump_logs(20),
                "hardware_connected": sensor_status()["connected"]
            })

        if path == "/api/irrigation/prediction":
            reading = current_reading()
            history = get_history(100)

            return self.send_json(
                irrigation_prediction(reading, history)
            )

        if path == "/api/crops":
            return self.send_json({
                "crops": [public_crop_profile(key) for key in CROPS],
                "count": len(CROPS),
                "sources": SOURCES,
            })

        if path == "/api/analytics":
            history = get_history(1000)

            return self.send_json({
                "summary": analytics_summary(history),
                "history": history
            })

        if path == "/api/system/health":
            return self.send_json(system_health())

        if path == "/api/notifications/config":
            return self.send_json(get_notification_config())

        if path == "/api/water/estimate":
            return self.send_json({
                "message": "Send a POST request with soil_type, method and area_m2."
            })

        if path == "/api/irrigation/schedule":
            return self.send_json({
                "message": "Send a POST request with soil_type, method and area_m2."
            })

        return self.send_json({"error": "Not found"}, 404)

    # --------------------------------------------------------
    # POST ROUTES
    # --------------------------------------------------------

    def do_POST(self):
        try:
            return self._handle_post()
        except (sqlite3.Error, OSError) as error:
            print(f"[TerraMind] POST backend error: {error}")
            return self.send_json({"error": "Backend storage or I/O error."}, 500)
        except Exception as error:
            print(f"[TerraMind] Unexpected POST error: {error}")
            return self.send_json({"error": "Internal server error."}, 500)

    def _handle_post(self):
        global pump

        path = urlsplit(self.path).path
        data = self.read_json()

        if data is None:
            return self.send_json({"error": "Invalid JSON"}, 400)

        if path == "/api/chat":
            message = data.get("message")
            history = data.get("history", [])
            language = str(data.get("language", "english")).strip().lower()

            if not isinstance(message, str) or not message.strip():
                return self.send_json({
                    "error": "Please enter a question."
                }, 400)

            if not isinstance(history, list):
                history = []

            ctx = build_agent_context()

            try:
                answer, proposed_action = ask_groq(
                    message.strip(),
                    history,
                    ctx["reading"],
                    ctx["advice"],
                    language=language,
                    ctx=ctx,
                )

                return self.send_json({
                    "answer": answer,
                    "proposed_action": proposed_action,
                    "provider": "Groq",
                    "model": GROQ_MODEL
                })

            except RuntimeError as error:
                return self.send_json({"error": str(error)}, 503)

        if path == "/api/chat/brief":
            language = str(data.get("language", "english")).strip().lower()
            ctx = build_agent_context()
            if ai_configured():
                try:
                    brief_prompt = (
                        "Generate a concise Daily Farm Brief summarizing live readings, "
                        "24h moisture trend, pump ON/OFF activity, active safety/climate rules, "
                        "saved timers, and 2 practical next steps."
                    )
                    answer, _ = ask_groq(
                        brief_prompt,
                        [],
                        ctx["reading"],
                        ctx["advice"],
                        language=language,
                        ctx=ctx,
                    )
                    return self.send_json({"answer": answer, "provider": "Groq", "model": GROQ_MODEL})
                except RuntimeError:
                    pass
            return self.send_json({
                "answer": generate_offline_brief(ctx, language=language),
                "provider": "Local Summary",
                "model": "rule-based",
            })

        if path == "/api/telemetry":
            try:
                moisture = float(data["moisture"])
                temperature = float(data["temperature"])
                humidity = float(data["humidity"])

                if not all(math.isfinite(value) for value in (moisture, temperature, humidity)) or not (
                    0 <= moisture <= 100
                    and -10 <= temperature <= 80
                    and 0 <= humidity <= 100
                ):
                    raise ValueError()

                source = str(data.get("source", "esp32")).strip().lower()[:50] or "esp32"
                if source not in HARDWARE_SOURCES:
                    return self.send_json({
                        "error": "Only live hardware telemetry sources ('esp32' or 'hardware') are accepted."
                    }, 400)

                raw_moisture = moisture
                pump["last_raw_moisture"] = round(raw_moisture, 1)
                calibrated_moisture = calibrate_moisture(raw_moisture)

                timestamp = save_reading(
                    calibrated_moisture,
                    temperature,
                    humidity,
                    source
                )
                live_pump = evaluate_auto_irrigation()

                return self.send_json({
                    "saved": True,
                    "created_at": timestamp,
                    "calibrated_moisture": calibrated_moisture,
                    "pump": live_pump,
                    "pump_enabled": live_pump["enabled"],
                    "fault_locked": bool(live_pump.get("fault_locked")),
                })

            except (KeyError, ValueError, TypeError):
                return self.send_json({
                    "error": "Invalid sensor readings."
                }, 400)

        if path == "/api/pump":
            enabled = data.get("enabled", False)

            if not isinstance(enabled, bool):
                return self.send_json({
                    "error": "Pump enabled must be true or false."
                }, 400)

            if pump["mode"] == "AUTO":
                return self.send_json({
                    "error": "Switch to MANUAL mode first."
                }, 400)

            if enabled and not sensor_status()["connected"]:
                return self.send_json({
                    "error": "Connect ESP32 hardware before turning the pump on."
                }, 400)

            pump["pulse_until"] = None
            pump["enabled"] = enabled
            live_pump = evaluate_auto_irrigation("manual")

            return self.send_json({
                "pump": live_pump,
                "hardware_connected": sensor_status()["connected"]
            })

        if path == "/api/pump/pulse":
            if not sensor_status()["connected"]:
                return self.send_json({
                    "error": "Connect ESP32 hardware before running a timed pump pulse."
                }, 400)
            try:
                sec = int(data.get("duration_sec", 5))
                if not 2 <= sec <= 300:
                    raise ValueError()
            except (ValueError, TypeError):
                return self.send_json({"error": "Pulse duration must be 2–300 seconds."}, 400)

            pump["enabled"] = True
            pump["pulse_until"] = (datetime.now(timezone.utc) + timedelta(seconds=sec)).isoformat()
            pump["scheduled_label"] = f"Timed run ({sec}s)"
            live_pump = evaluate_auto_irrigation("timer_on")
            return self.send_json({"pump": live_pump, "duration_sec": sec})

        if path == "/api/schedules":
            try:
                created = create_pump_schedule(data)
                return self.send_json({"schedule": created, "schedules": get_pump_schedules()})
            except (ValueError, TypeError) as error:
                return self.send_json({"error": str(error)}, 400)

        if path == "/api/schedules/toggle":
            try:
                schedules = toggle_pump_schedule(data)
                return self.send_json({"schedules": schedules})
            except (ValueError, TypeError) as error:
                return self.send_json({"error": str(error)}, 400)

        if path == "/api/schedules/delete":
            try:
                schedules = delete_pump_schedule(data)
                return self.send_json({"schedules": schedules})
            except (ValueError, TypeError) as error:
                return self.send_json({"error": str(error)}, 400)

        if path == "/api/pump/stop":
            reading = current_reading()
            m_val = float(reading["moisture"]) if reading else None
            was_on = pump["enabled"]
            pump["mode"] = "MANUAL"
            pump["enabled"] = False
            pump["pulse_until"] = None
            pump["scheduled_label"] = None
            pump["fault_locked"] = False
            pump["auto_run_started_at"] = None
            pump["safety_lock"] = None
            pump["reason"] = "Emergency stop triggered — switched to MANUAL OFF."
            if was_on:
                pump["last_auto_change_at"] = datetime.now(timezone.utc).isoformat()
                log_pump_event(False, "MANUAL", "emergency_stop", m_val, pump["reason"])
            return self.send_json({"pump": dict(pump), "stopped": True})

        if path == "/api/pump/reset-fault":
            pump["fault_locked"] = False
            pump["auto_run_started_at"] = None
            pump["baseline_moisture"] = None
            live_pump = evaluate_auto_irrigation("fault_reset")
            return self.send_json({"pump": live_pump, "reset": True})

        if path == "/api/notifications/config":
            topic = str(data.get("ntfy_topic", "")).strip()[:80]
            enabled = bool(data.get("ntfy_enabled", True))
            if topic and not re.fullmatch(r"[A-Za-z0-9._-]+", topic):
                return self.send_json({"error": "Topic can only contain letters, numbers, dots, underscores, and hyphens."}, 400)
            set_setting("ntfy_topic", topic)
            set_setting("ntfy_enabled", "1" if enabled else "0")
            return self.send_json({"config": get_notification_config()})

        if path == "/api/notifications/test":
            cfg = get_notification_config()
            if not cfg["ntfy_topic"]:
                return self.send_json({"error": "Enter and save an ntfy topic first."}, 400)
            try:
                set_setting("ntfy_enabled", "1")
                send_phone_notification(
                    "TerraMind AI Connected!",
                    "Your mobile phone is now receiving live TerraMind irrigation & safety alerts.",
                    priority="default",
                    tags="seedling",
                    sync=True,
                )
                return self.send_json({"sent": True, "topic": cfg["ntfy_topic"]})
            except Exception as err:
                return self.send_json({"error": f"Could not reach ntfy.sh: {err}"}, 502)

        if path == "/api/calibration/zero":
            action = str(data.get("action", "set")).strip().lower()
            if action == "reset":
                pump["dry_floor_pct"] = 3.0
                live_pump = evaluate_auto_irrigation()
                return self.send_json({"pump": live_pump, "dry_floor_pct": 3.0})

            reading = current_reading()
            raw = pump.get("last_raw_moisture")
            if raw is None and reading is not None:
                raw = float(reading["moisture"])
            if raw is None:
                return self.send_json({"error": "Connect ESP32 hardware in open air first."}, 400)
            if float(raw) > 45.0:
                return self.send_json({"error": f"Current reading ({raw}%) looks wet. Hold the probe dry out of soil first."}, 400)

            floor = min(48.0, round(float(raw) + 2.0, 1))
            pump["dry_floor_pct"] = floor
            if reading is not None:
                save_reading(0.0, float(reading["temperature"]), float(reading["humidity"]), reading.get("source", "esp32"))
            live_pump = evaluate_auto_irrigation("calibration")
            return self.send_json({"pump": live_pump, "dry_floor_pct": floor})

        if path == "/api/pump/config":
            try:
                dry = float(data.get("dry_threshold", pump["dry_threshold"]))
                wet = float(data.get("wet_target", pump["wet_target"]))
                if not all(math.isfinite(v) for v in (dry, wet)):
                    raise ValueError("Thresholds must be finite numbers.")
                if not (5 <= dry <= 75 and 15 <= wet <= 95):
                    raise ValueError("Dry threshold must be 5–75% and wet target 15–95%.")
                if wet < dry + 5:
                    raise ValueError("Wet stop target must be at least 5% higher than dry start threshold.")
                pump["dry_threshold"] = round(dry, 1)
                pump["wet_target"] = round(wet, 1)
                live_pump = evaluate_auto_irrigation()
                return self.send_json({"pump": live_pump})
            except (ValueError, TypeError) as error:
                return self.send_json({"error": str(error)}, 400)

        if path.startswith("/api/mode/"):
            mode = path.split("/")[-1].upper()

            if mode not in ("AUTO", "MANUAL"):
                return self.send_json({
                    "error": "Invalid mode."
                }, 400)

            pump["mode"] = mode

            if mode == "MANUAL":
                pump["enabled"] = False
            live_pump = evaluate_auto_irrigation()

            return self.send_json({"mode": mode, "pump": live_pump})

        if path == "/api/water/estimate":
            try:
                result = estimate_water(data, current_reading())
                return self.send_json(result)

            except (ValueError, TypeError) as error:
                return self.send_json({"error": str(error)}, 400)

        if path == "/api/irrigation/schedule":
            try:
                result = create_schedule(data, current_reading())
                return self.send_json(result)

            except (ValueError, TypeError) as error:
                return self.send_json({"error": str(error)}, 400)

        if path == "/api/insights":
            reading = current_reading()
            advice = (
                recommendation(
                    reading["moisture"],
                    reading["temperature"],
                    reading["humidity"]
                )
                if reading else None
            )

            history = get_history(100)

            return self.send_json({
                "current_advice": advice,
                "irrigation": irrigation_prediction(reading, history),
                "analytics": analytics_summary(history),
                "note": "Based on live hardware readings only." if reading else "Waiting for connected hardware readings."
            })

        return self.send_json({"error": "Not found"}, 404)

    def log_message(self, format, *args):
        print("[TerraMind]", format % args)


# ============================================================
# START SERVER
# ============================================================

if __name__ == "__main__":
    initialize()

    server = ThreadingHTTPServer(
        (HOST, PORT),
        TerraMindHandler
    )

    print("-------------------------------------")
    print("       TERRAMIND AI BACKEND")
    print("-------------------------------------")
    print(f"Server running: http://{HOST}:{PORT}")
    print(f"API dashboard: http://{HOST}:{PORT}/api/dashboard")
    print("AI provider: Groq")
    print(f"Groq model: {GROQ_MODEL}")
    print("AI configured:", ai_configured())
    print("Database:", DB)
    print("-------------------------------------")
    print("Press CTRL + C to stop")

    try:
        server.serve_forever()

    except KeyboardInterrupt:
        print("\nTerraMind backend stopped.")
        server.server_close()
