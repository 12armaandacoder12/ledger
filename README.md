<p align="center">
  <img src="./apps/desktop/build/icons/256x256.png" alt="Ledger" width="128" />
</p>

# Ledger

**An LD flowing app with [CardMirror](https://github.com/ant981228/cardmirror) built in.**

Ledger puts a Flexcel-style flow right next to the full CardMirror
evidence editor, and lets the two talk to each other. You flow the round,
write your speech doc and save the whole round in one app.

> ### Built on CardMirror
> Ledger is a fork of **[CardMirror](https://github.com/ant981228/cardmirror)**
> by **Anthony Trufanov**, the debate evidence editor most LD debaters
> already use. All of the evidence editing in Ledger is CardMirror's work:
> the Verbatim-compatible `.docx` files, F-key shortcuts, send-to-speech,
> navigation pane, search, timers and everything else. Ledger adds the
> flow and connects it to the editor.
>
> If Ledger helps you, please support CardMirror:
> **[Debate Decoded](https://debate-decoded.ghost.io/)** ·
> **[Ko-fi](https://ko-fi.com/anthonytrufanov)**
>
> Ledger is an independent project. It is not made, endorsed or supported
> by CardMirror or its author, so please send Ledger problems here,
> not to CardMirror.

## Download

**[⬇ Get the latest version](../../releases/latest)**: Windows (`.exe`)
and Mac (`.dmg`). It's free.

The first time you open it, Windows or macOS warns about an unknown
developer. **[INSTALL.md](./INSTALL.md)** shows how to get past that
(it takes a few seconds, once).

## What Ledger adds

**The flow**
- LD sheets with **AC | NC | 1AR | NR | 2AR** columns, plus a CX notes sheet
- **Sheets per position** (AC, NC, T, K…) or **one big sheet**: switch
  any time in Settings
- Spreadsheet-style keyboard flowing: arrow keys, Enter, Tab, undo/redo
- **LD shorthand** that expands as you type: `c1` → Contention 1,
  `vm` → Value: Morality, `fw`, `sta`, `int`, `vio`… Add your own.
- Numbered answers continue on their own (`1.` → `2.` → `3.`)
- Bold, mark cells **dropped** or **extended**, and a **Drops** list of
  arguments with no answer yet
- The speech you're timing is highlighted on the flow

**Flow ↔ speech doc**
- **`` ` ``** sends the selected flow cells into your speech doc as
  analytics. Write 1AR/2AR answers on the flow, then send them.
- **Ctrl+Alt+`` ` ``** sends tags and analytics from any doc into the
  flow, each linked back to its card. Click 🔗 on a cell to jump to the card.
- Flow an entire doc into a column in one go (great for pre-flowing the
  opponent's case)

**Whole-round saving**
- One **`.ledger` file** holds the flow and every doc from the round
- Autosaves as you go and comes back after a crash
- Send someone a `.ledger` file and they get the whole round

### New in 0.3: help in every part of the round

- **Answer check** (Ctrl+Shift+A): what you haven't answered, and what you
  flowed but haven't put in your speech doc
- **Speech fit** against the speech time, and a **speech guide** for every
  LD speech (trad and circuit)
- **Find my block** (Ctrl+Shift+F), **extend** an argument into the
  current speech (Ctrl+Shift+E), **CX questions** from the flow
  (Ctrl+Shift+Q), and notes on cells (Ctrl+Alt+M)
- **Judges**: mark cards read, not read or clipped; tick reasons on the
  flow (Ctrl+Shift+V) and get a drafted RFD with your usual points range
- **Caselist** in its own window (you sign in there; Ledger never sees your
  password): pre-flow an opponent's doc, and copy your round report and
  cites for disclosure
- **Review** after each round, with a PDF for your coach
- **Rounds on Home**: search every flow, your record against each opponent
  and judge
- **Tournament mode**: bigger flow text, ribbon hidden

### New in 0.2: the connected Round

- A **Round bar** shows where you are (Before, In round, After) and the
  next step
- **Set up from Tabroom**: paste a pairings link and Ledger fills in the
  round, side, opponent, judge and room
- **Judge paradigm** panel with your notes and your record in front of
  that judge
- **The timer drives the flow**: start a speech and its column lights up,
  and your speech doc opens when it's your speech
- Prep time for each side, LD speech times built in
- **Trad, Circuit and Judge modes**, with templates for framework, T,
  theory, K, spikes, CPs and DAs
- **Doc out**: save a send-ready `.docx` (optionally without analytics)
  and copy the email chain
- Open `.xlsx` flows from Flexcel, Excel or Nimbus; export to Excel or PDF
- Ledger now **updates itself** from this repo's releases

## Keyboard shortcuts

| Key | What it does |
|---|---|
| Ctrl+Shift+L | Show / hide the flow |
| Ctrl+E | Switch between the flow and the editor |
| Enter / Tab / arrows | Commit and move |
| `` ` `` / Alt+`` ` `` | Send cells to the speech doc (at cursor / at end) |
| Ctrl+Alt+`` ` `` | Send the doc selection to the flow |
| Ctrl+B / Ctrl+D | Bold / mark dropped |
| Ctrl+K / Ctrl+J | New Aff / Neg sheet |
| Ctrl+Alt+Shift+S | Save the round |

All of them can be changed in Settings → Keyboard shortcuts, alongside
CardMirror's own.

## Running from source

```
npm ci
npm --prefix apps/desktop ci
npm run desktop:dev
```

Run the tests with `npm test`. The flow lives in `src/flow/`, round files
in `src/round/`.

## License

Ledger is distributed under the same license as CardMirror, the
**[PolyForm Noncommercial License 1.0.0](./LICENSE)**. That means it's
free to use, share and change for **noncommercial** purposes.

Required Notice: Copyright (c) 2026 Anthony Trufanov

CardMirror's original README is kept at
[docs/CARDMIRROR-README.md](./docs/CARDMIRROR-README.md), and its
manual (which also covers everything in Ledger's editor) at
[MANUAL.md](./MANUAL.md).
