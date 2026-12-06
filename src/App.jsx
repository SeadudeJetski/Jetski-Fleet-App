import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Download,
  History,
  Search,
  Wrench,
  X,
  Cloud,
  CloudOff,
  Check,
  AlertOctagon,
  Package,
  Lock,
  LogOut,
  ShieldCheck,
  User,
  Users,
  RotateCcw,
  Plus,
  Trash2,
  FileText,
  FileSpreadsheet,
  KeyRound,
  ScanFace,
  Eye,
  EyeOff,
  RefreshCw
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from './supabaseClient';

// Change BRAND_MARK to 'SEADUDE®' once IP Australia registration is finalised in January
const BRAND_MARK = 'SEADUDE™';
const COPYRIGHT_NOTICE = `© ${new Date().getFullYear()} Seadude JetSki Service PTY LTD • ${BRAND_MARK} is a trade mark of Seadude JetSki Service PTY LTD. All rights reserved.`;

const SESSION_KEY = 'jetski_fleet_session_v1';
const PASSKEY_MAP_KEY = 'jetski_faceid_passkeys_v1';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const DEFAULT_USERS = [
  { id: 'u-seadude', username: 'seadude', display_name: 'Seadude', passcode: '301856', role: 'admin' },
  { id: 'u-wjt', username: 'wjt', display_name: 'Boss', passcode: '123456', role: 'user' },
  { id: 'u-admin', username: 'admin', display_name: 'Admin', passcode: '1234', role: 'admin' },
  { id: 'u-staff', username: 'staff', display_name: 'Ramp Crew', passcode: '0000', role: 'user' }
];

const QUICK_PARTS = [
  'XPS Oil Kit',
  'Oil Filter',
  'Spark Plugs x3',
  'Wear Ring',
  'Carbon Seal',
  'Jet Pump Grease'
];

const isWebAuthnAvailable = () => {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !!navigator.credentials
  );
};

const randomChallenge = () => {
  const arr = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < 32; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return arr;
};

const bufferToBase64Url = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const base64UrlToBuffer = (b64url) => {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (b64.length % 4)) % 4;
  const padded = b64 + '='.repeat(padLen);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
};

const getPasskeyMap = () => {
  try {
    return JSON.parse(localStorage.getItem(PASSKEY_MAP_KEY) || '{}');
  } catch {
    return {};
  }
};

const savePasskeyMap = (map) => {
  localStorage.setItem(PASSKEY_MAP_KEY, JSON.stringify(map));
};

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

    fleet.push({
      id: `SKI-${unitStr}`,
      unit_number: i,
      hin,
      rego,
      model,
      current_hours: 0,
      last_100hr_service: 0,
      last_200hr_service: 0,
      status: 'operational',
      last_precheck_at: null
    });
  }
  return fleet;
};

const mergeUsersList = (remoteUsers, localUsers) => {
  const byUsername = new Map();
  for (const u of DEFAULT_USERS) {
    byUsername.set(u.username.toLowerCase(), u);
  }
  for (const u of localUsers || []) {
    if (u?.username) {
      byUsername.set(u.username.toLowerCase(), u);
    }
  }
  for (const u of remoteUsers || []) {
    if (u?.username) {
      byUsername.set(u.username.toLowerCase(), u);
    }
  }
  return Array.from(byUsername.values());
};

