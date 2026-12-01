/**
 * MLS Cup Playoffs provider (offline, synthetic stats-api schedule).
 *
 * Checks best-of-3 series collapse, wild-card fallback, seeds, penalties,
 * winners, and club abbreviations that would otherwise resolve as flags.
 *
 * Run: node test/mls-cup.js
 */
const MlsCupProvider = require("../providers/MlsCupProvider");
const { countryFlag } = require("../lib/country-flags");
const { validateBracket } = require("../schemas/bracket");

let failures = 0;

function fail(msg) {
  failures++;
  console.error(`  FAIL ${msg}`);
}

function assert(cond, msg) {
  if (!cond) fail(msg);
}

const CLUBS = {
  VAN: { id: "MLS-CLU-VAN", name: "Vancouver Whitecaps FC", short: "Vancouver", code: "VAN", seed: 1 },
  RSL: { id: "MLS-CLU-RSL", name: "Real Salt Lake", short: "Salt Lake", code: "RSL", seed: 9 },
  DAL: { id: "MLS-CLU-DAL", name: "FC Dallas", short: "Dallas", code: "DAL", seed: 2 },
  POR: { id: "MLS-CLU-POR", name: "Portland Timbers", short: "Portland", code: "POR", seed: 7 },
  CHI: { id: "MLS-CLU-CHI", name: "Chicago Fire FC", short: "Chicago", code: "CHI", seed: 4 },
  CLT: { id: "MLS-CLU-CLT", name: "Charlotte FC", short: "Charlotte", code: "CLT", seed: 5 },
  PHI: { id: "MLS-CLU-PHI", name: "Philadelphia Union", short: "Philadelphia", code: "PHI", seed: 6 },
  NE: { id: "MLS-CLU-NE", name: "New England Revolution", short: "New England", code: "NE", seed: 3 },
  SEA: { id: "MLS-CLU-SEA", name: "Seattle Sounders FC", short: "Seattle", code: "SEA", seed: 8 },
  CIN: { id: "MLS-CLU-CIN", name: "FC Cincinnati", short: "Cincinnati", code: "CIN", seed: 9 },
  TBD: { id: "MLS-CLU-00001H", name: "TBC Home", short: "TBC", code: "TBC", seed: null },
  TBD2: { id: "MLS-CLU-00001J", name: "TBC Away", short: "TBC", code: "TBC", seed: null },
};

function side(club, extra = {}) {
  return {
    [`${extra.as}_team_id`]: club.id,
    [`${extra.as}_team_name`]: club.name,
    [`${extra.as}_team_short_name`]: club.short,
    [`${extra.as}_team_three_letter_code`]: club.code,
    [`${extra.as}_team_seed`]: extra.seed === undefined ? club.seed : extra.seed,
    [`${extra.as}_team_goals`]: extra.goals,
    [`${extra.as}_team_penalty_goals`]: extra.pens,
  };
}

function game(opts) {
  const home = opts.home;
  const away = opts.away;
  const status = opts.status || "finalWhistle";
  return {
    match_id: opts.id,
    match_type: opts.matchType || "Match 1",
    match_day: opts.day || 2,
    match_status: status,
    bracket_structure_id: opts.structure,
    section_name: opts.section,
    series_type: opts.seriesType || "",
    series_winner_id: opts.seriesWinner,
    planned_kickoff_time: opts.kickoff || "2026-11-23T01:30:00Z",
    ...side(home, { as: "home", goals: opts.homeGoals ?? 0, pens: opts.homePens, seed: opts.homeSeed }),
    ...side(away, { as: "away", goals: opts.awayGoals ?? 0, pens: opts.awayPens, seed: opts.awaySeed }),
  };
}

function payload(schedule) {
  return { schedule };
}

function roundsOf(schedule, config) {
  return new MlsCupProvider(config || { year: "2026" }).parseBracket(payload(schedule));
}

function r16Series(id, a, b, results) {
  const section = "Round One Best-of-3 Series";
  const games = [];
  results.forEach((result, i) => {
    const homeFirst = i !== 1;
    games.push(game({
      id: `${id}-${i + 1}`,
      structure: id,
      section,
      seriesType: "BEST OF 3",
      matchType: `Match ${i + 1}`,
      day: i + 2,
      home: homeFirst ? a : b,
      away: homeFirst ? b : a,
      homeGoals: result.home,
      awayGoals: result.away,
      homePens: result.homePens,
      awayPens: result.awayPens,
      status: result.status || "finalWhistle",
      seriesWinner: result.seriesWinner,
      kickoff: result.kickoff || `2026-11-2${3 + i}T01:30:00Z`,
    }));
  });
  return games;
}

