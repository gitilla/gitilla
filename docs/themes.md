# Temi dell’app

Impostazioni → Tema dell’app, accessibili dall’ingranaggio nella barra superiore o dalla barra laterale del repository. La selezione si applica immediatamente a tutta l’app ed è memorizzata in `gitilla.theme`. Se la preferenza è assente/non valida o lo storage è bloccato, il tema iniziale è Gitilla. Il tema salvato viene applicato prima del rendering iniziale dell’entrypoint desktop.

Palette disponibili: Gitilla, GitHub Dark, GitHub Light, Dracula, Nord, Catppuccin Mocha, Tokyo Night. La selezione non pretende una classifica misurata di popolarità: sono schemi noti, adattati ai ruoli visivi di Gitilla.

Riferimenti primari consultati il 17 ottobre 2026:

- [GitHub Primer, temi e token](https://primer.style/product/getting-started/react/theme-reference/).
- [Dracula, specifica](https://draculatheme.com/spec).
- [Nord, colori e palette](https://www.nordtheme.com/docs/colors-and-palettes/).
- [Catppuccin, palette Mocha](https://catppuccin.com/palette/).
- [Tokyo Night, palette Night](https://github.com/folke/tokyonight.nvim/blob/main/lua/tokyonight/colors/night.lua).

Le palette di base sono adattate all’interfaccia: alcuni colori secondari sono modificati per migliorare la leggibilità. Le superfici selezionate, i diff aggiunti/rimossi, errori e bordi derivano dai colori semantici tramite CSS. Anche evidenziazione sintassi e corsie del grafo seguono il tema. Il sistema color-scheme segnala chiaro/scuro al browser per i controlli nativi.

Il dialogo usa selettori radio nativi con miniature, focus visibile ed Esc per chiudere; ripristina il focus al controllo che l’ha aperto. Nessuna nuova dipendenza, chiamata di rete per caricare temi, mutazione Git o rimontaggio del workspace.

Verifiche: 45 test frontend e build TypeScript/Vite. Test specifici su scelta valida/fallback, tutte le variabili applicate, modalità chiara/scura, storage non accessibile, un solo radio selezionato e contrasto >= 4.5:1 di testo principale/secondario su fondo/pannello e testo dei pulsanti principali sull’accento. Non è un audit completo del contrasto di ogni stato o token sintattico. Nessuna nuova prova visiva end-to-end Tauri dichiarata; nessun bundle desktop generato.
