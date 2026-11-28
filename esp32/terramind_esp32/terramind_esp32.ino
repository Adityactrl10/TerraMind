#include <WiFi.h>
#include <HTTPClient.h>
#include "DHT.h"

// Flip to true ONLY if you wire a 0.96" SSD1306 I2C OLED (SDA=21, SCL=22)
// and install "Adafruit SSD1306" + "Adafruit GFX Library"
#define USE_OLED false
#if USE_OLED
  #include <Wire.h>
  #include <Adafruit_GFX.h>
  #include <Adafruit_SSD1306.h>
  Adafruit_SSD1306 display(128, 64, &Wire, -1);
#endif

// =====================================
// TERRAMIND - ESP32 CONFIGURATION
// =====================================

const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
// Replace with your laptop/server local IPv4 address (start backend with TERRAMIND_HOST=0.0.0.0)
const char* SERVER_URL    = "http://192.168.1.100:8000/api/telemetry";

#define DHT_PIN    4
#define DHT_TYPE   DHT11
#define SOIL_PIN   34
#define BUZZER_PIN 25
#define RELAY_PIN  26

// =====================================
// CALIBRATION & SAFETY LIMITS
// =====================================

#define DRY_RAW 3200
#define WET_RAW 1800
#define PROBE_FAULT_FLOOR 2

float dryThreshold = 35.0;
float wetThreshold = 60.0;

#define RELAY_ON   HIGH
#define RELAY_OFF  LOW
#define BUZZER_ON  LOW
#define BUZZER_OFF HIGH

const unsigned long PUMP_PULSE_MS      = 5000;   // 5s watering pulse
const unsigned long PUMP_COOLDOWN_MS   = 15000;  // 15s soak cooldown
const unsigned long SAFETY_TIMEOUT_MS  = 60000;  // 60s cumulative run without +3% rise -> FAULT LOCK
const unsigned long MANUAL_MAX_RUN_MS  = 30000;
const unsigned long SENSOR_INTERVAL_MS = 2500;
const unsigned long UPLOAD_INTERVAL_MS = 5000;
const unsigned long BACKEND_TIMEOUT_MS = 20000;

DHT dht(DHT_PIN, DHT_TYPE);

bool pumpRunning        = false;
bool hasPumpedOnce      = false;
bool backendOnline      = false;
bool backendPumpEnabled = false;
bool faultLocked        = false;
bool localSoilIsDry     = false;
String controlMode      = "AUTO";

unsigned long pumpStartTime      = 0;
unsigned long lastPumpStopTime   = 0;
unsigned long cumulativePumpOnMs = 0;
unsigned long lastSensorTime     = 0;
unsigned long lastUploadTime     = 0;
unsigned long lastBackendOkMs    = 0;
int baselineMoisture             = 0;

float temperature = 0.0;
float humidity    = 0.0;
int soilRaw       = 0;
int soilMoisture  = 0;

// =====================================
// BUZZER PATTERNS & DISPLAY
// =====================================

void beepStart() {
  digitalWrite(BUZZER_PIN, BUZZER_ON);
  delay(150);
  digitalWrite(BUZZER_PIN, BUZZER_OFF);
}

void beepFaultTriple() {
  for (int i = 0; i < 3; i++) {
    digitalWrite(BUZZER_PIN, BUZZER_ON);
    delay(120);
    digitalWrite(BUZZER_PIN, BUZZER_OFF);
    delay(120);
  }
}

void setPump(bool on) {
  if (on && !pumpRunning) {
    digitalWrite(RELAY_PIN, RELAY_ON);
    pumpRunning = true;
    beepStart();
  } else if (!on && pumpRunning) {
    digitalWrite(RELAY_PIN, RELAY_OFF);
    pumpRunning = false;
  } else if (!on) {
    digitalWrite(RELAY_PIN, RELAY_OFF);
  }
}

void updateDisplay() {
#if USE_OLED
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.printf("TerraMind [%s]", faultLocked ? "FAULT" : controlMode.c_str());
  display.setCursor(0, 14);
  display.printf("Moist: %d%% (Raw %d)", soilMoisture, soilRaw);
  display.setCursor(0, 28);
  display.printf("Temp : %.1f C", temperature);
  display.setCursor(0, 40);
  display.printf("Hum  : %.1f%%", humidity);
  display.setCursor(0, 54);
  display.printf("Pump : %s | %s", pumpRunning ? "ON" : "OFF", backendOnline ? "WEB" : "OFFLINE");
  display.display();
#endif
}

