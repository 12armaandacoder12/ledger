import { describe, expect, it } from 'vitest';
import {
  LD_ROUND,
  finishRound,
  identifySegment,
  initialProgress,
  isMine,
  nextStep,
  normalizeProgress,
  startSegment,
  type StepContext,
} from '../../src/round/round-flow';
import { createFlowForMode, templateForName, withTemplate, MODE_AUTOCOMPLETE } from '../../src/flow/modes';
import { createSheet } from '../../src/flow/model';
import { mergeAutocomplete } from '../../src/flow/autocomplete';
import { createRound, decodeRound, encodeRound } from '../../src/round/round-file';

const idx = (id: string) => LD_ROUND.findIndex((s) => s.id === id);

function ctx(over: Partial<StepContext['info']> = {}, rest: Partial<StepContext> = {}): StepContext {
  return {
    mode: 'circuit',
    info: { tournament: '', round: '', side: '', opponent: '', judge: '', result: '', affName: '', negName: '', decision: '', ...over },
    hasOpponentDoc: false,
    saved: false,
    ...rest,
  };
}

describe('round flow: identifying segments from the timer', () => {
  it('walks a whole LD round in order, telling the 3:00 segments apart', () => {
    let p = initialProgress();
    const timers = [360, 180, 420, 180, 240, 360, 180];
    const seen: string[] = [];
    for (const secs of timers) {
      const i = identifySegment(secs, p);
      seen.push(LD_ROUND[i]!.id);
      p = startSegment(p, i);
    }
    expect(seen).toEqual(['AC', 'CX of AC', 'NC', 'CX of NC', '1AR', 'NR', '2AR']);
    expect(p.stage).toBe('during');
    expect(p.done).toHaveLength(7);
  });

  it('skips ahead when CX is not timed', () => {
    let p = startSegment(initialProgress(), idx('AC'));
    const i = identifySegment(420, p); // NC, CX skipped
    expect(LD_ROUND[i]!.id).toBe('NC');
    p = startSegment(p, i);
    expect(LD_ROUND[identifySegment(240, p)]!.id).toBe('1AR');
  });

  it('treats re-timing an earlier speech as that speech', () => {
    const p = startSegment(startSegment(initialProgress(), idx('AC')), idx('CX of AC'));
    expect(LD_ROUND[identifySegment(360, p)]!.id).toBe('NR'); // later 6:00 first
    const late = startSegment(p, idx('2AR'));
    expect(LD_ROUND[identifySegment(360, late)]!.id).toBe('NR');
  });

  it('returns -1 for a length that is not an LD segment', () => {
    expect(identifySegment(300, initialProgress())).toBe(-1);
  });

  it('normalizes damaged progress', () => {
    expect(normalizeProgress({ stage: 'zzz', current: 99, done: [1, 1, -3, 'x', 2] })).toEqual({
      stage: 'before',
      current: -1,
      done: [1, 2],
    });
  });
});

describe('round flow: next step', () => {
  it('guides a circuit debater from setup to the AC', () => {
    const p = initialProgress();
    expect(nextStep(p, ctx()).action).toBe('tabroom');
    expect(nextStep(p, ctx({ opponent: 'Smith' })).action).toBe('side');
    expect(nextStep(p, ctx({ opponent: 'Smith', side: 'neg' })).action).toBe('preflow');
    const s = nextStep(p, ctx({ opponent: 'Smith', side: 'neg' }, { hasOpponentDoc: true }));
    expect(s).toMatchObject({ action: 'start-segment', segment: 0 });
  });

  it('trad debaters are not pushed to pre-flow; judges are not asked for a side', () => {
    expect(nextStep(initialProgress(), ctx({ opponent: 'Smith', side: 'aff' }, { mode: 'trad' })).action).toBe('start-segment');
    expect(nextStep(initialProgress(), ctx({ affName: 'A', negName: 'B' }, { mode: 'judge' })).action).toBe('start-segment');
  });

  it('labels whose speech is next', () => {
    const p = startSegment(initialProgress(), idx('CX of NC'));
    expect(nextStep(p, ctx({ side: 'aff', opponent: 'x' })).label).toContain('your speech');
    expect(nextStep(p, ctx({ side: 'neg', opponent: 'x' })).label).toContain('their speech');
  });

  it('after the round asks for the result, then a save', () => {
    const p = finishRound(startSegment(initialProgress(), idx('2AR')));
    expect(nextStep(p, ctx({ side: 'aff' })).action).toBe('result');
    expect(nextStep(p, ctx({ side: 'aff', result: 'W' })).action).toBe('save');
    expect(nextStep(p, ctx({ side: 'aff', result: 'W' }, { saved: true })).action).toBe('none');
    expect(nextStep(p, ctx({}, { mode: 'judge' })).action).toBe('decision');
  });

  it('isMine respects side and judge mode', () => {
    const ar = LD_ROUND[idx('1AR')]!;
    expect(isMine(ar, 'aff', 'circuit')).toBe(true);
    expect(isMine(ar, 'neg', 'trad')).toBe(false);
    expect(isMine(ar, 'aff', 'judge')).toBe(false);
  });
});

describe('modes', () => {
  it('trad rounds start with a Framework sheet', () => {
    const trad = createFlowForMode('trad');
    expect(trad.sheets.map((s) => s.name)).toEqual(['Framework', 'AC', 'NC', 'CX']);
    expect(trad.sheets[0]!.rows[0]![0]).toEqual({ text: 'Aff value', bold: true });
    expect(createFlowForMode('circuit').sheets.map((s) => s.name)).toEqual(['AC', 'NC', 'CX']);
  });

  it('guesses templates from sheet names', () => {
    expect(templateForName('T – Nebel')).toBe('theory');
    expect(templateForName('Theory: condo')).toBe('theory');
    expect(templateForName('K - Cap')).toBe('k');
    expect(templateForName('Spikes')).toBe('spikes');
    expect(templateForName('Util DA')).toBeNull();
    expect(templateForName('DA - Elections')).toBe('da');
    expect(templateForName('Contention 1')).toBeNull();
  });

  it('templates fill the first column without touching other cells', () => {
    const sheet = withTemplate(createSheet('T', 'neg'), 'theory');
    expect(sheet.rows.slice(0, 4).map((r) => r[0]!.text)).toEqual(['Interpretation', 'Violation', 'Standards', 'Voters']);
    expect(sheet.rows[0]![1]!.text).toBe('');
    const spikes = withTemplate(createSheet('Spikes', 'aff'), 'spikes');
    expect(spikes.rows[0]![0]).toEqual({ text: 'a. ' });
  });

  it('mode shorthand layers over the defaults and users still win', () => {
    const m = mergeAutocomplete({ val: 'Mine' }, MODE_AUTOCOMPLETE.trad);
    expect(m['crit']).toBe('Criterion');
    expect(m['val']).toBe('Mine');
    expect(m['fw']).toBe('Framework');
  });
});

describe('round file keeps progress and judge fields', () => {
  it('round-trips', () => {
    const r = createRound();
    r.info.affName = 'Lee';
    r.info.negName = 'Park';
    r.info.decision = 'neg';
    r.info.emailChain = 'a@x.org, b@y.org';
    r.progress = finishRound(startSegment(initialProgress(), 6));
    const back = decodeRound(encodeRound(r));
    expect(back.info).toMatchObject({ affName: 'Lee', negName: 'Park', decision: 'neg', emailChain: 'a@x.org, b@y.org' });
    expect(back.progress).toEqual({ stage: 'after', current: 6, done: [6] });
  });
});
