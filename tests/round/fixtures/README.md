# Tabroom fixtures

Real public pages, saved read-only (logged out, no cookies) on 2026-12-07
from Princeton Classic 2026 (tourn_id 40811), then anonymized before
committing: every judge's and student's name is replaced with a made-up
one, and each entry's initials (the letters after the school name) with
made-up initials. School, room and tournament names are unchanged, and the
markup is untouched, so the parsers see the real page structure.

- `pairings-prelim.html`: VLD Round 3 schematic (round_id 1545946)
- `pairings-elim.html`: VLD Quarters schematic (round_id 1545952), with panels and locked sides
- `judge-record.html`: public tournament judge page (judge_id 2966552), with the decisions table
- `paradigm-login-redirect.html`: what `/index/paradigm.mhtml` returns logged out (302 to login)

Tabroom shows paradigm pages and paradigm search only to signed-in users, so no real
paradigm page can be gathered without logging in. `paradigm-synthetic.html` and
`paradigm-search-synthetic.html` are hand-written, shaped after Tabroom's
markup, and test only the parser logic.