// Computes next service milestones from the exact last-serviced hours so completing
// a 100h or 200h service at any hour count restarts the countdown cleanly to +100h / +200h.
const getServiceMetrics = (ski) => {
  const hrs = Number(ski.current_hours) || 0;
  const last100 = Number(ski.last_100hr_service) || 0;
  const last200 = Number(ski.last_200hr_service) || 0;

  let next100Due = last100 + 100;
  while (next100Due <= hrs && hrs - last100 >= 100) {
    next100Due += 100;
  }

  let next200Due = last200 + 200;
  while (next200Due <= hrs && hrs - last200 >= 200) {
    next200Due += 200;
  }

  const rem100 = Number((next100Due - hrs).toFixed(1));
  const rem200 = Number((next200Due - hrs).toFixed(1));
  const lowestRem = Math.min(rem100, rem200);

  let tier = 'green';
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

const formatDeltaSummary = (prevHours, nextHours) => {
  const prevNum = Number(prevHours) || 0;
  const nextNum = Number(nextHours) || 0;
  const diff = Number((nextNum - prevNum).toFixed(1));
  if (diff > 0) return `${prevNum}h → ${nextNum}h (+${diff}h)`;
  if (diff < 0) return `${prevNum}h → ${nextNum}h (${diff}h)`;
  return `${nextNum}h (no hour change)`;
};

const escapeCSV = (val) => {
  if (val === null || val === undefined) return '""';
  const str = String(val).replace(/"/g, '""');
  return `"${str}"`;
};

const escapeHTML = (val) => {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
};

export default function App() {
  const [fleet, setFleet] = useState([]);
  const [logs, setLogs] = useState([]);
  const [users, setUsers] = useState(DEFAULT_USERS);
  const [currentUser, setCurrentUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [cloudConnected, setCloudConnected] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [activeTab, setActiveTab] = useState('fleet');
  const [filterTier, setFilterTier] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSki, setSelectedSki] = useState(null);
  const [toast, setToast] = useState(null);

  const [precheckDrafts, setPrecheckDrafts] = useState({});
  const [precheckNotes, setPrecheckNotes] = useState({});
  const [onlyUncheckedMorning, setOnlyUncheckedMorning] = useState(false);

  const [logFilter, setLogFilter] = useState('all');

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    const checkSession = () => {
      try {
        const raw = localStorage.getItem(SESSION_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.user && parsed.expiresAt && Date.now() < parsed.expiresAt) {
          setCurrentUser(parsed.user);
        } else {
          localStorage.removeItem(SESSION_KEY);
          setCurrentUser(null);
        }
      } catch {
        localStorage.removeItem(SESSION_KEY);
      }
    };

    checkSession();
    const interval = setInterval(checkSession, 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const fetchLiveCloudState = useCallback(async (isManual = false) => {
    const savedFleet = localStorage.getItem('jetski_fleet_v1');
    const savedLogs = localStorage.getItem('jetski_logs_v1');
    const savedUsers = localStorage.getItem('jetski_users_v1');

    const fallbackFleet = savedFleet ? JSON.parse(savedFleet) : generateInitialFleet();
    const fallbackLogs = savedLogs ? JSON.parse(savedLogs) : [];
    const fallbackUsers = savedUsers ? mergeUsersList(JSON.parse(savedUsers), DEFAULT_USERS) : DEFAULT_USERS;

    if (!isSupabaseConfigured || !supabase) {
      setCloudConnected(false);
      setFleet(fallbackFleet);
      if (!savedFleet) localStorage.setItem('jetski_fleet_v1', JSON.stringify(fallbackFleet));
      setLogs(fallbackLogs);
      setUsers(fallbackUsers);
      if (!savedUsers) localStorage.setItem('jetski_users_v1', JSON.stringify(fallbackUsers));
      return;
    }

    if (isManual) setSyncing(true);
    try {
      const { data: skiData, error: skiErr } = await supabase
        .from('jetskis')
        .select('*')
        .order('unit_number', { ascending: true });

      if (skiErr) {
        setCloudConnected(false);
        setFleet(fallbackFleet);
        setLogs(fallbackLogs);
        setUsers(fallbackUsers);
        if (isManual) showToast('Using offline cache — check Supabase table setup');
        return;
      }

      setCloudConnected(true);
      if (skiData && skiData.length > 0) {
        setFleet(skiData);
        localStorage.setItem('jetski_fleet_v1', JSON.stringify(skiData));
      } else {
        setFleet(fallbackFleet);
        localStorage.setItem('jetski_fleet_v1', JSON.stringify(fallbackFleet));
        await supabase.from('jetskis').upsert(fallbackFleet);
      }

      const { data: logData } = await supabase
        .from('maintenance_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500);
      if (logData) {
        setLogs(logData);
        localStorage.setItem('jetski_logs_v1', JSON.stringify(logData));
      }

      const { data: userData, error: userErr } = await supabase
        .from('fleet_users')
        .select('*')
        .order('created_at', { ascending: true });

      if (!userErr) {
        const merged = mergeUsersList(userData || [], fallbackUsers);
        setUsers(merged);
        localStorage.setItem('jetski_users_v1', JSON.stringify(merged));

        const existingUsernames = new Set((userData || []).map((u) => u.username?.toLowerCase()));
        const missingDefaults = DEFAULT_USERS.filter(
          (u) => !existingUsernames.has(u.username.toLowerCase())
        );
        if (missingDefaults.length > 0) {
          await supabase.from('fleet_users').upsert(missingDefaults, { onConflict: 'username' });
        }
      } else {
        setUsers(fallbackUsers);
      }

      if (isManual) showToast('Synced live with cloud');
    } catch (err) {
      console.warn('Supabase sync error:', err);
      setCloudConnected(false);
      setFleet(fallbackFleet);
      setLogs(fallbackLogs);
      setUsers(fallbackUsers);
    } finally {
      if (isManual) setSyncing(false);
    }
  }, [showToast]);

  useEffect(() => {
    let active = true;
    const init = async () => {
      setLoading(true);
      await fetchLiveCloudState(false);
      if (active) setLoading(false);
    };
    init();
    return () => {
      active = false;
    };
  }, [fetchLiveCloudState]);

  useEffect(() => {
    if (!cloudConnected || !supabase) return;

    const channel = supabase
      .channel('seadude-fleet-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jetskis' }, () => {
        fetchLiveCloudState(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'maintenance_logs' }, () => {
        fetchLiveCloudState(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fleet_users' }, () => {
        fetchLiveCloudState(false);
      })
      .subscribe();

    const pollInterval = setInterval(() => {
      fetchLiveCloudState(false);
    }, 15000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchLiveCloudState(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      supabase.removeChannel(channel);
      clearInterval(pollInterval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [cloudConnected, fetchLiveCloudState]);

  const handleLogin = (userObj) => {
    const session = {
      user: userObj,
      loggedInAt: Date.now(),
      expiresAt: Date.now() + SEVEN_DAYS_MS
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    setCurrentUser(userObj);
    setActiveTab('fleet');
    fetchLiveCloudState(false);
  };

  const handleLogout = () => {
    localStorage.removeItem(SESSION_KEY);
    setCurrentUser(null);
    setSelectedSki(null);
  };

  const saveFleetState = async (updatedFleet, changedSki = null) => {
    setFleet(updatedFleet);
    localStorage.setItem('jetski_fleet_v1', JSON.stringify(updatedFleet));
    if (cloudConnected && supabase && changedSki) {
      const { error } = await supabase.from('jetskis').upsert(changedSki);
      if (error) console.warn('Supabase save error:', error.message);
    }
  };

  const handleResetAllHours = async () => {
    const resetFleet = fleet.map((s) => ({
      ...s,
      current_hours: 0,
      last_100hr_service: 0,
      last_200hr_service: 0,
      status: 'operational',
      last_precheck_at: null
    }));
    setFleet(resetFleet);
    localStorage.setItem('jetski_fleet_v1', JSON.stringify(resetFleet));
    if (cloudConnected && supabase) {
      const { error } = await supabase.from('jetskis').upsert(resetFleet);
      if (error) console.warn('Supabase reset error:', error.message);
    }
    await addLogEntry({
      jetski_id: 'ALL-FLEET',
      hin: 'ALL',
      rego: 'FLEET',
      log_type: 'Fleet Reset',
      engine_hours: 0,
      hours_delta: 'Reset all to 0h',
      notes: 'Admin reset all 34 skis back to 0 hours',
      parts_used: ''
    });
    showToast('All 34 skis reset to 0h');
  };

  const addLogEntry = async (entry) => {
    const newLog = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      created_at: new Date().toISOString(),
      logged_by: currentUser ? currentUser.display_name : 'Unknown',
      ...entry
    };
    const updatedLogs = [newLog, ...logs];
    setLogs(updatedLogs);
    localStorage.setItem('jetski_logs_v1', JSON.stringify(updatedLogs));

    if (cloudConnected && supabase) {
      const { error } = await supabase.from('maintenance_logs').insert(newLog);
      if (error) console.warn('Supabase log insert error:', error.message);
    }
  };

  // Admin-only control to reset an individual ski's hours & service counters, and/or erase its log history
  const handleAdminResetSingleSki = async (ski, { resetHoursToZero = true, eraseHistory = false }) => {
    if (!currentUser || currentUser.role !== 'admin') {
      showToast('Admin permission required');
      return;
    }

    const updatedSki = {
      ...ski,
      current_hours: resetHoursToZero ? 0 : ski.current_hours,
      last_100hr_service: resetHoursToZero ? 0 : ski.last_100hr_service,
      last_200hr_service: resetHoursToZero ? 0 : ski.last_200hr_service,
      status: resetHoursToZero ? 'operational' : ski.status,
      last_precheck_at: resetHoursToZero ? null : ski.last_precheck_at
    };

    const updatedFleet = fleet.map((s) => (s.id === ski.id ? updatedSki : s));
    setFleet(updatedFleet);
    localStorage.setItem('jetski_fleet_v1', JSON.stringify(updatedFleet));

    if (cloudConnected && supabase) {
      await supabase.from('jetskis').upsert(updatedSki);
    }

    let nextLogs = logs;
    if (eraseHistory) {
      nextLogs = logs.filter((l) => l.jetski_id !== ski.id);
      if (cloudConnected && supabase) {
        await supabase.from('maintenance_logs').delete().eq('jetski_id', ski.id);
      }
    }

    if (resetHoursToZero && !eraseHistory) {
      const resetLog = {
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        created_at: new Date().toISOString(),
        logged_by: currentUser.display_name,
        jetski_id: updatedSki.id,
        hin: updatedSki.hin,
        rego: updatedSki.rego,
        log_type: 'Ski Reset',
        engine_hours: 0,
        hours_delta: `${ski.current_hours}h → 0h (Reset)`,
        notes: 'Admin reset ski hours & service counters to 0h',
        parts_used: ''
      };
      nextLogs = [resetLog, ...nextLogs];
      if (cloudConnected && supabase) {
        await supabase.from('maintenance_logs').insert(resetLog);
      }
    }

    setLogs(nextLogs);
    localStorage.setItem('jetski_logs_v1', JSON.stringify(nextLogs));
    setSelectedSki(updatedSki);

    if (resetHoursToZero && eraseHistory) {
      showToast(`${updatedSki.id} reset to 0h & history erased`);
    } else if (eraseHistory) {
      showToast(`Erased all history for ${updatedSki.id}`);
    } else {
      showToast(`Reset ${updatedSki.id} to 0h`);
    }
  };

  const isAdmin = currentUser?.role === 'admin';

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

  const counts = useMemo(() => {
    let black = 0,
      red = 0,
      amber = 0,
      green = 0,
      breakdown = 0,
      checkedToday = 0;
    const todayStr = new Date().toDateString();
    fleet.forEach((ski) => {
      const m = getServiceMetrics(ski);
      if (m.tier === 'black') black++;
      else if (m.tier === 'red') red++;
      else if (m.tier === 'amber') amber++;
      else green++;
      if (ski.status === 'breakdown') breakdown++;
      if (ski.last_precheck_at && new Date(ski.last_precheck_at).toDateString() === todayStr) {
        checkedToday++;
      }
    });
    return { black, red, amber, green, breakdown, checkedToday };
  }, [fleet]);

  const handlePrecheckPass = async (ski) => {
    const prevHours = Number(ski.current_hours) || 0;
    const rawVal = precheckDrafts[ski.id];
    const newHours = rawVal !== undefined && rawVal !== '' ? Number(rawVal) : prevHours;

    if (isNaN(newHours) || newHours < 0) {
      showToast('Enter valid engine hours');
      return;
    }

    if (!isAdmin && newHours < prevHours) {
      showToast(`Hours can only go up (current: ${prevHours}h)`);
      return;
    }

    let nextLast100 = Number(ski.last_100hr_service) || 0;
    let nextLast200 = Number(ski.last_200hr_service) || 0;
    if (prevHours === 0 && newHours > 0) {
      nextLast100 = Math.floor(newHours / 100) * 100;
      nextLast200 = Math.floor(newHours / 200) * 200;
    }

    const deltaText = formatDeltaSummary(prevHours, newHours);

    const updatedSki = {
      ...ski,
      current_hours: newHours,
      last_100hr_service: nextLast100,
      last_200hr_service: nextLast200,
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
      hours_delta: deltaText,
      notes: precheckNotes[ski.id] || `Checked (${deltaText}) — Ready for water`,
      parts_used: ''
    });

    setPrecheckDrafts((prev) => {
      const copy = { ...prev };
      delete copy[ski.id];
      return copy;
    });
    setPrecheckNotes((prev) => {
      const copy = { ...prev };
      delete copy[ski.id];
      return copy;
    });
    showToast(`${ski.id} (${ski.rego}) • ${deltaText}`);
  };

  const handlePrecheckFail = async (ski) => {
    const prevHours = Number(ski.current_hours) || 0;
    const rawVal = precheckDrafts[ski.id];
    const parsed = rawVal !== undefined && rawVal !== '' ? Number(rawVal) : prevHours;

    if (!isNaN(parsed) && !isAdmin && parsed < prevHours) {
      showToast(`Hours can only go up (current: ${prevHours}h)`);
      return;
    }

    const finalHours = !isNaN(parsed) && parsed >= 0 ? parsed : prevHours;
    const deltaText = formatDeltaSummary(prevHours, finalHours);
    const reason = precheckNotes[ski.id] || `Tagged out at ramp (${deltaText})`;

    const updatedSki = {
      ...ski,
      current_hours: finalHours,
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
      engine_hours: finalHours,
      hours_delta: deltaText,
      notes: reason,
      parts_used: ''
    });

    showToast(`${ski.id} TAGGED OUT (${deltaText})`);
  };

  const filteredLogs = useMemo(() => {
    if (logFilter === 'all') return logs;
    if (logFilter === 'service') return logs.filter((l) => l.log_type?.includes('Service'));
    if (logFilter === 'breakdown') return logs.filter((l) => l.log_type?.includes('Breakdown'));
    if (logFilter === 'parts') return logs.filter((l) => l.parts_used && l.parts_used.trim().length > 0);
    if (logFilter === 'precheck') return logs.filter((l) => l.log_type === 'Morning Pre-Check');
    return logs;
  }, [logs, logFilter]);

  const exportFleetCSV = () => {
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
        escapeCSV(s.id),
        escapeCSV(s.rego),
        escapeCSV(s.hin),
        escapeCSV(s.model),
        escapeCSV(s.current_hours),
        escapeCSV(m.next100Due),
        escapeCSV(m.rem100),
        escapeCSV(m.next200Due),
        escapeCSV(m.rem200),
        escapeCSV(m.label),
        escapeCSV(s.status.toUpperCase())
      ].join(',');
    });
    const footer = ['', [escapeCSV(COPYRIGHT_NOTICE)].join(',')];
    const csvContent = [headers.join(','), ...rows, ...footer].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SEADUDE_Fleet_Overview_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const exportSingleSkiCSV = async (ski) => {
    let skiLogs = logs.filter((l) => l.jetski_id === ski.id);
    if (cloudConnected && supabase) {
      const { data } = await supabase
        .from('maintenance_logs')
        .select('*')
        .eq('jetski_id', ski.id)
        .order('created_at', { ascending: true });
      if (data && data.length > 0) {
        skiLogs = data;
      }
    } else {
      skiLogs = [...skiLogs].reverse();
    }

    const m = getServiceMetrics(ski);
    const summaryBlock = [
      [`${BRAND_MARK} WARRANTY & SERVICE RECORD REPORT`],
      ['Issued By', 'Seadude JetSki Service PTY LTD'],
      ['Generated Date', new Date().toLocaleString()],
      ['Unit Number', ski.id],
      ['Registration (Rego)', ski.rego],
      ['Hull Identification Number (HIN)', ski.hin],
      ['Model', ski.model],
      ['Current Engine Hours', `${ski.current_hours}h`],
      ['Last 100hr Service Milestone', `${ski.last_100hr_service}h (Next Due @ ${m.next100Due}h)`],
      ['Last 200hr Service Milestone', `${ski.last_200hr_service}h (Next Due @ ${m.next200Due}h)`],
      ['Current Operational Status', ski.status.toUpperCase()],
      []
    ].map((row) => row.map(escapeCSV).join(','));

    const tableHeaders = [
      'Date & Time',
      'Unit',
      'Rego',
      'HIN',
      'Record Type',
      'Engine Hours',
      'Hours Change',
      'Work / Inspection Notes',
      'Parts Used',
      'Technician / Logged By'
    ].map(escapeCSV).join(',');

    const tableRows =
      skiLogs.length > 0
        ? skiLogs.map((l) =>
            [
              escapeCSV(new Date(l.created_at).toLocaleString()),
              escapeCSV(l.jetski_id),
              escapeCSV(l.rego || ski.rego),
              escapeCSV(l.hin || ski.hin),
              escapeCSV(l.log_type),
              escapeCSV(`${l.engine_hours}h`),
              escapeCSV(l.hours_delta || `${l.engine_hours}h`),
              escapeCSV(l.notes || ''),
              escapeCSV(l.parts_used || ''),
              escapeCSV(l.logged_by || 'Recorded')
            ].join(',')
          )
        : [[escapeCSV('No historical entries recorded yet'), '', '', '', '', '', '', '', '', ''].join(',')];

    const footerBlock = ['', escapeCSV(COPYRIGHT_NOTICE)];
    const csvString = [...summaryBlock, tableHeaders, ...tableRows, ...footerBlock].join('\n');
    const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SEADUDE_Warranty_${ski.id}_${ski.rego}_${ski.hin}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(`Downloaded CSV for ${ski.id} (${ski.rego})`);
  };

  const exportSingleSkiPDF = async (ski) => {
    let skiLogs = logs.filter((l) => l.jetski_id === ski.id);
    if (cloudConnected && supabase) {
      const { data } = await supabase
        .from('maintenance_logs')
        .select('*')
        .eq('jetski_id', ski.id)
        .order('created_at', { ascending: true });
      if (data && data.length > 0) {
        skiLogs = data;
      }
    } else {
      skiLogs = [...skiLogs].reverse();
    }

    const m = getServiceMetrics(ski);
    const rowsHtml =
      skiLogs.length > 0
        ? skiLogs
            .map(
              (l) => `
          <tr>
            <td>${escapeHTML(new Date(l.created_at).toLocaleString())}</td>
            <td><strong>${escapeHTML(l.log_type)}</strong></td>
            <td style="font-family:monospace;">${escapeHTML(l.hours_delta || `${l.engine_hours}h`)}</td>
            <td>${escapeHTML(l.notes || '-')}</td>
            <td>${escapeHTML(l.parts_used || '-')}</td>
            <td>${escapeHTML(l.logged_by || '-')}</td>
          </tr>
        `
            )
            .join('')
        : `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:16px;">No maintenance or pre-check entries logged yet.</td></tr>`;

    const htmlDoc = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHTML(BRAND_MARK)} Warranty Service Record - ${escapeHTML(ski.id)} (${escapeHTML(ski.rego)})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 28px; font-size: 12px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 18px; }
    .brand { font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #b45309; margin-bottom: 4px; }
    .title { font-size: 20px; font-weight: 800; margin: 0; }
    .subtitle { color: #475569; margin-top: 4px; font-size: 12px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 18px; }
    .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; background: #f8fafc; }
    .box-label { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .box-val { font-size: 14px; font-weight: 700; margin-top: 3px; font-family: monospace; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th { background: #0f172a; color: #fff; text-align: left; padding: 8px; font-size: 11px; }
    td { border-bottom: 1px solid #e2e8f0; padding: 8px; vertical-align: top; }
    tr:nth-child(even) td { background: #f8fafc; }
    .footer { margin-top: 24px; font-size: 10px; color: #475569; border-top: 1px solid #cbd5e1; padding-top: 10px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    @media print {
      body { margin: 12mm; }
      .no-print { display: none; }
    }
  </style>
</head>
<body>
  <div class="no-print" style="background:#fef3c7;border:1px solid #f59e0b;padding:10px 14px;border-radius:8px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;">
    <span><strong>Warranty Report Ready:</strong> Tap Print / Save as PDF to save or share this record.</span>
    <button onclick="window.print()" style="background:#0f172a;color:#fff;border:none;padding:8px 14px;border-radius:6px;font-weight:700;cursor:pointer;">Print / Save PDF</button>
  </div>

  <div class="header">
    <div>
      <div class="brand">${escapeHTML(BRAND_MARK)} • Seadude JetSki Service PTY LTD</div>
      <h1 class="title">JetSki Maintenance &amp; Warranty Service Record</h1>
      <div class="subtitle">Official Fleet Log Export • Generated ${escapeHTML(new Date().toLocaleString())}</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:18px;font-weight:800;">${escapeHTML(ski.id)}</div>
      <div style="font-family:monospace;font-weight:700;color:#b45309;">Rego: ${escapeHTML(ski.rego)}</div>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <div class="box-label">Hull Identification Number (HIN)</div>
      <div class="box-val">${escapeHTML(ski.hin)}</div>
    </div>
    <div class="box">
      <div class="box-label">Model &amp; Status</div>
      <div class="box-val" style="font-family:inherit;">${escapeHTML(ski.model)} (${escapeHTML(ski.status.toUpperCase())})</div>
    </div>
    <div class="box">
      <div class="box-label">Current Engine Hours</div>
      <div class="box-val">${escapeHTML(ski.current_hours)} hrs</div>
    </div>
    <div class="box">
      <div class="box-label">100hr Service Interval</div>
      <div class="box-val">Last: ${escapeHTML(ski.last_100hr_service)}h • Next: ${escapeHTML(m.next100Due)}h</div>
    </div>
    <div class="box">
      <div class="box-label">200hr Service Interval</div>
      <div class="box-val">Last: ${escapeHTML(ski.last_200hr_service)}h • Next: ${escapeHTML(m.next200Due)}h</div>
    </div>
    <div class="box">
      <div class="box-label">Total Logged Entries</div>
      <div class="box-val">${skiLogs.length} records</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:16%;">Date &amp; Time</th>
        <th style="width:15%;">Type</th>
        <th style="width:16%;">Hours / Delta</th>
        <th style="width:25%;">Service / Inspection Notes</th>
        <th style="width:16%;">Parts Used</th>
        <th style="width:12%;">Logged By</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <div class="footer">
    <span>Unit: ${escapeHTML(ski.id)} | Rego: ${escapeHTML(ski.rego)} | HIN: ${escapeHTML(ski.hin)}</span>
    <span>${escapeHTML(COPYRIGHT_NOTICE)}</span>
  </div>
</body>
</html>`;

    const printWin = window.open('', '_blank');
    if (printWin) {
      printWin.document.open();
      printWin.document.write(htmlDoc);
      printWin.document.close();
      setTimeout(() => {
        try {
          printWin.focus();
          printWin.print();
        } catch {
          // User can tap Print button inside opened tab on iOS
        }
      }, 350);
    } else {
      const blob = new Blob([htmlDoc], { type: 'text/html;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `SEADUDE_Warranty_${ski.id}_${ski.rego}.html`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast(`Downloaded printable report for ${ski.id}`);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-300 text-sm">
        Loading 34-Ski Fleet...
      </div>
    );
  }

  if (!currentUser) {
    return (
      <LoginScreen
        users={users}
        onLogin={handleLogin}
        cloudConnected={cloudConnected}
        showToast={showToast}
      />
    );
  }

  const precheckList = fleet.filter((ski) => {
    if (!onlyUncheckedMorning) return true;
    const checkedToday =
      ski.last_precheck_at && new Date(ski.last_precheck_at).toDateString() === new Date().toDateString();
    return !checkedToday;
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-24 flex flex-col">
      <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 py-3">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight text-white flex items-center gap-2">
              <Wrench className="w-5 h-5 text-amber-500 shrink-0" />
              <span className="truncate">{BRAND_MARK} Fleet Manager</span>
            </h1>
            <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5 flex-wrap">
              <span className="flex items-center gap-1">
                {cloudConnected ? (
                  <>
                    <Cloud className="w-3 h-3 text-emerald-400" /> Live Sync
                  </>
                ) : (
                  <>
                    <CloudOff className="w-3 h-3 text-amber-400" /> Local Mode
                  </>
                )}
              </span>
              <span>•</span>
              <span className={`font-semibold flex items-center gap-1 ${isAdmin ? 'text-amber-400' : 'text-sky-400'}`}>
                {isAdmin ? <ShieldCheck className="w-3 h-3" /> : <User className="w-3 h-3" />}
                {currentUser.display_name} ({isAdmin ? 'Admin' : 'Staff'})
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => fetchLiveCloudState(true)}
              className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 text-xs font-medium px-2.5 py-2 rounded-lg border border-slate-700 transition"
              title="Refresh Live Data"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin text-amber-400' : ''}`} />
              <span className="hidden sm:inline">Sync</span>
            </button>
            <button
              onClick={exportFleetCSV}
              className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 text-xs font-medium px-2.5 py-2 rounded-lg border border-slate-700 transition"
              title="Export Full Fleet Overview CSV"
            >
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Fleet CSV</span>
            </button>
            <button
              onClick={handleLogout}
              className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-300 text-xs font-medium px-2.5 py-2 rounded-lg border border-slate-700 transition"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          </div>
        </div>
      </header>

      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 bg-slate-800 border border-amber-500/50 text-white px-4 py-2.5 rounded-full shadow-2xl text-sm font-medium flex items-center gap-2 max-w-[90vw]">
          <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="truncate">{toast}</span>
        </div>
      )}

      <main className="max-w-5xl w-full mx-auto px-4 pt-4 flex-1">
        {activeTab === 'fleet' && (
          <>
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

            <div className="relative mb-4">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Quick search Unit (SKI-01), Rego (WHI01Q), or HIN..."
                className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-10 pr-9 py-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {processedFleet.map((ski) => {
                const { tier, next100Due, next200Due, rem100, rem200, label } = ski.metrics;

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
                        <div className="opacity-70 text-[10px] uppercase">100hr @ {next100Due}h</div>
                        <div className="font-bold font-mono mt-0.5">
                          {rem100 < 0 ? `${Math.abs(rem100)}h OVERDUE` : `${rem100}h left`}
                        </div>
                      </div>
                      <div className="bg-black/25 rounded-lg p-2">
                        <div className="opacity-70 text-[10px] uppercase">200hr @ {next200Due}h</div>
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

        {activeTab === 'precheck' && (
          <div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 mb-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <ClipboardCheck className="w-5 h-5 text-amber-400" />
                    Morning Ramp Pre-Check
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Checked today: <strong className="text-emerald-400">{counts.checkedToday} / {fleet.length}</strong> skis.
                    {!isAdmin && ' Hours can only increase.'}
                  </p>
                </div>

                <button
                  onClick={() => setOnlyUncheckedMorning(!onlyUncheckedMorning)}
                  className={`text-xs font-semibold px-3 py-2 rounded-xl border transition ${
                    onlyUncheckedMorning
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-800 text-slate-300 border-slate-700'
                  }`}
                >
                  {onlyUncheckedMorning ? 'Showing Unchecked Only' : 'Show Unchecked Only'}
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              {precheckList.map((ski) => {
                const { tier, lowestRem } = getServiceMetrics(ski);
                const checkedToday =
                  ski.last_precheck_at &&
                  new Date(ski.last_precheck_at).toDateString() === new Date().toDateString();

                const draftNum = Number(precheckDrafts[ski.id]);
                const hasValidDraft =
                  precheckDrafts[ski.id] !== undefined &&
                  precheckDrafts[ski.id] !== '' &&
                  !isNaN(draftNum);
                const diffPreview = hasValidDraft
                  ? Number((draftNum - Number(ski.current_hours)).toFixed(1))
                  : 0;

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
                        Prev: <strong className="text-white">{ski.current_hours}h</strong>
                        {hasValidDraft && diffPreview !== 0 && (
                          <span className={`ml-1.5 font-bold ${diffPreview > 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
                            ({diffPreview > 0 ? `+${diffPreview}h` : `${diffPreview}h`})
                          </span>
                        )}{' '}
                        •{' '}
                        <span className={lowestRem <= 20 ? 'text-amber-400 font-bold' : ''}>
                          {lowestRem < 0 ? `${Math.abs(lowestRem)}h overdue` : `${lowestRem}h to svc`}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        step="0.1"
                        min={!isAdmin ? ski.current_hours : 0}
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
                        className="bg-red-600/90 hover:bg-red-500 active:scale-95 text-white font-bold text-xs px-3.5 py-2.5 rounded-lg shrink-0"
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

        {activeTab === 'logs' && (
          <div>
            <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <History className="w-5 h-5 text-amber-400" />
                Maintenance, Breakdowns & Parts Log
              </h2>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'precheck', label: 'Pre-Checks' },
                  { id: 'service', label: 'Services' },
                  { id: 'breakdown', label: 'Breakdowns' },
                  { id: 'parts', label: 'Parts Used' }
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setLogFilter(f.id)}
                    className={`text-xs font-semibold px-2.5 py-1.5 rounded-lg border shrink-0 transition ${
                      logFilter === f.id
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-slate-900 text-slate-300 border-slate-800'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredLogs.length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-slate-400 text-sm">
                No matching logs recorded yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredLogs.map((log) => (
                  <div
                    key={log.id}
                    className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-white">{log.jetski_id}</span>
                        <span className="text-xs font-mono text-slate-400">{log.rego}</span>
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                            log.log_type?.includes('Breakdown')
                              ? 'bg-red-500/20 text-red-300'
                              : log.log_type?.includes('Service')
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {log.log_type}
                        </span>
                      </div>
                      <span className="text-xs font-mono font-bold text-emerald-400 shrink-0">
                        {log.hours_delta || `${log.engine_hours}h`}
                      </span>
                    </div>
                    {log.notes && <p className="text-slate-300 text-xs mt-1">{log.notes}</p>}
                    {log.parts_used && (
                      <div className="mt-2 text-xs bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-amber-300 flex items-center gap-1.5">
                        <Package className="w-3.5 h-3.5 shrink-0" />
                        <span>Parts: {log.parts_used}</span>
                      </div>
                    )}
                    <div className="text-[10px] text-slate-500 mt-1.5 flex items-center justify-between">
                      <span>{new Date(log.created_at).toLocaleString()}</span>
                      {log.logged_by && <span className="text-slate-400 font-medium">By: {log.logged_by}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'admin' && isAdmin && (
          <AdminPanel
            fleet={fleet}
            users={users}
            setUsers={setUsers}
            currentUser={currentUser}
            onUpdateCurrentUser={(nextUser) => {
              setCurrentUser(nextUser);
              try {
                const raw = localStorage.getItem(SESSION_KEY);
                if (raw) {
                  const parsed = JSON.parse(raw);
                  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...parsed, user: nextUser }));
                }
              } catch {
                // ignore
              }
            }}
            cloudConnected={cloudConnected}
            onResetAllHours={handleResetAllHours}
            onAdminResetSingleSki={handleAdminResetSingleSki}
            showToast={showToast}
          />
        )}

        <footer className="mt-8 mb-4 pt-4 border-t border-slate-800/80 text-center text-[11px] text-slate-500">
          {COPYRIGHT_NOTICE}
        </footer>
      </main>

      {selectedSki && (
        <SkiDetailModal
          ski={selectedSki}
          isAdmin={isAdmin}
          logs={logs.filter((l) => l.jetski_id === selectedSki.id)}
          onClose={() => setSelectedSki(null)}
          onExportCSV={() => exportSingleSkiCSV(selectedSki)}
          onExportPDF={() => exportSingleSkiPDF(selectedSki)}
          onAdminResetSki={(options) => handleAdminResetSingleSki(selectedSki, options)}
          onUpdateSki={async (updated, oldId, logEntry, closeAfter = false) => {
            const updatedFleet = fleet.map((s) => (s.id === oldId ? updated : s));
            setFleet(updatedFleet);
            localStorage.setItem('jetski_fleet_v1', JSON.stringify(updatedFleet));

            if (cloudConnected && supabase) {
              if (oldId !== updated.id) {
                await supabase.from('jetskis').delete().eq('id', oldId);
              }
              await supabase.from('jetskis').upsert(updated);
            }

            if (logEntry) await addLogEntry(logEntry);
            if (closeAfter) {
              setSelectedSki(null);
            } else {
              setSelectedSki(updated);
            }
            showToast(`${updated.id} • ${logEntry?.hours_delta || `${updated.current_hours}h`}`);
          }}
        />
      )}

      <nav className="fixed bottom-0 inset-x-0 z-30 bg-slate-900/95 backdrop-blur border-t border-slate-800 pb-[env(safe-area-inset-bottom)]">
        <div className={`max-w-md mx-auto grid ${isAdmin ? 'grid-cols-4' : 'grid-cols-3'} h-16`}>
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

          {isAdmin && (
            <button
              onClick={() => setActiveTab('admin')}
              className={`flex flex-col items-center justify-center gap-1 text-xs font-medium ${
                activeTab === 'admin' ? 'text-amber-400' : 'text-slate-400'
              }`}
            >
              <ShieldCheck className="w-5 h-5" />
              <span>Admin</span>
            </button>
          )}
        </div>
      </nav>
    </div>
  );
}

function LoginScreen({ users, onLogin, cloudConnected, showToast }) {
  const [username, setUsername] = useState('');
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [error, setError] = useState('');
  const [biometricBusy, setBiometricBusy] = useState(false);

  const passkeys = useMemo(() => getPasskeyMap(), [currentUserLoginTick(users)]);
  const enrolledUsers = useMemo(
    () => users.filter((u) => !!passkeys[u.username.toLowerCase()]),
    [users, passkeys]
  );
  const webAuthnSupported = isWebAuthnAvailable();

  const handleSubmit = (e) => {
    e.preventDefault();
    const cleanUser = username.trim().toLowerCase();
    const cleanPass = passcode.trim();

    const matched = users.find(
      (u) => u.username.toLowerCase() === cleanUser && String(u.passcode) === cleanPass
    );

    if (!matched) {
      setError('Invalid username or passcode');
      return;
    }

    setError('');
    onLogin(matched);
  };

  const handleFaceIdSignIn = async () => {
    setError('');
    if (!webAuthnSupported) {
      setError('Face ID / Passkeys require a secure HTTPS connection on a supported device.');
      return;
    }

    const cleanTarget = username.trim().toLowerCase();
    const candidateEntries = cleanTarget
      ? Object.entries(passkeys).filter(([u]) => u === cleanTarget)
      : Object.entries(passkeys);

    if (candidateEntries.length === 0) {
      setError(
        'No Face ID passkey enrolled on this device yet. Sign in with your username & passcode, open Admin, and tap "Enable Face ID".'
      );
      return;
    }

    setBiometricBusy(true);
    try {
      const allowCredentials = candidateEntries.map(([, rec]) => ({
        id: base64UrlToBuffer(rec.credentialId),
        type: 'public-key',
        transports: ['internal']
      }));

      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: randomChallenge(),
          allowCredentials,
          userVerification: 'required',
          timeout: 60000
        }
      });

      if (!assertion) {
        setError('Face ID verification cancelled.');
        setBiometricBusy(false);
        return;
      }

      const matchedIdB64 = bufferToBase64Url(assertion.rawId);
      const matchedEntry = candidateEntries.find(([, rec]) => rec.credentialId === matchedIdB64);
      const matchedUsername = matchedEntry ? matchedEntry[0] : candidateEntries[0][0];
      const matchedUserObj = users.find((u) => u.username.toLowerCase() === matchedUsername);

      if (!matchedUserObj) {
        setError('Linked account no longer exists.');
        setBiometricBusy(false);
        return;
      }

      showToast(`Signed in with Face ID as ${matchedUserObj.display_name}`);
      onLogin(matchedUserObj);
    } catch (err) {
      if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
        setError('Face ID passkeys require HTTPS. Open your Vercel https:// link to use Face ID.');
      } else {
        setError(err?.message || 'Face ID sign-in was cancelled or not available.');
      }
    } finally {
      setBiometricBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-5">
      <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl">
        <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mb-4">
          <Lock className="w-6 h-6 text-amber-400" />
        </div>

        <div className="text-[11px] font-extrabold uppercase tracking-wider text-amber-400">
          {BRAND_MARK}
        </div>
        <h1 className="text-xl font-black text-white mt-0.5">JetSki Fleet Login</h1>
        <p className="text-xs text-slate-400 mt-1">
          Authorised personnel only. Your login stays active on this device for 7 days.
        </p>

        {webAuthnSupported && (
          <div className="mt-4">
            <button
              type="button"
              onClick={handleFaceIdSignIn}
              disabled={biometricBusy}
              className="w-full bg-slate-800 hover:bg-slate-700 active:scale-[0.99] border border-amber-500/40 text-white font-bold py-3 rounded-xl text-sm flex items-center justify-center gap-2 transition disabled:opacity-50"
            >
              <ScanFace className="w-5 h-5 text-amber-400" />
              <span>
                {biometricBusy
                  ? 'Verifying Face ID...'
                  : enrolledUsers.length > 0
                  ? `Sign In with Face ID (${enrolledUsers.map((u) => u.display_name).join(', ')})`
                  : 'Sign In with Face ID'}
              </span>
            </button>
            <div className="relative my-4 flex items-center">
              <div className="flex-1 border-t border-slate-800" />
              <span className="px-3 text-[11px] uppercase tracking-wider text-slate-500">or passcode</span>
              <div className="flex-1 border-t border-slate-800" />
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 mt-2">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Username</label>
            <input
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. seadude or wjt"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              required
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-300">Passcode</label>
              <button
                type="button"
                onClick={() => setShowPasscode((prev) => !prev)}
                className="text-[11px] font-semibold text-amber-400 hover:text-amber-300 flex items-center gap-1"
              >
                {showPasscode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showPasscode ? 'Hide' : 'Show'}</span>
              </button>
            </div>
            <div className="relative">
              <input
                type={showPasscode ? 'text' : 'password'}
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck="false"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Enter passcode"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-3.5 pr-11 py-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 font-mono"
                required
              />
              <button
                type="button"
                onClick={() => setShowPasscode((prev) => !prev)}
                aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-amber-400 rounded-lg transition"
              >
                {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="text-xs text-red-400 bg-red-950/60 border border-red-800/60 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            className="w-full bg-amber-500 hover:bg-amber-400 active:scale-[0.99] text-slate-950 font-extrabold py-3 rounded-xl text-sm shadow-lg transition"
          >
            Sign In (Stay Logged In 7 Days)
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-slate-800 text-[11px] text-slate-500 flex items-center justify-between">
          <span>{cloudConnected ? 'Live Sync Connected' : 'Local Device Mode'}</span>
          <span>7-Day Session</span>
        </div>

        <p className="mt-3 text-[10px] text-center text-slate-500 leading-relaxed">
          {COPYRIGHT_NOTICE}
        </p>
      </div>
    </div>
  );
}

function currentUserLoginTick(users) {
  return users.length;
}

function AdminPanel({
  fleet,
  users,
  setUsers,
  currentUser,
  onUpdateCurrentUser,
  cloudConnected,
  onResetAllHours,
  onAdminResetSingleSki,
  showToast
}) {
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPasscode, setNewPasscode] = useState('');
  const [showNewPasscode, setShowNewPasscode] = useState(true);
  const [newRole, setNewRole] = useState('user');
  const [confirmReset, setConfirmReset] = useState(false);

  const [adminTargetSkiId, setAdminTargetSkiId] = useState(() => fleet[0]?.id || 'SKI-01');
  const [confirmSkiAction, setConfirmSkiAction] = useState(null); // 'reset_zero' | 'erase_history' | 'reset_and_erase'

  const [editingUserId, setEditingUserId] = useState(null);
  const [editPasscode, setEditPasscode] = useState('');
  const [showEditPasscode, setShowEditPasscode] = useState(true);
  const [editDisplayName, setEditDisplayName] = useState('');

  const [passkeyMap, setPasskeyMap] = useState(() => getPasskeyMap());
  const webAuthnSupported = isWebAuthnAvailable();

  const selectedAdminSki = useMemo(
    () => fleet.find((s) => s.id === adminTargetSkiId) || fleet[0],
    [fleet, adminTargetSkiId]
  );

  const startEditUser = (u) => {
    setEditingUserId(u.id);
    setEditPasscode(String(u.passcode));
    setEditDisplayName(u.display_name);
    setShowEditPasscode(true);
  };

  const handleSavePasscode = async (u) => {
    const cleanPass = editPasscode.trim();
    const cleanName = editDisplayName.trim() || u.display_name;
    if (!cleanPass) {
      showToast('Passcode cannot be empty');
      return;
    }

    const updatedUser = {
      ...u,
      display_name: cleanName,
      passcode: cleanPass
    };

    const updatedUsers = users.map((item) => (item.id === u.id ? updatedUser : item));
    setUsers(updatedUsers);
    localStorage.setItem('jetski_users_v1', JSON.stringify(updatedUsers));

    if (currentUser && currentUser.id === u.id) {
      onUpdateCurrentUser(updatedUser);
    }

    if (cloudConnected && supabase) {
      const { error } = await supabase
        .from('fleet_users')
        .update({ passcode: cleanPass, display_name: cleanName })
        .eq('id', u.id);
      if (error) console.warn('Supabase passcode update warning:', error.message);
    }

    setEditingUserId(null);
    setEditPasscode('');
    setEditDisplayName('');
    showToast(`Updated login for ${updatedUser.username}`);
  };

  const handleEnrollFaceId = async (u) => {
    if (!webAuthnSupported) {
      showToast('Face ID passkeys require HTTPS on a supported browser');
      return;
    }
    try {
      const userIdBytes = new TextEncoder().encode(u.username.toLowerCase());
      const credential = await navigator.credentials.create({
        publicKey: {
          challenge: randomChallenge(),
          rp: {
            name: `${BRAND_MARK} Fleet Manager`
          },
          user: {
            id: userIdBytes,
            name: u.username.toLowerCase(),
            displayName: u.display_name
          },
          pubKeyCredParams: [
            { alg: -7, type: 'public-key' },
            { alg: -257, type: 'public-key' }
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred'
          },
          timeout: 60000
        }
      });

      if (!credential) return;
      const credIdB64 = bufferToBase64Url(credential.rawId);
      const nextMap = {
        ...passkeyMap,
        [u.username.toLowerCase()]: {
          credentialId: credIdB64,
          enrolledAt: new Date().toISOString()
        }
      };
      setPasskeyMap(nextMap);
      savePasskeyMap(nextMap);
      showToast(`Face ID enabled for ${u.display_name} on this device`);
    } catch (err) {
      showToast(err?.message || 'Could not enroll Face ID (ensure you are on HTTPS)');
    }
  };

  const handleRemoveFaceId = (u) => {
    const nextMap = { ...passkeyMap };
    delete nextMap[u.username.toLowerCase()];
    setPasskeyMap(nextMap);
    savePasskeyMap(nextMap);
    showToast(`Face ID removed for ${u.username}`);
  };

  const handleAddUser = async (e) => {
    e.preventDefault();
    const cleanUser = newUsername.trim().toLowerCase();
    if (!cleanUser || !newPasscode.trim()) return;

    if (users.some((u) => u.username.toLowerCase() === cleanUser)) {
      showToast('Username already exists');
      return;
    }

    const created = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      username: cleanUser,
      display_name: newDisplayName.trim() || cleanUser,
      passcode: newPasscode.trim(),
      role: newRole
    };

    const updatedUsers = [...users, created];
    setUsers(updatedUsers);
    localStorage.setItem('jetski_users_v1', JSON.stringify(updatedUsers));

    if (cloudConnected && supabase) {
      await supabase.from('fleet_users').insert(created);
    }

    setNewUsername('');
    setNewDisplayName('');
    setNewPasscode('');
    setNewRole('user');
    showToast(`Added login: ${created.username}`);
  };

  const handleDeleteUser = async (user) => {
    if (users.filter((u) => u.role === 'admin').length <= 1 && user.role === 'admin') {
      showToast('Cannot delete the last Admin account');
      return;
    }
    const updated = users.filter((u) => u.id !== user.id);
    setUsers(updated);
    localStorage.setItem('jetski_users_v1', JSON.stringify(updated));
    if (cloudConnected && supabase) {
      await supabase.from('fleet_users').delete().eq('id', user.id);
    }
    showToast(`Removed ${user.username}`);
  };

  return (
    <div className="space-y-5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
        <h2 className="text-base font-bold text-white flex items-center gap-2">
          <Users className="w-5 h-5 text-amber-400" />
          Manage Logins, Passcodes & Face ID
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          <strong>Staff (User):</strong> Hours can only go up; cannot edit HIN, Rego, or Ski #. Full access to Pre-Checks, Logs, Breakdowns & Parts.
          <br />
          <strong>Admin:</strong> Full access to edit HIN, Rego, Ski #, reduce/reset hours, erase individual ski history, change passcodes, and manage logins.
        </p>

        <div className="space-y-2.5 mt-4">
          {users.map((u) => {
            const isEditing = editingUserId === u.id;
            const hasFaceId = !!passkeyMap[u.username.toLowerCase()];

            return (
              <div
                key={u.id}
                className="bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-white">{u.display_name}</span>
                      <span
                        className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${
                          u.role === 'admin'
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        }`}
                      >
                        {u.role}
                      </span>
                      {hasFaceId && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1">
                          <ScanFace className="w-3 h-3" /> Face ID Active
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-slate-400 mt-0.5">
                      User: <span className="text-slate-200">{u.username}</span> • Pass:{' '}
                      <span className="text-slate-200">{u.passcode}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingUserId(null) : startEditUser(u))}
                      className="flex items-center gap-1 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 px-2.5 py-1.5 rounded-lg"
                      title="Change Passcode"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>{isEditing ? 'Cancel' : 'Edit Pass'}</span>
                    </button>

                    {!hasFaceId ? (
                      <button
                        type="button"
                        onClick={() => handleEnrollFaceId(u)}
                        className="flex items-center gap-1 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 px-2.5 py-1.5 rounded-lg"
                        title="Enable Face ID on this device"
                      >
                        <ScanFace className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Face ID</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleRemoveFaceId(u)}
                        className="text-[11px] font-semibold bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800 px-2 py-1.5 rounded-lg"
                        title="Remove Face ID on this device"
                      >
                        Remove Face ID
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleDeleteUser(u)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-950/40"
                      title="Remove user"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {isEditing && (
                  <div className="mt-3 pt-3 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={editDisplayName}
                      onChange={(e) => setEditDisplayName(e.target.value)}
                      placeholder="Display name"
                      className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                    />
                    <div className="relative">
                      <input
                        type={showEditPasscode ? 'text' : 'password'}
                        value={editPasscode}
                        onChange={(e) => setEditPasscode(e.target.value)}
                        placeholder="New passcode"
                        className="w-full bg-slate-900 border border-amber-500/50 rounded-lg pl-3 pr-9 py-2 text-xs text-white font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowEditPasscode((prev) => !prev)}
                        aria-label={showEditPasscode ? 'Hide new passcode' : 'Show new passcode'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-amber-400"
                      >
                        {showEditPasscode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSavePasscode(u)}
                      className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs py-2 px-3 rounded-lg"
                    >
                      Save Passcode
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <form onSubmit={handleAddUser} className="mt-4 pt-4 border-t border-slate-800 space-y-3">
          <div className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-amber-400" /> Add New Login
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="text"
              autoCapitalize="none"
              placeholder="Username (e.g. client1)"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white"
              required
            />
            <input
              type="text"
              placeholder="Display Name (e.g. Tour Crew)"
              value={newDisplayName}
              onChange={(e) => setNewDisplayName(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white"
              required
            />
            <div className="relative">
              <input
                type={showNewPasscode ? 'text' : 'password'}
                placeholder="Passcode (e.g. 4321)"
                value={newPasscode}
                onChange={(e) => setNewPasscode(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-3 pr-10 py-2.5 text-sm text-white font-mono"
                required
              />
              <button
                type="button"
                onClick={() => setShowNewPasscode((prev) => !prev)}
                aria-label={showNewPasscode ? 'Hide passcode' : 'Show passcode'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-amber-400"
              >
                {showNewPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white"
            >
              <option value="user">Staff (User Role)</option>
              <option value="admin">Admin (Full Control)</option>
            </select>
          </div>
          <button
            type="submit"
            className="w-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold py-2.5 rounded-xl text-sm"
          >
            Create Login
          </button>
        </form>
      </div>

      {/* Individual Ski Reset & History Eraser */}
      <div className="bg-slate-900 border border-amber-500/40 rounded-2xl p-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Wrench className="w-5 h-5 text-amber-400" />
          Individual Ski Reset &amp; History Control
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          Select a single ski to reset its hours/service counters to <strong>0h</strong>, erase its logged history, or both.
        </p>

        <div className="mt-3">
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">Select JetSki</label>
          <select
            value={adminTargetSkiId}
            onChange={(e) => {
              setAdminTargetSkiId(e.target.value);
              setConfirmSkiAction(null);
            }}
            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm font-mono text-white"
          >
            {fleet.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id} • {s.rego} • {s.current_hours}h • {s.hin}
              </option>
            ))}
          </select>
        </div>

        {selectedAdminSki && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setConfirmSkiAction('reset_zero')}
              className="bg-slate-800 hover:bg-slate-700 border border-amber-500/40 text-amber-300 font-bold text-xs px-3.5 py-2.5 rounded-xl"
            >
              Reset {selectedAdminSki.id} to 0h
            </button>
            <button
              type="button"
              onClick={() => setConfirmSkiAction('erase_history')}
              className="bg-slate-800 hover:bg-slate-700 border border-red-500/40 text-red-300 font-bold text-xs px-3.5 py-2.5 rounded-xl"
            >
              Erase {selectedAdminSki.id} History
            </button>
            <button
              type="button"
              onClick={() => setConfirmSkiAction('reset_and_erase')}
              className="bg-red-950 hover:bg-red-900 border border-red-600 text-red-200 font-bold text-xs px-3.5 py-2.5 rounded-xl"
            >
              Reset 0h + Erase History
            </button>
          </div>
        )}

        {confirmSkiAction && selectedAdminSki && (
          <div className="mt-3 p-3 rounded-xl bg-red-950/50 border border-red-700/70 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-red-200 font-semibold">
              {confirmSkiAction === 'reset_zero' && `Reset ${selectedAdminSki.id} hours & service milestones to 0h?`}
              {confirmSkiAction === 'erase_history' && `Permanently erase all log history for ${selectedAdminSki.id}?`}
              {confirmSkiAction === 'reset_and_erase' && `Reset ${selectedAdminSki.id} to 0h AND erase all its history?`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  await onAdminResetSingleSki(selectedAdminSki, {
                    resetHoursToZero: confirmSkiAction === 'reset_zero' || confirmSkiAction === 'reset_and_erase',
                    eraseHistory: confirmSkiAction === 'erase_history' || confirmSkiAction === 'reset_and_erase'
                  });
                  setConfirmSkiAction(null);
                }}
                className="bg-red-600 hover:bg-red-500 text-white font-bold text-xs px-3.5 py-2 rounded-lg"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmSkiAction(null)}
                className="bg-slate-800 text-slate-300 font-semibold text-xs px-3 py-2 rounded-lg"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-slate-900 border border-red-900/50 rounded-2xl p-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <RotateCcw className="w-5 h-5 text-red-400" />
          Reset All Fleet Hours to Zero
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          Sets all 34 skis back to <strong>0h</strong>, clears overdue alerts, and marks all skis operational. HINs and Regos are kept intact.
        </p>

        {!confirmReset ? (
          <button
            onClick={() => setConfirmReset(true)}
            className="mt-3 bg-red-950 hover:bg-red-900 border border-red-700 text-red-200 font-bold text-xs px-4 py-2.5 rounded-xl"
          >
            Reset All 34 Skis to 0h...
          </button>
        ) : (
          <div className="mt-3 flex items-center gap-2">
            <button
              onClick={async () => {
                await onResetAllHours();
                setConfirmReset(false);
              }}
              className="bg-red-600 hover:bg-red-500 text-white font-bold text-xs px-4 py-2.5 rounded-xl"
            >
              Yes, Reset All to 0h Now
            </button>
            <button
              onClick={() => setConfirmReset(false)}
              className="bg-slate-800 text-slate-300 font-semibold text-xs px-4 py-2.5 rounded-xl"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function SkiDetailModal({
  ski,
  isAdmin,
  logs,
  onClose,
  onExportCSV,
  onExportPDF,
  onAdminResetSki,
  onUpdateSki
}) {
  const prevHours = Number(ski.current_hours) || 0;
  const [hoursInput, setHoursInput] = useState(String(ski.current_hours));
  const [unitIdInput, setUnitIdInput] = useState(ski.id);
  const [hinInput, setHinInput] = useState(ski.hin);
  const [regoInput, setRegoInput] = useState(ski.rego);
  const [editingDetails, setEditingDetails] = useState(false);
  const [hoursError, setHoursError] = useState('');

  const [actionType, setActionType] = useState('hours');
  const [notes, setNotes] = useState('');
  const [partsUsed, setPartsUsed] = useState('');
  const [saving, setSaving] = useState(false);
  const [skiConfirmMode, setSkiConfirmMode] = useState(null); // 'reset_zero' | 'erase_history' | 'reset_and_erase'

  useEffect(() => {
    setHoursInput(String(ski.current_hours));
    setUnitIdInput(ski.id);
    setHinInput(ski.hin);
    setRegoInput(ski.rego);
    setHoursError('');
    setSkiConfirmMode(null);
  }, [ski]);

  const metrics = getServiceMetrics(ski);

  const appendQuickPart = (partName) => {
    setPartsUsed((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return partName;
      const items = trimmed.split(',').map((s) => s.trim().toLowerCase());
      if (items.includes(partName.toLowerCase())) return trimmed;
      return `${trimmed}, ${partName}`;
    });
  };

  // Completes 100h or 200h service at current/entered hours so the countdown restarts cleanly
  const applyServiceComplete = async (intervalType = '100hr') => {
    const parsedHours = Number(hoursInput);
    if (isNaN(parsedHours) || parsedHours < 0) {
      setHoursError('Please enter valid engine hours');
      return;
    }
    if (!isAdmin && parsedHours < prevHours) {
      setHoursError(`Hours can only go up from ${prevHours}h (Admin required to lower hours)`);
      return;
    }

    setSaving(true);
    setHoursError('');
    try {
      const deltaText = formatDeltaSummary(prevHours, parsedHours);
      const finalId = isAdmin ? unitIdInput.trim().toUpperCase() || ski.id : ski.id;
      const finalHin = isAdmin ? hinInput.trim() || ski.hin : ski.hin;
      const finalRego = isAdmin ? regoInput.trim().toUpperCase() || ski.rego : ski.rego;
      const numMatch = finalId.match(/(\d+)/);
      const updatedUnitNum = numMatch ? Number(numMatch[1]) : ski.unit_number;

      const is200 = intervalType === '200hr';
      const updated = {
        ...ski,
        id: finalId,
        unit_number: updatedUnitNum,
        hin: finalHin,
        rego: finalRego,
        current_hours: parsedHours,
        last_100hr_service: parsedHours,
        last_200hr_service: is200 ? parsedHours : ski.last_200hr_service
      };

      const next100 = parsedHours + 100;
      const next200 = (Number(updated.last_200hr_service) || 0) + 200;
      const logEntry = {
        jetski_id: updated.id,
        hin: updated.hin,
        rego: updated.rego,
        engine_hours: parsedHours,
        hours_delta: deltaText,
        log_type: is200 ? '200hr Service Complete' : '100hr Service Complete',
        notes:
          notes.trim() ||
          (is200
            ? `200hr Service completed @ ${parsedHours}h (${deltaText}) — 100h due @ ${next100}h & 200h due @ ${next200}h`
            : `100hr Service completed @ ${parsedHours}h (${deltaText}) — Countdown restarted to ${next100}h`),
        parts_used: partsUsed.trim()
      };

      await onUpdateSki(updated, ski.id, logEntry, true);
      setNotes('');
      setPartsUsed('');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (actionType === '100hr') {
      await applyServiceComplete('100hr');
      return;
    }
    if (actionType === '200hr') {
      await applyServiceComplete('200hr');
      return;
    }

    const parsedHours = Number(hoursInput);
    if (isNaN(parsedHours) || parsedHours < 0) {
      setHoursError('Please enter valid engine hours');
      return;
    }

    if (!isAdmin && parsedHours < prevHours) {
      setHoursError(`Hours can only go up from ${prevHours}h (Admin required to lower hours)`);
      return;
    }

    setSaving(true);
    setHoursError('');
    try {
      const deltaText = formatDeltaSummary(prevHours, parsedHours);

      let nextLast100 = Number(ski.last_100hr_service) || 0;
      let nextLast200 = Number(ski.last_200hr_service) || 0;

      if (actionType === 'hours' && prevHours === 0 && parsedHours > 0) {
        nextLast100 = Math.floor(parsedHours / 100) * 100;
        nextLast200 = Math.floor(parsedHours / 200) * 200;
      }

      const finalId = isAdmin ? unitIdInput.trim().toUpperCase() || ski.id : ski.id;
      const finalHin = isAdmin ? hinInput.trim() || ski.hin : ski.hin;
      const finalRego = isAdmin ? regoInput.trim().toUpperCase() || ski.rego : ski.rego;

      const numMatch = finalId.match(/(\d+)/);
      const updatedUnitNum = numMatch ? Number(numMatch[1]) : ski.unit_number;

      let updated = {
        ...ski,
        id: finalId,
        unit_number: updatedUnitNum,
        hin: finalHin,
        rego: finalRego,
        current_hours: parsedHours,
        last_100hr_service: nextLast100,
        last_200hr_service: nextLast200
      };

      let logEntry = {
        jetski_id: updated.id,
        hin: updated.hin,
        rego: updated.rego,
        engine_hours: parsedHours,
        hours_delta: deltaText,
        notes,
        parts_used: partsUsed
      };

      if (actionType === 'breakdown') {
        updated.status = ski.status === 'breakdown' ? 'operational' : 'breakdown';
        logEntry.log_type = updated.status === 'breakdown' ? 'Breakdown' : 'Breakdown Resolved';
        logEntry.notes =
          notes ||
          (updated.status === 'breakdown'
            ? `Breakdown reported (${deltaText})`
            : `Repaired & returned to service (${deltaText})`);
      } else {
        logEntry.log_type = 'Hours Update';
        logEntry.notes = notes || `Hours updated: ${deltaText}`;
      }

      await onUpdateSki(updated, ski.id, logEntry, false);
      setNotes('');
      setPartsUsed('');
    } finally {
      setSaving(false);
    }
  };

  const previewHours = Number(hoursInput);
  const safePreviewHours = !isNaN(previewHours) && previewHours >= 0 ? previewHours : prevHours;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-t-3xl sm:rounded-2xl max-h-[90vh] overflow-y-auto p-5">
        <div className="flex items-start justify-between mb-3">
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
            {isAdmin ? (
              <button
                onClick={() => setEditingDetails(!editingDetails)}
                className="text-xs bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 px-2.5 py-1.5 rounded-lg font-medium"
              >
                {editingDetails ? 'Done' : 'Edit Ski # / HIN / Rego'}
              </button>
            ) : (
              <span
                className="text-[11px] bg-slate-950 border border-slate-800 text-slate-500 px-2.5 py-1.5 rounded-lg flex items-center gap-1"
                title="Only Admin can edit Ski #, HIN & Rego"
              >
                <Lock className="w-3 h-3" /> Details Locked
              </span>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-full bg-slate-800 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 mb-4 bg-slate-950/80 border border-slate-800 rounded-xl p-2">
          <button
            type="button"
            onClick={onExportPDF}
            className="flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 active:scale-[0.99] text-slate-100 text-xs font-semibold py-2 px-2.5 rounded-lg border border-slate-700 transition"
          >
            <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Warranty PDF / Print</span>
          </button>
          <button
            type="button"
            onClick={onExportCSV}
            className="flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 active:scale-[0.99] text-slate-100 text-xs font-semibold py-2 px-2.5 rounded-lg border border-slate-700 transition"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Warranty CSV</span>
          </button>
        </div>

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

        {/* One-tap Service Complete buttons for both 100hr and 200hr intervals */}
        <div className="mb-4 bg-emerald-950/40 border border-emerald-500/40 rounded-2xl p-3.5 space-y-2.5">
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wide text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              Service Complete — Reset Countdown
            </div>
            <p className="text-[11px] text-slate-300 mt-0.5">
              Clears alert colour &amp; restarts countdown from <strong className="font-mono text-white">{safePreviewHours}h</strong>.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => applyServiceComplete('100hr')}
              className="bg-emerald-500 hover:bg-emerald-400 active:scale-[0.99] text-slate-950 font-extrabold text-xs px-3 py-2.5 rounded-xl shadow-md transition disabled:opacity-50"
            >
              {saving ? 'Saving...' : `100hr Complete (Next @ ${safePreviewHours + 100}h)`}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => applyServiceComplete('200hr')}
              className="bg-teal-400 hover:bg-teal-300 active:scale-[0.99] text-slate-950 font-extrabold text-xs px-3 py-2.5 rounded-xl shadow-md transition disabled:opacity-50"
            >
              {saving ? 'Saving...' : `200hr Complete (Next @ ${safePreviewHours + 200}h)`}
            </button>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-3">
          {isAdmin && editingDetails && (
            <div className="grid grid-cols-3 gap-2 p-3 bg-slate-950 rounded-xl border border-amber-500/30">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Ski #</label>
                <input
                  type="text"
                  value={unitIdInput}
                  onChange={(e) => setUnitIdInput(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Rego</label>
                <input
                  type="text"
                  value={regoInput}
                  onChange={(e) => setRegoInput(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">HIN</label>
                <input
                  type="text"
                  value={hinInput}
                  onChange={(e) => setHinInput(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white font-mono"
                />
              </div>
            </div>
          )}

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
                100hr Service Complete
              </button>
              <button
                type="button"
                onClick={() => setActionType('200hr')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold border ${
                  actionType === '200hr'
                    ? 'bg-teal-400 text-slate-950 border-teal-300'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                200hr Service Complete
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
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-300">
                Engine Hours (Prev: {prevHours}h)
              </label>
              {!isAdmin && (
                <span className="text-[11px] text-slate-400">Min: {prevHours}h</span>
              )}
            </div>
            <input
              type="number"
              step="0.1"
              min={!isAdmin ? prevHours : 0}
              inputMode="decimal"
              value={hoursInput}
              onChange={(e) => {
                setHoursInput(e.target.value);
                setHoursError('');
              }}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-lg font-mono font-bold text-white"
              required
            />
            {hoursError && (
              <p className="text-xs text-red-400 mt-1">{hoursError}</p>
            )}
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
              Parts Used (Tap quick-add or type)
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {QUICK_PARTS.map((part) => (
                <button
                  key={part}
                  type="button"
                  onClick={() => appendQuickPart(part)}
                  className="text-[11px] bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 px-2 py-1 rounded-md font-medium"
                >
                  + {part}
                </button>
              ))}
            </div>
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
            disabled={saving}
            className="w-full bg-amber-500 hover:bg-amber-400 active:scale-[0.99] text-slate-950 font-extrabold py-3 rounded-xl text-sm shadow-lg disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Record'}
          </button>
        </form>

        {/* Admin controls directly on this ski for resetting hours or erasing history */}
        {isAdmin && (
          <div className="mt-5 pt-4 border-t border-red-900/50">
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-red-300 mb-2">
              Admin Ski Reset &amp; History Controls
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSkiConfirmMode('reset_zero')}
                className="bg-slate-800 hover:bg-slate-700 border border-amber-500/40 text-amber-300 font-bold text-xs px-3 py-2 rounded-lg"
              >
                Reset Ski to 0h
              </button>
              <button
                type="button"
                onClick={() => setSkiConfirmMode('erase_history')}
                className="bg-slate-800 hover:bg-slate-700 border border-red-500/40 text-red-300 font-bold text-xs px-3 py-2 rounded-lg"
              >
                Erase Ski History
              </button>
              <button
                type="button"
                onClick={() => setSkiConfirmMode('reset_and_erase')}
                className="bg-red-950 hover:bg-red-900 border border-red-600 text-red-200 font-bold text-xs px-3 py-2 rounded-lg"
              >
                Reset 0h + Erase History
              </button>
            </div>

            {skiConfirmMode && (
              <div className="mt-2.5 p-3 rounded-xl bg-red-950/60 border border-red-700 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-red-200 font-semibold">
                  {skiConfirmMode === 'reset_zero' && `Reset ${ski.id} hours & service milestones to 0h?`}
                  {skiConfirmMode === 'erase_history' && `Permanently erase all history logs for ${ski.id}?`}
                  {skiConfirmMode === 'reset_and_erase' && `Reset ${ski.id} to 0h AND erase all history logs?`}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await onAdminResetSki({
                        resetHoursToZero: skiConfirmMode === 'reset_zero' || skiConfirmMode === 'reset_and_erase',
                        eraseHistory: skiConfirmMode === 'erase_history' || skiConfirmMode === 'reset_and_erase'
                      });
                      setSkiConfirmMode(null);
                    }}
                    className="bg-red-600 hover:bg-red-500 text-white font-bold text-xs px-3 py-1.5 rounded-lg"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setSkiConfirmMode(null)}
                    className="bg-slate-800 text-slate-300 font-semibold text-xs px-3 py-1.5 rounded-lg"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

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
                    <span className="font-mono text-emerald-400">{l.hours_delta || `${l.engine_hours}h`}</span>
                  </div>
                  {l.notes && <div className="text-slate-400 mt-0.5">{l.notes}</div>}
                  {l.parts_used && <div className="text-amber-400 mt-0.5">Parts: {l.parts_used}</div>}
                  {l.logged_by && <div className="text-[10px] text-slate-500 mt-0.5">By: {l.logged_by}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
