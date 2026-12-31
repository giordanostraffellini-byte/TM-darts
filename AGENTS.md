# AGENTS.md — Regole persistenti TM Darts

## Principi
- Comunicare e documentare in italiano.
- Modifiche minime, modulari, verificabili. Niente refactoring, rinomine o pulizie non richieste.
- App statica GitHub/Netlify, compatibile smartphone e desktop.
- Prima di scrivere codice: obiettivo, file coinvolti, impatto contratti, rischi, piano test. Attendere approvazione, salvo pacchetto già approvato esplicitamente.

## Moduli
- `index.html`: core ufficiale TM Darts, protetto. Nessuna modifica senza approvazione esplicita per singola modifica. Camera/voce non menzionate finché non verificate e approvate.
- `sw.js`, `manifest.webmanifest`, `icona-192.png`, `icona-512.png`: uso senza rete e installazione. La pagina si chiede sempre prima al sito; la copia salvata serve solo senza rete. Cambiare `CACHE` in `sw.js` solo se cambiano foto o icone.
- `mock-camera-companion.html`: sandbox camera/calibrazione/logging, separata dal core.
- `tm-camera-bridge.js`: adattatore disaccoppiato, contratto eventi versionato e retrocompatibile.
- `tm-voice-provider.js`: modulo voce separato; grammatica italiana vincolata it-IT, nessun testo libero applicato al punteggio. Comandi: singolo/doppio/triplo, sopra/sotto, centro/doppio centro principali (Bull/DB alternative), fuori, totale valido, correzione freccia/ultima, annulla, conferma, takeout esplicito. Varianti reali 2026-12-19: sopravvento, libro+numero, vicolo/spigolo+numero, guerra iniziale, correzioni spezzate e filler a/al documentati.

## Architettura
- Bridge senza accesso a DOM, selettori o variabili interne del core.
- Comunicazione tramite BroadcastChannel stesso dispositivo/origine o WebSocket dispositivi separati.
- Eventi validati: tipo, campi, range punteggio, timestamp/ID univoco, sorgente/camera_id.
- Duplicati, messaggi malformati o fuori sequenza ignorati con log diagnostico.
- Mock e camera reale usano identico payload.
- TM Darts manuale deve funzionare integralmente con camera, microfono, mock o bridge spenti/non supportati.

## Voce
- Web Speech API it-IT, permessi/errori/riavvio controllato.
- Solo comandi whitelist normalizzati; confidenza insufficiente = nessuna modifica punteggio.
- Varianti fonetiche documentate da test reali, funzione isolata e testabile.
- Anti-eco tra microfono e feedback acustico.
- Correzioni/annullamenti tracciabili e registrabili per active learning.

## Camera e calibrazione
- Geometria normalizzata indipendente da risoluzione/rotazione.
- Ogni correzione alimenta registro stimato vs corretto con timestamp e metadati minimi.
- Integrazione ufficiale solo dopo test personale di Giordy e precisione reale 93–97% o funzionamento perfetto approvato.
- Clip reali 15–30 secondi per diagnosi calibrazione, luce, prospettiva e voce prima del piano.

## GitHub e Netlify
- Niente pubblicazione live sperimentale senza approvazione.
- Niente draft deploy Netlify automatici: valutare crediti, visibilità link e necessità; preferire anteprima in chat o branch controllato.
- A fine modifica: file toccati/intatti, conferma core, contratti/comandi cambiati, limiti e test sul campo.
- Nessuna libreria o dipendenza superflua se HTML/CSS/JS nativi bastano.

## Dati salvati (localStorage)
- `tm_darts_archive`: sessioni. Campi aggiunti il 2026-12-31: `dartLog`, ogni freccia come testo `bersaglio:esito:punti` separato da spazi (Cricket: `U|B:numero:segni`); `note`, testo del report. Assenti nelle sessioni precedenti e in X01, che ha i giri in `metrics.matchDetail`.
- `tm_darts_backup`: `{ at, snooze }`, ultimo backup e rinvio del promemoria in millisecondi.
- Bull Cigno (`bull_cigno`): `metrics.cignoGoal`, `darts`, `greens`, `reds`, `outs`, `resumes`. Il record confronta solo prove concluse con lo stesso `cignoGoal`.
- `+ 10 - 1` (`piu_dieci_meno_uno`), dal 2027-01-01: ogni tentativo è una chiusura in 3 frecce. `metrics.ladderStart`, `ladderEnd`, `bestClosed`, `closedPct`, `closed`, `attempts`. Mai nella percentuale di doppie, nemmeno per le prove precedenti.
- JDC (`jdc`), dal 2027-01-01 regole ufficiali: `metrics.jdcRules: 2`, `level`, `shanghai`. Le sessioni senza `jdcRules` non si confrontano con le nuove.
- `double_split` (Doppia spezzata): `closed`, `rounds`, `first`, `inside`, `saved`, `singles`, `singlesOk`, `doubleHits`, `doubleAttempts`. `out201` (201 in 9 frecce): `legsWon`, `legsLost`, `visitAvg`, `bestClosed`.
- `power_bottone_bull`: `pbbGoal`, `score`. `atc`: `variant`, `darts`. `checkout121`: `bestClosed`.
- Fuori dal menu ma ancora leggibili in archivio: `checkout170`, `valutazione_scambio`. Non cancellarne i dati.

## Contratto vivo e verifica esterna
- Ogni nuovo comando vocale o campo JSON aggiorna la relativa regola in questo file nello stesso commit.
- Questo file serve anche a ChatGPT Astra per verificare funzionalità audio/video telecamera senza modificare il core.
- `CLAUDE.md` rimanda integralmente a questo file: unica fonte di verità.