// =====================================
// JSON HELPERS & WIFI
// =====================================

float extractJsonFloat(const String& body, const String& key, float fallback) {
  String pattern = "\"" + key + "\":";
  int idx = body.indexOf(pattern);
  if (idx < 0) return fallback;
  int start = idx + pattern.length();
  while (start < (int)body.length() && body[start] == ' ') start++;
  int end = start;
  while (end < (int)body.length() && ((body[end] >= '0' && body[end] <= '9') || body[end] == '.' || body[end] == '-')) end++;
  return (end > start) ? body.substring(start, end).toFloat() : fallback;
}

void parseBackendResponse(const String& body) {
  if (body.indexOf("\"saved\":true") < 0 && body.indexOf("\"saved\": true") < 0) return;
  backendOnline = true;
  lastBackendOkMs = millis();

  if (body.indexOf("\"mode\":\"MANUAL\"") >= 0 || body.indexOf("\"mode\": \"MANUAL\"") >= 0) controlMode = "MANUAL";
  else if (body.indexOf("\"mode\":\"AUTO\"") >= 0 || body.indexOf("\"mode\": \"AUTO\"") >= 0) controlMode = "AUTO";

  backendPumpEnabled = (body.indexOf("\"pump_enabled\":true") >= 0 || body.indexOf("\"pump_enabled\": true") >= 0);

  bool remoteFault = (body.indexOf("\"fault_locked\":true") >= 0 || body.indexOf("\"fault_locked\": true") >= 0);
  if (remoteFault && !faultLocked) {
    faultLocked = true;
    setPump(false);
    beepFaultTriple();
  } else if (!remoteFault && faultLocked && body.indexOf("\"fault_locked\":false") >= 0) {
    faultLocked = false;
    cumulativePumpOnMs = 0;
  }

  float dryVal = extractJsonFloat(body, "dry_threshold", dryThreshold);
  float wetVal = extractJsonFloat(body, "wet_target", wetThreshold);
  if (dryVal >= 5.0 && wetVal >= dryVal + 5.0 && wetVal <= 95.0) {
    dryThreshold = dryVal;
    wetThreshold = wetVal;
  }
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.print("\nConnecting to WiFi");
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  for (int i = 0; i < 20 && WiFi.status() != WL_CONNECTED; i++) {
    delay(500);
    Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? "\nWiFi Connected: " + WiFi.localIP().toString() : "\nWiFi failed (offline mode).");
}

// =====================================
// SENSORS & SAFETY PUMP LOGIC
// =====================================

void readSensors() {
  long sum = 0;
  for (int i = 0; i < 10; i++) {
    sum += analogRead(SOIL_PIN);
    delay(10);
  }
  soilRaw = (int)(sum / 10);
  soilMoisture = constrain(map(soilRaw, DRY_RAW, WET_RAW, 0, 100), 0, 100);
  if (soilMoisture <= 3) soilMoisture = 0;

  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (!isnan(t)) temperature = constrain(t, -10.0, 80.0);
  if (!isnan(h)) humidity    = constrain(h, 0.0, 100.0);

  if (soilMoisture >= baselineMoisture + 3 || soilMoisture >= wetThreshold) {
    cumulativePumpOnMs = 0;
    baselineMoisture = soilMoisture;
  }

  Serial.println("\n===== TERRAMIND SENSOR DATA =====");
  Serial.printf("Mode: %s | Web: %s | FaultLock: %s\n",
                controlMode.c_str(), backendOnline ? "ONLINE" : "OFFLINE", faultLocked ? "YES" : "NO");
  Serial.printf("Soil Raw: %d | Moisture: %d%% | Temp: %.1fC | Hum: %.1f%%\n",
                soilRaw, soilMoisture, temperature, humidity);
  Serial.printf("Pump: %s | Cumulative Auto Run: %lu ms\n", pumpRunning ? "ON" : "OFF", cumulativePumpOnMs);
  Serial.println("=================================");
  updateDisplay();
}

