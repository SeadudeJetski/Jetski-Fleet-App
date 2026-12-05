import React, { useState, useEffect, useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  History,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  Wrench,
  X,
  Clock,
  Cloud,
  CloudOff,
  Check,
  AlertOctagon,
  Package
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from './supabaseClient';

// Generate initial 34-ski fleet if local/cloud DB is empty
const generateInitialFleet = () => {
  const models = ['Sea-Doo GTI 130', 'Sea-Doo GTI SE 130', 'Sea-Doo GTX Pro 130'];
  const prefixes = ['WHI', 'AIR', 'COR', 'DAY'];
  const fleet = [];

  for (let i = 1; i <= 34; i++) {
    const unitStr = String(i).padStart(2, '0');
    const prefix = prefixes[i % prefixes.length];
    const rego = `${prefix}${unitStr}Q`;
    const hin = `AU-YDV${1000 + i}F424`;
    const model = models[i % models.length];

    let last100 = 200;
    let last200 = 200;
    let current = 245;
    let status = 'operational';

    if (i <= 2) {
      // Overdue (Black)
      current = 304 + i * 2;
    } else if (i <= 5) {
      // Red (<10 hrs due)
      current = 292 + (i - 2) * 2;
    } else if (i <= 10) {
      // Amber (11-20 hrs due)
      current = 281 + (i - 5) * 1.5;
    } else if (i === 11) {
      // Active breakdown example
      current = 260;
      status = 'breakdown';
    } else {
      // Healthy (Green)
      current = 215 + ((i * 7) % 60);
    }

    fleet.push({
      id: `SKI-${unitStr}`,
      unit_number: i,
      hin,
      rego,
      model,
      current_hours: Number(current.toFixed(1)),
      last_100hr_service: last100,
      last_200hr_service: last200,
      status,
      last_precheck_at: null
    });
  }
  return fleet;
};

const getServiceMetrics = (ski) => {
  const next100Due = Number(ski.last_100hr_service) + 100;
  const next200Due = Number(ski.last_200hr_service) + 200;
  const rem100 = Number((next100Due - Number(ski.current_hours)).toFixed(1));
  const rem200 = Number((next200Due - Number(ski.current_hours)).toFixed(1));
  const lowestRem = Math.min(rem100, rem200);

  let tier = 'green'; // > 20 hrs
  let label = 'GOOD';
  let priority = 4;

  if (lowestRem < 0) {
    tier = 'black';
    label = 'OVERDUE';
    priority = 1;
  } else if (lowestRem <= 10) {
    tier = 'red';
    label = 'DUE SOON';
    priority = 2;
  } else if (lowestRem <= 20) {
    tier = 'amber';
    label = '20HR WARN';
    priority = 3;
  }

  return { next100Due, next200Due, rem100, rem200, lowestRem, tier, label, priority };
};

export default function App() {
  const [fleet, setFleet] = useState([]);
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('fleet'); // 'fleet' | 'precheck' | 'logs'
  const [filterTier, setFilterTier] = useState('all'); // 'all' | 'black' | 'red' | 'amber' | 'breakdown'
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSki, setSelectedSki] = useState(null);
  const [toast, setToast] = useState(null);

  // Morning Pre-Check local draft inputs
  const [precheckDrafts, setPrecheckDrafts] = useState({});
  const [precheckNotes, setPrecheckNotes] = useState({});

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  };

  // Load initial data from Supabase or LocalStorage fallback
  useEffect(() => {
    const loadData = async () => {
      setLoading(true);
      if (isSupabaseConfigured && supabase) {
        const { data: skiData, error: skiErr } = await supabase
          .from('jetskis')
          .select('*')
          .order('unit_number', { ascending: true });

        if (!skiErr && skiData && skiData.length > 0) {
          setFleet(skiData);
        } else {
          const initial = generateInitialFleet();
          setFleet(initial);
          await supabase.from('jetskis').upsert(initial);
        }

        const { data: logData } = await supabase
          .from('maintenance_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(200);
        if (logData) setLogs(logData);
      } else {
        const savedFleet = localStorage.getItem('jetski_fleet_v1');
        const savedLogs = localStorage.getItem('jetski_logs_v1');
        if (savedFleet) {
          setFleet(JSON.parse(savedFleet));
        } else {
          const initial = generateInitialFleet();
          setFleet(initial);
          localStorage.setItem('jetski_fleet_v1', JSON.stringify(initial));
        }
        if (savedLogs) {
          setLogs(JSON.parse(savedLogs));
        }
      }
      setLoading(false);
    };

    loadData();
  }, []);

  // Persist helper
  const saveFleetState = async (updatedFleet, changedSki = null) => {
    setFleet(updatedFleet);
    localStorage.setItem('jetski_fleet_v1', JSON.stringify(updatedFleet));
    if (isSupabaseConfigured && supabase && changedSki) {
      await supabase.from('jetskis').upsert(changedSki);
    }
  };

  const addLogEntry = async (entry) => {
    const newLog = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      created_at: new Date().toISOString(),
      ...entry
    };
    const updatedLogs = [newLog, ...logs];
    setLogs(updatedLogs);
    localStorage.setItem('jetski_logs_v1', JSON.stringify(updatedLogs));

    if (isSupabaseConfigured && supabase) {
      await supabase.from('maintenance_logs').insert(newLog);
    }
  };

  // Sorted and filtered fleet
  const processedFleet = useMemo(() => {
    return fleet
      .map((ski) => ({ ...ski, metrics: getServiceMetrics(ski) }))
      .filter((ski) => {
        const matchesSearch =
          ski.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
          ski.rego.toLowerCase().includes(searchQuery.toLowerCase()) ||
          ski.hin.toLowerCase().includes(searchQuery.toLowerCase());
        if (!matchesSearch) return false;

        if (filterTier === 'all') return true;
        if (filterTier === 'breakdown') return ski.status === 'breakdown';
        return ski.metrics.tier === filterTier;
      })
      .sort((a, b) => {
        if (a.status === 'breakdown' && b.status !== 'breakdown') return -1;
        if (b.status === 'breakdown' && a.status !== 'breakdown') return 1;
        if (a.metrics.priority !== b.metrics.priority) {
          return a.metrics.priority - b.metrics.priority;
        }
        return a.unit_number - b.unit_number;
      });
  }, [fleet, filterTier, searchQuery]);

  // Summary counts
  const counts = useMemo(() => {
    let black = 0,
      red = 0,
      amber = 0,
      green = 0,
      breakdown = 0;
    fleet.forEach((ski) => {
      const m = getServiceMetrics(ski);
      if (m.tier === 'black') black++;
      else if (m.tier === 'red') red++;
      else if (m.tier === 'amber') amber++;
      else green++;
      if (ski.status === 'breakdown') breakdown++;
    });
    return { black, red, amber, green, breakdown };
  }, [fleet]);

  // Morning Pre-check single row pass
  const handlePrecheckPass = async (ski) => {
    const rawVal = precheckDrafts[ski.id];
    const newHours = rawVal !== undefined && rawVal !== '' ? Number(rawVal) : Number(ski.current_hours);
    if (isNaN(newHours) || newHours < ski.current_hours) {
      showToast(`Hours cannot be less than ${ski.current_hours}h`);
      return;
    }

    const updatedSki = {
      ...ski,
      current_hours: newHours,
      last_precheck_at: new Date().toISOString()
    };
    const updatedFleet = fleet.map((s) => (s.id === ski.id ? updatedSki : s));
    await saveFleetState(updatedFleet, updatedSki);
    await addLogEntry({
      jetski_id: ski.id,
      hin: ski.hin,
      rego: ski.rego,
      log_type: 'Morning Pre-Check',
      engine_hours: newHours,
      notes: precheckNotes[ski.id] || 'Morning ramp check passed - Ready for water',
      parts_used: ''
    });

    setPrecheckDrafts((prev) => {
      const copy = { ...prev };
      delete copy[ski.id];
      return copy;
    });
    showToast(`${ski.id} (${ski.rego}) checked @ ${newHours}h`);
  };

  // Morning Pre-check Fail / Tag Out
  const handlePrecheckFail = async (ski) => {
    const rawVal = precheckDrafts[ski.id];
    const newHours = rawVal !== undefined && rawVal !== '' ? Number(rawVal) : Number(ski.current_hours);
    const reason = precheckNotes[ski.id] || 'Failed morning pre-check - Tagged out at ramp';

    const updatedSki = {
      ...ski,
      current_hours: isNaN(newHours) ? ski.current_hours : newHours,
      status: 'breakdown',
      last_precheck_at: new Date().toISOString()
    };
    const updatedFleet = fleet.map((s) => (s.id === ski.id ? updatedSki : s));
    await saveFleetState(updatedFleet, updatedSki);
    await addLogEntry({
      jetski_id: ski.id,
      hin: ski.hin,
      rego: ski.rego,
      log_type: 'Breakdown',
      engine_hours: updatedSki.current_hours,
      notes: reason,
      parts_used: ''
    });

    showToast(`${ski.id} TAGGED OUT (Breakdown logged)`);
  };

  // Export CSV
  const exportCSV = () => {
    const headers = [
      'Unit',
      'Rego',
      'HIN',
      'Model',
      'Current Hours',
      'Next 100hr Due',
      'Hrs to 100hr',
      'Next 200hr Due',
      'Hrs to 200hr',
      'Alert Status',
      'Operational Status'
    ];
    const rows = fleet.map((s) => {
      const m = getServiceMetrics(s);
      return [
        s.id,
        s.rego,
        s.hin,
        s.model,
        s.current_hours,
        m.next100Due,
        m.rem100,
        m.next200Due,
        m.rem200,
        m.label,
        s.status.toUpperCase()
      ].join(',');
    });
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `JetSki_Fleet_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-300">
        Loading 34-Ski Fleet...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-24">
      {/* Top Header */}
      <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 py-3">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-white flex items-center gap-2">
              <Wrench className="w-5 h-5 text-amber-500" />
              JetSki Fleet Manager
            </h1>
            <p className="text-xs text-slate-400 flex items-center gap-1.5 mt-0.5">
              {isSupabaseConfigured ? (
                <>
                  <Cloud className="w-3.5 h-3.5 text-emerald-400" /> Cloud Sync Active (34 Skis)
                </>
              ) : (
                <>
                  <CloudOff className="w-3.5 h-3.5 text-amber-400" /> Local Device Mode (Connect Supabase for multi-device)
                </>
              )}
            </p>
          </div>
          <button
            onClick={exportCSV}
            className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 text-xs font-medium px-3 py-2 rounded-lg border border-slate-700 transition"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Export CSV</span>
          </button>
        </div>
      </header>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 bg-slate-800 border border-amber-500/50 text-white px-4 py-2.5 rounded-full shadow-2xl text-sm font-medium flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
          {toast}
        </div>
      )}

      <main className="max-w-5xl mx-auto px-4 pt-4">
        {/* TAB 1: FLEET OVERVIEW */}
        {activeTab === 'fleet' && (
          <>
            {/* Status Filter Pills */}
            <div className="grid grid-cols-5 gap-2 mb-4">
              <button
                onClick={() => setFilterTier('all')}
                className={`p-2.5 rounded-xl border text-left transition ${
                  filterTier === 'all'
                    ? 'bg-slate-800 border-slate-500 ring-1 ring-slate-400'
                    : 'bg-slate-900 border-slate-800'
                }`}
              >
                <div className="text-lg font-bold text-white">{fleet.length}</div>
                <div className="text-[11px] text-slate-400 font-medium">All Skis</div>
              </button>

              <button
                onClick={() => setFilterTier('black')}
                className={`p-2.5 rounded-xl border text-left transition ${
                  filterTier === 'black'
                    ? 'bg-black border-white ring-1 ring-white'
                    : 'bg-black/80 border-slate-700'
                }`}
              >
                <div className="text-lg font-bold text-white">{counts.black}</div>
                <div className="text-[11px] text-slate-300 font-semibold">Overdue</div>
              </button>

              <button
                onClick={() => setFilterTier('red')}
                className={`p-2.5 rounded-xl border text-left transition ${
                  filterTier === 'red'
                    ? 'bg-red-950 border-red-400 ring-1 ring-red-400'
                    : 'bg-red-950/50 border-red-900/60'
                }`}
              >
                <div className="text-lg font-bold text-red-400">{counts.red}</div>
                <div className="text-[11px] text-red-300 font-medium">&le;10h Red</div>
              </button>

              <button
                onClick={() => setFilterTier('amber')}
                className={`p-2.5 rounded-xl border text-left transition ${
                  filterTier === 'amber'
                    ? 'bg-amber-950 border-amber-400 ring-1 ring-amber-400'
                    : 'bg-amber-950/40 border-amber-900/50'
                }`}
              >
                <div className="text-lg font-bold text-amber-400">{counts.amber}</div>
                <div className="text-[11px] text-amber-300 font-medium">&le;20h Amb</div>
              </button>

              <button
                onClick={() => setFilterTier('breakdown')}
                className={`p-2.5 rounded-xl border text-left transition ${
                  filterTier === 'breakdown'
                    ? 'bg-purple-950 border-purple-400 ring-1 ring-purple-400'
                    : 'bg-slate-900 border-slate-800'
                }`}
              >
                <div className="text-lg font-bold text-purple-400">{counts.breakdown}</div>
                <div className="text-[11px] text-purple-300 font-medium">Down</div>
              </button>
            </div>

            {/* Search Bar */}
            <div className="relative mb-4">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Unit (SKI-01), Rego (WHI01Q), or HIN..."
                className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-10 pr-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
            </div>

            {/* Fleet Cards Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {processedFleet.map((ski) => {
                const { tier, rem100, rem200, label } = ski.metrics;

                // Card color styling based on Amber / Red / Black rules
                let cardClasses = 'bg-slate-900 border-slate-800 text-slate-100';
                let badgeClasses = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';

                if (tier === 'black') {
                  cardClasses = 'bg-black border-2 border-white text-white shadow-lg shadow-black';
                  badgeClasses = 'bg-white text-black font-extrabold';
                } else if (tier === 'red') {
                  cardClasses = 'bg-red-950/90 border-2 border-red-500 text-white';
                  badgeClasses = 'bg-red-500 text-white font-bold';
                } else if (tier === 'amber') {
                  cardClasses = 'bg-amber-950/85 border-2 border-amber-500 text-amber-50';
                  badgeClasses = 'bg-amber-500 text-slate-950 font-bold';
                }

                return (
                  <div
                    key={ski.id}
                    onClick={() => setSelectedSki(ski)}
                    className={`rounded-2xl p-4 cursor-pointer active:scale-[0.99] transition ${cardClasses}`}
                  >
                    <div className="flex items-start justify-between mb-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-lg font-extrabold tracking-tight">{ski.id}</span>
                          <span className="text-xs font-mono px-2 py-0.5 rounded bg-white/10 text-slate-200">
                            {ski.rego}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono opacity-75 mt-0.5">HIN: {ski.hin}</div>
                      </div>
                      <span className={`text-[10px] uppercase tracking-wider px-2.5 py-1 rounded-full border ${badgeClasses}`}>
                        {label}
                      </span>
                    </div>

                    {ski.status === 'breakdown' && (
                      <div className="mb-3 px-2.5 py-1.5 rounded-lg bg-purple-600/30 border border-purple-400/50 text-purple-200 text-xs font-semibold flex items-center gap-1.5">
                        <AlertOctagon className="w-4 h-4 text-purple-300 shrink-0" />
                        BREAKDOWN / TAGGED OUT
                      </div>
                    )}

                    <div className="flex items-baseline justify-between py-2 border-y border-white/10 my-2">
                      <span className="text-xs opacity-75">Current Hours</span>
                      <span className="text-2xl font-black font-mono">{ski.current_hours}h</span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs mt-2">
                      <div className="bg-black/25 rounded-lg p-2">
                        <div className="opacity-70 text-[10px] uppercase">100hr Service</div>
                        <div className="font-bold font-mono mt-0.5">
                          {rem100 < 0 ? `${Math.abs(rem100)}h OVERDUE` : `${rem100}h left`}
                        </div>
                      </div>
                      <div className="bg-black/25 rounded-lg p-2">
                        <div className="opacity-70 text-[10px] uppercase">200hr Service</div>
                        <div className="font-bold font-mono mt-0.5">
                          {rem200 < 0 ? `${Math.abs(rem200)}h OVERDUE` : `${rem200}h left`}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* TAB 2: RAPID MORNING PRE-CHECK */}
        {activeTab === 'precheck' && (
          <div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 mb-4">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <ClipboardCheck className="w-5 h-5 text-amber-400" />
                Morning Ramp Pre-Check
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Enter today&apos;s dash hours and tap <strong className="text-emerald-400">Pass</strong> to log daily check, or{' '}
                <strong className="text-red-400">Tag Out</strong> to log a breakdown.
              </p>
            </div>

            <div className="space-y-2.5">
              {fleet.map((ski) => {
                const { tier, lowestRem } = getServiceMetrics(ski);
                const checkedToday =
                  ski.last_precheck_at &&
                  new Date(ski.last_precheck_at).toDateString() === new Date().toDateString();

                let borderHighlight = 'border-slate-800 bg-slate-900';
                if (tier === 'black') borderHighlight = 'border-white bg-black';
                else if (tier === 'red') borderHighlight = 'border-red-500/70 bg-red-950/40';
                else if (tier === 'amber') borderHighlight = 'border-amber-500/70 bg-amber-950/30';

                return (
                  <div key={ski.id} className={`rounded-xl border p-3.5 ${borderHighlight}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-white">{ski.id}</span>
                        <span className="text-xs font-mono bg-slate-800 px-2 py-0.5 rounded text-slate-300">
                          {ski.rego}
                        </span>
                        {checkedToday && (
                          <span className="text-[11px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full flex items-center gap-1">
                            <Check className="w-3 h-3" /> Checked Today
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-mono text-slate-400">
                        Prev: <strong className="text-white">{ski.current_hours}h</strong> •{' '}
                        <span className={lowestRem <= 20 ? 'text-amber-400 font-bold' : ''}>
                          {lowestRem < 0 ? `${Math.abs(lowestRem)}h overdue` : `${lowestRem}h to svc`}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        step="0.1"
                        inputMode="decimal"
                        placeholder={String(ski.current_hours)}
                        value={precheckDrafts[ski.id] ?? ''}
                        onChange={(e) =>
                          setPrecheckDrafts((prev) => ({ ...prev, [ski.id]: e.target.value }))
                        }
                        className="w-28 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-base font-mono font-bold text-white focus:outline-none focus:border-amber-500"
                      />
                      <input
                        type="text"
                        placeholder="Quick note (optional)..."
                        value={precheckNotes[ski.id] ?? ''}
                        onChange={(e) =>
                          setPrecheckNotes((prev) => ({ ...prev, [ski.id]: e.target.value }))
                        }
                        className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
                      />
                      <button
                        onClick={() => handlePrecheckPass(ski)}
                        className="bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-bold text-xs px-3.5 py-2.5 rounded-lg shrink-0"
                      >
                        Pass
                      </button>
                      <button
                        onClick={() => handlePrecheckFail(ski)}
                        className="bg-red-600/90 hover:bg-red-500 active:scale-95 text-white font-bold text-xs px-3 py-2.5 rounded-lg shrink-0"
                      >
                        Tag Out
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: SERVICE, BREAKDOWN & PARTS HISTORY */}
        {activeTab === 'logs' && (
          <div>
            <h2 className="text-base font-bold text-white mb-3 flex items-center gap-2">
              <History className="w-5 h-5 text-amber-400" />
              Maintenance, Breakdowns & Parts Log
            </h2>
            {logs.length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-slate-400 text-sm">
                No service or pre-check logs recorded yet. Update hours or complete a service on any ski to populate history.
              </div>
            ) : (
              <div className="space-y-2.5">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 text-sm"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-white">{log.jetski_id}</span>
                        <span className="text-xs font-mono text-slate-400">{log.rego}</span>
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                            log.log_type === 'Breakdown'
                              ? 'bg-red-500/20 text-red-300'
                              : log.log_type.includes('Service')
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {log.log_type}
                        </span>
                      </div>
                      <span className="text-xs font-mono text-slate-400">{log.engine_hours}h</span>
                    </div>
                    {log.notes && <p className="text-slate-300 text-xs mt-1">{log.notes}</p>}
                    {log.parts_used && (
                      <div className="mt-2 text-xs bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-amber-300 flex items-center gap-1.5">
                        <Package className="w-3.5 h-3.5 shrink-0" />
                        <span>Parts: {log.parts_used}</span>
                      </div>
                    )}
                    <div className="text-[10px] text-slate-500 mt-1.5">
                      {new Date(log.created_at).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Ski Detail & Action Modal */}
      {selectedSki && (
        <SkiDetailModal
          ski={selectedSki}
          logs={logs.filter((l) => l.jetski_id === selectedSki.id)}
          onClose={() => setSelectedSki(null)}
          onUpdateSki={async (updated, logEntry) => {
            const updatedFleet = fleet.map((s) => (s.id === updated.id ? updated : s));
            await saveFleetState(updatedFleet, updated);
            if (logEntry) await addLogEntry(logEntry);
            setSelectedSki(updated);
            showToast(`${updated.id} updated`);
          }}
        />
      )}

      {/* iOS-Friendly Bottom Navigation Bar */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-slate-900/95 backdrop-blur border-t border-slate-800 pb-[env(safe-area-inset-bottom)]">
        <div className="max-w-md mx-auto grid grid-cols-3 h-16">
          <button
            onClick={() => setActiveTab('fleet')}
            className={`flex flex-col items-center justify-center gap-1 text-xs font-medium ${
              activeTab === 'fleet' ? 'text-amber-400' : 'text-slate-400'
            }`}
          >
            <Wrench className="w-5 h-5" />
            <span>Fleet (34)</span>
          </button>

          <button
            onClick={() => setActiveTab('precheck')}
            className={`flex flex-col items-center justify-center gap-1 text-xs font-medium ${
              activeTab === 'precheck' ? 'text-amber-400' : 'text-slate-400'
            }`}
          >
            <ClipboardCheck className="w-5 h-5" />
            <span>Morning Check</span>
          </button>

          <button
            onClick={() => setActiveTab('logs')}
            className={`flex flex-col items-center justify-center gap-1 text-xs font-medium ${
              activeTab === 'logs' ? 'text-amber-400' : 'text-slate-400'
            }`}
          >
            <History className="w-5 h-5" />
            <span>Logs & Parts</span>
          </button>
        </div>
      </nav>
    </div>
  );
}

function SkiDetailModal({ ski, logs, onClose, onUpdateSki }) {
  const [hoursInput, setHoursInput] = useState(String(ski.current_hours));
  const [hinInput, setHinInput] = useState(ski.hin);
  const [regoInput, setRegoInput] = useState(ski.rego);
  const [editingDetails, setEditingDetails] = useState(false);

  const [actionType, setActionType] = useState('hours'); // 'hours' | '100hr' | '200hr' | 'breakdown'
  const [notes, setNotes] = useState('');
  const [partsUsed, setPartsUsed] = useState('');

  const metrics = getServiceMetrics(ski);

  const handleSave = async (e) => {
    e.preventDefault();
    const parsedHours = Number(hoursInput);
    if (isNaN(parsedHours) || parsedHours < 0) return;

    let updated = {
      ...ski,
      hin: hinInput.trim(),
      rego: regoInput.trim().toUpperCase(),
      current_hours: parsedHours
    };

    let logEntry = {
      jetski_id: updated.id,
      hin: updated.hin,
      rego: updated.rego,
      engine_hours: parsedHours,
      notes,
      parts_used: partsUsed
    };

    if (actionType === '100hr') {
      updated.last_100hr_service = parsedHours;
      logEntry.log_type = '100hr Service';
      logEntry.notes = notes || 'Completed 100-hour scheduled service';
    } else if (actionType === '200hr') {
      updated.last_100hr_service = parsedHours;
      updated.last_200hr_service = parsedHours;
      logEntry.log_type = '200hr Service';
      logEntry.notes = notes || 'Completed 200-hour major service';
    } else if (actionType === 'breakdown') {
      updated.status = ski.status === 'breakdown' ? 'operational' : 'breakdown';
      logEntry.log_type = updated.status === 'breakdown' ? 'Breakdown' : 'Breakdown Resolved';
      logEntry.notes =
        notes ||
        (updated.status === 'breakdown'
          ? 'Breakdown reported - ski out of service'
          : 'Repaired and returned to service');
    } else {
      logEntry.log_type = 'Hours Update';
      logEntry.notes = notes || `Updated engine hours to ${parsedHours}h`;
    }

    await onUpdateSki(updated, logEntry);
    setNotes('');
    setPartsUsed('');
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-t-3xl sm:rounded-2xl max-h-[90vh] overflow-y-auto p-5">
        <div className="flex items-start justify-between mb-4">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-xl font-black text-white">{ski.id}</h3>
              <span className="text-xs font-mono bg-slate-800 px-2.5 py-1 rounded text-amber-400 font-bold">
                {ski.rego}
              </span>
            </div>
            <p className="text-xs font-mono text-slate-400 mt-0.5">HIN: {ski.hin}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setEditingDetails(!editingDetails)}
              className="text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 px-2.5 py-1.5 rounded-lg"
            >
              {editingDetails ? 'Done' : 'Edit HIN/Rego'}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-full bg-slate-800 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Service Status Summary */}
        <div className="grid grid-cols-2 gap-2.5 mb-4">
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">100hr Service Due @ {metrics.next100Due}h</div>
            <div
              className={`text-base font-bold font-mono mt-0.5 ${
                metrics.rem100 < 0
                  ? 'text-white'
                  : metrics.rem100 <= 10
                  ? 'text-red-400'
                  : metrics.rem100 <= 20
                  ? 'text-amber-400'
                  : 'text-emerald-400'
              }`}
            >
              {metrics.rem100 < 0
                ? `${Math.abs(metrics.rem100)}h OVERDUE`
                : `${metrics.rem100}h remaining`}
            </div>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">200hr Service Due @ {metrics.next200Due}h</div>
            <div
              className={`text-base font-bold font-mono mt-0.5 ${
                metrics.rem200 < 0
                  ? 'text-white'
                  : metrics.rem200 <= 10
                  ? 'text-red-400'
                  : metrics.rem200 <= 20
                  ? 'text-amber-400'
                  : 'text-emerald-400'
              }`}
            >
              {metrics.rem200 < 0
                ? `${Math.abs(metrics.rem200)}h OVERDUE`
                : `${metrics.rem200}h remaining`}
            </div>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-3">
          {editingDetails && (
            <div className="grid grid-cols-2 gap-2.5 p-3 bg-slate-950 rounded-xl border border-slate-800">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Rego</label>
                <input
                  type="text"
                  value={regoInput}
                  onChange={(e) => setRegoInput(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">HIN</label>
                <input
                  type="text"
                  value={hinInput}
                  onChange={(e) => setHinInput(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white font-mono"
                />
              </div>
            </div>
          )}

          {/* Action Selector */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Select Action</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setActionType('hours')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold border ${
                  actionType === 'hours'
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                Update Hours
              </button>
              <button
                type="button"
                onClick={() => setActionType('100hr')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold border ${
                  actionType === '100hr'
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                Log 100hr Service
              </button>
              <button
                type="button"
                onClick={() => setActionType('200hr')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold border ${
                  actionType === '200hr'
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                Log 200hr Service
              </button>
              <button
                type="button"
                onClick={() => setActionType('breakdown')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold border ${
                  actionType === 'breakdown'
                    ? 'bg-purple-600 text-white border-purple-400'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                {ski.status === 'breakdown' ? 'Resolve Breakdown' : 'Log Breakdown'}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Current Engine Hours
            </label>
            <input
              type="number"
              step="0.1"
              inputMode="decimal"
              value={hoursInput}
              onChange={(e) => setHoursInput(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-lg font-mono font-bold text-white"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Breakdown / Service Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Replaced wear ring & carbon seal, oil + filter changed..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white placeholder-slate-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Parts Used (Part # / Description)
            </label>
            <input
              type="text"
              value={partsUsed}
              onChange={(e) => setPartsUsed(e.target.value)}
              placeholder="e.g., XPS Oil Kit, Wear Ring 267000617, Spark Plugs x3"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-slate-500"
            />
          </div>

          <button
            type="submit"
            className="w-full bg-amber-500 hover:bg-amber-400 active:scale-[0.99] text-slate-950 font-extrabold py-3 rounded-xl text-sm shadow-lg"
          >
            Save Record
          </button>
        </form>

        {/* Individual Ski History */}
        {logs.length > 0 && (
          <div className="mt-5 pt-4 border-t border-slate-800">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">
              Recent History ({ski.id})
            </h4>
            <div className="space-y-2 max-h-40 overflow-y-auto">
              {logs.map((l) => (
                <div key={l.id} className="bg-slate-950 rounded-lg p-2.5 text-xs border border-slate-800">
                  <div className="flex justify-between font-semibold text-slate-200">
                    <span>{l.log_type}</span>
                    <span className="font-mono">{l.engine_hours}h</span>
                  </div>
                  {l.notes && <div className="text-slate-400 mt-0.5">{l.notes}</div>}
                  {l.parts_used && <div className="text-amber-400 mt-0.5">Parts: {l.parts_used}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
