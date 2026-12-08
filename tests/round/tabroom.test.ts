// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  displayJudgeName,
  findPairing,
  findParadigmUrl,
  listEntries,
  normalizeTabroomUrl,
  paradigmSearchUrl,
  parseJudgeRecord,
  parsePairings,
  parseParadigm,
  parseRoundMenu,
  parseRoundPage,
  parseTournamentLink,
  roundFromLabel,
} from '../../src/round/tabroom';

const fx = (name: string) => readFileSync(resolve(__dirname, 'fixtures', name), 'utf8');
const PRELIM = fx('pairings-prelim.html');
const ELIM = fx('pairings-elim.html');
const JUDGE = fx('judge-record.html');
const LOGIN = fx('paradigm-login-redirect.html');

function unwrap<T>(r: { ok: true; value: T } | { ok: false; message: string }): T {
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

describe('parseTournamentLink', () => {
  it('reads tournament and round ids from a pairings link', () => {
    const v = unwrap(
      parseTournamentLink('https://www.tabroom.com/index/tourn/postings/round.mhtml?tourn_id=40811&round_id=1545946'),
    );
    expect(v).toMatchObject({ tournId: '40811', roundId: '1545946' });
  });
  it('accepts a bare tabroom.com link and normalizes it', () => {
    const v = unwrap(parseTournamentLink('tabroom.com/index/tourn/index.mhtml?tourn_id=40811'));
    expect(v.tournId).toBe('40811');
    expect(v.roundId).toBeUndefined();
    expect(v.url).toBe('https://www.tabroom.com/index/tourn/index.mhtml?tourn_id=40811');
  });
  it('reads event and judge ids', () => {
    const v = unwrap(
      parseTournamentLink('https://www.tabroom.com/index/tourn/fields.mhtml?tourn_id=40811&event_id=388102&judge_id=7'),
    );
    expect(v).toMatchObject({ eventId: '388102', judgeId: '7' });
  });
  it('rejects other hosts, lookalikes, and links without a tournament', () => {
    expect(parseTournamentLink('https://example.com/?tourn_id=1')).toMatchObject({ ok: false, error: 'not-tabroom' });
    expect(parseTournamentLink('https://tabroom.com.evil.example/?tourn_id=1').ok).toBe(false);
    expect(parseTournamentLink('https://user:pw@www.tabroom.com/?tourn_id=1').ok).toBe(false);
    expect(parseTournamentLink('https://www.tabroom.com/index/index.mhtml')).toMatchObject({ ok: false, error: 'bad-link' });
    expect(parseTournamentLink('')).toMatchObject({ ok: false });
  });
  it('normalizeTabroomUrl upgrades http and strips fragments', () => {
    expect(normalizeTabroomUrl('http://tabroom.com/a?b=1#x')).toBe('https://www.tabroom.com/a?b=1');
    expect(normalizeTabroomUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('parseRoundPage / parsePairings (real prelim page)', () => {
  const page = unwrap(parseRoundPage(PRELIM));

  it('reads tournament, event and round', () => {
    expect(page.tournament).toBe('Princeton Classic');
    expect(page.event).toBe('Varsity LD');
    expect(page.label).toBe('VLD Round 3');
    expect(page.round).toBe('3');
    expect(page.tournId).toBe('40811');
    expect(page.roundId).toBe('1545946');
  });

  it('reads every pairing row with sides from the Aff/Neg columns', () => {
    expect(page.rows.length).toBeGreaterThan(10);
    const first = page.rows[0]!;
    expect(first.entries.map((e) => e.name)).toEqual(['Ridge GH', 'Harrison KT']);
    expect(first.sides).toEqual(['aff', 'neg']);
    expect(first.room).toBe('Aaron Burr Hall 209');
    expect(first.flight).toBe('1');
    expect(first.judges).toEqual([
      {
        name: 'Logan Brook',
        judgeId: '2966552',
        url: 'https://www.tabroom.com/index/tourn/postings/judge.mhtml?judge_id=2966552&tourn_id=40811',
      },
    ]);
  });

  it('lists every event and its rounds from the schematics menu', () => {
    const vld = page.events.find((e) => e.name === 'Varsity LD')!;
    expect(vld.eventId).toBe('388102');
    expect(vld.rounds.map((r) => r.label)).toContain('VLD Quarters');
    expect(vld.rounds.find((r) => r.label === 'VLD Round 3')?.roundId).toBe('1545946');
  });

  it('finds the user’s entry as aff', () => {
    const p = unwrap(parsePairings(PRELIM, { entryName: 'ridge  gh' }));
    expect(p).toMatchObject({
      tournament: 'Princeton Classic',
      round: '3',
      side: 'aff',
      opponent: 'Harrison KT',
      room: 'Aaron Burr Hall 209',
      entry: 'Ridge GH',
    });
    expect(p.judges.map((j) => j.name)).toEqual(['Logan Brook']);
  });

  it('finds the user’s entry as neg', () => {
    const p = unwrap(parsePairings(PRELIM, { entryName: 'Harrison KT' }));
    expect(p.side).toBe('neg');
    expect(p.opponent).toBe('Ridge GH');
  });

  it('matches by school when unique, and reports ambiguity otherwise', () => {
    const entries = listEntries(page);
    expect(entries).toContain('Ridge GH');
    const ambiguous = parsePairings(PRELIM, { school: 'Harrison' });
    expect(ambiguous).toMatchObject({ ok: false, error: 'ambiguous' });
    if (!ambiguous.ok) expect(ambiguous.candidates).toContain('Harrison KT');
  });

  it('reports an entry that isn’t paired', () => {
    expect(findPairing(page, { entryName: 'Nowhere ZZ' })).toMatchObject({ ok: false, error: 'not-found' });
  });
});

describe('parsePairings (real elim page)', () => {
  it('reads panels and leaves flip-for-sides rounds without a side', () => {
    const page = unwrap(parseRoundPage(ELIM));
    expect(page.round).toBe('Quarters');
    expect(page.rows).toHaveLength(4);
    const p = unwrap(findPairing(page, { entryName: 'Chapin WV' }));
    expect(p.side).toBe('');
    expect(p.opponent).toBe('Harrison CL');
    expect(p.room).toBe('Wallace 004');
    expect(p.judges.map((j) => j.name)).toEqual(['Taylor Jensen', 'Devon Carver', 'Emery Gale']);
  });
  it('reads locked sides', () => {
    expect(unwrap(parsePairings(ELIM, { entryName: 'Lexington CD' })).side).toBe('aff');
    expect(unwrap(parsePairings(ELIM, { entryName: 'Syosset PL' })).side).toBe('neg');
  });
});

describe('non-debate rounds (real Congress page)', () => {
  const CONGRESS = fx('pairings-congress.html');
  it('says the round is not a debate pairing instead of "layout changed"', () => {
    const r = parseRoundPage(CONGRESS);
    expect(r).toMatchObject({ ok: false, error: 'not-found' });
    if (!r.ok) expect(r.message).toContain('isn’t a debate pairing');
  });
  it('still reads the round menu so setup can jump to LD', () => {
    const m = unwrap(parseRoundMenu(CONGRESS));
    expect(m.tournId).toBe('40811');
    expect(m.event).toBe('Congressional Debate');
    const vld = m.events.find((e) => e.name === 'Varsity LD')!;
    expect(vld.rounds.at(-1)).toEqual({ roundId: '1545954', label: 'VLD Final' });
  });
});

describe('page layout changed', () => {
  it('returns layout-changed (not a throw) when the pairings table is gone', () => {
    const broken = PRELIM.replace(/<table id="1545946">[\s\S]*?<\/table>/, '<div>moved</div>');
    expect(() => parseRoundPage(broken)).not.toThrow();
    expect(parseRoundPage(broken)).toMatchObject({ ok: false, error: 'layout-changed' });
  });
  it('returns layout-changed when the columns are renamed', () => {
    const broken = PRELIM.replace(/>\s*Judging\s*</, '>Adjudicators<').replace(/>\s*Room\s*</, '>Venue<');
    expect(parsePairings(broken, { entryName: 'Ridge GH' })).toMatchObject({ ok: false, error: 'layout-changed' });
  });
  it('handles garbage input', () => {
    expect(parseRoundPage('')).toMatchObject({ ok: false, error: 'layout-changed' });
    expect(parseRoundMenu('<html><body></body></html>')).toMatchObject({ ok: false, error: 'layout-changed' });
    expect(parseJudgeRecord('<html></html>')).toMatchObject({ ok: false, error: 'layout-changed' });
    expect(parseParadigm('<html><body>nothing</body></html>')).toMatchObject({ ok: false, error: 'layout-changed' });
    expect(findParadigmUrl('<html><body>nothing</body></html>', 'A B')).toMatchObject({
      ok: false,
      error: 'layout-changed',
    });
  });
});

describe('judges', () => {
  it('parseJudgeRecord reads the public tournament judge page', () => {
    const r = unwrap(parseJudgeRecord(JUDGE));
    expect(r.judgeName).toBe('Logan Brook');
    expect(r.school).toBe('CR NORTH');
    expect(r.decisions[0]).toEqual({
      round: 'Round 1',
      side: 'aff',
      entry: 'Bridgewater Raritan TM',
      result: 'W',
      scores: '28.5',
    });
    expect(r.decisions.length).toBe(16);
  });

  it('parseParadigm reports login-required for Tabroom’s logged-out redirect', () => {
    expect(parseParadigm(LOGIN)).toMatchObject({ ok: false, error: 'login-required' });
    expect(findParadigmUrl(LOGIN, 'Logan Brook')).toMatchObject({ ok: false, error: 'login-required' });
  });

  it('parseParadigm reports not-found for a judge page with no paradigm', () => {
    expect(parseParadigm(JUDGE)).toMatchObject({ ok: false, error: 'not-found' });
  });

  it('parseParadigm reads a paradigm page (synthetic fixture)', () => {
    const p = unwrap(parseParadigm(fx('paradigm-synthetic.html')));
    expect(p.judgeName).toBe('Avery Judge');
    expect(p.paradigmText).toContain('Tech > truth.');
    expect(p.paradigmText).toContain('slow down on tags.\nSend docs');
    expect(p.updated).toBe('9/14/2026 10:02 AM EDT');
  });

  it('findParadigmUrl finds the judge on a search page (synthetic fixture)', () => {
    const html = fx('paradigm-search-synthetic.html');
    expect(unwrap(findParadigmUrl(html, 'Judge, Avery')).url).toBe(
      'https://www.tabroom.com/index/paradigm.mhtml?judge_person_id=12345',
    );
    expect(findParadigmUrl(html, 'Nobody Here')).toMatchObject({ ok: false, error: 'not-found' });
  });

  it('helpers', () => {
    expect(displayJudgeName('Brook, Logan ')).toBe('Logan Brook');
    expect(paradigmSearchUrl('Brook, Logan')).toBe(
      'https://www.tabroom.com/index/paradigm.mhtml?search_first=Logan&search_last=Brook',
    );
    expect(roundFromLabel('NLD Octos')).toBe('Octos');
    expect(roundFromLabel('Round 5')).toBe('5');
  });
});
