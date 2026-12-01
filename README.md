# Gitilla

Applicazione desktop con Tauri 2, React, TypeScript e Vite. Il backend è scritto in Rust.

## Avvio

```sh
npm install
npm run tauri dev
```

Il comando avvia Vite e apre la finestra desktop. Il primo avvio può richiedere alcuni minuti per compilare le dipendenze Rust.

Gitilla funziona su macOS e Windows. I prerequisiti per entrambi i sistemi sono più sotto; il port su Windows e le correzioni che ha richiesto sono descritti in [docs/GK-278.md](docs/GK-278.md).

Per visualizzare soltanto il frontend nel browser: `npm run dev`. L’apertura dei repository richiede la finestra Tauri; nel browser i controlli sono disabilitati.

## Aprire un repository locale (GK-001)

Premi **Sfoglia cartelle…** per usare il selettore nativo, oppure inserisci il percorso e premi **Apri**. Gitilla verifica il repository tramite Git e mostra directory di lavoro, directory Git, branch e HEAD. L’ultimo percorso aperto viene ricordato localmente, senza riaprire automaticamente il repository all’avvio.

Sono gestiti repository senza commit, HEAD separato, worktree e repository bare. Puoi selezionare anche una sottocartella della directory di lavoro: Gitilla risale alla radice. Annullare il selettore o tentare un percorso non valido mantiene il repository già aperto. L’apertura esegue solo interrogazioni Git, senza checkout, fetch o modifiche ai file. È necessario avere `git` nel PATH dell’applicazione.

La ricostruzione del comportamento reference e i relativi limiti sono descritti in [docs/GK-001.md](docs/GK-001.md).

## Pipeline GitLab