console.log("A filled-in cup maps onto Round One through MLS Cup:");
{
  const schedule = [
    game({
      id: "wc-w",
      structure: "WC-01",
      section: "Wild Card matches",
      matchType: "singleMatch",
      day: 1,
      home: CLUBS.SEA,
      away: CLUBS.RSL,
      homeGoals: 1,
      awayGoals: 1,
      homePens: 2,
      awayPens: 4,
    }),
    ...r16Series("R16-01", CLUBS.VAN, CLUBS.RSL, [
      { home: 2, away: 0 },
      { home: 0, away: 1, seriesWinner: CLUBS.VAN.id },
    ]),
    ...r16Series("R16-04", CLUBS.DAL, CLUBS.POR, [
      { home: 3, away: 0 },
      { home: 2, away: 2, homePens: 3, awayPens: 5, seriesWinner: CLUBS.DAL.id },
    ]),
    ...r16Series("R16-06", CLUBS.CHI, CLUBS.CLT, [
      { home: 1, away: 2 },
      { home: 2, away: 1, seriesWinner: CLUBS.CLT.id },
    ]),
    ...r16Series("R16-07", CLUBS.NE, CLUBS.PHI, [
      { home: 2, away: 0 },
      { home: 1, away: 0 },
      { home: 0, away: 0, status: "scheduled" },
    ]),
    game({
      id: "qf-1",
      structure: "QF-01",
      section: "Conference Semifinals",
      matchType: "Semifinals",
      day: 5,
      home: CLUBS.VAN,
      away: CLUBS.TBD2,
      status: "scheduled",
    }),
    game({
      id: "sf-1",
      structure: "SF-01",
      section: "Conference Finals",
      matchType: "conferenceFinal",
      day: 6,
      home: CLUBS.TBD,
      away: CLUBS.TBD2,
      status: "scheduled",
    }),
    game({
      id: "f-1",
      structure: "F-01",
      section: "MLS Cup presented by Audi",
      matchType: "Final",
      day: 7,
      home: CLUBS.TBD,
      away: CLUBS.TBD2,
      status: "scheduled",
    }),
  ];

  const rounds = roundsOf(schedule);
  const got = rounds.map(r => `${r.id}:${r.name}(${r.matches.length})`).join(" ");
  const expected = "R16:Round One(4) QF:Conf Semis(1) SF:Conf Finals(1) F:MLS Cup(1)";
  assert(got === expected, `rounds\n    expected: ${expected}\n    got     : ${got}`);

  const result = validateBracket({
    meta: { title: "MLS Cup Playoffs 2026", sport: "soccer" },
    rounds,
  });
  assert(result.valid, `schema rejected payload — ${result.errors.join("; ")}`);

  const r16 = Object.fromEntries(rounds.find(r => r.id === "R16").matches.map(m => [m.id, m]));
  const van = r16["R16-01"];
  assert(van.teamA.name === "(1) Vancouver", `higher seed is teamA (${van.teamA.name})`);
  assert(van.teamA.abbr === "VANFC", `VAN lengthens to ${van.teamA.abbr}`);
  assert(!countryFlag(van.teamA.abbr), `lengthened VAN still has a flag ${van.teamA.abbr}`);
  assert(van.winner === "VANFC", `series winner abbr is ${van.winner}`);
  assert(van.scoreA === 2 && van.scoreB === 0, `VAN series score ${van.scoreA}-${van.scoreB}`);
  assert(van.status === "final", `VAN series status ${van.status}`);

  const dal = r16["R16-04"];
  assert(dal.teamB.abbr === "PORFC", `POR lengthens to ${dal.teamB.abbr}`);
  assert(!countryFlag(dal.teamB.abbr), "Portland must not resolve to Portugal");
  assert(dal.winner === "DAL", `Dallas series winner is ${dal.winner}`);
  assert(dal.scoreA === 2 && dal.scoreB === 0, `Dallas series won on pens still 2-0 (${dal.scoreA}-${dal.scoreB})`);

  const chi = r16["R16-06"];
  assert(chi.teamA.abbr === "CHIFC", `CHI lengthens to ${chi.teamA.abbr}`);
  assert(chi.winner === "CLT", `Charlotte won the series (${chi.winner})`);
  assert(chi.scoreA === 0 && chi.scoreB === 2, `Charlotte series score ${chi.scoreA}-${chi.scoreB}`);

  const ne = r16["R16-07"];
  assert(ne.teamA.abbr === "NEFC", `NE lengthens to ${ne.teamA.abbr}`);
  assert(!countryFlag(ne.teamA.abbr), "New England must not resolve to Niger");
  assert(ne.teamB.abbr === "PHIFC", `PHI lengthens to ${ne.teamB.abbr}`);
  assert(ne.status === "scheduled", `1-1 series waiting on game 3 is ${ne.status}`);
  assert(ne.scoreA === 1 && ne.scoreB === 1, `tied series ${ne.scoreA}-${ne.scoreB}`);
  assert(ne.winner == null, `tied series has winner ${ne.winner}`);

  const qf = rounds.find(r => r.id === "QF").matches[0];
  assert(qf.teamA.abbr === "VANFC", "Conference Semis keep the Round One winner's abbreviation");
  assert(qf.teamB.isPlaceholder && qf.teamB.abbr === "TBD", "unfilled Conference Semi is TBD");
  assert(qf.status === "scheduled" && qf.scoreA == null, "unplayed single match has no score");
}

