/**
 * MLS Cup provider smoke test (live mlssoccer.com DAPI + stats-api feed).
 * Run: npm run test:mlscup
 *
 * 2026 is the in-progress Audi MLS Cup Playoffs. Completed Round One series
 * should not change; later rounds fill in as the cup continues.
 */
const MlsCupProvider = require("../providers/MlsCupProvider");
const { countryFlag } = require("../lib/country-flags");
const { validateBracket, layoutRoundsForMirroredBracket } = require("../schemas/bracket");

function assert(cond, msg) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

async function load(config) {
  const data = await new MlsCupProvider(config).fetchBracket();
  const result = validateBracket(data);
  if (!result.valid) {
    console.error("Validation failed:", result.errors);
    process.exit(1);
  }
  const rounds = layoutRoundsForMirroredBracket(data.rounds);
  return { data, rounds };
}

function findMatch(rounds, abbrA, abbrB) {
  for (const round of rounds) {
    for (const match of round.matches) {
      const pair = [match.teamA?.abbr, match.teamB?.abbr];
      if (pair.includes(abbrA) && pair.includes(abbrB)) return { round, match };
    }
  }
  return null;
}

async function main() {
  const { data, rounds } = await load({ year: "2026" });
  console.log(data.meta.title);
  console.log(
    "rounds:",
    rounds.map(r => `${r.id}:${r.name}(${r.matches.length})`).join(", ")
  );

  assert(data.meta.sport === "soccer" && data.meta.icon === "⚽", "meta sport/icon");
  assert(/mls cup/i.test(data.meta.title), `title should mention MLS Cup (${data.meta.title})`);

  const byId = Object.fromEntries(rounds.map(r => [r.id, r]));
  assert(byId.R16 && byId.R16.matches.length === 8, `Round One should have 8 series, got ${byId.R16?.matches.length}`);
  assert(byId.QF && byId.QF.matches.length === 4, `Conf Semis should have 4, got ${byId.QF?.matches.length}`);
  assert(byId.SF && byId.SF.matches.length === 2, `Conf Finals should have 2, got ${byId.SF?.matches.length}`);
  assert(byId.F && byId.F.matches.length === 1, "MLS Cup final should be present");
  assert(!byId.R32, "Wild Card should drop out once Round One is named");

  const namesByAbbr = new Map();
  for (const round of rounds) {
    for (const match of round.matches) {
      assert(
        ["scheduled", "live", "final"].includes(match.status),
        `bad status ${match.status}`
      );
      for (const team of [match.teamA, match.teamB]) {
        if (team.isPlaceholder) continue;
        assert(
          !countryFlag(team.abbr),
          `${team.abbr} (${team.name}) resolves to a country flag`
        );
        const base = team.name.replace(/^\(\d+\)\s*/, "");
        const prev = namesByAbbr.get(team.abbr);
        assert(
          !prev || prev === base,
          `abbr ${team.abbr} is both ${prev} and ${base}`
        );
        namesByAbbr.set(team.abbr, base);
      }
    }
  }

  const van = findMatch(rounds, "VANFC", "RSL");
  assert(van, "Vancouver vs Real Salt Lake should be in Round One");
  assert(van.round.id === "R16", `VAN series is in ${van.round.id}`);
  assert(van.match.status === "final" && van.match.winner === "VANFC", "Vancouver won the series 2-0");
  assert(van.match.scoreA === 2 && van.match.scoreB === 0, `VAN series score ${van.match.scoreA}-${van.match.scoreB}`);

  const dal = findMatch(rounds, "DAL", "PORFC");
  assert(dal, "Dallas vs Portland should be in Round One");
  assert(dal.match.winner === "DAL" && dal.match.scoreA + dal.match.scoreB === 2, "Dallas swept Portland");

  const provider = new MlsCupProvider({ year: "2026" });
  const meta = await provider.fetchJson(provider.dapiUrl, "MLS Cup bracket");
  assert(
    /stats-api\.mlssoccer\.com/.test(meta?.fields?.matchesFeed || ""),
    "DAPI matchesFeed should point at stats-api.mlssoccer.com"
  );

  console.log("PASS: MLS Cup 2026 playoffs");
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
