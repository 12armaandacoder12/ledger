/**
 * A short first-run tour of the Round for each Ledger mode. Runs once per
 * mode (after the general UI tour), and again from the command bar.
 */

import type { TourStep } from '../editor/ui-tour.js';
import type { LedgerMode } from '../flow/modes.js';

export const LS_MODE_TOURS = 'ldg-mode-tours-seen';

const q = (sel: string) => () => document.querySelector<HTMLElement>(sel);

export function modeTourSteps(mode: LedgerMode): TourStep[] {
  const judge = mode === 'judge';
  const steps: TourStep[] = [
    {
      id: 'ldg-round-bar',
      title: judge ? 'Your round, as a judge' : 'The Round bar',
      body: judge
        ? 'Everything for the round you are judging hangs off this bar: the stage, the speech timer and both debaters’ prep.'
        : 'Your round lives here: Before, In round and After. The bar always shows the next useful step, so you never hunt for a tool.',
      target: q('.ldg-round-bar'),
    },
    {
      id: 'ldg-tabroom',
      title: 'Start from Tabroom',
      body: judge
        ? 'Paste your Tabroom pairing link to fill in the debaters, the round and the room.'
        : 'Paste your Tabroom pairing link: Ledger fills in the round, your side, your opponent and the judge, and opens the judge’s paradigm.',
      target: q('.ldg-rb-tabroom'),
      absentBody: 'Once you start a round, a Tabroom button here fills it in from your pairing link.',
    },
    {
      id: 'ldg-flow',
      title: judge ? 'Flow both sides' : 'Flow',
      body: judge
        ? 'Flow both debaters in the grid. Ctrl+Shift+V marks a cell as a reason for your decision; it goes straight into your ballot.'
        : 'Type to flow. Ctrl+Shift+E extends an argument into the current speech, Ctrl+Shift+Q sends it to CX, Ctrl+Shift+F finds your block for it, and Ctrl+Shift+A checks what you haven’t answered.',
      target: q('.lf-pane'),
    },
    {
      id: 'ldg-timer',
      title: 'The timer drives the round',
      body: judge
        ? 'Start a speech on the timer and its column lights up. Prep for each debater counts down beside it.'
        : 'Start a speech on the timer: its column lights up, your speech doc opens, and the speech tools show whether it fits the time.',
      target: q('.ldg-rb-seg') ,
      absentBody: 'Start a speech on the timer and Ledger moves to that column and opens the right doc.',
    },
    {
      id: 'ldg-tools',
      title: judge ? 'Cards, ballot and review' : 'Speech tools and review',
      body: judge
        ? 'Tools opens card tracking (mark cards read, unread or clipped), the ballot builder with a drafted RFD, and the round review.'
        : 'Tools opens the answer check, speech fit, a checklist for the current speech, and after the round your review with drops and time used.',
      target: q('.ldg-rb-tools'),
    },
  ];
  if (!judge) {
    steps.push({
      id: 'ldg-docout',
      title: 'Send your doc and disclose',
      body: 'Doc out saves a clean .docx for the email chain, copies the chain, builds your round report and cites for the caselist, and opens the caselist.',
      target: q('.ldg-rb-docout'),
      absentBody: 'Once your round has a speech doc, Doc out here saves it for the email chain and builds your disclosure.',
    });
  }
  steps.push({
    id: 'ldg-done',
    title: 'That’s it',
    body: 'Saved rounds show up on Home with your record, so you can look back before you hit the same opponent or judge. Rerun this from the command bar: "Ledger: Round tour".',
  });
  return steps;
}

export function modeTourSeen(mode: LedgerMode): boolean {
  try {
    const seen = JSON.parse(localStorage.getItem(LS_MODE_TOURS) ?? '[]') as unknown;
    return Array.isArray(seen) && seen.includes(mode);
  } catch {
    return true;
  }
}

export function markModeTourSeen(mode: LedgerMode): void {
  try {
    const seen = JSON.parse(localStorage.getItem(LS_MODE_TOURS) ?? '[]') as unknown;
    const list = Array.isArray(seen) ? (seen as string[]) : [];
    if (!list.includes(mode)) list.push(mode);
    localStorage.setItem(LS_MODE_TOURS, JSON.stringify(list));
  } catch {
    /* storage unavailable */
  }
}
