# HTScore / HT Masters research — 4 December 2026

## Scope
Historical investigation into Nickarana's HTScore, HT Masters, HatStats, and research datasets. These findings are source-grounded where indicated; no assumption is made that the older published code is identical to current production.

## Sources examined
- https://github.com/nickarana/htscore — `flask_app.py`, `pa_xca.py`, `pa_hts_mappings.py`, `MatchArchive16_HTM.csv`; `pa_match_predict.py` examined in preceding conversation.
- https://www.htscore.org/masters/ — live Masters UI.
- https://github.com/foxtrick-ng/foxtrick/blob/master/content/matches/ratings.js — HatStats reference implementation.
- User-provided `HTScore.pdf` (26 pages; especially pages 1–2, 24–25).
- User-provided `Simulator_v5_1.xlsx` (especially `hts_calculator`; source-derived findings from prior analysis need independent reproducibility checks).
- User-provided database lookup CSVs: `eventtype.csv`, `eventresult.csv`, `lineupeventtype.csv`, `matchtype.csv`, `role.csv`, `spec.csv`, `missingcolumns.csv`.
- `hts_db` Dropbox directory listing only; full dataset not downloaded.
- https://github.com/getdagnis/ht-120min/tree/main/docs — existing CHPP event mappings, match ratings and tournament documentation.

## Confirmed HT Masters display/ranking implementation (published repository)
- `flask_app.py` `/masters/` invokes `XCA(htsm.csvHTM, htsm.cols_HTM, htsm.cols_HTM_out, 'HTSN')` and wraps with `XCA_100`.
- `pa_xca.py` reads CSV with pandas, sorts by `HTSN` descending, displays top 100 and rounds for display.
- Ranking is by an individual's *team-match* HTSN, not the historical 16-week TeamHTS ranking. Teams can appear multiple times.
- `/masters/team/` groups by team, counts appearances and uses maximum HTSN as secondary sort.
- The published repo has data, rankings and filters but does **not** expose the generation formula for `HTSN`. It references unavailable modules such as `pa_hts_mappings_v4`.
- Published `MatchArchive16_HTM.csv` contains HTSN, Opp_HTSN, HTScore, HatStats, seven sector ratings, tactics, MM, match IDs, result and match length. HTSN differs substantially from HTScore in some matches, and equals it in others. No exact adjustment formula is established.

## Man marking
- The original HTScore PDF explicitly says `MM` = man marking, `SD` = short-distance, `LD` = long-distance, `ZZ` = failed man mark (page 1; also other pages).
- PDF page 24 states original fitted HTScore model did *not* have man-marking information in its 2014–15 training dataset; the author was building a newer dataset. Therefore original HTScore has no proven explicit MM factor, although MM influences the observed match ratings fed into the score.
- Published HT Masters *display* code reads precomputed HTSN and MM fields but does not calculate a MM adjustment itself.
- We do not know whether HTSN's upstream precomputation applies MM-specific normalization, how it might do so, or whether the live website uses an updated algorithm.
- Independent lookup CSVs include specific `eventtype` category for man-marking events and `eventresult` codes distinguishing short-distance success, long-distance success and marking penalty. Presence of event types alone does not establish how those data were used in HTSN.

## Original HTScore model from PDF
- Generalized Linear Model (GLM), log/multiplicative link, normal error structure; training subset about 167,000 matches (original approximately 1,000,000 matches in 2014–15); manual extrapolations for sparse extremes (PDF page 24).
- Five factors: midfield, offense, defense, tactic, LS tactic skill. Offense/defense as weighted three-sector aggregates (25-35-25 in PDF), differing algorithms for other tactics, counterattack and long shots, diminishing marginal value of increasing rating levels (PDF page 2).
- Historical `TeamHTS` is a weighted average of best ten matches during previous 16 weeks: 25%,18%,14%,10%,8%, then 5% each for positions 6–10 (PDF page 2). Note this is distinct from Masters match-level HTSN.
- PDF reports stronger predictive performance than HatStats/PStats; this is author-reported historical validation, not independent present-day verification.
- The PDF explicitly lists missing original modeling factors: man marking, specialties, set pieces, stamina/timing; marks opportunities for later work.

## HatStats
- FoxTrick computes HatStats locally from all three attacking sectors and three defensive sectors plus midfield weighted 3x.
- Nickarana's *published January 2024* `pa_match_predict.py` duplicates away left attack instead of right attack in one HatStats row. Asymmetric away attack case FC Nachos produced HatStats 285 on both FoxTrick and live HTScore, whereas erroneous published expression would yield 330. Thus bug is present in published file but not observed in tested live output; internal production code/path unknown.
- Completed match ratings consumed by historical prediction code are CHPP aggregate match-sector ratings, not explicit 5-minute time slices. Resulting changes from man marking and substitutions can be reflected indirectly in aggregates.

## Simulator_v5_1.xlsx
- The `hts_calculator` sheet was reported to contain Python calculation excerpts and tactic-specific lookup tables, with a multiplicative score shape `100 * HTScore_Mid * HTScore_Att * HTScore_Def * HTScore_LS`.
- Earlier reading noted 30–40–30 weighting within that workbook vs 25–35–25 in older PDF; verify precise formula, version applicability and input conversion before claiming equivalence to current live HTScore.
- Other sheets reportedly model chances, conversion, specialties, pressing and tactical effects. The spreadsheet is a plausible research reference, not proof of the HTSN computation.

## `hts_db` Dropbox inventory (metadata only)
- Season-indexed `match`, `matchteam`, `lineup`, `lineupstars`, `event`, `playerperm`, `playertemp` files, season 85–96 plus WC, with `_live` subsets; small reference tables and `_Data_dictionary.xls`.
- The seven reference CSVs identify event categories, man marking outcomes, lineup-change types, roles and specialties.
- No large database files downloaded. Legacy `.xls` dictionary was not successfully decoded in conversation.
- Confirm join keys, timestamps and recording semantics against actual schema and sample rows before designing new analyses.

## HT-120min applicability
- Existing `docs/match-event-types.md`, `docs/matcheventtypes.md`, `docs/match-120m-ratings.md`, `docs/fixture-predicted-ratings.md` and CHPP schemas are important established foundations. HT-120min `120mRt` rates suitability for 120-minute training; HTScore rates competitive match strength, and HTSN is Masters' distinct match-ranking metric.
- Potential research reuse: evidence-linked match-engine knowledge base; event/type validation; MM and event outcome analysis; rating modeling and calibration; comparing simulator predictions with actual matches. Avoid prematurely incorporating unverified HTSN calculations into production ratings.

## Outstanding questions / best next verification
1. Find HTSN calculation source or empirically characterize `(HTSN - HTScore)` against MM, tactics, location, opponent score and sectors in the archive; distinguish correlation from causality.
2. Verify exact workbook HTScore formula and whether it reproduces the archive's `HTScore` column for selected rows.
3. Decode `_Data_dictionary.xls` (or convert to `.xlsx`), confirm keys, fetch only minimal representative data rows.
4. Determine which historical source files/algorithms match the current live HTScore deployment; treat them separately until verified.
