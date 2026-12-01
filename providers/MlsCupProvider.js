/**
 * MLS Cup Playoffs provider.
 *
 * The official bracket page (mlssoccer.com/playoffs/{year}/bracket/) is a
 * Deltatre widget. Its JSON is more durable than scraping the HTML:
 *
 *   1. DAPI content  https://dapi.mlssoccer.com/v2/content/en-US/brackets/{slug}
 *      slug defaults to `{year}-audi-mls-cup-playoffs`
 *   2. fields.matchesFeed → stats-api.mlssoccer.com schedule for the playoff
 *      competition (wild card, best-of-3 Round One, conference semis/finals,
 *      MLS Cup)
 *
 * The engine lays out at most five stages. This provider maps:
 *
 *   Round One (8 best-of-3 series)  → R16
 *   Conference Semifinals (4)       → QF
 *   Conference Finals (2)           → SF
 *   MLS Cup (1)                     → F
 *
 * Wild Card (2 games) is shown as R32 only before Round One names both sides
 * of a series — the same fallback NCAA uses for the First Four / Round of 64.
 * Best-of-3 series collapse to one card whose score is the series wins.
 *
 * Club abbreviations that collide with a country code (VAN, POR, CHI, PHI, NE)
 * are lengthened so the flag lookup stays blank. The renderer has emoji flags,
 * not club-crest images.
 */
const BaseProvider = require("./BaseProvider");
const { countryFlag } = require("../lib/country-flags");

let _fetch;
try {
  _fetch = fetch;
} catch {
  _fetch = require("node-fetch");
}

const DEFAULT_LANGUAGE = "en-US";

const MAIN_ROUNDS = [
  { id: "R16", name: "Round One", prefixes: ["R16"] },
  { id: "QF", name: "Conf Semis", prefixes: ["QF"] },
  { id: "SF", name: "Conf Finals", prefixes: ["SF"] },
  { id: "F", name: "MLS Cup", prefixes: ["F"] },
];

const FALLBACK_ROUNDS = [
  { id: "R32", name: "Wild Card", prefixes: ["WC"] },
];

const ALL_ROUNDS = [...FALLBACK_ROUNDS, ...MAIN_ROUNDS];

const FINAL_STATUSES = new Set([
  "finalwhistle",
  "played",
  "official",
  "completed",
  "final",
]);

const SCHEDULED_STATUSES = new Set([
  "scheduled",
  "fixture",
  "pre",
  "time tbd",
  "day and time tbd",
]);

const IDLE_STATUSES = new Set([
  "postponed",
  "cancelled",
  "canceled",
  "abandoned",
  "suspended",
]);

class MlsCupProvider extends BaseProvider {
  get name() {
    return "mlscup";
  }

  get year() {
    return String(this.config.year || new Date().getFullYear());
  }

  get language() {
    return this.config.language || DEFAULT_LANGUAGE;
  }

  get slug() {
    return this.config.slug || `${this.year}-audi-mls-cup-playoffs`;
  }

  get dapiUrl() {
    return (
      this.config.dapiUrl ||
      `https://dapi.mlssoccer.com/v2/content/${this.language}/brackets/${this.slug}`
    );
  }

