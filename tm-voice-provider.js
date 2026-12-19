/**
 * tm-voice-provider.js
 * Modulo vocale disaccoppiato per TM Darts Camera Companion (Settimana 2).
 *
 * Espone window.TMVoiceProvider:
 * - VoiceProvider (interfaccia astratta, sostituibile in futuro con Vosk offline)
 * - WebSpeechProvider (driver predefinito basato su Web Speech API it-IT)
 * - VoiceController (finestra 5.5s, wake/auto/off, anti-eco TTS, callback)
 * - normalizeTranscript / parseCommand (grammatica italiana vincolata)
 */
(function (global) {
  'use strict';

  const VERSION = '2.0.0-mvp';

  // Totali su 3 freccette matematicamente impossibili nel gioco 501/301
  const IMPOSSIBLE_TURN_TOTALS = new Set([159, 162, 163, 165, 166, 168, 169, 172, 173, 175, 176, 178, 179]);

  // Mappa base dei numeri parlati in italiano (0..100)
  const ITALIAN_NUMBER_WORDS = {
    zero: 0,
    un: 1,
    una: 1,
    uno: 1,
    due: 2,
    tre: 3,
    quattro: 4,
    cinque: 5,
    sei: 6,
    sette: 7,
    otto: 8,
    nove: 9,
    dieci: 10,
    undici: 11,
    dodici: 12,
    tredici: 13,
    quattordici: 14,
    quindici: 15,
    sedici: 16,
    diciassette: 17,
    diciotto: 18,
    diciannove: 19,
    venti: 20,
    trenta: 30,
    quaranta: 40,
    cinquanta: 50,
    sessanta: 60,
    settanta: 70,
    ottanta: 80,
    novanta: 90,
    cento: 100
  };

  const TENS_PREFIXES = [
    ['venti', 'vent', 20],
    ['trenta', 'trent', 30],
    ['quaranta', 'quarant', 40],
    ['cinquanta', 'cinquant', 50],
    ['sessanta', 'sessant', 60],
    ['settanta', 'settant', 70],
    ['ottanta', 'ottant', 80],
    ['novanta', 'novant', 90]
  ];

  // Normalizzazione base della trascrizione STT in italiano
  function normalizeTranscript(raw) {
    if (typeof raw !== 'string') return '';
    return raw
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // rimuove accenti (ventitré -> ventitre, sì -> si)
      .replace(/[’'`]/g, ' ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\b3\s*per\b/g, 'triplo')
      .replace(/\b2\s*per\b/g, 'doppio')
      .replace(/\bbulla\b|\bbul\b/g, 'bull')
      .replace(/\bsopravvento\b/g, 'sopra venti')
      .replace(/^libro\s+(?=\d)/g, 'triplo ')
      .replace(/^vicolo\s+(?=\d)/g, 'singolo ')
      .replace(/^guerra\s+/g, 'era ')
      .replace(/^con\s+reggi(seconda|terza|prima)\b/g, 'correggi $1')
      .replace(/^come\s+regista\b/g, 'correggi terza')
      .replace(/^spigolo\s+(?=\d)/g, 'singolo ')
      .replace(/^(correggi\s+(?:prima|seconda|terza))\s+(?:a|al)\s+/g, '$1 ')
      .replace(/^correggi\s+casa\s+(?:al\s+)?(?=centro\b)/g, 'correggi terza ')
      .replace(/\btake\s*out\b/g, 'takeout')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseUnder100(word) {
    if (!word) return null;
    if (Object.prototype.hasOwnProperty.call(ITALIAN_NUMBER_WORDS, word)) {
      const val = ITALIAN_NUMBER_WORDS[word];
      return val < 100 ? val : null;
    }
    for (const [fullPrefix, elidedPrefix, base] of TENS_PREFIXES) {
      if (word.startsWith(fullPrefix)) {
        const rest = word.slice(fullPrefix.length);
        if (!rest) return base;
        if (Object.prototype.hasOwnProperty.call(ITALIAN_NUMBER_WORDS, rest)) {
          const u = ITALIAN_NUMBER_WORDS[rest];
          if (u >= 1 && u <= 9) return base + u;
        }
      }
      if (word.startsWith(elidedPrefix)) {
        const rest = word.slice(elidedPrefix.length);
        if (rest === 'uno' || rest === 'un' || rest === 'otto') {
          return base + ITALIAN_NUMBER_WORDS[rest];
        }
      }
    }
    return null;
  }

  function parseItalianNumber(text) {
    if (!text) return null;
    const clean = text.trim();
    if (/^\d{1,3}$/.test(clean)) {
      const n = parseInt(clean, 10);
      return Number.isNaN(n) ? null : n;
    }

    // Unisce forme separate da spazio come "cento venti" o "ottanta cinque"
    const joined = clean.replace(/\s+/g, '');
    if (joined === 'cento') return 100;

    if (joined.startsWith('centott')) {
      const rest = joined.slice(4); // "ottanta..." o "otto"
      const tail = parseUnder100(rest);
      return tail !== null ? 100 + tail : null;
    }
    if (joined.startsWith('cento')) {
      const rest = joined.slice(5);
      if (!rest) return 100;
      const tail = parseUnder100(rest);
      return tail !== null ? 100 + tail : null;
    }

    return parseUnder100(joined);
  }

  function parseDartSegment(text) {
    if (!text) return null;
    const s = text.trim();

    // Rimbalzo / fuori / miss
    if (/^(fuori|miss|mancata|mancato|rimbalzo|bouncer|out|zero|0)$/.test(s)) {
      return { segment: 'MISS', multiplier: 0, number: 0, value: 0, label: 'MISS' };
    }

    // Bull / Doppio Bull
    if (/^(doppio|doppia|double|inner|rosso)\s+(bull|bullseye|centro)$/.test(s) ||
        /^(bull|bullseye|centro)\s+(rosso|interno|doppio|double)$/.test(s) ||
        /^(db|b50)$/.test(s)) {
      return { segment: 'DB', multiplier: 2, number: 25, value: 50, label: 'DB' };
    }
    if (/^(singolo|single|outer|verde)?\s*(bull|bullseye|centro)(\s+(verde|esterno|singolo|single))?$/.test(s) ||
        /^(sb|b25)$/.test(s)) {
      return { segment: 'SB', multiplier: 1, number: 25, value: 25, label: 'SB' };
    }

    // Notazione breve tipo "t20", "d16", "s5"
    const shortMatch = s.match(/^([tds])\s*(\d{1,2})$/);
    if (shortMatch) {
      const prefix = shortMatch[1];
      const num = parseInt(shortMatch[2], 10);
      if (prefix === 'd' && num === 25) {
        return { segment: 'DB', multiplier: 2, number: 25, value: 50, label: 'DB' };
      }
      if (prefix === 's' && num === 25) {
        return { segment: 'SB', multiplier: 1, number: 25, value: 25, label: 'SB' };
      }
      if (num >= 1 && num <= 20) {
        const mult = prefix === 't' ? 3 : prefix === 'd' ? 2 : 1;
        const code = prefix.toUpperCase() + num;
        return { segment: code, multiplier: mult, number: num, value: num * mult, label: code };
      }
      return null;
    }

    // Moltiplicatore italiano + numero ("triplo venti", "doppio sedici", "singolo 5")
    const multMatch = s.match(/^(triplo|tripla|tre\s+per|doppio|doppia|due\s+per|singolo|singola)\s+(.+)$/);
    if (multMatch) {
      const word = multMatch[1];
      const num = parseItalianNumber(multMatch[2]);
      if (num === null) return null;
      if (num === 25 && /\s/.test(multMatch[2].trim())) return null;

      if ((word.startsWith('dopp') || word.startsWith('due')) && num === 25) {
        return { segment: 'DB', multiplier: 2, number: 25, value: 50, label: 'DB' };
      }
      if (word.startsWith('sing') && num === 25) {
        return { segment: 'SB', multiplier: 1, number: 25, value: 25, label: 'SB' };
      }
      if (num >= 1 && num <= 20) {
        const mult = (word.startsWith('trip') || word.startsWith('tre')) ? 3
                   : (word.startsWith('dopp') || word.startsWith('due')) ? 2
                   : 1;
        const letter = mult === 3 ? 'T' : mult === 2 ? 'D' : 'S';
        const code = letter + num;
        return { segment: code, multiplier: mult, number: num, value: num * mult, label: code };
      }
      return null;
    }

    const zoneMatch = s.match(/^(sopra|sotto)\s+(.+)$/) || s.match(/^(.+?)\s+(sopra|sotto)$/);
    if (zoneMatch) {
      const zone = zoneMatch[1] === 'sopra' || zoneMatch[1] === 'sotto' ? zoneMatch[1] : zoneMatch[2];
      const numText = zoneMatch[1] === 'sopra' || zoneMatch[1] === 'sotto' ? zoneMatch[2] : zoneMatch[1];
      const num = parseItalianNumber(numText);
      if (num !== null && num >= 1 && num <= 20) {
        return { segment: 'S' + num, multiplier: 1, number: num, value: num, label: 'S' + num, zone };
      }
      return null;
    }

    // Numero secco valido come singolo settore (1..20) o bull (25 / 50)
    const bare = parseItalianNumber(s);
    if (bare === 50) {
      return { segment: 'DB', multiplier: 2, number: 25, value: 50, label: 'DB' };
    }
    if (bare === 25) {
      return { segment: 'SB', multiplier: 1, number: 25, value: 25, label: 'SB' };
    }
    if (bare !== null && bare >= 1 && bare <= 20) {
      return { segment: 'S' + bare, multiplier: 1, number: bare, value: bare, label: 'S' + bare };
    }

    return null;
  }

  /**
   * Parser con grammatica italiana vincolata (whitelist).
   * Ritorna null per qualsiasi frase estranea ai comandi TM Darts.
   */
  function parseCommand(rawTranscript, options) {
    const normalized = normalizeTranscript(rawTranscript);
    if (!normalized) return null;

    const opts = options || {};
    const allowBareDart = opts.allowBareDart !== false;

    // 1. Comandi di controllo turno
    if (/^(annulla|torna indietro|undo|cancella ultima|togli ultima)$/.test(normalized)) {
      return { type: 'undo', raw: rawTranscript, normalized, isCorrection: false };
    }

    if (/^(takeout|togli freccette|raccogli|nuovo turno|prossimo turno)$/.test(normalized)) {
      return { type: 'takeout', raw: rawTranscript, normalized, isCorrection: false };
    }

    if (/^(ok|conferma|confermato|va bene|esatto|giusto|corretto|si)$/.test(normalized)) {
      return { type: 'confirm', raw: rawTranscript, normalized, isCorrection: false };
    }

    // 2. Sovrascrittura totale turno ("totale 60", "fatto centoventi", "punteggio 85")
    const totalMatch = normalized.match(/^(?:totale|punteggio|fatto|turno|somma)\s+(.+)$/);
    if (totalMatch) {
      const total = parseItalianNumber(totalMatch[1]);
      if (total !== null && total >= 0 && total <= 180 && !IMPOSSIBLE_TURN_TOTALS.has(total)) {
        return {
          type: 'override_total',
          total,
          raw: rawTranscript,
          normalized,
          isCorrection: true
        };
      }
      return null;
    }

    // 3. Correzione di una specifica freccia ("correggi prima triplo venti", "seconda doppio otto")
    const indexedMatch = normalized.match(
      /^(?:correggi\s+|cambia\s+)?(?:la\s+)?(?:(prima|uno|1|seconda|due|2|terza|tre|3)(?:\s+freccia)?|freccia\s+(uno|1|prima|due|2|seconda|tre|3|terza))\s+(.+)$/
    );
    if (indexedMatch) {
      const idxWord = indexedMatch[1] || indexedMatch[2];
      const dartIndex = /^(prima|uno|1)$/.test(idxWord) ? 0
                      : /^(seconda|due|2)$/.test(idxWord) ? 1
                      : 2;
      const dart = parseDartSegment(indexedMatch[3]);
      if (dart) {
        return Object.assign(
          { type: 'correct_dart', dartIndex, raw: rawTranscript, normalized, isCorrection: true },
          dart
        );
      }
      return null;
    }

    // 4. Correzione dell'ultima freccia ("correggi triplo venti", "era doppio sedici", "no bull")
    const correctMatch = normalized.match(/^(?:correggi|cambia|era|no|sbagliato)\s+(.+)$/);
    if (correctMatch) {
      const dart = parseDartSegment(correctMatch[1]);
      if (dart) {
        return Object.assign(
          { type: 'correct_last', raw: rawTranscript, normalized, isCorrection: true },
          dart
        );
      }
      return null;
    }

    // Richiesta generica di correzione senza nuovo valore ancora pronunciato
    if (/^(correggi|errore|sbagliato)$/.test(normalized)) {
      return { type: 'correct_prompt', raw: rawTranscript, normalized, isCorrection: false };
    }

    // 5. Punteggio singolo pronunciato direttamente (es. "triplo venti", "bull", "fuori")
    if (allowBareDart) {
      const dart = parseDartSegment(normalized);
      if (dart) {
        return Object.assign(
          { type: 'dart_score', raw: rawTranscript, normalized, isCorrection: Boolean(opts.inCorrectionMode) },
          dart
        );
      }
    }

    return null;
  }

  /**
   * Interfaccia base astratta per futuri provider offline (es. Vosk).
   */
  class VoiceProvider {
    constructor(lang) {
      this.lang = lang || 'it-IT';
    }
    isSupported() {
      return false;
    }
    start(/* handlers */) {
      throw new Error('Metodo start() non implementato sul VoiceProvider');
    }
    stop() {}
    abort() {}
  }

  /**
   * Driver predefinito basato su Web Speech API (Chrome Android / desktop).
   */
  class WebSpeechProvider extends VoiceProvider {
    constructor(lang) {
      super(lang || 'it-IT');
      this._recognition = null;
      this._active = false;
    }

    _getCtor() {
      return global.SpeechRecognition || global.webkitSpeechRecognition || null;
    }

    isSupported() {
      return Boolean(this._getCtor());
    }

    start(handlers) {
      const Ctor = this._getCtor();
      if (!Ctor) {
        if (handlers && handlers.onError) handlers.onError('unsupported', 'Web Speech API non supportata su questo browser');
        return false;
      }

      this.abort();

      const rec = new Ctor();
      rec.lang = this.lang;
      rec.continuous = Boolean(handlers && handlers.continuous);
      rec.interimResults = true;
      rec.maxAlternatives = 3;

      rec.onstart = () => {
        this._active = true;
        if (handlers && handlers.onStart) handlers.onStart();
      };

      rec.onresult = (event) => {
        if (!handlers || !handlers.onResult) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const alt = result[0];
          const alternatives = [];
          for (let j = 0; j < result.length; j++) {
            alternatives.push({
              transcript: result[j].transcript || '',
              confidence: typeof result[j].confidence === 'number' ? result[j].confidence : null
            });
          }
          handlers.onResult({
            transcript: alt ? (alt.transcript || '') : '',
            confidence: alt && typeof alt.confidence === 'number' ? alt.confidence : null,
            alternatives,
            isFinal: Boolean(result.isFinal)
          });
        }
      };

      rec.onerror = (event) => {
        const code = event && event.error ? event.error : 'unknown';
        if (handlers && handlers.onError) handlers.onError(code, 'Errore riconoscimento vocale: ' + code);
      };

      rec.onend = () => {
        const wasCurrent = this._recognition === rec;
        this._active = false;
        if (wasCurrent) this._recognition = null;
        if (handlers && handlers.onEnd) handlers.onEnd();
      };

      this._recognition = rec;
      try {
        rec.start();
        return true;
      } catch (err) {
        this._recognition = null;
        this._active = false;
        if (handlers && handlers.onError) handlers.onError('start_failed', err && err.message ? err.message : 'Impossibile avviare il microfono');
        return false;
      }
    }

    stop() {
      if (this._recognition) {
        try {
          this._recognition.stop();
        } catch (_) {
          // Ignora stop su sessione già chiusa
        }
      }
    }

    abort() {
      if (this._recognition) {
        const old = this._recognition;
        this._recognition = null;
        this._active = false;
        try {
          old.onstart = null;
          old.onresult = null;
          old.onerror = null;
          old.onend = null;
          old.abort();
        } catch (_) {
          // Ignora abort su sessione già chiusa
        }
      }
    }
  }

  /**
   * Controller principale: gestisce modalità (auto/wake/off), finestra di ascolto,
   * anti-eco durante TTS, confidenza e flag Active Learning (al_candidate).
   */
  class VoiceController {
    constructor(config) {
      const cfg = config || {};
      this.config = {
        provider: cfg.provider || new WebSpeechProvider('it-IT'),
        windowMs: typeof cfg.windowMs === 'number' ? cfg.windowMs : 5500,
        mode: cfg.mode || 'auto', // 'auto' | 'wake' | 'off'
        wakeWord: normalizeTranscript(cfg.wakeWord || 'tm'),
        ttsEnabled: cfg.ttsEnabled !== false,
        ttsLang: cfg.ttsLang || 'it-IT',
        ttsRate: typeof cfg.ttsRate === 'number' ? cfg.ttsRate : 1.05,
        minConfidence: typeof cfg.minConfidence === 'number' ? cfg.minConfidence : 0.65,
        // Su alcuni Chrome Android la Web Speech API restituisce 0 anche su match corretti
        treatZeroConfidenceAsUnknown: cfg.treatZeroConfidenceAsUnknown !== false,
        antiEchoTailMs: typeof cfg.antiEchoTailMs === 'number' ? cfg.antiEchoTailMs : 300,
        onCommand: typeof cfg.onCommand === 'function' ? cfg.onCommand : () => {},
        onStatus: typeof cfg.onStatus === 'function' ? cfg.onStatus : () => {},
        onTranscript: typeof cfg.onTranscript === 'function' ? cfg.onTranscript : () => {}
      };

      this._state = 'idle';
      this._sessionKind = 'none'; // 'none' | 'manual' | 'window' | 'wake'
      this._windowTimer = null;
      this._windowEndsAt = 0;
      this._wakeArmed = false;
      this._isSpeaking = false;
      this._inEchoGuard = false;
      this._echoTimer = null;
      this._destroyed = false;
    }

    _emitStatus(state, message, extra) {
      this._state = state;
      this.config.onStatus(Object.assign({
        state,
        message: message || '',
        mode: this.config.mode,
        timestamp: Date.now()
      }, extra || {}));
    }

    _clearWindowTimer() {
      if (this._windowTimer) {
        clearTimeout(this._windowTimer);
        this._windowTimer = null;
      }
      this._windowEndsAt = 0;
    }

    _clearEchoTimer() {
      if (this._echoTimer) {
        clearTimeout(this._echoTimer);
        this._echoTimer = null;
      }
    }

    _effectiveConfidence(rawConfidence) {
      if (typeof rawConfidence !== 'number' || Number.isNaN(rawConfidence)) return null;
      if (rawConfidence === 0 && this.config.treatZeroConfidenceAsUnknown) return null;
      return rawConfidence;
    }

    _startRecognition(continuous, sessionKind, statusMsg) {
      if (this._destroyed) return false;
      if (this.config.mode === 'off' && sessionKind !== 'manual') return false;
      if (this._isSpeaking || this._inEchoGuard) {
        this._emitStatus('paused_echo', 'Microfono in pausa (anti-eco TTS)');
        return false;
      }
      if (!this.config.provider || !this.config.provider.isSupported()) {
        this._emitStatus('unsupported', 'Riconoscimento vocale non supportato su questo browser');
        return false;
      }

      this._sessionKind = sessionKind;
      const started = this.config.provider.start({
        continuous,
        onStart: () => {
          this._emitStatus('listening', statusMsg || 'In ascolto...', {
            sessionKind,
            remainingMs: this._windowEndsAt ? Math.max(0, this._windowEndsAt - Date.now()) : null
          });
        },
        onResult: (res) => this._handleResult(res),
        onError: (code, msg) => {
          if (code === 'aborted') return;
          if (code === 'no-speech') {
            this._emitStatus('idle', 'Nessun comando rilevato');
            return;
          }
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            this._clearWindowTimer();
            this._sessionKind = 'none';
            this._emitStatus('error', 'Permesso microfono negato o HTTPS mancante', { code });
            return;
          }
          this._emitStatus('error', msg || ('Errore vocale: ' + code), { code });
        },
        onEnd: () => {
          if (this._destroyed || this._isSpeaking || this._inEchoGuard) return;
          if (this._sessionKind === 'wake' && this.config.mode === 'wake') {
            // Riavvio controllato del loop in modalità wake word
            setTimeout(() => {
              if (!this._destroyed && this.config.mode === 'wake' && !this._isSpeaking && !this._inEchoGuard && this._sessionKind === 'wake') {
                this._startRecognition(true, 'wake', 'In attesa parola chiave: "' + this.config.wakeWord + '"');
              }
            }, 250);
            return;
          }
          this._clearWindowTimer();
          this._sessionKind = 'none';
          this._emitStatus('idle', 'Microfono fermo');
        }
      });

      return started;
    }

    _handleResult(res) {
      // Doppia protezione anti-eco durante la riproduzione TTS
      if (this._isSpeaking || this._inEchoGuard) return;

      const raw = res.transcript || '';
      const normalized = normalizeTranscript(raw);
      const effConf = this._effectiveConfidence(res.confidence);

      if (!res.isFinal) {
        this.config.onTranscript({ raw, normalized, isFinal: false, confidence: effConf, matched: false });
        return;
      }

      let candidateText = raw;

      // Gestione wake word in modalità 'wake'
      if (this._sessionKind === 'wake' && !this._wakeArmed) {
        const wake = this.config.wakeWord;
        if (!wake) return;
        const wakeIdx = normalized.indexOf(wake);
        if (wakeIdx === -1) {
          this.config.onTranscript({ raw, normalized, isFinal: true, confidence: effConf, matched: false });
          return;
        }
        const afterWake = normalized.slice(wakeIdx + wake.length).trim();
        if (!afterWake) {
          this._wakeArmed = true;
          this._emitStatus('listening', 'Parola chiave riconosciuta: pronuncia il comando');
          this.config.onTranscript({ raw, normalized, isFinal: true, confidence: effConf, matched: true });
          return;
        }
        candidateText = afterWake;
      }

      // Valuta l'alternativa principale e poi le secondarie se presenti
      let parsed = parseCommand(candidateText, { inCorrectionMode: this._sessionKind === 'window' || this._sessionKind === 'manual' });
      let usedConfidence = effConf;

      if (!parsed && Array.isArray(res.alternatives)) {
        for (let i = 1; i < res.alternatives.length; i++) {
          const alt = res.alternatives[i];
          const altParsed = parseCommand(alt.transcript, { inCorrectionMode: this._sessionKind === 'window' || this._sessionKind === 'manual' });
          if (altParsed) {
            parsed = altParsed;
            usedConfidence = this._effectiveConfidence(alt.confidence);
            break;
          }
        }
      }

      if (!parsed) {
        this.config.onTranscript({ raw, normalized, isFinal: true, confidence: effConf, matched: false });
        return;
      }

      const meetsConfidence = usedConfidence === null || usedConfidence >= this.config.minConfidence;
      this.config.onTranscript({ raw, normalized, isFinal: true, confidence: usedConfidence,
        confidenceUnknown: usedConfidence === null, matched: meetsConfidence });

      if (!meetsConfidence) {
        this._emitStatus('idle', 'Confidenza bassa (' + Math.round(usedConfidence * 100) + '%): comando ignorato');
        return;
      }

      // Marca al_candidate quando una correzione ad alta confidenza contrasta con il rilevamento
      const al_candidate = Boolean(
        parsed.isCorrection && usedConfidence !== null && usedConfidence >= this.config.minConfidence
      );

      this._wakeArmed = false;

      const payload = Object.assign({}, parsed, {
        confidence: usedConfidence,
        confidenceUnknown: usedConfidence === null,
        al_candidate,
        timestamp: Date.now()
      });

      this.config.onCommand(payload);

      if (this._sessionKind === 'window' || this._sessionKind === 'manual') {
        this.stopListening();
      }
    }

    /**
     * Avvia ascolto manuale su click dell'utente (ignora wake word).
     */
    startManual() {
      this._clearWindowTimer();
      this._wakeArmed = false;
      const ms = this.config.windowMs;
      this._windowEndsAt = Date.now() + ms;
      this._windowTimer = setTimeout(() => {
        this.stopListening();
      }, ms);
      return this._startRecognition(false, 'manual', 'Ascolto manuale attivo (' + (ms / 1000).toFixed(1) + 's)');
    }

    /**
     * Apre la finestra di ascolto post-lancio (default 5500 ms).
     */
    openWindow(durationMs) {
      if (this.config.mode === 'off') return false;
      const ms = typeof durationMs === 'number' ? durationMs : this.config.windowMs;
      this._clearWindowTimer();
      this._wakeArmed = false;
      this._windowEndsAt = Date.now() + ms;
      this._windowTimer = setTimeout(() => {
        this.stopListening();
      }, ms);
      return this._startRecognition(false, 'window', 'Finestra post-tiro aperta (' + (ms / 1000).toFixed(1) + 's)');
    }

    stopListening() {
      this._clearWindowTimer();
      this._wakeArmed = false;
      this._sessionKind = 'none';
      if (this.config.provider) this.config.provider.abort();
      if (!this._isSpeaking && !this._inEchoGuard) {
        this._emitStatus('idle', 'Microfono fermo');
      }
    }

    /**
     * Sintesi vocale con protezione anti-eco:
     * sospende il microfono prima del TTS e attende antiEchoTailMs al termine.
     */
    speak(text, opts) {
      const options = opts || {};
      if (!this.config.ttsEnabled || !text || !global.speechSynthesis || typeof global.SpeechSynthesisUtterance !== 'function') {
        return Promise.resolve(false);
      }

      const prevKind = this._sessionKind;
      const remainingBeforeSpeak = this._windowEndsAt ? Math.max(0, this._windowEndsAt - Date.now()) : 0;

      this._isSpeaking = true;
      this._inEchoGuard = true;
      this._clearEchoTimer();
      this._clearWindowTimer();
      if (this.config.provider) this.config.provider.abort();

      this._emitStatus('speaking', 'Feedback vocale attivo (anti-eco)');

      return new Promise((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearTimeout(safetyTimer);
          this._isSpeaking = false;

          this._echoTimer = setTimeout(() => {
            this._inEchoGuard = false;
            if (this._destroyed) return resolve(true);

            if (prevKind === 'wake' && this.config.mode === 'wake') {
              this._startRecognition(true, 'wake', 'In attesa parola chiave: "' + this.config.wakeWord + '"');
            } else if ((prevKind === 'window' || prevKind === 'manual') && remainingBeforeSpeak > 600) {
              this.openWindow(remainingBeforeSpeak);
            } else {
              this._emitStatus('idle', 'Pronto');
            }
            resolve(true);
          }, this.config.antiEchoTailMs);
        };

        // Timeout di sicurezza nel caso Chrome Android non emetta onend
        const safetyMs = Math.min(12000, Math.max(2500, String(text).length * 110));
        const safetyTimer = setTimeout(finish, safetyMs);

        try {
          global.speechSynthesis.cancel();
          const utter = new global.SpeechSynthesisUtterance(String(text));
          utter.lang = options.lang || this.config.ttsLang;
          utter.rate = typeof options.rate === 'number' ? options.rate : this.config.ttsRate;
          utter.onend = finish;
          utter.onerror = finish;
          global.speechSynthesis.speak(utter);
        } catch (_) {
          finish();
        }
      });
    }

    setConfig(partial) {
      if (!partial || typeof partial !== 'object') return;
      const prevMode = this.config.mode;
      Object.assign(this.config, partial);
      if (typeof partial.wakeWord === 'string') {
        this.config.wakeWord = normalizeTranscript(partial.wakeWord);
      }

      if (this.config.mode === 'off') {
        this.stopListening();
      } else if (this.config.mode === 'wake' && prevMode !== 'wake') {
        this._startRecognition(true, 'wake', 'In attesa parola chiave: "' + this.config.wakeWord + '"');
      } else if (prevMode === 'wake' && this.config.mode === 'auto') {
        this.stopListening();
      }
    }

    destroy() {
      this._destroyed = true;
      this._clearWindowTimer();
      this._clearEchoTimer();
      if (this.config.provider) this.config.provider.abort();
      if (global.speechSynthesis) {
        try { global.speechSynthesis.cancel(); } catch (_) {}
      }
    }
  }

  global.TMVoiceProvider = {
    VERSION,
    VoiceProvider,
    WebSpeechProvider,
    VoiceController,
    normalizeTranscript,
    parseItalianNumber,
    parseDartSegment,
    parseCommand
  };
})(typeof window !== 'undefined' ? window : globalThis);