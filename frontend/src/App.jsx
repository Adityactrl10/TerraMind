
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, Sprout, Droplets, Thermometer, CloudSun, Bell, Settings,
  LayoutDashboard, BrainCircuit, Leaf, History, ChevronDown, RefreshCw,
  Send, Menu, X, CheckCircle2, AlertTriangle, Info, Wind, Sun, Clock3,
  Wifi, WifiOff, Gauge, Power, Download, BarChart3, Droplet, Zap,
  CalendarDays, ShieldCheck, Server, TrendingUp,
  TrendingDown, ClipboardList, ArrowRight, LoaderCircle, Search,
  Mic, MicOff, Volume2, VolumeX, Sparkles
} from 'lucide-react'

import {
  Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis,
  YAxis, BarChart, Bar, Line, LineChart, Legend
} from 'recharts'

const defaultApiBase = typeof window !== 'undefined'
  ? `${window.location.protocol}//${window.location.hostname}:8000`
  : 'http://127.0.0.1:8000'
const API = (import.meta.env.VITE_API_BASE_URL || defaultApiBase).replace(/\/$/, '')

async function readApiResponse(response) {
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error('The backend returned an invalid response. Check that the correct backend is running.')
  }

  if (!response.ok) {
    throw new Error(result?.error || `Request failed (${response.status}).`)
  }

  return result
}

function readPreferences() {
  const defaults = { notifications: true, theme: 'system' }
  try {
    const saved = JSON.parse(window.localStorage.getItem('terramind.preferences') || '{}')
    return {
      notifications: typeof saved.notifications === 'boolean' ? saved.notifications : defaults.notifications,
      theme: ['light', 'dark', 'system'].includes(saved.theme) ? saved.theme : defaults.theme
    }
  } catch {
    return defaults
  }
}

const initialData = {
  latest: null,
  advice: null,
  history: [],
  pump: { enabled: false, mode: 'AUTO' },
  mode: 'AUTO',
  sensor_status: { mode: 'disconnected', label: 'WAITING FOR HARDWARE', connected: false, message: 'Connect ESP32 hardware to view live sensor telemetry.' },
  ai_enabled: false
}

const navGroups = [
  {
    label: 'WORKSPACE',
    items: [
      { name: 'Overview', icon: LayoutDashboard },
      { name: 'Soil Intelligence', icon: Sprout },
      { name: 'AI Farming Agent', icon: BrainCircuit }
    ]
  },
  {
    label: 'SMART FARMING',
    items: [
      { name: 'Water Estimation', icon: Droplets },
      { name: 'Irrigation Planner', icon: CalendarDays },
      { name: 'Irrigation Control', icon: Power }
    ]
  },
  {
    label: 'MONITORING',
    items: [
      { name: 'Analytics', icon: History },
      { name: 'AI Insights', icon: Zap },
      { name: 'System Health', icon: ShieldCheck }
    ]
  }
]

const soilOptions = [
  { value: 'loamy', label: 'Loamy / Garden Soil' },
  { value: 'sandy', label: 'Sandy Soil (Fast Draining)' },
  { value: 'clay', label: 'Clay Soil (Slow Absorption)' },
  { value: 'potting', label: 'Potting Mix / Coco-Coir' }
]

const methodOptions = [
  { value: 'drip', label: 'Drip Irrigation (90% eff.)' },
  { value: 'sprinkler', label: 'Sprinkler / Mist (75% eff.)' },
  { value: 'flood', label: 'Flood / Hand Hose (60% eff.)' }
]

const rainOptions = [
  { value: 'none', label: 'Clear / Sunny (No Rain)' },
  { value: 'cloudy', label: 'Cloudy / Mild' },
  { value: 'rain', label: 'Rain Expected (Skip Watering)' }
]

const windowOptions = [
  { value: 'morning', label: 'Early Morning (6:00–8:30 AM)' },
  { value: 'evening', label: 'Evening (5:30–7:30 PM)' },
  { value: 'split', label: 'Split Morning + Evening' }
]

const fmtTime = value => {
  if (!value) return '--'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '--'
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const fmtDate = value => {
  if (!value) return 'Not available'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Not available'
    : date.toLocaleString([], {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit'
      })
}

const number = (value, digits = 1) => {
  const result = Number(value)
  return Number.isFinite(result) ? result.toFixed(digits) : '--'
}

function Panel({ children, className = '' }) {
  return <section className={`panel ${className}`}>{children}</section>
}

function SectionTitle({ title, subtitle, action }) {
  return (
    <div className="section-heading">
      <div>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      {action}
    </div>
  )
}

function MetricCard({ icon: Icon, label, value, unit, sub, tone = 'green', status = 'OFFLINE', extra = null }) {
  return (
    <article className="metric-card">
      <div className="metric-top">
        <span className={`metric-icon ${tone}`}><Icon size={19} /></span>
        <span className={`metric-trend ${status === 'LIVE' || status.startsWith('LAST ') ? 'metric-live' : ''}`}>{status}</span>
      </div>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}<small>{unit}</small></div>
      <div className="metric-sub">{sub}</div>
      {extra}
    </article>
  )
}

function EmptyState({ icon: Icon = Info, title, text }) {
  return (
    <div className="empty-state">
      <Icon size={28} />
      <b>{title}</b>
      <p>{text}</p>
    </div>
  )
}

function LiveClock({ compact = false }) {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(id)
  }, [])

  const timeStr = now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
  const dateStr = now.toLocaleDateString([], {
    weekday: 'short',
    day: '2-digit',
    month: 'short'
  })

  return (
    <div
      className="live-clock"
      title={now.toLocaleString()}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: compact ? '4px 9px' : '5px 10px',
        borderRadius: 999,
        border: '1px solid var(--border)',
        background: 'var(--background)',
        fontSize: 11,
        fontWeight: 700,
        whiteSpace: 'nowrap',
        fontVariantNumeric: 'tabular-nums'
      }}
    >
      <Clock3 size={13} />
      {!compact && <span style={{ color: 'var(--muted)', fontWeight: 600 }}>{dateStr}</span>}
      <span>{timeStr}</span>
    </div>
  )
}
function renderInlineMarkdown(text) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g)

  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }

    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={index}>{part.slice(1, -1)}</code>
    }

    return <React.Fragment key={index}>{part}</React.Fragment>
  })
}

