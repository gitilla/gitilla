# Temi dell’app

Impostazioni → Tema dell’app, accessibili dall’ingranaggio nella barra superiore o dalla barra laterale del repository. La selezione si applica immediatamente a tutta l’app ed è memorizzata in `gitilla.theme`. Se la preferenza è assente/non valida o lo storage è bloccato, il tema iniziale è Gitilla. Il tema salvato viene applicato prima del rendering iniziale dell’entrypoint desktop.

Palette disponibili: Gitilla, GitHub Dark, GitHub Light, Dracula, Nord, Catppuccin (Latte, Frappé, Macchiato, Mocha), Tokyo Night, Gruvbox (Dark, Light). La selezione non pretende una classifica misurata di popolarità: sono schemi noti, adattati ai ruoli visivi di Gitilla.

Riferimenti primari consultati il 17 ottobre 2026 e ricontrollati il 23 ottobre 2026 (GitHub segue i token funzionali di Primer Primitives v10):

- [GitHub Primer, temi e token](https://primer.style/product/getting-started/react/theme-reference/).
- [Dracula, specifica](https://draculatheme.com/spec).
- [Nord, colori e palette](https://www.nordtheme.com/docs/colors-and-palettes/).
- [Catppuccin, palette Latte, Frappé, Macchiato e Mocha](https://catppuccin.com/palette/).
- [Tokyo Night, palette Night](https://github.com/folke/tokyonight.nvim/blob/main/lua/tokyonight/colors/night.lua).
- [Gruvbox, palette](https://github.com/morhetz/gruvbox#palette).

Ogni colore viene dalla palette ufficiale (verificate il 24 ottobre 2026 su Primer Primitives v10, specifica Dracula, nordtheme.com, catppuccin.com, tokyonight.nvim e gruvbox.vim), con una sola eccezione dichiarata nel codice: il testo secondario di Dracula. La specifica ha solo Comment `#6272a4`, troppo tenue per le etichette (3:1), quindi si usa la metà fra Comment e Foreground, `#adb5cb`. In Nord il testo è nord6 e il testo secondario nord4; in Catppuccin Latte il testo secondario è subtext1 invece di subtext0 per restare sopra 4.5:1. Gitilla è la palette propria dell’app.

Le sette corsie del grafo seguono il tema. Dove accento e viola coincidono (Dracula, Catppuccin) o accento e blu (Tokyo Night), le corsie usano un altro colore della stessa palette (Pink, Orange) così nessuna corsia ripete un colore. Le superfici selezionate, i diff aggiunti/rimossi, errori e bordi derivano dai colori semantici tramite CSS. Anche evidenziazione sintassi e corsie del grafo seguono il tema. Il sistema color-scheme segnala chiaro/scuro al browser per i controlli nativi.

Nelle Impostazioni il tema è un selettore a tendina: il pulsante mostra il tema salvato, la lista (Automatico, poi Scuri e Chiari) ha per ogni tema una tessera nel fondo e nell’accento e i sette colori delle corsie. Il tema evidenziato con ↑↓ o col mouse si applica subito a tutta l’app; clic o Invio lo salva, Esc o un clic fuori ripristina quello salvato. Dalla palette dei comandi, “Cambia tema…” apre la stessa lista: il tema evidenziato con ↑↓ o col mouse si applica subito a tutta l’app, Invio o clic lo salva, Esc o indietro ripristina quello salvato. Il dialogo ha focus visibile ed Esc per chiudere; ripristina il focus al controllo che l’ha aperto. Nessuna nuova dipendenza, chiamata di rete per caricare temi, mutazione Git o rimontaggio del workspace.

Verifiche: 45 test frontend e build TypeScript/Vite. Test specifici su scelta valida/fallback, tutte le variabili applicate, modalità chiara/scura, storage non accessibile, un solo radio selezionato e contrasto >= 4.5:1 di testo principale/secondario su fondo/pannello e testo dei pulsanti principali sull’accento. Non è un audit completo del contrasto di ogni stato o token sintattico. Nessuna nuova prova visiva end-to-end Tauri dichiarata; nessun bundle desktop generato.