void controlPump() {
  unsigned long now = millis();
  if (backendOnline && (now - lastBackendOkMs > BACKEND_TIMEOUT_MS)) backendOnline = false;

  if (faultLocked) {
    setPump(false);
    return;
  }

  if (controlMode == "AUTO" && soilMoisture <= PROBE_FAULT_FLOOR) {
    if (pumpRunning) {
      setPump(false);
      beepFaultTriple();
      Serial.println("FAULT: Soil probe <= 2% (triple beep).");
    }
    return;
  }

  if (backendOnline && controlMode == "MANUAL") {
    if (backendPumpEnabled) {
      if (!pumpRunning) {
        pumpStartTime = now;
        setPump(true);
      } else if (now - pumpStartTime >= MANUAL_MAX_RUN_MS) {
        setPump(false);
        backendPumpEnabled = false;
        Serial.println("MANUAL 30s SAFETY CAP - PUMP OFF");
      }
    } else if (pumpRunning) {
      setPump(false);
    }
    return;
  }

  // AUTO pulsed watering + 60s cumulative safety timeout
  if (pumpRunning) {
    if (now - pumpStartTime >= PUMP_PULSE_MS) {
      cumulativePumpOnMs += (now - pumpStartTime);
      setPump(false);
      hasPumpedOnce = true;
      lastPumpStopTime = now;
      if (cumulativePumpOnMs >= SAFETY_TIMEOUT_MS && soilMoisture < wetThreshold) {
        faultLocked = true;
        beepFaultTriple();
        Serial.println("SAFETY TIMEOUT (60s): Tank empty or pipe fault! Pump locked OFF.");
      } else {
        Serial.println("AUTO PULSE COMPLETE - COOLDOWN");
      }
    }
    return;
  }

  if (hasPumpedOnce && (now - lastPumpStopTime < PUMP_COOLDOWN_MS)) return;

  bool shouldWater = false;
  if (backendOnline) {
    shouldWater = backendPumpEnabled && (soilMoisture > PROBE_FAULT_FLOOR);
  } else {
    float effDry = (temperature >= 32.0) ? min(wetThreshold - 5.0f, dryThreshold + 5.0f) : dryThreshold;
    if (soilMoisture >= wetThreshold) localSoilIsDry = false;
    if (humidity >= 85.0 && soilMoisture >= 22) localSoilIsDry = false;
    else if (soilMoisture < effDry && soilMoisture > PROBE_FAULT_FLOOR) localSoilIsDry = true;
    shouldWater = localSoilIsDry;
  }

  if (shouldWater) {
    if (cumulativePumpOnMs == 0) baselineMoisture = soilMoisture;
    pumpStartTime = now;
    setPump(true);
    Serial.println("AUTO PUMP ON (5s PULSE)");
  }
}

void sendTelemetry() {
  if (WiFi.status() != WL_CONNECTED) { backendOnline = false; return; }
  HTTPClient http;
  http.setTimeout(5000);
  http.begin(SERVER_URL);
  http.addHeader("Content-Type", "application/json");

  String jsonData = "{\"moisture\":" + String(soilMoisture) +
                    ",\"temperature\":" + String(temperature, 1) +
                    ",\"humidity\":" + String(humidity, 1) +
                    ",\"source\":\"esp32\"}";

  int code = http.POST(jsonData);
  Serial.printf("Backend response: %d\n", code);
  if (code == 200) {
    String resp = http.getString();
    Serial.println(resp);
    parseBackendResponse(resp);
  } else {
    backendOnline = false;
  }
  http.end();
}

void setup() {
  Serial.begin(115200);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(RELAY_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, BUZZER_OFF);
  digitalWrite(RELAY_PIN, RELAY_OFF);
  analogReadResolution(12);
  dht.begin();
#if USE_OLED
  if (display.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    display.clearDisplay();
    display.display();
  }
#endif
  delay(2000);
  connectWiFi();
  readSensors();
}

void loop() {
  unsigned long now = millis();
  if (WiFi.status() != WL_CONNECTED) connectWiFi();
  if (now - lastSensorTime >= SENSOR_INTERVAL_MS) { lastSensorTime = now; readSensors(); }
  controlPump();
  if (now - lastUploadTime >= UPLOAD_INTERVAL_MS) { lastUploadTime = now; sendTelemetry(); }
}