  buildTitle(metaTitle) {
    if (this.config.title) return this.config.title;
    if (metaTitle) {
      return String(metaTitle)
        .replace(/\s*Audi\s+/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    }
    return `MLS Cup Playoffs ${this.year}`;
  }

  async fetchBracket() {
    const { title, data } = this.config.url
      ? { title: null, data: await this.fetchJson(this.config.url, "MLS Cup feed") }
      : await this.fetchTournament();

    const rounds = this.parseBracket(data);
    if (!rounds.length) {
      throw new Error(`MLS Cup Playoffs ${this.year} has no rounds to display`);
    }

    return {
      meta: {
        title: this.buildTitle(title),
        sport: "soccer",
        icon: "⚽",
        updatedAt: new Date().toISOString(),
      },
      rounds,
    };
  }

  async fetchTournament() {
    const meta = await this.fetchJson(this.dapiUrl, "MLS Cup bracket");
    const feed = meta?.fields?.matchesFeed;
    if (!feed) {
      throw new Error(
        `MLS Cup bracket "${this.slug}" has no matchesFeed — the page widget is empty`
      );
    }
    const data = await this.fetchJson(encodeFeedUrl(feed), "MLS Cup matches");
    return { title: meta.title, data };
  }

  async fetchJson(url, label) {
    const res = await _fetch(url, {
      headers: {
        "User-Agent": "MagicMirror/MMM-BracketEngine",
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      throw new Error(`${label} HTTP ${res.status}`);
    }

    return res.json();
  }

  parseBracket(data) {
    const games = Array.isArray(data)
      ? data
      : data?.schedule || data?.matches || data?.items || [];

    const grouped = new Map();
    for (const game of games) {
      const def = classifyRound(game);
      if (!def) continue;
      const key = seriesKey(game);
      if (!grouped.has(def.id)) grouped.set(def.id, new Map());
      const series = grouped.get(def.id);
      if (!series.has(key)) series.set(key, []);
      series.get(key).push(game);
    }

    const namedMain = MAIN_ROUNDS.some(def =>
      [...(grouped.get(def.id)?.values() || [])].some(gamesInSeries => namedSideCount(gamesInSeries) >= 2)
    );

    const defs = namedMain ? MAIN_ROUNDS : FALLBACK_ROUNDS;
    return defs
      .map(def => this.buildRound(def, grouped.get(def.id)))
      .filter(round => round.matches.length);
  }

  buildRound(def, seriesMap) {
    const series = [...(seriesMap?.entries() || [])]
      .sort((a, b) => compareSeriesKeys(a[0], b[0]))
      .map(([id, games]) => this.parseSeries(id, games));

    return { id: def.id, name: def.name, matches: series };
  }

  parseSeries(id, games) {
    const ordered = [...games].sort(compareGames);
    const isSeries = ordered.some(game => isBestOfSeries(game));
    const teams = resolveTeams(ordered);
    const status = parseSeriesStatus(ordered, isSeries);
    const scores = isSeries
      ? seriesScores(ordered, teams, status)
      : singleMatchScores(ordered[ordered.length - 1], teams, status);

    const winner = parseSeriesWinner(ordered, teams, scores, status);
    const dateGame = pickDateGame(ordered, status);

    const lastFinal = [...ordered].reverse().find(game => isFinalStatus(game));
    const pens = !isSeries && lastFinal ? penaltyScores(lastFinal, teams) : { penA: null, penB: null };

    return {
      id,
      status,
      date: formatDate(dateGame?.planned_kickoff_time),
      teamA: teams[0],
      teamB: teams[1],
      scoreA: scores[0],
      scoreB: scores[1],
      penA: pens.penA,
      penB: pens.penB,
      winner,
    };
  }
}

function classifyRound(game) {
  const structure = String(game?.bracket_structure_id || "").toUpperCase();
  const prefix = structure.split("-")[0];
  if (prefix) {
    const byPrefix = ALL_ROUNDS.find(def => def.prefixes.includes(prefix));
    if (byPrefix) return byPrefix;
  }

  const section = String(game?.section_name || "").toLowerCase();
  if (/wild\s*card/.test(section)) return FALLBACK_ROUNDS[0];
  if (/round one|best-of-3|best of 3/.test(section)) return MAIN_ROUNDS[0];
  if (/conference semifinal/.test(section) || game?.match_type === "Semifinals") {
    return MAIN_ROUNDS[1];
  }
  if (/conference final/.test(section) || game?.match_type === "conferenceFinal") {
    return MAIN_ROUNDS[2];
  }
  if (/mls cup/.test(section) || game?.match_type === "Final") return MAIN_ROUNDS[3];
  return null;
}

function seriesKey(game) {
  if (game?.bracket_structure_id) return String(game.bracket_structure_id);
  return String(game?.match_id || game?.series_name || `${game?.match_day}-${game?.home_team_id}`);
}

function compareSeriesKeys(a, b) {
  const rankA = structureRank(a);
  const rankB = structureRank(b);
  if (rankA[0] !== rankB[0]) return rankA[0].localeCompare(rankB[0]);
  if (rankA[1] !== rankB[1]) return rankA[1] - rankB[1];
  return String(a).localeCompare(String(b));
}

function structureRank(id) {
  const match = String(id).match(/^([A-Z0-9]+)-(\d+)$/i);
  if (!match) return [String(id), 0];
  return [match[1].toUpperCase(), Number(match[2])];
}

function compareGames(a, b) {
  const dayA = Number(a?.match_day) || 0;
  const dayB = Number(b?.match_day) || 0;
  if (dayA !== dayB) return dayA - dayB;
  const whenA = a?.planned_kickoff_time || "";
  const whenB = b?.planned_kickoff_time || "";
  if (whenA !== whenB) return whenA < whenB ? -1 : 1;
  return String(a?.match_id || "").localeCompare(String(b?.match_id || ""));
}

function isBestOfSeries(game) {
  return /best of 3/i.test(String(game?.series_type || "")) ||
    /^match\s+[123]$/i.test(String(game?.match_type || ""));
}

function namedSideCount(games) {
  return resolveTeams(games).filter(team => team && !team.isPlaceholder).length;
}

function resolveTeams(games) {
  const byId = new Map();
  for (const game of games) {
    for (const side of ["home", "away"]) {
      const parsed = parseSide(game, side);
      const id = game?.[`${side}_team_id`] || parsed.abbr;
      if (!id) continue;
      const prev = byId.get(id);
      if (!prev || (prev.isPlaceholder && !parsed.isPlaceholder)) {
        byId.set(id, { ...parsed, id });
      } else if (!parsed.isPlaceholder) {
        byId.set(id, {
          ...prev,
          seed: prev.seed ?? parsed.seed,
          name: prev.isPlaceholder ? parsed.name : prev.name,
          abbr: prev.isPlaceholder ? parsed.abbr : prev.abbr,
        });
      }
    }
  }

  const named = [...byId.values()].filter(team => !isPlaceholderId(team.id) || !team.isPlaceholder);
  const unique = [];
  const seen = new Set();
  for (const team of named) {
    const key = team.isPlaceholder ? `ph:${team.id}` : team.id;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(team);
  }

  unique.sort(compareResolvedTeams);
  while (unique.length < 2) {
    unique.push({ name: "TBD", abbr: "TBD", isPlaceholder: true, seed: 99, id: `TBD-${unique.length}` });
  }
  return unique.slice(0, 2).map(team => ({
    name: team.name,
    abbr: team.abbr,
    isPlaceholder: team.isPlaceholder,
    seed: team.seed,
    id: team.id,
  }));
}

function compareResolvedTeams(a, b) {
  const seedA = a.seed == null ? 99 : a.seed;
  const seedB = b.seed == null ? 99 : b.seed;
  if (seedA !== seedB) return seedA - seedB;
  return String(a.abbr).localeCompare(String(b.abbr));
}

function parseSide(game, side) {
  const code = game?.[`${side}_team_three_letter_code`];
  const name = game?.[`${side}_team_short_name`] || game?.[`${side}_team_name`];
  const seed = seedOf(game?.[`${side}_team_seed`]);
  if (isPlaceholderCode(code, name)) {
    return { name: "TBD", abbr: "TBD", isPlaceholder: true, seed };
  }
  const abbr = clubAbbr(code, name);
  const display = game?.[`${side}_team_short_name`] || game?.[`${side}_team_name`] || abbr;
  return {
    name: seed == null ? display : `(${seed}) ${display}`,
    abbr,
    isPlaceholder: false,
    seed,
  };
}

function seedOf(value) {
  const seed = Number(value);
  return Number.isInteger(seed) && seed >= 1 && seed <= 16 ? seed : null;
}

function isPlaceholderCode(code, name) {
  const raw = String(code || "").trim();
  const short = String(name || "").trim();
  if (!raw && !short) return true;
  return /^(tbd|tbc)(\s|$)/i.test(raw) || /^(tbd|tbc)(\s|$)/i.test(short);
}

function isPlaceholderId(id) {
  return /TBC|TBD|00001H|00001J/i.test(String(id || ""));
}

/**
 * MLS three-letter codes are stable across a series, which is what advancement
 * matching needs, but several of them are also country codes. Those are
 * rewritten so the renderer does not paint a flag on a club.
 */
function clubAbbr(code, name) {
  const raw = String(code || "").trim().toUpperCase();
  const short = String(name || "").trim();
  if (isPlaceholderCode(raw, short)) return null;

  const abbr = raw || letters(short).slice(0, 8);
  if (!abbr) return null;
  if (!countryFlag(abbr)) return abbr;

  const tagged = `${abbr}FC`.slice(0, 8);
  if (tagged !== abbr && !countryFlag(tagged)) return tagged;

  const fromName = letters(short);
  if (fromName.length >= 4) return fromName.slice(0, 8);
  return tagged;
}

function letters(value) {
  return String(value || "").replace(/[^A-Za-z]/g, "").toUpperCase();
}

function parseSeriesStatus(games, isSeries) {
  if (games.some(isLiveStatus)) return "live";
  if (isSeries) {
    if (games.some(game => game?.series_winner_id)) return "final";
    const decided = seriesWinCounts(games);
    if (decided && (decided[0] >= 2 || decided[1] >= 2)) return "final";
    if (games.some(isFinalStatus) && games.some(g => !isFinalStatus(g) && !isIdleStatus(g))) {
      return "scheduled";
    }
    if (games.every(g => isFinalStatus(g) || isIdleStatus(g))) return "final";
    return "scheduled";
  }
  const last = games[games.length - 1];
  if (isFinalStatus(last)) return "final";
  if (isLiveStatus(last)) return "live";
  return "scheduled";
}

function isFinalStatus(game) {
  return FINAL_STATUSES.has(String(game?.match_status || "").toLowerCase());
}

function isLiveStatus(game) {
  const status = String(game?.match_status || "").toLowerCase();
  if (!status) return false;
  if (FINAL_STATUSES.has(status) || SCHEDULED_STATUSES.has(status) || IDLE_STATUSES.has(status)) {
    return false;
  }
  return /live|play|half|extra|penalt|inprogress|in_progress|ongoing/.test(status);
}

function isIdleStatus(game) {
  return IDLE_STATUSES.has(String(game?.match_status || "").toLowerCase());
}

function gameWinnerId(game) {
  if (!isFinalStatus(game)) return null;
  const pens = penaltyPair(game);
  if (pens && pens[0] !== pens[1]) {
    return pens[0] > pens[1] ? game.home_team_id : game.away_team_id;
  }
  const home = Number(game.home_team_goals);
  const away = Number(game.away_team_goals);
  if (Number.isFinite(home) && Number.isFinite(away) && home !== away) {
    return home > away ? game.home_team_id : game.away_team_id;
  }
  return null;
}

function seriesWinCounts(games) {
  const ids = [];
  for (const game of games) {
    for (const side of ["home", "away"]) {
      const id = game?.[`${side}_team_id`];
      if (id && !isPlaceholderId(id) && !ids.includes(id)) ids.push(id);
    }
  }
  if (ids.length < 2) return null;
  const wins = [0, 0];
  for (const game of games) {
    if (!isFinalStatus(game)) continue;
    const winner = gameWinnerId(game);
    if (winner === ids[0]) wins[0]++;
    else if (winner === ids[1]) wins[1]++;
  }
  return { ids, wins };
}

function seriesScores(games, teams, status) {
  const counts = { [teams[0].id]: 0, [teams[1].id]: 0 };
  for (const game of games) {
    if (!isFinalStatus(game)) continue;
    const winner = gameWinnerId(game);
    if (winner && winner in counts) counts[winner]++;
  }
  const a = counts[teams[0].id] || 0;
  const b = counts[teams[1].id] || 0;
  if (status === "scheduled" && a === 0 && b === 0 && !games.some(isFinalStatus)) {
    return [null, null];
  }
  return [a, b];
}

function singleMatchScores(game, teams, status) {
  if (!game || status === "scheduled") return [null, null];
  return [
    goalsFor(game, teams[0].id),
    goalsFor(game, teams[1].id),
  ];
}

function goalsFor(game, teamId) {
  if (game.home_team_id === teamId) {
    const n = Number(game.home_team_goals);
    return Number.isFinite(n) ? n : null;
  }
  if (game.away_team_id === teamId) {
    const n = Number(game.away_team_goals);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function penaltyPair(game) {
  const home = game?.home_team_penalty_goals;
  const away = game?.away_team_penalty_goals;
  if (home == null || away == null || home === "" || away === "") return null;
  const hp = Number(home);
  const ap = Number(away);
  if (!Number.isFinite(hp) || !Number.isFinite(ap)) return null;
  return [hp, ap];
}

function penaltyScores(game, teams) {
  const pair = penaltyPair(game);
  if (!pair) return { penA: null, penB: null };
  const homeIsA = game.home_team_id === teams[0].id;
  return homeIsA
    ? { penA: pair[0], penB: pair[1] }
    : { penA: pair[1], penB: pair[0] };
}

function parseSeriesWinner(games, teams, scores, status) {
  if (status !== "final") return null;

  for (const game of games) {
    const winnerId = game?.series_winner_id;
    if (!winnerId) continue;
    const team = teams.find(t => t.id === winnerId && !t.isPlaceholder);
    if (team) return team.abbr;
  }

  if (scores[0] != null && scores[1] != null && scores[0] !== scores[1]) {
    const i = scores[0] > scores[1] ? 0 : 1;
    return teams[i].isPlaceholder ? null : teams[i].abbr;
  }

  const last = [...games].reverse().find(isFinalStatus) || games[games.length - 1];
  const winnerId = gameWinnerId(last);
  const team = teams.find(t => t.id === winnerId && !t.isPlaceholder);
  return team ? team.abbr : null;
}

function pickDateGame(games, status) {
  if (status === "final") {
    return [...games].reverse().find(isFinalStatus) || games[games.length - 1];
  }
  const upcoming = games.find(game => !isFinalStatus(game) && !isIdleStatus(game));
  return upcoming || games[games.length - 1];
}

function formatDate(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function encodeFeedUrl(url) {
  try {
    const parsed = new URL(url);
    const params = new URLSearchParams();
    parsed.searchParams.forEach((value, key) => params.append(key, value));
    parsed.search = params.toString();
    return parsed.toString();
  } catch {
    return url;
  }
}

module.exports = MlsCupProvider;