console.log("Wild Card is the opening round until Round One is named:");
{
  const schedule = [
    game({
      id: "wc-e",
      structure: "WC-09",
      section: "Wild Card matches",
      matchType: "singleMatch",
      day: 1,
      home: CLUBS.SEA,
      away: CLUBS.CIN,
      homeGoals: 1,
      awayGoals: 3,
    }),
    game({
      id: "r16-empty",
      structure: "R16-01",
      section: "Round One Best-of-3 Series",
      seriesType: "BEST OF 3",
      matchType: "Match 1",
      day: 2,
      home: CLUBS.TBD,
      away: CLUBS.TBD2,
      status: "scheduled",
    }),
  ];
  const rounds = roundsOf(schedule);
  assert(rounds.length === 1, `expected only Wild Card, got ${rounds.map(r => r.name).join(", ")}`);
  assert(rounds[0].id === "R32" && rounds[0].name === "Wild Card", `opening round is ${rounds[0]?.id} ${rounds[0]?.name}`);
  const match = rounds[0].matches[0];
  assert(match.winner === "CIN", `wild card winner is ${match.winner}`);
  assert(match.scoreA === 1 && match.scoreB === 3, `wild card score ${match.scoreA}-${match.scoreB}`);
  assert(match.teamA.name === "(8) Seattle", `wild card seed ${match.teamA.name}`);
}

console.log("A wild-card shootout keeps penalty scores:");
{
  const rounds = roundsOf([
    game({
      id: "wc-pens",
      structure: "WC-01",
      section: "Wild Card matches",
      matchType: "singleMatch",
      day: 1,
      home: CLUBS.SEA,
      away: CLUBS.RSL,
      homeGoals: 1,
      awayGoals: 1,
      homePens: 2,
      awayPens: 4,
    }),
  ]);
  const match = rounds[0].matches[0];
  assert(match.status === "final", `shootout status ${match.status}`);
  assert(match.scoreA === 1 && match.scoreB === 1, `regulation ${match.scoreA}-${match.scoreB}`);
  assert(match.penA === 2 && match.penB === 4, `pens ${match.penA}-${match.penB}`);
  assert(match.winner === "RSL", `penalties winner is ${match.winner}`);
}

console.log("Live games keep a running score and do not name a winner:");
{
  const rounds = roundsOf([
    game({
      id: "qf-live",
      structure: "QF-01",
      section: "Conference Semifinals",
      matchType: "Semifinals",
      day: 5,
      home: CLUBS.VAN,
      away: CLUBS.DAL,
      homeGoals: 1,
      awayGoals: 0,
      status: "secondHalf",
    }),
  ]);
  const match = rounds[0].matches[0];
  assert(rounds[0].id === "QF", `live conf semi round is ${rounds[0].id}`);
  assert(match.status === "live", `status ${match.status}`);
  assert(match.scoreA === 1 && match.scoreB === 0, `live score ${match.scoreA}-${match.scoreB}`);
  assert(match.winner == null, `live winner ${match.winner}`);
}

console.log("Feed URL, title, and slug follow the config:");
{
  const mls = new MlsCupProvider({ year: "2026" });
  assert(mls.name === "mlscup", `provider name is ${mls.name}`);
  assert(
    mls.slug === "2026-audi-mls-cup-playoffs",
    `default slug is ${mls.slug}`
  );
  assert(
    mls.dapiUrl ===
      "https://dapi.mlssoccer.com/v2/content/en-US/brackets/2026-audi-mls-cup-playoffs",
    `dapi url is ${mls.dapiUrl}`
  );
  assert(mls.buildTitle() === "MLS Cup Playoffs 2026", `title is ${mls.buildTitle()}`);
  assert(
    new MlsCupProvider({ year: "2026", title: "MLS Cup" }).buildTitle() === "MLS Cup",
    "title config should win"
  );
  assert(
    new MlsCupProvider({ year: "2026" }).buildTitle("Audi 2026 MLS Cup Playoffs") ===
      "2026 MLS Cup Playoffs",
    "Audi prefix is dropped from the CMS title"
  );
  assert(
    new MlsCupProvider({ year: "2026" }).buildTitle("2026 Audi MLS Cup Playoffs") ===
      "2026 MLS Cup Playoffs",
    "Audi is dropped when it sits after the year"
  );
  assert(
    new MlsCupProvider({}).year === String(new Date().getFullYear()),
    "year defaults to the current calendar year"
  );
  assert(
    new MlsCupProvider({ slug: "custom-slug" }).dapiUrl.endsWith("/brackets/custom-slug"),
    "slug config should win"
  );
}

if (failures) {
  console.error(`\nmls-cup: FAIL (${failures} problem${failures === 1 ? "" : "s"})`);
  process.exit(1);
}
console.log("mls-cup: PASS");