Installa [GitLab CLI (glab)](https://docs.gitlab.com/cli/) (su macOS: `brew install glab`) e completa una volta `glab auth login --hostname gitlab.com --web`, sostituendo l’host per l’istanza aziendale. In **Impostazioni → GitLab**, inserisci l’URL HTTPS e premi **Verifica e collega glab**. Il comando di accesso per l’istanza si può copiare dalla stessa schermata. Gitilla chiede a glab il token una volta (`glab config get token`, oppure `glab auth status --show-token` se è nel portachiavi), lo tiene solo in memoria e chiama l’API di GitLab direttamente, perché ogni avvio di glab costa circa 0,4 s. Il token non viene mai salvato né mostrato; se GitLab lo rifiuta, la richiesta passa da `glab api` e il token viene riletto alla successiva. Credenziali, eventuali richieste del portachiavi e rinnovo dell’accesso restano gestiti da glab. Scollegare un’istanza da Gitilla rimuove solo l’associazione locale, senza eseguire il logout della CLI. Dopo un errore di autenticazione, i tentativi automatici restano sospesi fino a **Verifica**.

Apri **Pipeline GitLab** dalla barra laterale o dalla palette. Il progetto viene riconosciuto dal remote: si preferisce `origin`, oppure l’unico remote GitLab; in presenza di più alternative puoi scegliere. Per alias SSH o host particolari usa **Associa remote a un’istanza GitLab**. Le istanze aziendali vengono riconosciute dopo il collegamento.

La vista mostra pipeline paginate, filtri per branch/tag e stato, dettaglio stage/job e collegamenti downstream. Puoi avviare una pipeline sul branch/tag remoto con variabili facoltative, annullarla dopo conferma o riprovare i job falliti/annullati. L’avvio usa il codice già su GitLab; non esegue push. Le variabili vengono inviate a glab tramite standard input, mai negli argomenti o nei log. Il pulsante **Log** su ciascun job mostra l’output dentro Gitilla, aggiornato ogni 15 secondi quando la vista è attiva, con scorrimento automatico disattivabile. Vengono mantenuti in memoria gli ultimi 2 MiB; il log completo resta accessibile su GitLab. Job manuali e artifact si aprono su GitLab. Le risposte di validazione all’avvio mostrano il motivo restituito da GitLab, con i valori delle variabili oscurati; un avvio web riuscito non garantisce che le regole CI accettino la sorgente `api`.

La vista si aggiorna ogni 15 secondi quando visibile nel progetto attivo; **Aggiorna** forza la lettura. I limiti API sospendono le richieste per il tempo indicato da GitLab. Le azioni non vengono ritentate automaticamente; dopo un avvio dall’esito incerto occorre una lettura riuscita dell’elenco prima di riprovare. Tornare al grafo conserva diff e bozze aperte. Sono richiesti certificati HTTPS validi e permessi GitLab adeguati.

## Inizializzare un repository locale (GK-002)

Nella schermata di apertura scegli **Inizializza**, indica cartella di destinazione, nome del nuovo progetto e branch iniziale (predefinito `main`), poi premi **Crea repository**. Puoi scegliere la destinazione con il selettore nativo. Al successo il repository viene aperto in una scheda e aggiunto ai recenti.

Gitilla crea esclusivamente una nuova cartella: destinazioni esistenti, compresi file e link simbolici, vengono rifiutate senza modificarle. Il repository parte senza commit, file iniziali o remoti; i template Git non vengono copiati. In caso di errore dopo la creazione, la cartella viene conservata e segnalata. Vedi [comportamento e verifiche GK-002](docs/GK-002.md).

## Grafo e cronologia (GK-033)

Dopo l’apertura del repository, Gitilla mostra il grafo dei commit con collegamenti ai genitori, merge, branch locali/remoti, tag e HEAD. La riga **WIP** rappresenta le modifiche locali ed è collegata al commit corrente. I contatori distinguono file in stage, non in stage, non tracciati e conflitti; un file può avere contemporaneamente modifiche in stage e non in stage.

Premi un messaggio per vedere SHA completo e genitori del commit. **Aggiorna** rilegge Git; la vista si aggiorna anche quando la finestra torna attiva. Vengono caricati inizialmente 200 commit, estendibili con **Carica altri commit** fino a 2000. I riferimenti oltre la finestra caricata compaiono quando viene caricato il relativo commit. Le interrogazioni non eseguono fetch, checkout o modifiche all’index.

La [ricostruzione GK-033](docs/GK-033.md) distingue il comportamento osservato in reference dalle scelte implementative di Gitilla. La fixture `/tests/graph-preview.html`, disponibile solo tramite il dev server, permette di verificare il frontend con IPC simulato e scenari dichiarati; non è importata dall’entrypoint di produzione.

Per ottenere un eseguibile autonomo di sviluppo senza generare bundle:

```sh
npm run tauri build -- --debug --no-bundle
```

Su macOS l’eseguibile viene scritto in `src-tauri/target/debug/gitilla`, con il frontend incluso. Per sviluppare con aggiornamenti automatici usa `npm run tauri dev`.

## File staged, unstaged e conflitti (GK-016)

Il pannello a destra del grafo mostra **File non in stage** e **File in stage**, con conteggi, icone di stato, percorsi e rinomine. Lo stesso file può apparire in entrambe le liste se contiene modifiche parzialmente in stage. Puoi comprimere i gruppi, cambiare tra **Percorso** e **Albero**, invertire l’ordinamento e selezionare una riga per vedere il percorso completo. Nella vista **Albero** ogni cartella ha un pulsante che mette in stage, o toglie dallo stage, tutti i file che contiene, sottocartelle comprese.

In presenza di conflitti compaiono **File in conflitto** e **File risolti · in stage**. Le altre modifiche unstaged restano accessibili in un gruppo inizialmente compresso. Grafo e liste si aggiornano insieme con **Aggiorna** o quando la finestra torna attiva. Le liste hanno scorrimento interno e non spostano la pagina.

La lettura dello stato non modifica file o indice; le operazioni Stage/Unstage e Commit sono descritte sotto. La risoluzione dei conflitti non è inclusa. La [ricostruzione GK-016](docs/GK-016.md) documenta il confronto con reference, le scelte implementative e le verifiche.

## Stage, unstage e tastiera (GK-017 / GK-018)

Usa **+** sulla riga per mettere un file in stage e **−** per toglierlo. Le intestazioni offrono **Stage tutti** e **Unstage tutti**. Con ⌘/Ctrl-click selezioni più file dello stesso gruppo; con Shift-click selezioni un intervallo. Con almeno due file selezionati il pulsante dell’intestazione diventa **Stage (N)** o **Unstage (N)** e agisce soltanto sulla selezione.

Stage e unstage aggiornano l’indice Git e preservano i file nella directory di lavoro. Dopo l’operazione si aggiornano liste, diff e WIP. I conflitti non vengono risolti automaticamente: Stage tutti include solo le modifiche non in conflitto. Unstage funziona anche prima del primo commit. Le conversioni file/cartella che richiedono più percorsi devono essere selezionate insieme; una selezione parziale impossibile viene rifiutata senza modificare l’indice.

Premi **?** oppure il pulsante **⌨** per la guida delle scorciatoie:

- **S / U**: stage / unstage dei file selezionati.
- **⌘/Ctrl+Shift+S / U**: stage / unstage di tutti i file idonei, anche con una selezione parziale.
- **↑/↓ o K/J**: naviga file o commit nel pannello attivo; **Home/End** raggiungono gli estremi caricati.
- **→/L** apre il primo file dal grafo; **←/H o Esc** torna al grafo.
- **⌘/Ctrl+1 / 2** passa al grafo / ai file; **Alt+↑/↓** passa fra blocchi del diff.
- **Shift+↑/↓** estende la selezione dei file; **Tab**, **Shift+Tab**, **Invio** e **Spazio** azionano i normali controlli. Nell’albero, **←/→** comprimono/espandono le cartelle quando il focus è sul loro nome.

Le scorciatoie non intercettano la scrittura nei campi di testo o nella finestra della guida. La [ricostruzione GK-017/018](docs/GK-017-018.md) riporta le evidenze e i test. Il footer è stato rimosso per dedicare più spazio ai pannelli.

## Creare commit (GK-019)

Il compositore sotto le liste offre **Riepilogo del commit** e **Descrizione** facoltativa. Scrivi il riepilogo e premi **Crea commit (N)** oppure **⌘/Ctrl+Invio**: vengono salvati soltanto i contenuti già in stage. Le modifiche non in stage e i file non tracciati restano nella directory di lavoro. Invio nel riepilogo porta alla descrizione; **⌘/Ctrl+Shift+M** mette a fuoco il riepilogo. Il contatore consiglia 72 caratteri senza imporre un limite.

Il pulsante richiede riepilogo non vuoto, stage non vuoto e assenza di conflitti. Hook e firma Git seguono la configurazione del repository; un errore conserva il testo e mostra la causa. Un commit riuscito svuota il messaggio e aggiorna grafo, WIP e liste. Sono supportati anche il primo commit e un merge già risolto; rebase/cherry-pick/revert in corso richiedono il rispettivo flusso. Non vengono eseguiti stage automatico, amend o push.

La fascia inferiore con informazioni sul repository e dettagli del file è stata rimossa: le informazioni si aprono da **ⓘ** in alto e i percorsi restano visibili nel diff e nei tooltip. I pannelli arrivano al bordo inferiore della finestra. Stage/unstage usa transizioni brevi delle righe e notifiche sovrapposte, evitando spostamenti delle intestazioni; viene rispettata la preferenza di movimento ridotto del sistema.

La [ricostruzione GK-019](docs/GK-019.md) documenta comportamento, differenze e verifiche.

## Generare il messaggio di commit con l'AI (GK-279)

Le stelline accanto al riepilogo generano il messaggio dal diff. In **Impostazioni → Git** si sceglie il provider:

- **Codex** — richiede la CLI installata e `codex login`.
- **OpenRouter** — richiede solo una chiave API, che si incolla nello stesso pannello. La chiave finisce nel portachiavi di sistema (Credential Manager su Windows, Keychain su macOS, Secret Service su Linux), mai in un file di Gitilla, e non viene mai rimostrata. In alternativa si può impostare `OPENROUTER_API_KEY`, che ha la precedenza.
- **Antigravity** — richiede la CLI `agy` e l'accesso tramite `agy` nel terminale. Gitilla trova la CLI anche in `~/.gemini/bin` e recupera l'elenco con `agy models`. Le varianti con diversi livelli di ragionamento compaiono nel menu dei modelli.

Il prompt è modificabile e vale per tutti i provider. La generazione si annulla con lo stesso pulsante. La [ricostruzione GK-279](docs/GK-279.md) documenta il flusso, la scelta del portachiavi e le verifiche.

## Spiegare i commit con l'AI (GK-281)

Il menu del grafo e le stelline nel pannello del commit chiedono all'AI di spiegare uno o più commit. Le spiegazioni già generate restano nella cache dell'app (`app_cache_dir()/explanations`), indicizzata dall'hash di prompt, modello e provider: riaprire lo stesso commit è immediato e non consuma token. **Impostazioni → Git → Cache delle spiegazioni** mostra quante voci occupano quanto spazio e le svuota; la cache si mantiene entro 8 MiB e 300 voci. La [ricostruzione GK-281](docs/GK-281.md) descrive backend, prompt e verifiche.

## Creare, modificare ed eliminare file (GK-027)

Il pulsante **+** sopra le liste apre **Crea file**. Le azioni **Crea file**, **Modifica file** ed **Elimina file** sono disponibili anche nel menu contestuale dei file e nella palette (⌘/Ctrl+P). Il percorso è relativo al repository; il nome precompilato può essere cambiato per aprire anche un file senza modifiche locali. Per creare un file in una sottocartella, la cartella deve già esistere.

Creazione e modifica aprono un editor nel pannello centrale, al posto del grafo. Si modifica sempre il file nella directory di lavoro, anche quando è selezionato nello stage. **Salva** (⌘/Ctrl+S) aggiorna stato e diff; **Annulla**, **×** o Escape chiedono conferma se c'è testo non salvato. Il nuovo file viene creato soltanto al salvataggio, senza sovrascrivere file esistenti. Una modifica esterna blocca il salvataggio e conserva il testo nell'editor: copiarlo prima di riaprire il file.

L'editor accetta testo UTF-8 fino a 4 MiB e 10.000 caratteri di newline, conserva i terminatori CRLF uniformi e i permessi del file. Symlink, directory, submodule, repository annidati, file speciali e percorsi `.git` sono esclusi. Creazione, salvataggio ed eliminazione sono bloccati durante operazioni Git o conflitti.

**Elimina file** richiede conferma: la cancellazione è definitiva. Git non può recuperare file non tracciati o modifiche mai salvate in un commit. Queste operazioni non aggiungono né rimuovono contenuti dallo stage; per registrare la cancellazione di un file tracciato occorre aggiungerla allo stage separatamente.

Verifiche: test Rust su scritture atomiche, mancata sovrascrittura, controllo delle versioni, conferma di eliminazione, protezione dei percorsi e conservazione dello stage/permessi; test frontend sui dialoghi e sulle traduzioni. [Anteprima dell'editor con dati simulati](docs/evidence/GK-027-editor.png).

## Diff affiancato e inline (GK-047)

Seleziona un file nelle liste locali per aprirne le differenze nell’area centrale. **Affiancato** mostra la versione precedente a sinistra e quella modificata a destra; **Inline** riunisce rimozioni e aggiunte in una lista con entrambe le numerazioni. I colori rosso e verde distinguono le modifiche, con tre righe di contesto per blocco. La vista mantiene lo scorrimento all’interno del pannello e il pulsante **×** torna al grafo conservandone i commit caricati e la selezione.

Per i file in stage il confronto è **HEAD → indice**; per quelli non in stage è **indice → directory di lavoro**. I file non tracciati partono da una base vuota. I conflitti mostrano un confronto in sola lettura fra la nostra versione e la directory di lavoro, con un avviso esplicito. Binari, tipi non supportati e diff oltre 1 MiB o 10.000 righe hanno un messaggio dedicato. Il cambio Inline/Affiancato viene mantenuto fra i file dello stesso repository aperto.

Il diff evidenzia automaticamente la sintassi in base all’estensione, in entrambe le viste: JavaScript/TypeScript e JSX/TSX, HTML/XML/SVG, CSS, JSON, Rust, Python, shell, Java, C/C++, Go, YAML, Markdown e SQL. I colori del codice rimangono distinti dagli sfondi di aggiunte/rimozioni. File sconosciuti e blocchi molto grandi restano in testo semplice.

La [ricostruzione GK-047](docs/GK-047.md) distingue le evidenze reference dalle scelte di Gitilla. Non sono inclusi editor, staging di hunk o risoluzione dei conflitti.

## Blame e cronologia dalla palette (GK-280)

**Blame** e **Cronologia** sono nella palette (⌘/Ctrl+P) e restano sempre attivi. Con un file selezionato il pannello si apre subito su quel file; senza selezione compare **Scegli un file**, un dialog con ricerca fuzzy sui file tracciati nella revisione in esame — il commit selezionato nel grafo, altrimenti `HEAD`. Da tastiera ↑/↓ scorrono, Invio conferma, Esc chiude.

L’elenco unisce ciò che la revisione contiene (`ls-tree`) con ogni percorso toccato dalla sua storia (`log --name-only`): un file eliminato localmente ma presente a HEAD resta blamabile, e un file cancellato qualche commit fa resta apribile perché la sua storia è ancora raggiungibile. Un file solo locale non viene offerto, e uno introdotto dopo la revisione scelta non compare. La [ricostruzione GK-280](docs/GK-280.md) descrive il comportamento e i limiti.

## Build e verifiche

```sh
npm run build
npm test
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
npm run tauri build
```

La build desktop viene generata in `src-tauri/target/release/bundle/`. Firma e notarizzazione per distribuire l'app richiedono una configurazione Apple dedicata.

## Struttura

- `src/`: interfaccia React e stili.
- `src-tauri/src/lib.rs`: comandi Rust esposti all'interfaccia tramite `invoke`.
- `src-tauri/tauri.conf.json`: nome, identificativo, finestra e configurazione della build.
- `src-tauri/capabilities/`: permessi Tauri.

La CLI Tauri è una dipendenza locale del progetto: si usa tramite `npm run tauri`, senza installazione globale.

## Prerequisiti per un nuovo Mac

- Node.js compatibile con Vite 8 (22.12+ oppure 20.19+).
- Xcode Command Line Tools: `xcode-select --install`.
- Rust stable con Cargo, installato tramite [rustup](https://rustup.rs/).

Dopo aver installato Rust, riaprire il terminale oppure eseguire `source "$HOME/.cargo/env"`.

### SDK sul Mac configurato

Su questo Mac l'SDK predefinito macOS 27 non è compatibile con il linker installato (`unknown architecture arm64e.x1-macos`). Il file locale `.cargo/config.toml`, escluso da Git, imposta `SDKROOT` su `/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`, già presente. Vale anche per `npm run tauri dev` e `npm run tauri build`. Dopo un aggiornamento coerente degli strumenti Apple si può rimuovere questa impostazione. Su altri Mac normalmente non serve.

## Prerequisiti per Windows

- Node.js compatibile con Vite 8 (22.12+ oppure 20.19+).
- Git per Windows, con `git` nel `PATH`.
- Rust stable con Cargo, installato tramite [rustup](https://rustup.rs/).
- Microsoft Visual Studio Build Tools con il carico di lavoro **Sviluppo di applicazioni desktop con C++** (MSVC e Windows SDK). Il linker MSVC è obbligatorio: l'installazione di Rust da sola non basta.
- WebView2 Runtime, già presente su Windows 10 aggiornato e Windows 11.

Installazione da PowerShell:

```powershell
winget install Git.Git
winget install Rustlang.Rustup
winget install Microsoft.VisualStudio.2022.BuildTools --override "--add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Dopo l'installazione riaprire il terminale, così `cargo` e `git` entrano nel `PATH`.

Se PowerShell blocca `npm` con un errore di execution policy, usare `npm.cmd` oppure eseguire una volta `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Differenze di comportamento su Windows

- La barra del titolo nativa resta sopra l'intestazione dell'app: `titleBarStyle: "Overlay"` e `hiddenTitle` valgono solo su macOS.
- Il terminale integrato usa `cmd.exe` tramite ConPTY.
- I percorsi dei repository vengono mostrati con `\` come separatore, come si aspetta l'utente su Windows.

Riferimenti: [prerequisiti Tauri](https://v2.tauri.app/start/prerequisites/), [comandi Rust](https://v2.tauri.app/develop/calling-rust/).
