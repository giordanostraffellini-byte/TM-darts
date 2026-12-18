/* tm-camera-bridge.js
 * Adattatore unico TM app <-> Motore Visione (1, 2 o 3 camere) + Voce
 * Protocollo: v1.0 | Trasporti: BroadcastChannel (locale) + WebSocket (futuro PC/mini-PC)
 */
(function (global) {
  'use strict';

  const PROTOCOL_VERSION = '1.0';
  const CHANNEL_NAME = 'tm_dart_vision_v1';
  const STORAGE_KEY = 'tm_dart_al_log_v1';
  const MAX_LOG_ENTRIES = 2000;
  const VALID_EVENTS = ['dart_thrown', 'dart_corrected', 'turn_takeout', 'undo_last'];

  const state = {
    channel: null,
    ws: null,
    wsUrl: null,
    wsShouldReconnect: false,
    reconnectTimer: null,
    statusCallback: null,
    handlers: {
      onDartThrown: null,
      onDartCorrected: null,
      onTurnTakeout: null,
      onUndoLast: null,
      onAnyEvent: null
    },
    currentTurn: [], // max 3 frecce in memoria per gestire rollback/correzioni
    seenThrowIds: new Set()
  };

  function safeStorageRead() {
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  function safeStorageWrite(list) {
    try {
      const trimmed = list.length > MAX_LOG_ENTRIES ? list.slice(-MAX_LOG_ENTRIES) : list;
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    } catch (_) {
      // Storage pieno o disabilitato: ignora senza bloccare la partita
    }
  }

  function appendToLearningLog(payload) {
    const log = safeStorageRead();
    log.push(payload);
    safeStorageWrite(log);
  }

  function getLearningLog() {
    return safeStorageRead();
  }

  function clearLearningLog() {
    safeStorageWrite([]);
  }

  function exportLearningLog(filename) {
    const log = getLearningLog();
    const blob = new Blob([JSON.stringify({
      exported_at: new Date().toISOString(),
      protocol_version: PROTOCOL_VERSION,
      total_events: log.length,
      flagged_errors: log.filter(function (e) { return e.flags && e.flags.error_flagged; }).length,
      events: log
    }, null, 2)], { type: 'application/json' });

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || ('tm_active_learning_' + new Date().toISOString().slice(0, 10) + '.json');
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function validateEvent(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (VALID_EVENTS.indexOf(payload.event) === -1) return false;
    if (!payload.timestamp_ms) payload.timestamp_ms = Date.now();
    if (!payload.protocol_version) payload.protocol_version = PROTOCOL_VERSION;
    return true;
  }

  function updateInternalTurnBuffer(payload) {
    if (payload.event === 'dart_thrown') {
      if (state.seenThrowIds.has(payload.throw_id)) return false;
      state.seenThrowIds.add(payload.throw_id);
      if (state.currentTurn.length < 3) {
        state.currentTurn.push({
          throw_id: payload.throw_id,
          dart_index: payload.dart_index || state.currentTurn.length + 1,
          ai_prediction: payload.ai_prediction || null,
          final_value: payload.final_value || null
        });
      }
      return true;
    }

    if (payload.event === 'dart_corrected') {
      const idx = state.currentTurn.findIndex(function (d) {
        return d.throw_id === payload.throw_id || d.dart_index === payload.dart_index;
      });
      if (idx !== -1) {
        state.currentTurn[idx].final_value = payload.final_value;
      }
      return true;
    }

    if (payload.event === 'undo_last') {
      state.currentTurn.pop();
      return true;
    }

    if (payload.event === 'turn_takeout') {
      state.currentTurn = [];
      return true;
    }

    return true;
  }

  function dispatchLocal(payload, origin) {
    if (!validateEvent(payload)) return;
    const isAccepted = updateInternalTurnBuffer(payload);
    if (!isAccepted) return; // Evita doppioni su riconnessioni WebSocket

    // Persistenza sul log solo dal lato emittente o se non ancora presente
    if (origin !== 'broadcast_mirror') {
      appendToLearningLog(payload);
    }

    if (typeof state.handlers.onAnyEvent === 'function') {
      state.handlers.onAnyEvent(payload, origin);
    }

    if (payload.event === 'dart_thrown' && typeof state.handlers.onDartThrown === 'function') {
      state.handlers.onDartThrown(payload);
    } else if (payload.event === 'dart_corrected' && typeof state.handlers.onDartCorrected === 'function') {
      state.handlers.onDartCorrected(payload);
    } else if (payload.event === 'turn_takeout' && typeof state.handlers.onTurnTakeout === 'function') {
      state.handlers.onTurnTakeout(payload);
    } else if (payload.event === 'undo_last' && typeof state.handlers.onUndoLast === 'function') {
      state.handlers.onUndoLast(payload);
    }
  }

  function ensureChannel() {
    if (state.channel) return state.channel;
    if (typeof BroadcastChannel === 'undefined') return null;
    try {
      state.channel = new BroadcastChannel(CHANNEL_NAME);
      state.channel.onmessage = function (ev) {
        dispatchLocal(ev.data, 'broadcast_channel');
      };
    } catch (_) {
      state.channel = null;
    }
    return state.channel;
  }

  function setStatus(status, detail) {
    if (typeof state.statusCallback === 'function') {
      state.statusCallback({ status: status, detail: detail || '' });
    }
  }

  function emit(payload) {
    if (!validateEvent(payload)) {
      throw new Error('Evento TM Dart non valido: ' + JSON.stringify(payload));
    }
    // 1. Esecuzione locale e salvataggio su log Active Learning
    dispatchLocal(payload, 'local_emit');

    // 2. Invio agli altri tab sulla stessa origine (es. TM app aperta accanto al Companion)
    const ch = ensureChannel();
    if (ch) {
      ch.postMessage(payload);
    }

    // 3. Eventuale invio verso bridge Python futuro se connesso
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }

    return payload;
  }

  function connectWebSocket(url) {
    // Nota Mixed Content: da pagine https:// (Netlify) usare ws://127.0.0.1:... in locale
    // oppure wss://... su rete Wi-Fi con certificato fidato (mkcert / tunnel).
    state.wsUrl = url;
    state.wsShouldReconnect = true;
    clearTimeout(state.reconnectTimer);

    if (state.ws) {
      try { state.ws.close(); } catch (_) {}
    }

    try {
      const ws = new WebSocket(url);
      state.ws = ws;
      setStatus('connecting', url);

      ws.onopen = function () {
        setStatus('connected', url);
      };

      ws.onmessage = function (msg) {
        try {
          const data = JSON.parse(msg.data);
          dispatchLocal(data, 'websocket');
        } catch (err) {
          setStatus('error', 'JSON WebSocket non valido');
        }
      };

      ws.onerror = function () {
        setStatus('error', 'Errore connessione WebSocket');
      };

      ws.onclose = function () {
        setStatus('disconnected', url);
        if (state.wsShouldReconnect) {
          state.reconnectTimer = setTimeout(function () {
            connectWebSocket(state.wsUrl);
          }, 3000);
        }
      };
    } catch (err) {
      setStatus('error', err.message);
    }
  }

  function disconnectWebSocket() {
    state.wsShouldReconnect = false;
    clearTimeout(state.reconnectTimer);
    if (state.ws) {
      try { state.ws.close(); } catch (_) {}
      state.ws = null;
    }
    setStatus('disconnected', 'manuale');
  }

  function registerHandlers(handlers) {
    Object.assign(state.handlers, handlers || {});
    ensureChannel();
  }

  function onStatus(cb) {
    state.statusCallback = cb;
  }

  function parseSegmentCode(input) {
    const raw = String(input || '').trim().toUpperCase();
    if (raw === 'BULL' || raw === 'DBULL' || raw === '50' || raw === 'CENTRO') {
      return { segment: 'BULL', multiplier: 2, sector: 25, score: 50 };
    }
    if (raw === '25' || raw === 'OB' || raw === 'OBULL' || raw === 'S25' || raw === 'MEZZO') {
      return { segment: '25', multiplier: 1, sector: 25, score: 25 };
    }
    if (raw === 'MISS' || raw === '0' || raw === 'OUT' || raw === 'FUORI' || raw === 'RIMBALZO') {
      return { segment: 'MISS', multiplier: 0, sector: 0, score: 0 };
    }
    const m = raw.match(/^([SDT])(\d{1,2})$/);
    if (!m) return null;
    const prefix = m[1];
    const num = parseInt(m[2], 10);
    if (num < 1 || num > 20) return null;
    const mult = prefix === 'S' ? 1 : prefix === 'D' ? 2 : 3;
    return { segment: prefix + num, multiplier: mult, sector: num, score: num * mult };
  }

  // Inizializza subito il canale di ascolto
  ensureChannel();

  global.TMCameraBridge = {
    PROTOCOL_VERSION: PROTOCOL_VERSION,
    CHANNEL_NAME: CHANNEL_NAME,
    registerHandlers: registerHandlers,
    emit: emit,
    connectWebSocket: connectWebSocket,
    disconnectWebSocket: disconnectWebSocket,
    onStatus: onStatus,
    parseSegmentCode: parseSegmentCode,
    getCurrentTurn: function () { return state.currentTurn.slice(); },
    getLearningLog: getLearningLog,
    clearLearningLog: clearLearningLog,
    exportLearningLog: exportLearningLog
  };
})(window);