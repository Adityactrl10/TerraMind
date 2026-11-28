import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import main


class TerraMindTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        main.DB = Path(self.tmpdir.name) / "test_terramind.db"
        main.initialize()
        main.pump.update({
            "enabled": False,
            "mode": "AUTO",
            "dry_threshold": 35.0,
            "effective_dry_threshold": 35.0,
            "wet_target": 60.0,
            "safety_lock": "HARDWARE_OFFLINE",
            "fault_locked": False,
            "auto_run_started_at": None,
            "baseline_moisture": None,
            "pulse_until": None,
            "scheduled_label": None,
            "dry_floor_pct": 3.0,
            "last_raw_moisture": None,
        })

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_auto_hysteresis_and_climate_rules(self):
        # Humidity >= 85% holds non-critical irrigation
        main.save_reading(30.0, 28.0, 88.0, "esp32")
        p_hum = main.evaluate_auto_irrigation()
        self.assertFalse(p_hum["enabled"])

        # Heat >= 32C boosts start threshold by +5% (35% -> 40%)
        main.save_reading(37.0, 33.5, 45.0, "esp32")
        p_heat = main.evaluate_auto_irrigation()
        self.assertTrue(p_heat["enabled"])
        self.assertEqual(p_heat["effective_dry_threshold"], 40.0)

        # Target >= 60% turns pump OFF
        main.save_reading(62.0, 28.0, 50.0, "esp32")
        p_off = main.evaluate_auto_irrigation()
        self.assertFalse(p_off["enabled"])

    def test_probe_out_zero_and_safety_timeout(self):
        main.save_reading(0.0, 27.0, 50.0, "esp32")
        p_fault = main.evaluate_auto_irrigation()
        self.assertFalse(p_fault["enabled"])
        self.assertEqual(p_fault["safety_lock"], "PROBE_FAULT")

        main.save_reading(25.0, 27.0, 50.0, "esp32")
        main.evaluate_auto_irrigation()
        main.pump["auto_run_started_at"] = (datetime.now(timezone.utc) - timedelta(seconds=65)).isoformat()
        main.pump["baseline_moisture"] = 25.0
        p_to = main.evaluate_auto_irrigation()
        self.assertFalse(p_to["enabled"])
        self.assertTrue(p_to["fault_locked"])
        self.assertEqual(p_to["safety_lock"], "PUMP_TIMEOUT")

    def test_timed_schedule_and_water_solver(self):
        hhmm = datetime.now().strftime("%H:%M")
        main.create_pump_schedule({
            "label": "Morning Drip",
            "run_time": hhmm,
            "duration_sec": 15,
            "repeat_daily": True,
            "skip_if_wet": True,
        })
        main.save_reading(42.0, 28.0, 52.0, "esp32")
        p_sched = main.evaluate_auto_irrigation()
        self.assertTrue(p_sched["enabled"])
        self.assertIn("Morning Drip", p_sched["reason"])

        water = main.estimate_water({
            "soil_type": "potting",
            "method": "drip",
            "area_m2": 0.15,
            "root_depth_cm": 18,
            "target_moisture": 60,
            "pump_flow_lpm": 1.5,
            "tank_litres": 5.0,
        }, main.current_reading())
        self.assertGreater(water["gross_ml_needed"], 0)
        self.assertTrue(water["tank_sufficient"])

    def test_ai_action_extraction(self):
        _, act = main.extract_proposed_action(
            'Running pulse.\n[[ACTION:{"type":"pulse","label":"Run 10s","payload":{"duration_sec":10}}]]'
        )
        self.assertIsNotNone(act)
        self.assertEqual(act["endpoint"], "/api/pump/pulse")
        self.assertEqual(act["payload"]["duration_sec"], 10)


if __name__ == "__main__":
    unittest.main()