function MarkdownMessage({ text }) {
  const lines = String(text || '').replace(/\r/g, '').split('\n')
  const blocks = []
  let i = 0

  let orderedListCounter = 0

  const isTableRow = line => line.trim().startsWith('|') && line.trim().endsWith('|')
  const isTableDivider = line =>
    isTableRow(line) && /^\|[\s:|-]+\|$/.test(line.trim())

  const cells = line =>
    line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())

  while (i < lines.length) {
    const line = lines[i].trim()

    if (!line) {
      i++
      continue
    }

    // Markdown table
    if (
      isTableRow(line) &&
      i + 1 < lines.length &&
      isTableDivider(lines[i + 1].trim())
    ) {
      const headers = cells(line)
      i += 2
      const rows = []

      while (i < lines.length && isTableRow(lines[i].trim())) {
        rows.push(cells(lines[i]))
        i++
      }

      blocks.push(
        <div className="chat-table-wrap" key={`table-${i}`}>
          <table className="chat-table">
            <thead>
              <tr>{headers.map((cell, index) => (
                <th key={index}>{renderInlineMarkdown(cell)}</th>
              ))}</tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {headers.map((_, colIndex) => (
                    <td key={colIndex}>
                      {renderInlineMarkdown(row[colIndex] || '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    // Headings
    const heading = line.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      orderedListCounter = 0
      const HeadingTag = heading[1].length === 1 ? 'h3' : 'h4'
      blocks.push(
        <HeadingTag className="chat-md-heading" key={`heading-${i}`}>
          {renderInlineMarkdown(heading[2])}
        </HeadingTag>
      )
      i++
      continue
    }

    // Ordered and unordered lists
    const ordered = line.match(/^\d+[.)]\s+(.+)$/)
    const unordered = line.match(/^[-*•]\s+(.+)$/)

    if (ordered || unordered) {
      const isOrdered = Boolean(ordered)
      const items = []

      while (i < lines.length) {
        const current = lines[i].trim()
        const match = isOrdered
          ? current.match(/^(\d+)[.)]\s+(.+)$/)
          : current.match(/^[-*•]\s+(.+)$/)

        if (!match) break

        if (isOrdered) {
          const suppliedNumber = Number(match[1])
          const displayNumber = suppliedNumber === 1 && orderedListCounter > 0
            ? orderedListCounter + 1
            : suppliedNumber
          orderedListCounter = displayNumber
          items.push({ text: match[2], number: displayNumber })
        } else {
          items.push({ text: match[1] })
        }
        i++
      }

      const ListTag = isOrdered ? 'ol' : 'ul'
      const listStart = isOrdered ? items[0]?.number : undefined

      blocks.push(
        <ListTag className="chat-md-list" start={listStart} key={`list-${i}`}>
          {items.map((item, index) => (
            <li key={index}>{renderInlineMarkdown(item.text)}</li>
          ))}
        </ListTag>
      )
      continue
    }

    // Normal paragraph
    const paragraph = [line]
    i++

    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^#{1,3}\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim()) &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !isTableRow(lines[i].trim())
    ) {
      paragraph.push(lines[i].trim())
      i++
    }

    blocks.push(
      <p className="chat-md-paragraph" key={`paragraph-${i}`}>
        {renderInlineMarkdown(paragraph.join(' '))}
      </p>
    )
  }

  return <div className="chat-markdown">{blocks}</div>
}

function App() {
  const [data, setData] = useState(initialData)
  const [online, setOnline] = useState(false)
  const [busy, setBusy] = useState(false)
  const [chatBusy, setChatBusy] = useState(false)
  const [tab, setTab] = useState('Overview')
  const [avgWindow, setAvgWindow] = useState(24)
  const [mode, setMode] = useState('AUTO')
  const [mobileOpen, setMobileOpen] = useState(false)
  const [farmMenuOpen, setFarmMenuOpen] = useState(false)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [projectInfoOpen, setProjectInfoOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [savedPreferences] = useState(readPreferences)
  const [notifications, setNotifications] = useState(savedPreferences.notifications)
  const [theme, setTheme] = useState(savedPreferences.theme)
  const [toast, setToast] = useState('')
  const [question, setQuestion] = useState('')
  const [agentLang, setAgentLang] = useState('english')
  const [autoSpeak, setAutoSpeak] = useState(false)
  const [listening, setListening] = useState(false)
  const recognitionRef = useRef(null)
  const [messages, setMessages] = useState([
    {
      from: 'ai',
      text: 'Hello! I’m TerraMind AI. Ask me about live soil trends, pump logs, faults, or tell me to run/schedule watering.'
    }
  ])

  const [waterSoil, setWaterSoil] = useState('loamy')
  const [waterMethod, setWaterMethod] = useState('drip')
  const [waterArea, setWaterArea] = useState('25')
  const [rootDepthCm, setRootDepthCm] = useState('20')
  const [waterTarget, setWaterTarget] = useState('60')
  const [pumpFlowLpm, setPumpFlowLpm] = useState('2.0')
  const [waterTankLitres, setWaterTankLitres] = useState('20')
  const [waterRainToday, setWaterRainToday] = useState(false)
  const [cupTestMl, setCupTestMl] = useState('')
  const [manualMoistureInput, setManualMoistureInput] = useState('32')
  const [waterResult, setWaterResult] = useState(null)

  const [scheduleSoil, setScheduleSoil] = useState('loamy')
  const [scheduleMethod, setScheduleMethod] = useState('drip')
  const [scheduleArea, setScheduleArea] = useState('25')
  const [scheduleTankLitres, setScheduleTankLitres] = useState('50')
  const [scheduleRain, setScheduleRain] = useState('none')
  const [scheduleWindow, setScheduleWindow] = useState('morning')
  const [scheduleFlowLpm, setScheduleFlowLpm] = useState('2.0')
  const [scheduleManualMoisture, setScheduleManualMoisture] = useState('32')
  const [scheduleResult, setScheduleResult] = useState(null)

  const [schedLabel, setSchedLabel] = useState('Morning Drip')
  const [schedTime, setSchedTime] = useState('06:30')
  const [schedDuration, setSchedDuration] = useState('15')
  const [schedRepeatDaily, setSchedRepeatDaily] = useState(true)
  const [schedSkipIfWet, setSchedSkipIfWet] = useState(true)

  const [dryThreshold, setDryThreshold] = useState('35')
  const [wetTarget, setWetTarget] = useState('60')
  const [thresholdsEdited, setThresholdsEdited] = useState(false)

  const [insights, setInsights] = useState(null)
  const [health, setHealth] = useState(null)
  const [analytics, setAnalytics] = useState(null)
  const [ntfyTopic, setNtfyTopic] = useState('')
  const [ntfyEnabled, setNtfyEnabled] = useState(true)
  const [ntfyEdited, setNtfyEdited] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [notificationsSeen, setNotificationsSeen] = useState(false)
  const headerRef = useRef(null)
  const sidebarRef = useRef(null)
  const toastTimerRef = useRef(null)
  const loadInFlightRef = useRef(false)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    const handleKeyDown = event => {
      if (event.key !== 'Escape') return
      setSearchOpen(false)
      setNotificationsOpen(false)
      setFarmMenuOpen(false)
      setProfileMenuOpen(false)
      setMobileOpen(false)
      setSettingsOpen(false)
      setProjectInfoOpen(false)
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [])

  useEffect(() => {
    const handlePointerDown = event => {
      if (headerRef.current && !headerRef.current.contains(event.target)) {
        setSearchOpen(false)
        setNotificationsOpen(false)
      }
      if (sidebarRef.current && !sidebarRef.current.contains(event.target)) {
        setFarmMenuOpen(false)
        setProfileMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [])

  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
  }, [])

  const notify = useCallback(message => {
    setToast(message)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      setToast('')
      toastTimerRef.current = null
    }, 3000)
  }, [])

  const load = useCallback(async () => {
    if (loadInFlightRef.current) return
    loadInFlightRef.current = true
    try {
      const response = await fetch(`${API}/api/dashboard`)
      if (!response.ok) throw new Error('Dashboard request failed')

      const result = await readApiResponse(response)
      setData(result)
      setMode(result.mode || 'AUTO')
      if (!thresholdsEdited && result.pump) {
        if (result.pump.dry_threshold != null) setDryThreshold(String(result.pump.dry_threshold))
        if (result.pump.wet_target != null) setWetTarget(String(result.pump.wet_target))
      }
      if (!ntfyEdited && result.notifications_config) {
        setNtfyTopic(result.notifications_config.ntfy_topic || '')
        setNtfyEnabled(Boolean(result.notifications_config.ntfy_enabled))
      }
      setOnline(true)
    } catch {
      setOnline(false)
    } finally {
      loadInFlightRef.current = false
    }
  }, [])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, 2500)
    return () => window.clearInterval(timer)
  }, [load])

  const sensorIsLive = Boolean(data.sensor_status?.connected && data.latest)
  const latest = sensorIsLive ? data.latest : null
  const moisture = latest ? Number(latest.moisture) : null
  const temperature = latest ? Number(latest.temperature) : null
  const humidity = latest ? Number(latest.humidity) : null

  const advice = sensorIsLive ? data.advice : null

  useEffect(() => {
    setNotificationsSeen(false)
  }, [online, data.sensor_status?.connected, latest?.created_at, advice?.title])

  const history = sensorIsLive ? (data.history || []) : []

  const chartData = useMemo(() => {
    return history.map(row => ({
      ...row,
      time: fmtTime(row.created_at),
      moisture: Number(row.moisture),
      temperature: Number(row.temperature),
      humidity: Number(row.humidity)
    }))
  }, [history])

  const avgSlice = chartData.slice(-avgWindow)
  const average = avgSlice.length
    ? avgSlice.reduce((sum, row) => sum + row.moisture, 0) / avgSlice.length
    : moisture
  const avgMin = avgSlice.length ? Math.min(...avgSlice.map(r => r.moisture)) : moisture
  const avgMax = avgSlice.length ? Math.max(...avgSlice.map(r => r.moisture)) : moisture
  const avgSpanLabel = useMemo(() => {
    if (avgSlice.length <= 1) return 'latest reading'
    const t0 = new Date(avgSlice[0].created_at).getTime()
    const t1 = new Date(avgSlice[avgSlice.length - 1].created_at).getTime()
    const mins = Math.max(0, Math.round((t1 - t0) / 60000))
    if (mins < 1) return '<1 min'
    if (mins < 60) return `${mins} min`
    return `${(mins / 60).toFixed(1)} hr`
  }, [avgSlice])

  const lastUpdated = latest ? fmtDate(latest.created_at) : 'Waiting for hardware'

  async function post(path, body = {}) {
    setBusy(true)
    try {
      const response = await fetch(`${API}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })

      const result = await readApiResponse(response)

      await load()
      return result
    } catch (error) {
      notify(error.message || 'Backend request failed.')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function get(path) {
    const response = await fetch(`${API}${path}`)
    return readApiResponse(response)
  }

  const setPump = async enabled => {
    if (mode === 'AUTO') {
      notify('Switch to Manual mode before using the pump toggle.')
      return
    }

    const result = await post('/api/pump', { enabled })
    if (result) notify(`Pump switched ${enabled ? 'ON' : 'OFF'}.`)
  }

  const setControlMode = async next => {
    const result = await post(`/api/mode/${next.toLowerCase()}`)
    if (result) {
      setMode(next)
      notify(`${next} control selected.`)
    }
  }

  const saveAutoThresholds = async (overrideDry, overrideWet) => {
    const nextDry = overrideDry ?? Number(dryThreshold)
    const nextWet = overrideWet ?? Number(wetTarget)
    const result = await post('/api/pump/config', {
      dry_threshold: nextDry,
      wet_target: nextWet
    })
    if (result) {
      setDryThreshold(String(nextDry))
      setWetTarget(String(nextWet))
      setThresholdsEdited(false)
      notify(`Auto-irrigation band saved (${nextDry}% – ${nextWet}%).`)
    }
  }

  const runPumpPulse = async (seconds = 5) => {
    const result = await post('/api/pump/pulse', { duration_sec: seconds })
    if (result) {
      notify(`Pump ON for ${seconds}s (will auto-stop after ${seconds}s).`)
    }
  }

  const saveTimedSchedule = async () => {
    const result = await post('/api/schedules', {
      label: schedLabel,
      run_time: schedTime,
      duration_sec: Number(schedDuration),
      repeat_daily: schedRepeatDaily,
      skip_if_wet: schedSkipIfWet
    })
    if (result) {
      notify(`Scheduled '${result.schedule.label}' at ${result.schedule.run_time} for ${result.schedule.duration_sec}s.`)
    }
  }

  const toggleTimedSchedule = async (id, enabled) => {
    const result = await post('/api/schedules/toggle', { id, enabled })
    if (result) notify(enabled ? 'Schedule enabled.' : 'Schedule paused.')
  }

  const deleteTimedSchedule = async id => {
    const result = await post('/api/schedules/delete', { id })
    if (result) notify('Schedule removed.')
  }

  const emergencyStopPump = async () => {
    const result = await post('/api/pump/stop', {})
    if (result) {
      setMode('MANUAL')
      notify('Emergency stop: pump switched OFF in MANUAL mode.')
    }
  }

  const resetPumpFault = async () => {
    const result = await post('/api/pump/reset-fault', {})
    if (result) {
      notify('Safety timeout lock cleared.')
    }
  }

  const calibrateDryZero = async (action = 'set') => {
    const result = await post('/api/calibration/zero', { action })
    if (result) {
      notify(
        action === 'reset'
          ? '0% dry-air calibration reset to default (3%).'
          : `Out-of-soil 0% calibrated (snaps ≤ ${result.dry_floor_pct}% raw to 0%).`
      )
    }
  }

  const savePhoneAlerts = async () => {
    const result = await post('/api/notifications/config', {
      ntfy_topic: ntfyTopic,
      ntfy_enabled: ntfyEnabled
    })
    if (result) {
      setNtfyEdited(false)
      notify(ntfyTopic ? `Phone alerts linked to topic: ${ntfyTopic}` : 'Phone alerts cleared.')
    }
  }

  const sendTestPhoneAlert = async () => {
    await savePhoneAlerts()
    const result = await post('/api/notifications/test', {})
    if (result?.sent) {
      notify(`Test push notification sent to phone (${result.topic})!`)
    }
  }

  function speakText(text) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      notify('Speech playback is not supported in this browser.')
      return
    }
    window.speechSynthesis.cancel()
    const clean = String(text || '')
      .replace(/[#*`_~>-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!clean) return
    const utterance = new SpeechSynthesisUtterance(clean)
    utterance.lang = agentLang === 'hindi' ? 'hi-IN' : 'en-IN'
    utterance.rate = 1.0
    window.speechSynthesis.speak(utterance)
  }

  function toggleVoiceInput() {
    if (typeof window === 'undefined') return
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRec) {
      notify('Voice input requires Chrome or Edge.')
      return
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop()
      setListening(false)
      return
    }
    const rec = new SpeechRec()
    rec.lang = agentLang === 'hindi' ? 'hi-IN' : 'en-IN'
    rec.interimResults = false
    rec.maxAlternatives = 1
    rec.onresult = event => {
      const spoken = event.results?.[0]?.[0]?.transcript || ''
      if (spoken.trim()) {
        setQuestion(spoken.trim())
        ask(spoken.trim())
      }
    }
    rec.onerror = () => setListening(false)
    rec.onend = () => setListening(false)
    recognitionRef.current = rec
    setListening(true)
    rec.start()
  }

  async function executeProposedAction(msgIndex, action) {
    if (!action || !action.endpoint) return
    const result = await post(action.endpoint, action.payload || {})
    if (result) {
      setMessages(items =>
        items.map((item, idx) =>
          idx === msgIndex ? { ...item, actionExecuted: true } : item
        )
      )
      notify(`Executed: ${action.label}`)
    }
  }

  async function generateDailyBrief() {
    if (chatBusy) return
    setMessages(items => [...items, { from: 'user', text: 'Generate Daily Farm Brief' }])
    setChatBusy(true)
    try {
      const response = await fetch(`${API}/api/chat/brief`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: agentLang })
      })
      const result = await readApiResponse(response)
      setMessages(items => [...items, { from: 'ai', text: result.answer }])
      if (autoSpeak) speakText(result.answer)
    } catch (error) {
      setMessages(items => [...items, { from: 'ai', text: `Could not build brief: ${error.message}` }])
    } finally {
      setChatBusy(false)
    }
  }

  async function ask(text = question) {
    const q = text.trim()
    if (!q || chatBusy) return

    const previousMessages = messages
    setMessages(items => [...items, { from: 'user', text: q }])
    setQuestion('')
    setChatBusy(true)

    try {
      const response = await fetch(`${API}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: q,
          language: agentLang,
          history: previousMessages
            .filter(item => item.from === 'user' || item.from === 'ai')
            .slice(-10)
            .map(item => ({
              role: item.from === 'user' ? 'user' : 'model',
              text: item.text
            }))
        })
      })

      const result = await readApiResponse(response)

      if (typeof result.answer !== 'string' || !result.answer.trim()) {
        throw new Error('The AI service returned an empty answer.')
      }
      setMessages(items => [
        ...items,
        {
          from: 'ai',
          text: result.answer,
          proposedAction: result.proposed_action || null,
          actionExecuted: false
        }
      ])
      if (autoSpeak) speakText(result.answer)
    } catch (error) {
      setMessages(items => [
        ...items,
        {
          from: 'ai',
          text: `I couldn't reach the AI service. ${error.message} Check that the backend is running and GROQ_API_KEY is configured.`
        }
      ])
    } finally {
      setChatBusy(false)
    }
  }

  async function calculateWater() {
    const result = await post('/api/water/estimate', {
      soil_type: waterSoil,
      method: waterMethod,
      area_m2: Number(waterArea),
      root_depth_cm: Number(rootDepthCm),
      target_moisture: Number(waterTarget),
      pump_flow_lpm: Number(pumpFlowLpm),
      tank_litres: waterTankLitres === '' ? null : Number(waterTankLitres),
      rain_today: waterRainToday,
      current_moisture: sensorIsLive ? undefined : Number(manualMoistureInput)
    })

    if (result) setWaterResult(result)
  }

  async function generateSchedule() {
    const result = await post('/api/irrigation/schedule', {
      soil_type: scheduleSoil,
      method: scheduleMethod,
      area_m2: Number(scheduleArea),
      tank_litres: Number(scheduleTankLitres),
      rain_forecast: scheduleRain,
      window_pref: scheduleWindow,
      pump_flow_lpm: Number(scheduleFlowLpm),
      target_moisture: Number(wetTarget),
      current_moisture: sensorIsLive ? undefined : Number(scheduleManualMoisture)
    })

    if (result) setScheduleResult(result)
  }

  async function loadAnalytics() {
    try {
      const result = await get('/api/analytics')
      setAnalytics(result)
    } catch (error) {
      notify(error.message)
    }
  }

  async function loadInsights() {
    try {
      const result = await post('/api/insights')
      if (result) setInsights(result)
    } catch (error) {
      notify(error.message)
    }
  }

  async function loadHealth() {
    try {
      const result = await get('/api/system/health')
      setHealth(result)
    } catch (error) {
      notify(error.message)
    }
  }

  useEffect(() => {
    if (tab === 'Analytics') loadAnalytics()
    if (tab === 'AI Insights') loadInsights()
    if (tab === 'System Health') loadHealth()
  }, [tab])

  async function downloadCSV() {
    try {
      // Fetch the complete analytics history instead of the dashboard's
      // intentionally limited 24-reading history.
      const result = await get('/api/analytics')
      const exportHistory = Array.isArray(result.history) ? result.history : []
      setAnalytics(result)

      if (!exportHistory.length) {
        notify('There are no stored sensor readings to export yet.')
        return
      }

      const rows = [
        ['timestamp', 'soil_moisture_percent', 'temperature_c', 'humidity_percent', 'source'],
        ...exportHistory.map(row => [
          row.created_at,
          row.moisture,
          row.temperature,
          row.humidity,
          row.source || 'unknown'
        ])
      ]

      const csv = rows
        .map(row => row.map(value =>
          `"${String(value ?? '').replaceAll('"', '""')}"`
        ).join(','))
        .join('\n')

      const url = URL.createObjectURL(
        new Blob([csv], { type: 'text/csv;charset=utf-8' })
      )

      const a = document.createElement('a')
      a.href = url
      a.download = 'terramind-sensor-history.csv'
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)

      notify(`Sensor history CSV downloaded (${exportHistory.length} readings).`)
    } catch (error) {
      notify(error.message || 'Could not export sensor history.')
    }
  }

  const goTo = name => {
    setTab(name)
    setMobileOpen(false)
    setSearchOpen(false)
    setNotificationsOpen(false)
    setFarmMenuOpen(false)
    setProfileMenuOpen(false)
  }

  const allNavItems = navGroups.flatMap(group => group.items)
  const activeGroup = navGroups.find(group => group.items.some(item => item.name === tab))
  const breadcrumbGroup = activeGroup?.label
    ? activeGroup.label.toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase())
    : 'Workspace'

  function Sidebar() {
    return (
      <>
        {mobileOpen && (
          <button
            className="mobile-overlay"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          />
        )}

        <aside ref={sidebarRef} className={`sidebar ${mobileOpen ? 'open' : ''}`}>
          <div className="brand">
            <div className="brand-mark"><Sprout size={23} /></div>
            <div>
              <b>terra<span>mind</span></b>
              <small>INTELLIGENCE FOR EARTH</small>
            </div>
            <button className="mobile-close" onClick={() => setMobileOpen(false)}>
              <X />
            </button>
          </div>

          <button
            className={`workspace ${farmMenuOpen ? 'menu-open' : ''}`}
            aria-expanded={farmMenuOpen}
            aria-haspopup="true"
            onClick={() => setFarmMenuOpen(value => !value)}
          >
            <span className="workspace-dot" />
            <span>
              <b>TerraMind Field</b>
              <small>TriVortex workspace</small>
            </span>
            <ChevronDown size={15} />
          </button>
          {farmMenuOpen && (
            <div className="sidebar-popover farm-popover">
              <b>TerraMind Field</b>
              <span className="popover-current"><CheckCircle2 size={14} /> Active workspace</span>
              <p>Live hardware workspace connected to your ESP32 sensor node.</p>
              <button onClick={() => { setFarmMenuOpen(false); goTo('Overview') }}>Open field overview</button>
            </div>
          )}

          {navGroups.map(group => (
            <div key={group.label}>
              <div className="nav-label">{group.label}</div>
              <nav>
                {group.items.map(({ name, icon: Icon }) => (
                  <button
                    key={name}
                    className={`nav-item ${tab === name ? 'active' : ''}`}
                    onClick={() => goTo(name)}
                  >
                    <Icon size={18} />
                    <span>{name}</span>
                    {name === 'AI Farming Agent' && <i>AI</i>}
                  </button>
                ))}
              </nav>
            </div>
          ))}

          <div className="sidebar-bottom">
            <div className="tip-card">
              <div className="tip-icon"><Leaf size={17} /></div>
              <b>Grow smarter.</b>
              <p>Better decisions start with understanding your soil.</p>
              <span>TerraMind AI · Prototype</span>
            </div>

            <button
              className={`nav-item ${settingsOpen ? 'active' : ''}`}
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={18} />
              <span>Settings</span>
            </button>

            <button
              className={`profile ${profileMenuOpen ? 'menu-open' : ''}`}
              aria-expanded={profileMenuOpen}
              aria-haspopup="true"
              onClick={() => setProfileMenuOpen(value => !value)}
            >
              <div className="avatar">TV</div>
              <div>
                <b>TriVortex</b>
                <small>Project team</small>
              </div>
              <ChevronDown size={15} />
            </button>
            {profileMenuOpen && (
              <div className="sidebar-popover profile-popover">
                <b>TriVortex</b>
                <span>TerraMind AI project team</span>
                <button onClick={() => { setProfileMenuOpen(false); setProjectInfoOpen(true) }}>Project information</button>
                <button onClick={() => { setProfileMenuOpen(false); setSettingsOpen(true) }}>Workspace settings</button>
              </div>
            )}
          </div>
        </aside>
      </>
    )
  }

  function Header() {
    const filtered = allNavItems.filter(item =>
      item.name.toLowerCase().includes(searchText.trim().toLowerCase())
    )
    const notificationItems = [
      !online && {
        title: 'Backend is offline',
        detail: 'Start the TerraMind backend to refresh dashboard data.',
        tone: 'warning'
      },
      online && !sensorIsLive && {
        title: 'Waiting for hardware',
        detail: 'No live ESP32 telemetry is arriving. Connect hardware sensors to view readings.',
        tone: 'warning'
      },
      online && sensorIsLive && {
        title: 'Hardware connected',
        detail: 'Live sensor telemetry is being received by TerraMind.',
        tone: 'success'
      },
      advice && (advice.level === 'warning' || advice.level === 'critical') && {
        title: advice.title,
        detail: advice.message,
        tone: advice.level
      }
    ].filter(Boolean)

    return (
      <header ref={headerRef} className="topbar">
        <button className="menu-btn" aria-label="Open navigation" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}>
          <Menu />
        </button>

        <div className="crumb">
          {breadcrumbGroup} <span>/</span> <b>{tab}</b>
        </div>

        <div className="top-actions">
          <LiveClock />
          <div className={`connection ${online ? 'connected' : ''}`}>
            <span />
            {online ? 'API connected' : 'Backend offline'}
          </div>
          <div className={`sensor-mode-pill ${sensorIsLive ? 'hardware' : 'demo'}`} title={data.sensor_status?.message || 'Sensor status unavailable'}>
            <span />
            {online ? (sensorIsLive ? 'HARDWARE CONNECTED' : 'HARDWARE OFFLINE') : 'SENSOR STATUS UNKNOWN'}
          </div>

          <button
            className="icon-btn"
            title="Search workspace pages"
            aria-label="Search workspace pages"
            aria-expanded={searchOpen}
            aria-haspopup="true"
            onClick={() => {
              setSearchOpen(value => !value)
              setNotificationsOpen(false)
            }}
          >
            <SearchIcon />
          </button>

          <button
            className="icon-btn notification"
            title="Notifications"
            aria-label="Open notifications"
            aria-expanded={notificationsOpen}
            aria-haspopup="true"
            onClick={() => {
              setNotificationsOpen(value => !value)
              setNotificationsSeen(true)
              setSearchOpen(false)
            }}
          >
            <Bell size={18} />
            {notifications && !notificationsSeen && <i />}
          </button>

          <button className="top-avatar" aria-label="About the TriVortex project team" title="Project information" onClick={() => setProjectInfoOpen(true)}>TV</button>
        </div>

        {searchOpen && (
          <div className="search-popover" role="dialog" aria-label="Search workspace pages">
            <div className="search-input-row">
              <input
                autoFocus
                aria-label="Search pages"
                placeholder="Search pages..."
                value={searchText}
                onChange={event => setSearchText(event.target.value)}
              />
              {searchText && <button className="search-clear" aria-label="Clear search" onClick={() => setSearchText('')}><X size={14} /></button>}
            </div>
            <small className="popover-caption">Navigate to a TerraMind page</small>
            {filtered.length ? filtered.map(item => (
              <button key={item.name} onClick={() => goTo(item.name)}>
                {item.name}
              </button>
            )) : (
              <p className="popover-empty">No pages match “{searchText}”. Try another term.</p>
            )}
          </div>
        )}

        {notificationsOpen && (
          <div className="notification-popover" role="dialog" aria-label="Notifications">
            <div className="notification-popover-head">
              <div><b>Notifications</b><small>Current workspace status</small></div>
              <button className="search-clear" aria-label="Close notifications" onClick={() => setNotificationsOpen(false)}><X size={15} /></button>
            </div>
            {!notifications ? (
              <p className="popover-empty">Notifications are disabled in Settings. Enable them to see status alerts here.</p>
            ) : notificationItems.length ? (
              <div className="notification-list">
                {notificationItems.map((item, index) => (
                  <div className={`notification-item ${item.tone}`} key={`${item.title}-${index}`}>
                    <span className="notification-dot" />
                    <div><b>{item.title}</b><p>{item.detail}</p></div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="popover-empty">You're all caught up. No current alerts.</p>
            )}
            <div className="notification-popover-foot">
              <button onClick={() => { setNotificationsOpen(false); goTo('System Health') }}>View system health</button>
            </div>
          </div>
        )}
      </header>
    )
  }

  function Welcome({ title, subtitle }) {
    return (
      <div className="welcome">
        <div>
          <span className="eyebrow">TERRAMIND INTELLIGENCE</span>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </div>

        <div className="welcome-actions">
          <span className="updated"><Clock3 size={14} /> {sensorIsLive ? `Updated ${lastUpdated}` : 'Waiting for hardware'}</span>
          <button className="secondary-btn" onClick={load} disabled={busy} title="Refresh live hardware telemetry">
            {busy ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}
            Refresh telemetry
          </button>
        </div>
      </div>
    )
  }

  function StatusBanner() {
    if (!sensorIsLive || !advice) {
      return (
        <div className="status-banner warning">
          <div className="status-symbol">
            <WifiOff size={20} />
          </div>
          <div>
            <b>Hardware disconnected</b>
            <p>Connect your ESP32 sensor node to receive real-time soil moisture, temperature and humidity outputs.</p>
          </div>
          <span>OFFLINE</span>
        </div>
      )
    }

    return (
      <div className={`status-banner ${advice.level}`}>
        <div className="status-symbol">
          {advice.level === 'good'
            ? <CheckCircle2 size={20} />
            : <AlertTriangle size={20} />}
        </div>
        <div>
          <b>{advice.title}</b>
          <p>{advice.message}</p>
        </div>
        <span>{advice.level.toUpperCase()}</span>
      </div>
    )
  }

  function Metrics() {
    const metricStatus = sensorIsLive ? 'LIVE' : 'OFFLINE'
    return (
      <div className="metrics-grid">
        <MetricCard
          icon={Droplets}
          label="Soil moisture"
          value={sensorIsLive ? number(moisture) : '--'}
          unit={sensorIsLive ? '%' : ''}
          sub={
            sensorIsLive
              ? (moisture <= 2 ? 'Probe out of soil (0%)' : 'Live hardware reading')
              : 'Waiting for hardware'
          }
          tone="blue"
          status={metricStatus}
          extra={
            sensorIsLive && (
              <div style={{ display: 'flex', gap: 4, marginTop: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => calibrateDryZero('set')}
                  title="Hold probe dry out of soil and click so air always reads 0%"
                  style={{
                    padding: '2px 7px',
                    fontSize: 10,
                    fontWeight: 700,
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                    background: 'var(--background)',
                    color: 'var(--muted)'
                  }}
                >
                  Set Air = 0%
                </button>
                {(data.pump?.dry_floor_pct ?? 3) > 3 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => calibrateDryZero('reset')}
                    style={{
                      padding: '2px 7px',
                      fontSize: 10,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      background: 'var(--background)',
                      color: 'var(--muted)'
                    }}
                  >
                    Reset 0%
                  </button>
                )}
              </div>
            )
          }
        />
        <MetricCard
          icon={Thermometer}
          label="Air temperature"
          value={sensorIsLive ? number(temperature) : '--'}
          unit={sensorIsLive ? '°C' : ''}
          sub={sensorIsLive ? 'Live ambient temperature' : 'Waiting for hardware'}
          tone="orange"
          status={metricStatus}
        />
        <MetricCard
          icon={CloudSun}
          label="Air humidity"
          value={sensorIsLive ? number(humidity) : '--'}
          unit={sensorIsLive ? '%' : ''}
          sub={sensorIsLive ? 'Live relative humidity' : 'Waiting for hardware'}
          tone="purple"
          status={metricStatus}
        />
        <MetricCard
          icon={Activity}
          label={`Average moisture (last ${avgSlice.length || avgWindow})`}
          value={sensorIsLive ? number(average) : '--'}
          unit={sensorIsLive ? '%' : ''}
          sub={
            sensorIsLive
              ? `Mean of last ${avgSlice.length} ESP32 reading${avgSlice.length === 1 ? '' : 's'} (${avgSpanLabel}) · ${number(avgMin, 0)}–${number(avgMax, 0)}%`
              : `Averages last ${avgWindow} ESP32 readings when connected`
          }
          tone="green"
          status={sensorIsLive ? `LAST ${avgSlice.length}` : 'OFFLINE'}
          extra={
            <div style={{ display: 'flex', gap: 4, marginTop: 8 }}>
              {[6, 12, 24].map(n => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setAvgWindow(n)}
                  style={{
                    padding: '2px 7px',
                    fontSize: 10,
                    fontWeight: 700,
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                    background: avgWindow === n ? 'var(--green)' : 'var(--background)',
                    color: avgWindow === n ? '#fff' : 'var(--muted)'
                  }}
                >
                  Last {n}
                </button>
              ))}
            </div>
          }
        />
      </div>
    )
  }

  function MoistureChart() {
    const startPct = Number(data.pump?.effective_dry_threshold ?? data.pump?.dry_threshold ?? 35)
    const stopPct = Number(data.pump?.wet_target ?? 60)

    return (
      <Panel className="chart-panel">
        <div className="panel-head">
          <div>
            <h3>Soil moisture trend</h3>
            <p>Live ESP32 curve with Auto ON ({startPct}%) &amp; Auto OFF ({stopPct}%) lines</p>
          </div>
          <span className="chart-tag">MOISTURE %</span>
        </div>

        {sensorIsLive && chartData.length ? (
          <div className="chart-area">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="moistureFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#23865c" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#23865c" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="time" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                <Tooltip />
                <ReferenceLine y={startPct} stroke="#d97706" strokeDasharray="4 4" label={{ value: `Auto ON ${startPct}%`, fontSize: 10, fill: '#d97706' }} />
                <ReferenceLine y={stopPct} stroke="#21845a" strokeDasharray="4 4" label={{ value: `Target ${stopPct}%`, fontSize: 10, fill: '#21845a' }} />
                <Area
                  type="monotone"
                  dataKey="moisture"
                  stroke="#23865c"
                  strokeWidth={2.5}
                  fill="url(#moistureFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <EmptyState
            icon={Activity}
            title="Waiting for hardware readings"
            text="Connect your ESP32 sensor node to view real-time soil moisture trends."
          />
        )}
      </Panel>
    )
  }

  function SoilInsight() {
    return (
      <Panel className="insight-panel">
        <div className="panel-head">
          <div>
            <h3>Soil intelligence</h3>
            <p>Current condition assessment</p>
          </div>
          <Sprout size={20} />
        </div>

        {sensorIsLive && advice ? (
          <>
            <div className={`insight-status ${advice.level}`}>
              <span />
              {advice.title}
            </div>

            <p className="insight-message">{advice.message}</p>

            <div className="recommendation-box">
              <span>RECOMMENDED NEXT STEP</span>
              <b>{advice.action}</b>
            </div>
          </>
        ) : (
          <EmptyState
            icon={WifiOff}
            title="No live hardware data"
            text="Connect your ESP32 hardware to view live soil assessment and next steps."
          />
        )}

        <div className="insight-foot">
          <Info size={15} />
          Displays live hardware readings only. Soil moisture requires calibration for your soil type.
        </div>
      </Panel>
    )
  }

  function Environment() {
    const rows = [
      [Thermometer, sensorIsLive ? `${number(temperature)}°C` : '--', 'Temperature', sensorIsLive ? (temperature >= 32 ? 'Warm' : 'Moderate') : 'Offline', 'orange'],
      [Wind, sensorIsLive ? `${number(humidity)}%` : '--', 'Relative humidity', sensorIsLive ? (humidity >= 80 ? 'High' : 'Moderate') : 'Offline', 'purple'],
      [Droplets, sensorIsLive ? `${number(moisture)}%` : '--', 'Soil moisture', sensorIsLive ? (moisture < 30 ? 'Critical' : moisture < 45 ? 'Low' : moisture > 80 ? 'High' : 'Balanced') : 'Offline', 'blue']
    ]

    return (
      <Panel className="environment-panel">
        <div className="panel-head">
          <div>
            <h3>Environment snapshot</h3>
            <p>Available sensor measurements</p>
          </div>
          <Sun size={18} />
        </div>

        {rows.map(([Icon, value, label, note, tone]) => (
          <div className="environment-row" key={label}>
            <div className={`env-icon ${tone}`}><Icon size={17} /></div>
            <div>
              <b>{value}</b>
              <small>{label}</small>
            </div>
            <span className="env-note">{note}</span>
          </div>
        ))}
      </Panel>
    )
  }

  function PumpControl() {
    const pumpReason = data.pump?.reason || (sensorIsLive ? 'Monitoring moisture thresholds.' : 'Hardware offline: pump safety shutoff active.')
    const startPct = data.pump?.effective_dry_threshold ?? data.pump?.dry_threshold ?? 35
    const stopPct = data.pump?.wet_target ?? 60
    const livePct = sensorIsLive ? Math.max(0, Math.min(100, moisture)) : 0
    const isFaultLocked = Boolean(data.pump?.fault_locked || data.pump?.safety_lock === 'PUMP_TIMEOUT')

    return (
      <Panel className="pump-panel">
        <div className="panel-head">
          <div>
            <h3>Irrigation control</h3>
            <p>
              {sensorIsLive
                ? `Auto ON < ${startPct}% · Auto OFF ≥ ${stopPct}%${data.pump?.climate_note ? ` · ${data.pump.climate_note}` : ''}`
                : 'Hardware offline'}
            </p>
          </div>
          <Power size={19} />
        </div>

        {isFaultLocked && (
          <div className="insight-status critical" style={{ marginBottom: 12, justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <span><span /> Safety timeout: check water tank / pipe</span>
            <button className="secondary-btn" style={{ padding: '4px 10px', fontSize: 11 }} onClick={resetPumpFault} disabled={busy}>
              Reset Safety Lock
            </button>
          </div>
        )}

        <div className="mode-switch">
          <button
            className={mode === 'AUTO' ? 'selected' : ''}
            onClick={() => setControlMode('AUTO')}
            disabled={busy}
          >
            AUTO ON/OFF
          </button>
          <button
            className={mode === 'MANUAL' ? 'selected' : ''}
            onClick={() => setControlMode('MANUAL')}
            disabled={busy}
          >
            MANUAL
          </button>
        </div>

        <div className="pump-state">
          <div className={`pump-symbol ${data.pump?.enabled ? 'running' : ''}`}>
            <Droplets size={25} />
          </div>
          <div>
            <b>{data.pump?.enabled ? 'Pump ON' : 'Pump OFF'}</b>
            <small>{pumpReason}</small>
          </div>
          <button
            className={`pump-toggle ${data.pump?.enabled ? 'on' : ''}`}
            onClick={() => setPump(!data.pump?.enabled)}
            disabled={busy || mode === 'AUTO' || !sensorIsLive}
            title={mode === 'AUTO' ? 'Switch to MANUAL to toggle directly' : 'Toggle pump ON/OFF'}
          >
            {data.pump?.enabled ? 'Turn off' : 'Turn on'}
          </button>
        </div>

        <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--background)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 6 }}>
            <span>Auto ON &lt; <b>{startPct}%</b></span>
            <span>Live: <b>{sensorIsLive ? `${number(moisture)}%` : '--'}</b></span>
            <span>Auto OFF ≥ <b>{stopPct}%</b></span>
          </div>
          <div style={{ position: 'relative', height: 10, borderRadius: 999, background: 'var(--border)', overflow: 'hidden' }}>
            <div style={{ position: 'absolute', left: `${startPct}%`, width: `${Math.max(5, stopPct - startPct)}%`, top: 0, bottom: 0, background: 'rgba(33,132,90,0.22)' }} />
            <div style={{ width: `${livePct}%`, height: '100%', borderRadius: 999, background: livePct < startPct ? '#d97706' : '#21845a', transition: 'width 0.3s ease' }} />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <button className="secondary-btn" type="button" onClick={() => runPumpPulse(5)} disabled={busy || !sensorIsLive}>
            <Zap size={14} /> 5s Auto-Off Pulse
          </button>
          <button className="secondary-btn" type="button" onClick={emergencyStopPump} disabled={busy}>
            <Power size={14} /> Emergency Stop
          </button>
        </div>

        <div className="form-stack" style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {[
              ['Low (25–45%)', 25, 45],
              ['Standard (35–60%)', 35, 60],
              ['Wet (45–70%)', 45, 70]
            ].map(([label, d, w]) => (
              <button
                key={label}
                type="button"
                className="secondary-btn"
                style={{ padding: '4px 9px', fontSize: 11 }}
                onClick={() => saveAutoThresholds(d, w)}
                disabled={busy}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'end' }}>
            <label style={{ fontSize: 12 }}>
              Start ON below (%)
              <input
                type="number"
                min="5"
                max="75"
                value={dryThreshold}
                onChange={e => { setDryThreshold(e.target.value); setThresholdsEdited(true) }}
              />
            </label>
            <label style={{ fontSize: 12 }}>
              Stop OFF at (%)
              <input
                type="number"
                min="15"
                max="95"
                value={wetTarget}
                onChange={e => { setWetTarget(e.target.value); setThresholdsEdited(true) }}
              />
            </label>
            <button className="secondary-btn" type="button" onClick={() => saveAutoThresholds()} disabled={busy}>
              Save
            </button>
          </div>
        </div>

        <div className="hardware-note">
          <AlertTriangle size={15} />
          {sensorIsLive ? pumpReason : 'Connect ESP32 hardware to enable live auto/manual pump control.'}
        </div>
      </Panel>
    )
  }

  function AgentPanel() {
    return (
      <Panel className="agent-section">
        <div className="agent-header" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="agent-brand">
            <div><BrainCircuit size={20} /></div>
            <span>
              <b>TerraMind AI Agent</b>
              <small>Context-aware voice, action & multilingual assistant</small>
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <select
              className="theme-select"
              aria-label="AI Language"
              value={agentLang}
              onChange={e => setAgentLang(e.target.value)}
            >
              <option value="english">English</option>
              <option value="hindi">हिंदी (Hindi)</option>
              <option value="hinglish">Hinglish</option>
            </select>

            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                const next = !autoSpeak
                setAutoSpeak(next)
                if (!next && 'speechSynthesis' in window) window.speechSynthesis.cancel()
              }}
              title="Toggle spoken replies"
            >
              {autoSpeak ? <Volume2 size={15} /> : <VolumeX size={15} />}
              {autoSpeak ? 'Voice ON' : 'Voice OFF'}
            </button>

            <button
              type="button"
              className="secondary-btn"
              onClick={generateDailyBrief}
              disabled={chatBusy}
            >
              <Sparkles size={15} /> Daily Brief
            </button>

            <span className="online-label"><i /> {data.ai_enabled ? 'AI CONFIGURED' : 'CHECK API KEY'}</span>
          </div>
        </div>

        <div className="chat-messages">
          {messages.map((message, index) => (
            <div key={index} className={`chat-line ${message.from}`}>
              <div className="chat-avatar">
                {message.from === 'ai' ? <Sprout size={15} /> : 'TV'}
              </div>
              <div className="chat-bubble">
                {message.from === 'ai'
                  ? <MarkdownMessage text={message.text} />
                  : message.text}

                {message.from === 'ai' && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => speakText(message.text)}
                    >
                      <Volume2 size={13} /> Listen
                    </button>

                    {message.proposedAction && (
                      <button
                        type="button"
                        className={message.actionExecuted ? 'secondary-btn' : 'primary-btn'}
                        style={{ padding: '4px 10px', fontSize: 11 }}
                        disabled={busy || message.actionExecuted}
                        onClick={() => executeProposedAction(index, message.proposedAction)}
                      >
                        <CheckCircle2 size={13} />
                        {message.actionExecuted
                          ? `Executed: ${message.proposedAction.label}`
                          : `Confirm: ${message.proposedAction.label}`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {chatBusy && <div className="chat-loading">TerraMind is thinking...</div>}
        </div>

        <form
          className="chat-input"
          onSubmit={event => {
            event.preventDefault()
            ask()
          }}
        >
          <input
            value={question}
            onChange={event => setQuestion(event.target.value)}
            placeholder={
              agentLang === 'hindi'
                ? 'सिंचाई, मिट्टी या पंप नियंत्रण के बारे में पूछें...'
                : 'Ask about trends, faults, or say "Water for 10 seconds"...'
            }
          />
          <button
            type="button"
            onClick={toggleVoiceInput}
            disabled={chatBusy}
            title={listening ? 'Stop listening' : 'Speak your question'}
            style={listening ? { background: '#c4443c', color: '#fff' } : undefined}
          >
            {listening ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          <button type="submit" disabled={!question.trim() || chatBusy}>
            <Send size={16} />
          </button>
        </form>

        <div className="prompt-row">
          <span>TRY ASKING</span>
          {[
            'Why did the pump turn on or off?',
            'Water for 10 seconds',
            'Set auto ON below 30% and OFF at 55%',
            'Schedule morning drip at 06:30 for 15s'
          ].map(item => (
            <button key={item} onClick={() => ask(item)} disabled={chatBusy}>
              {item}
            </button>
          ))}
        </div>
      </Panel>
    )
  }

  function OverviewPage() {
    const liveVpd = sensorIsLive
      ? Math.max(
          0,
          0.61078 *
            Math.exp((17.27 * temperature) / (temperature + 237.3)) *
            (1 - humidity / 100)
        ).toFixed(2)
      : null

    return (
      <>
        <section className="command-hero">
          <div className="command-hero-main">
            <div className="command-hero-eyebrow">
              <span className={`hero-live-badge ${sensorIsLive ? 'live' : ''}`}>
                <i />
                {sensorIsLive ? 'LIVE ESP32 TELEMETRY' : 'HARDWARE STANDBY'}
              </span>
              <span className="hero-updated">
                <Clock3 size={13} /> {sensorIsLive ? `Last packet ${lastUpdated}` : 'Waiting for ESP32 packets'}
              </span>
            </div>

            <h1>TerraMind Live Command Center</h1>
            <p>
              Real-time root-zone telemetry, climate-aware auto-irrigation, safety fail-safes, and voice AI control.
            </p>

            <div className="hero-pills">
              <span className={`hero-pill ${data.pump?.enabled ? 'active' : ''}`}>
                <Power size={13} /> Pump: <b>{data.pump?.enabled ? 'ON' : 'OFF'}</b> ({mode})
              </span>
              <span className="hero-pill">
                <Thermometer size={13} /> VPD Stress: <b>{liveVpd ? `${liveVpd} kPa` : '--'}</b>
              </span>
              <span className="hero-pill">
                <Bell size={13} /> Phone Push: <b>{data.notifications_config?.ntfy_enabled ? 'Active' : 'Off'}</b>
              </span>
            </div>
          </div>

          <div className="hero-shortcuts">
            <button type="button" className="primary-btn" onClick={() => goTo('Irrigation Control')}>
              <Power size={15} /> Irrigation Control
            </button>
            <button type="button" className="secondary-btn" onClick={() => goTo('Irrigation Planner')}>
              <CalendarDays size={15} /> Pump Timers
            </button>
            <button type="button" className="secondary-btn" onClick={() => goTo('Water Estimation')}>
              <Droplets size={15} /> Water Solver
            </button>
            <button type="button" className="secondary-btn" onClick={load} disabled={busy}>
              {busy ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />} Refresh
            </button>
          </div>
        </section>

        {StatusBanner()}
        {Metrics()}

        <div className="main-grid">
          {MoistureChart()}
          {SoilInsight()}
        </div>

        <div className="bottom-grid">
          {PumpControl()}
          {Environment()}
        </div>

        {AgentPanel()}
      </>
    )
  }

  function SoilPage() {
    return (
      <>
        <Welcome
          title="Soil intelligence"
          subtitle="Understand current moisture conditions and practical next steps."
        />
        {StatusBanner()}
        {Metrics()}

        <div className="main-grid">
          {MoistureChart()}
          {SoilInsight()}
        </div>

        {Environment()}

        <Panel>
          <SectionTitle
            title="Measurement limitations"
            subtitle="What TerraMind currently measures"
          />
          <div className="feature-grid">
            <div className="feature-item"><Droplets /><b>Soil moisture</b><p>Percentage estimate from the connected ESP32 soil probe.</p></div>
            <div className="feature-item"><Thermometer /><b>Air temperature</b><p>Ambient temperature measurement in degrees Celsius.</p></div>
            <div className="feature-item"><Wind /><b>Relative humidity</b><p>Ambient air humidity measurement in percent.</p></div>
          </div>
          <p className="notice-text">Soil pH, NPK, soil texture and crop disease are not measured by the current prototype.</p>
        </Panel>
      </>
    )
  }

  function WaterEstimationPage() {
    const applyWaterPreset = (soil, method, area, depth, flow, tank) => {
      setWaterSoil(soil)
      setWaterMethod(method)
      setWaterArea(String(area))
      setRootDepthCm(String(depth))
      setPumpFlowLpm(String(flow))
      setWaterTankLitres(String(tank))
      notify('Real-life preset loaded — click Calculate to update.')
    }

    const formatVolume = result => {
      const litres = Number(result?.gross_litres_needed || 0)
      if (litres > 0 && litres < 2) {
        return { value: `${result.gross_ml_needed}`, unit: `mL (${litres.toFixed(2)} L)` }
      }
      return { value: number(litres, 1), unit: 'L' }
    }

    const canPulseCalculated = Boolean(
      waterResult &&
      sensorIsLive &&
      waterResult.pump_runtime_seconds >= 2 &&
      waterResult.pump_runtime_seconds <= 300 &&
      waterResult.tank_sufficient !== false
    )

    return (
      <>
        <Welcome
          title="Smart water & pump runtime solver"
          subtitle="Calculate exact litres/mL needed, tank sufficiency, and pump runtime from live soil conditions."
        />

        <div className="main-grid">
          <Panel>
            <SectionTitle
              title="Real-life soil & pump calculator"
              subtitle="Pick a preset or enter your pot/bed size, pump flow, and tank volume."
            />

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
              <button type="button" className="secondary-btn" style={{ padding: '5px 10px', fontSize: 11 }}
                onClick={() => applyWaterPreset('potting', 'drip', 0.15, 18, 1.5, 5)}>
                Balcony Pot (0.15 m²)
              </button>
              <button type="button" className="secondary-btn" style={{ padding: '5px 10px', fontSize: 11 }}
                onClick={() => applyWaterPreset('potting', 'drip', 2, 22, 2.0, 20)}>
                Terrace Bed (2 m²)
              </button>
              <button type="button" className="secondary-btn" style={{ padding: '5px 10px', fontSize: 11 }}
                onClick={() => applyWaterPreset('loamy', 'drip', 25, 25, 8.0, 200)}>
                Kitchen Garden (25 m²)
              </button>
              <button type="button" className="secondary-btn" style={{ padding: '5px 10px', fontSize: 11 }}
                onClick={() => applyWaterPreset('loamy', 'drip', 250, 30, 25.0, 1000)}>
                Farm Zone (250 m²)
              </button>
            </div>

            <div className="form-stack">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label>
                  Soil / substrate type
                  <select value={waterSoil} onChange={event => setWaterSoil(event.target.value)}>
                    {soilOptions.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                <label>
                  Watering method
                  <select value={waterMethod} onChange={event => setWaterMethod(event.target.value)}>
                    {methodOptions.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label>
                  Area (m²)
                  <input
                    type="number"
                    min="0.05"
                    step="0.05"
                    value={waterArea}
                    onChange={event => setWaterArea(event.target.value)}
                  />
                </label>

                <label>
                  Root depth (cm)
                  <input
                    type="number"
                    min="5"
                    max="100"
                    value={rootDepthCm}
                    onChange={event => setRootDepthCm(event.target.value)}
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label>
                  Target soil moisture (%)
                  <input
                    type="number"
                    min="20"
                    max="90"
                    value={waterTarget}
                    onChange={event => setWaterTarget(event.target.value)}
                  />
                </label>

                <label>
                  Available tank water (L)
                  <input
                    type="number"
                    min="0"
                    max="50000"
                    step="0.5"
                    value={waterTankLitres}
                    onChange={event => setWaterTankLitres(event.target.value)}
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label>
                  Pump flow rate (Litres / min)
                  <input
                    type="number"
                    min="0.1"
                    max="500"
                    step="0.1"
                    value={pumpFlowLpm}
                    onChange={event => setPumpFlowLpm(event.target.value)}
                  />
                </label>

                <label>
                  10s Cup Test (optional mL)
                  <input
                    type="number"
                    min="10"
                    max="50000"
                    placeholder="e.g. 250 mL in 10s"
                    value={cupTestMl}
                    onChange={event => {
                      const val = event.target.value
                      setCupTestMl(val)
                      const ml = Number(val)
                      if (Number.isFinite(ml) && ml > 0) {
                        setPumpFlowLpm(((ml / 1000) * 6).toFixed(2))
                      }
                    }}
                  />
                </label>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[
                  ['5V Mini Pump (1.5 L/m)', 1.5],
                  ['12V Drip Pump (3.5 L/m)', 3.5],
                  ['Field Pump (15 L/m)', 15.0]
                ].map(([label, rate]) => (
                  <button
                    key={label}
                    type="button"
                    className="secondary-btn"
                    style={{ padding: '4px 9px', fontSize: 11 }}
                    onClick={() => setPumpFlowLpm(String(rate))}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, flexDirection: 'row' }}>
                <input
                  type="checkbox"
                  checked={waterRainToday}
                  onChange={e => setWaterRainToday(e.target.checked)}
                />
                <span>Rain expected today (calculate rain-skip savings)</span>
              </label>

              {!sensorIsLive && (
                <label>
                  Current soil moisture (%) — hardware offline test input
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={manualMoistureInput}
                    onChange={event => setManualMoistureInput(event.target.value)}
                  />
                </label>
              )}

              <button
                className="primary-btn"
                onClick={calculateWater}
                disabled={busy || !waterArea || Number(waterArea) <= 0 || !pumpFlowLpm || Number(pumpFlowLpm) <= 0}
              >
                <Droplets size={16} /> Calculate water & pump runtime
              </button>
            </div>
          </Panel>

          <Panel>
            <SectionTitle
              title="Live sensor & calibration helper"
              subtitle={sensorIsLive ? 'Using real-time ESP32 readings automatically.' : 'Hardware offline — using manual moisture test value.'}
            />
            <div className="context-list">
              <div><Droplets /><span>Soil moisture</span><b>{sensorIsLive ? `${number(moisture)}%` : `${manualMoistureInput}% (manual)`}</b></div>
              <div><Thermometer /><span>Temperature</span><b>{sensorIsLive ? `${number(temperature)}°C` : '--'}</b></div>
              <div><Wind /><span>Humidity</span><b>{sensorIsLive ? `${number(humidity)}%` : '--'}</b></div>
            </div>
            <p className="notice-text"><b>10s Cup Test Tip:</b> Hold your dripper over a measuring cup and run the pump for 10 seconds, then enter the mL collected to auto-calculate your exact pump flow rate (`L/min`).</p>
            <p className="notice-text">Computes root-zone deficit (`mL` for pots, `L` for beds), tank sufficiency, rain-skip savings, and exact pump runtime.</p>
          </Panel>
        </div>

        {waterResult && (
          <Panel className="result-panel">
            <SectionTitle
              title="Recommended watering & pump runtime"
              subtitle={`${waterResult.soil_type} · ${waterResult.method} · ${waterResult.area_m2} m²`}
              action={
                canPulseCalculated && (
                  <button
                    className="primary-btn"
                    type="button"
                    disabled={busy}
                    onClick={() => runPumpPulse(waterResult.pump_runtime_seconds)}
                  >
                    <Zap size={15} /> Run pump for {waterResult.pump_runtime_seconds}s
                  </button>
                )
              }
            />

            <div className="result-metrics">
              <div>
                <span>Water needed now</span>
                <b>{formatVolume(waterResult).value} <small>{formatVolume(waterResult).unit}</small></b>
              </div>
              <div>
                <span>Exact pump runtime</span>
                <b>{waterResult.pump_runtime_label}</b>
              </div>
              <div>
                <span>Saved vs. flood/hose</span>
                <b>{number(waterResult.water_saved_vs_flood_litres, 1)} <small>L (~{waterResult.weekly_saved_litres} L/wk)</small></b>
              </div>
            </div>

            {waterResult.tank_sufficient === false && (
              <p className="warning-text" style={{ borderColor: '#c4443c' }}>
                <AlertTriangle size={16} /> Low tank warning: available {waterResult.tank_litres} L is less than the {waterResult.gross_litres_needed} L needed. Refill before running the pump.
              </p>
            )}
            <p className="notice-text"><b>Action:</b> {waterResult.action_summary}</p>
            <p className="notice-text">Deficit: {waterResult.moisture_deficit_percent}% ({waterResult.current_moisture}% → {waterResult.target_moisture}%) · Daily evaporation loss: ~{waterResult.estimated_daily_loss_litres} L/day{waterResult.vpd_kpa != null ? ` · Live VPD: ${waterResult.vpd_kpa} kPa` : ''}.</p>
            <p className="warning-text"><Info size={16} /> {waterResult.soil_note}</p>
          </Panel>
        )}
      </>
    )
  }

  function IrrigationPlannerPage() {
    const savedSchedules = data.pump_schedules || []
    const activeTimerLabel = data.pump?.pulse_until ? data.pump?.reason : null

    return (
      <>
        <Welcome
          title="Irrigation planner & pump timers"
          subtitle="Set exact start times and ON durations for your pump, plus smart tank & rain planning."
        />

        <div className="main-grid">
          <Panel>
            <SectionTitle
              title="Set pump time & duration"
              subtitle="Run the pump at a chosen time of day (or immediately) for an exact duration."
            />

            <div className="form-stack">
              <label>
                Timer label
                <input
                  value={schedLabel}
                  onChange={e => setSchedLabel(e.target.value)}
                  placeholder="e.g. Morning Drip"
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label>
                  Start time (24h)
                  <input
                    type="time"
                    value={schedTime}
                    onChange={e => setSchedTime(e.target.value)}
                  />
                </label>

                <label>
                  Pump ON duration (seconds)
                  <input
                    type="number"
                    min="2"
                    max="300"
                    value={schedDuration}
                    onChange={e => setSchedDuration(e.target.value)}
                  />
                </label>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[5, 10, 15, 30, 60, 120].map(sec => (
                  <button
                    key={sec}
                    type="button"
                    className="secondary-btn"
                    style={{ padding: '4px 10px', fontSize: 11 }}
                    onClick={() => setSchedDuration(String(sec))}
                  >
                    {sec >= 60 ? `${sec / 60} min` : `${sec} sec`}
                  </button>
                ))}
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, flexDirection: 'row' }}>
                <input
                  type="checkbox"
                  checked={schedRepeatDaily}
                  onChange={e => setSchedRepeatDaily(e.target.checked)}
                />
                <span>Repeat daily at {schedTime}</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, flexDirection: 'row' }}>
                <input
                  type="checkbox"
                  checked={schedSkipIfWet}
                  onChange={e => setSchedSkipIfWet(e.target.checked)}
                />
                <span>Skip automatically if soil is already ≥ {wetTarget}% wet</span>
              </label>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="primary-btn"
                  type="button"
                  onClick={saveTimedSchedule}
                  disabled={busy || !schedTime || Number(schedDuration) < 2 || Number(schedDuration) > 300}
                >
                  <CalendarDays size={16} /> Save timed schedule
                </button>
                <button
                  className="secondary-btn"
                  type="button"
                  onClick={() => runPumpPulse(Number(schedDuration))}
                  disabled={busy || !sensorIsLive || Number(schedDuration) < 2 || Number(schedDuration) > 300}
                >
                  <Zap size={15} /> Run now for {schedDuration}s
                </button>
              </div>
            </div>
          </Panel>

          <Panel>
            <SectionTitle
              title="Saved pump timers"
              subtitle={sensorIsLive ? `Live moisture: ${number(moisture)}%` : 'Connect ESP32 hardware to execute timers automatically.'}
              action={<LiveClock compact />}
            />

            {activeTimerLabel && (
              <div className="insight-status good" style={{ marginBottom: 12, justifyContent: 'space-between' }}>
                <span><span /> {activeTimerLabel}</span>
                <button className="secondary-btn" style={{ padding: '4px 9px', fontSize: 11 }} onClick={emergencyStopPump}>
                  Stop now
                </button>
              </div>
            )}

            {savedSchedules.length ? (
              <div className="diagnostic-list">
                {savedSchedules.map(item => (
                  <div key={item.id} style={{ alignItems: 'center' }}>
                    <span>
                      <b>{item.run_time}</b> · {item.label} ({item.duration_sec}s ON)
                      <br />
                      <small>
                        {item.repeat_daily ? 'Daily' : 'One-time'} · {item.skip_if_wet ? `Skip if ≥ ${wetTarget}%` : 'Always run'} · {item.enabled ? 'Active' : 'Paused'}
                      </small>
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="secondary-btn"
                        style={{ padding: '5px 9px', fontSize: 11 }}
                        onClick={() => toggleTimedSchedule(item.id, !item.enabled)}
                        disabled={busy}
                      >
                        {item.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        className="secondary-btn"
                        style={{ padding: '5px 9px', fontSize: 11 }}
                        onClick={() => deleteTimedSchedule(item.id)}
                        disabled={busy}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={Clock3}
                title="No pump timers scheduled"
                text="Set a start time and ON duration on the left to automate watering by clock + soil safety."
              />
            )}
          </Panel>
        </div>

        <div className="main-grid">
          <Panel>
            <SectionTitle
              title="Field, weather & tank planner"
              subtitle="Check rain-skip, time-to-dry ETA, split pulses, and how long your tank will last."
            />

            <div className="form-stack">
              <label>
                Soil / substrate type
                <select value={scheduleSoil} onChange={event => setScheduleSoil(event.target.value)}>
                  {soilOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>

              <label>
                Watering method
                <select value={scheduleMethod} onChange={event => setScheduleMethod(event.target.value)}>
                  {methodOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label>
                  Irrigated area (m²)
                  <input
                    type="number"
                    min="0.05"
                    step="0.05"
                    value={scheduleArea}
                    onChange={event => setScheduleArea(event.target.value)}
                  />
                </label>

                <label>
                  Tank capacity (Litres)
                  <input
                    type="number"
                    min="1"
                    max="50000"
                    value={scheduleTankLitres}
                    onChange={event => setScheduleTankLitres(event.target.value)}
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label>
                  Next 24h rain forecast
                  <select value={scheduleRain} onChange={event => setScheduleRain(event.target.value)}>
                    {rainOptions.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                <label>
                  Preferred window
                  <select value={scheduleWindow} onChange={event => setScheduleWindow(event.target.value)}>
                    {windowOptions.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              <label>
                Pump flow rate (Litres / min)
                <input
                  type="number"
                  min="0.1"
                  max="500"
                  step="0.1"
                  value={scheduleFlowLpm}
                  onChange={event => setScheduleFlowLpm(event.target.value)}
                />
              </label>

              {!sensorIsLive && (
                <label>
                  Current soil moisture (%) — hardware offline test input
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={scheduleManualMoisture}
                    onChange={event => setScheduleManualMoisture(event.target.value)}
                  />
                </label>
              )}

              <button
                className="primary-btn"
                onClick={generateSchedule}
                disabled={busy || !scheduleArea || Number(scheduleArea) <= 0 || !scheduleTankLitres || Number(scheduleTankLitres) <= 0}
              >
                <CalendarDays size={16} /> Generate smart plan
              </button>
            </div>
          </Panel>

          <Panel>
            <SectionTitle
              title="Current root-zone status"
              subtitle={sensorIsLive ? 'Live hardware reading active.' : 'Connect ESP32 for live moisture status.'}
            />
            <div className="planner-moisture">
              <Droplets size={25} />
              <b>{sensorIsLive ? number(moisture) : '--'}<small>{sensorIsLive ? '%' : ''}</small></b>
              <span>{sensorIsLive && advice ? advice.title : 'Waiting for hardware'}</span>
            </div>
            <p className="notice-text">Combines scheduled pump timers with rain-skip, heatwave evaporation alerts, split-pulse runoff prevention, and tank days left.</p>
          </Panel>
        </div>

        {scheduleResult && (
          <Panel className="result-panel">
            <SectionTitle
              title="Actionable irrigation plan"
              subtitle={`${scheduleResult.soil_type} · ${scheduleResult.method} · ${scheduleResult.area_m2} m²`}
            />

            <div className="schedule-result">
              <div>
                <span>Decision</span>
                <b>{scheduleResult.priority}</b>
              </div>
              <div>
                <span>Time to dry ({dryThreshold}%)</span>
                <b>{scheduleResult.hours_until_dry} hrs</b>
              </div>
              <div>
                <span>Best watering window</span>
                <b>{scheduleResult.best_window}</b>
              </div>
              <div>
                <span>Pulse & volume plan</span>
                <b>{scheduleResult.pulse_plan}</b>
              </div>
              <div>
                <span>Tank lasts ({scheduleResult.tank_litres} L)</span>
                <b>~{scheduleResult.tank_days_remaining} days</b>
              </div>
              <div>
                <span>Water saved</span>
                <b>{number(scheduleResult.water_saved_litres, 1)} L</b>
              </div>
            </div>

            <p className="notice-text"><b>Next check:</b> {scheduleResult.next_check}</p>
            {(scheduleResult.notes || []).map((note, idx) => (
              <p className="warning-text" key={idx}><Info size={16} /> {note}</p>
            ))}
          </Panel>
        )}
      </>
    )
  }

  function IrrigationControlPage() {
    const pumpLogs = data.pump_logs || []

    return (
      <>
        <Welcome
          title="Irrigation control"
          subtitle="Automatic moisture-driven ON/OFF pump control with live safety shutoffs."
        />
        <div className="main-grid">
          {PumpControl()}
          <Panel>
            <SectionTitle
              title="Auto ON / OFF activity log"
              subtitle="Every automatic, manual, timed pulse, and safety pump switch."
            />
            {pumpLogs.length ? (
              <div className="diagnostic-list">
                {pumpLogs.slice(0, 8).map(item => (
                  <div key={item.id}>
                    <span>
                      <b>Pump {item.state}</b> ({item.mode} · {item.trigger_type})
                      {item.moisture != null ? ` · ${number(item.moisture)}%` : ''}
                      <br />
                      <small>{item.reason}</small>
                    </span>
                    <b>{fmtTime(item.created_at)}</b>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={Power}
                title="No pump switches logged yet"
                text="Connect your ESP32 or change thresholds/mode to see live ON/OFF events here."
              />
            )}
          </Panel>
        </div>
      </>
    )
  }

  function AnalyticsPage() {
    const summary = analytics?.summary

    return (
      <>
        <Welcome
          title="Advanced analytics"
          subtitle="Review recorded sensor measurements and export your telemetry."
        />

        <div className="section-heading">
          <div>
            <h2>Sensor history</h2>
            <p>Stored telemetry data from your backend database.</p>
          </div>
          <div className="inline-actions">
            <button className="secondary-btn" onClick={loadAnalytics}>
              <RefreshCw size={15} /> Refresh
            </button>
            <button className="primary-btn" onClick={downloadCSV} disabled={!analytics?.history?.length} title={!analytics?.history?.length ? 'No stored readings to export yet.' : 'Download recorded sensor history as CSV.'}>
              <Download size={15} /> Export CSV
            </button>
          </div>
        </div>

        {summary?.count > 0 ? (
          <>
            <div className="metrics-grid">
              <MetricCard
                icon={Droplets}
                label="Average moisture"
                value={number(summary.moisture.average)}
                unit="%"
                sub={`Mean of all ${summary.count} stored ESP32 readings · ${number(summary.moisture.minimum)}–${number(summary.moisture.maximum)}%`}
                tone="blue"
                status="RECORDED"
              />
              <MetricCard
                icon={Thermometer}
                label="Average temperature"
                value={number(summary.temperature.average)}
                unit="°C"
                sub={`Mean of all ${summary.count} stored readings · ${number(summary.temperature.minimum)}–${number(summary.temperature.maximum)}°C`}
                tone="orange"
                status="RECORDED"
              />
              <MetricCard
                icon={Wind}
                label="Average humidity"
                value={number(summary.humidity.average)}
                unit="%"
                sub={`Mean of all ${summary.count} stored readings · ${number(summary.humidity.minimum)}–${number(summary.humidity.maximum)}%`}
                tone="purple"
                status="RECORDED"
              />
              <MetricCard
                icon={Activity}
                label="Readings recorded"
                value={summary.count}
                unit=""
                sub="Database records"
                tone="green"
                status="RECORDED"
              />
            </div>

            <Panel className="chart-panel">
              <div className="panel-head">
                <div>
                  <h3>Sensor history overview</h3>
                  <p>Moisture, temperature and humidity readings</p>
                </div>
                <BarChart3 size={19} />
              </div>

              <div className="chart-area">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={analytics.history || []}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="created_at" tickFormatter={fmtTime} />
                    <YAxis />
                    <Tooltip labelFormatter={fmtDate} />
                    <Legend />
                    <Line type="monotone" dataKey="moisture" stroke="#23865c" />
                    <Line type="monotone" dataKey="temperature" stroke="#e89a42" />
                    <Line type="monotone" dataKey="humidity" stroke="#7770bd" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Panel>

            <Panel>
              <SectionTitle
                title="Measurement ranges"
                subtitle="Minimum and maximum values in the retrieved history."
              />
              <div className="range-grid">
                {[
                  ['Moisture', summary.moisture, '%'],
                  ['Temperature', summary.temperature, '°C'],
                  ['Humidity', summary.humidity, '%']
                ].map(([label, item, unit]) => (
                  <div className="range-card" key={label}>
                    <b>{label}</b>
                    <span>Minimum: {number(item.minimum)}{unit}</span>
                    <span>Maximum: {number(item.maximum)}{unit}</span>
                  </div>
                ))}
              </div>
            </Panel>
          </>
        ) : (
          <Panel>
            <EmptyState
              icon={History}
              title="No stored analytics yet"
              text="Generate or receive sensor readings to build your analytics history."
            />
          </Panel>
        )}
      </>
    )
  }

  function InsightsPage() {
    return (
      <>
        <Welcome
          title="AI farming insights"
          subtitle="A combined view of rule-based recommendations and available farm data."
        />

        <div className="section-heading">
          <div>
            <h2>Latest insights</h2>
            <p>Refresh to retrieve the latest backend analysis.</p>
          </div>
          <button className="primary-btn" onClick={loadInsights} disabled={busy}>
            <RefreshCw size={15} /> Refresh insights
          </button>
        </div>

        {insights ? (
          <>
            <Panel>
              <SectionTitle
                title="Current soil advice"
                subtitle="Rule-based interpretation of live hardware measurements."
              />
              {insights.current_advice ? (
                <>
                  <div className={`insight-status ${insights.current_advice.level || 'warning'}`}>
                    <span />{insights.current_advice.title}
                  </div>
                  <p className="insight-message">{insights.current_advice.message}</p>
                  <div className="recommendation-box">
                    <span>RECOMMENDED ACTION</span>
                    <b>{insights.current_advice.action}</b>
                  </div>
                </>
              ) : (
                <EmptyState
                  icon={WifiOff}
                  title="Waiting for hardware"
                  text="Connect your ESP32 sensor node to view live soil advice."
                />
              )}
            </Panel>

            <Panel>
              <SectionTitle
                title="Irrigation insight"
                subtitle="Current moisture trend and suggested next step."
              />
              <div className="insight-stat">
                <span>Urgency</span>
                <b>{insights.irrigation?.urgency}</b>
              </div>
              <div className="insight-stat">
                <span>Moisture trend</span>
                <b>{insights.irrigation?.trend}</b>
              </div>
              <p>{insights.irrigation?.next_action}</p>
            </Panel>

            <p className="notice-text">{insights.note}</p>
          </>
        ) : (
          <Panel>
            <EmptyState
              icon={Zap}
              title="Insights not loaded"
              text="Select refresh insights to retrieve current recommendations."
            />
          </Panel>
        )}
      </>
    )
  }

  function SystemHealthPage() {
    return (
      <>
        <Welcome
          title="System health monitor"
          subtitle="Monitor backend availability, AI configuration and data freshness."
        />

        <div className="section-heading">
          <div>
            <h2>System status</h2>
            <p>Information reported by the TerraMind backend.</p>
          </div>
          <button className="secondary-btn" onClick={loadHealth}>
            <RefreshCw size={15} /> Refresh status
          </button>
        </div>

        {health ? (
          <>
            <div className="health-grid">
              <div className="health-card">
                <Server size={22} />
                <span>Backend</span>
                <b>{health.backend}</b>
              </div>
              <div className="health-card">
                <Activity size={22} />
                <span>Database</span>
                <b>{health.database}</b>
              </div>
              <div className="health-card">
                <BrainCircuit size={22} />
                <span>Groq AI configured</span>
                <b>{health.ai_configured ? 'Yes' : 'No'}</b>
              </div>
              <div className="health-card">
                <Droplets size={22} />
                <span>Sensor hardware</span>
                <b>{health.sensor_status || 'WAITING FOR HARDWARE'}</b>
              </div>
              <div className="health-card">
                <Activity size={22} />
                <span>Sensor source</span>
                <b>{health.sensor_source}</b>
              </div>
            </div>

            <Panel>
              <SectionTitle
                title="Mobile dashboard & phone push alerts"
                subtitle="Sync this dashboard to your phone and receive instant push alerts via the free ntfy app."
              />

              <div className="form-stack">
                <p className="notice-text">
                  <b>1. Open on Mobile Browser:</b> Connect your phone to the same Wi-Fi/hotspot and open{' '}
                  <code>{typeof window !== 'undefined' ? window.location.origin : 'http://10.81.37.204:5173'}</code>{' '}
                  (API auto-points to <code>{API}</code>).
                </p>

                <label>
                  2. Phone Push Topic (ntfy.sh app)
                  <input
                    value={ntfyTopic}
                    onChange={e => { setNtfyTopic(e.target.value); setNtfyEdited(true) }}
                    placeholder="e.g. terramind-aditya-2026"
                  />
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, flexDirection: 'row' }}>
                  <input
                    type="checkbox"
                    checked={ntfyEnabled}
                    onChange={e => { setNtfyEnabled(e.target.checked); setNtfyEdited(true) }}
                  />
                  <span>Send phone push notifications on Pump ON/OFF, Probe Out (0%), and Safety Timeout</span>
                </label>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="secondary-btn" type="button" onClick={savePhoneAlerts} disabled={busy}>
                    Save Phone Topic
                  </button>
                  <button className="primary-btn" type="button" onClick={sendTestPhoneAlert} disabled={busy || !ntfyTopic.trim()}>
                    <Bell size={15} /> Send Test Phone Alert
                  </button>
                </div>
              </div>
            </Panel>

            <Panel>
              <SectionTitle
                title="System diagnostics"
                subtitle="Additional backend status details."
              />

              <div className="diagnostic-list">
                <div><span>AI provider</span><b>{health.ai_provider}</b></div>
                <div><span>AI model</span><b>{health.ai_model}</b></div>
                <div><span>Last displayed reading age</span><b>{health.last_reading_age_seconds ?? '--'} seconds</b></div>
                <div><span>Last hardware reading age</span><b>{health.last_hardware_reading_age_seconds ?? 'No hardware reading'}{health.last_hardware_reading_age_seconds != null ? ' seconds' : ''}</b></div>
                <div><span>Hardware freshness limit</span><b>{health.sensor_freshness_limit_seconds ?? 60} seconds</b></div>
                <div><span>Pump mode</span><b>{health.pump_mode}</b></div>
                <div><span>Pump state</span><b>{health.pump_state ? 'ON' : 'OFF'}</b></div>
                <div><span>Physical pump connection</span><b>{health.pump_hardware_connected ? 'Connected' : 'Not connected'}</b></div>
              </div>

              <p className="notice-text">{health.note}</p>
            </Panel>
          </>
        ) : (
          <Panel>
            <EmptyState
              icon={ShieldCheck}
              title="System status unavailable"
              text="Refresh the status after starting your backend."
            />
          </Panel>
        )}
      </>
    )
  }

  function SettingsModal() {
    if (!settingsOpen) return null

    return (
      <div className="modal-overlay" onClick={() => setSettingsOpen(false)}>
        <div className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title" onClick={event => event.stopPropagation()}>
          <div className="modal-head">
            <div>
              <h2 id="settings-title">Workspace settings</h2>
              <p>Configure dashboard preferences.</p>
            </div>
            <button className="icon-btn" aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
              <X />
            </button>
          </div>

          <label className="setting-row">
            <span>
              <b>Appearance</b>
              <small>Choose light, dark or follow your device setting.</small>
            </span>
            <select
              className="theme-select"
              value={theme}
              onChange={event => setTheme(event.target.value)}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">System</option>
            </select>
          </label>

          <label className="setting-row">
            <span>
              <b>Notifications</b>
              <small>Show status alerts in the notification centre and its unread indicator.</small>
            </span>
            <input
              type="checkbox"
              checked={notifications}
              onChange={event => setNotifications(event.target.checked)}
            />
          </label>

          <button className="primary-btn" onClick={() => {
            try {
              window.localStorage.setItem('terramind.preferences', JSON.stringify({ notifications, theme }))
              setSettingsOpen(false)
              notify('Settings saved.')
            } catch {
              notify('Could not save settings in this browser.')
            }
          }}>
            Save settings
          </button>
        </div>
      </div>
    )
  }

  function SearchIcon() {
    return <Search size={18} />
  }

  function CurrentPage() {
    switch (tab) {
      case 'Soil Intelligence':
        return SoilPage()
      case 'AI Farming Agent':
        return (
          <>
            <Welcome
              title="AI farming agent"
              subtitle="Ask TerraMind AI about readings, crops and irrigation."
            />
            {AgentPanel()}
          </>
        )
      case 'Water Estimation':
        return WaterEstimationPage()
      case 'Irrigation Planner':
        return IrrigationPlannerPage()
      case 'Irrigation Control':
        return IrrigationControlPage()
      case 'Analytics':
        return AnalyticsPage()
      case 'AI Insights':
        return InsightsPage()
      case 'System Health':
        return SystemHealthPage()
      default:
        return OverviewPage()
    }
  }

  return (
    <div className="app-shell">
      {Sidebar()}

      <main className="main-content">
        {Header()}

        <div className="page-content">
          {CurrentPage()}
        </div>

        <footer className="app-footer">
          <span>TerraMind AI</span>
          <span>TriVortex · Intelligent Soil Intelligence & Farming Agent</span>
          <span>Prototype v2.0</span>
        </footer>
      </main>

      {SettingsModal()}

      {projectInfoOpen && (
        <div className="modal-overlay" onClick={() => setProjectInfoOpen(false)}>
          <div className="settings-modal project-info-modal" role="dialog" aria-modal="true" aria-labelledby="project-info-title" onClick={event => event.stopPropagation()}>
            <div className="modal-head">
              <div><h2 id="project-info-title">Project information</h2><p>TerraMind AI · TriVortex</p></div>
              <button className="icon-btn" onClick={() => setProjectInfoOpen(false)} aria-label="Close project information"><X size={18} /></button>
            </div>
            <p>TerraMind AI is a prototype farming assistant for monitoring soil and environmental readings, exploring crop guidance and planning irrigation.</p>
            <p className="notice-text">Telemetry, charts, and soil advice appear only when live ESP32 hardware readings are actively arriving.</p>
            <button className="primary-btn" onClick={() => setProjectInfoOpen(false)}>Close</button>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast-message">
          <CheckCircle2 size={17} />
          {toast}
        </div>
      )}
    </div>
  )
}

export default App
