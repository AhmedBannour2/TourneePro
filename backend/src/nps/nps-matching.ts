import { NpsGroup } from './nps-parsers';

/**
 * Link a Boulanger NPS answer to the STP employees who really did the delivery, using our own
 * tours + assignments, instead of trusting the free-text driver names in Boulanger's files.
 *
 * - Answer with a tour number (Alfortville file): the tour with that number on that day.
 * - Answer without one (Garonor "Mes réponses" PDF): the tour of that day whose crew best
 *   matches the driver names given, preferring the same tour category.
 */

export interface CrewMember {
  employeeId: string;
  name: string;
}

export interface CandidateTour {
  tourCode: string;
  tourType: string | null;
  crew: CrewMember[];
}

export interface AnswerToMatch {
  tourCode: string | null;
  category: NpsGroup;
  driver1: string | null;
  driver2: string | null;
}

export type MatchResult =
  | { matchedBy: 'tour' | 'names'; tourCode: string; crew: CrewMember[] }
  | { matchedBy: null };

/**
 * Comparable first-name key: lower case, no accents, no digits/punctuation, no doubled
 * letters, so "Lassad" = "lassaad", "billel 1" = "bilel", "Khaled ch" = "khaled" (first word only).
 */
export function nameKey(raw: string | null | undefined): string {
  const first = (raw ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .trim()
    .split(/\s+/)[0];
  return (first ?? '').replace(/(.)\1+/g, '$1');
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return d[a.length][b.length];
}

/**
 * Same person written two ways? Compares first-name keys and tolerates the spellings seen in
 * Boulanger's files: "Bahri" = "Behri" (1 letter), "Sohaib" = "Sohayal" (same 4 first letters).
 */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = nameKey(a);
  const y = nameKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const shortest = Math.min(x.length, y.length);
  if (shortest >= 4 && x.slice(0, 4) === y.slice(0, 4)) return true;
  if (shortest >= 4 && editDistance(x, y) <= (shortest >= 6 ? 2 : 1)) return true;
  return false;
}

/** Our Tour.tourType → Boulanger ranking group. */
export function groupOfTourType(tourType: string | null): NpsGroup {
  const t = (tourType ?? '').toLowerCase();
  if (t.startsWith('install')) return 'Instal';
  if (t.startsWith('mono')) return 'Mono';
  if (t === 'gv') return 'GV';
  if (t.startsWith('sp')) return 'SPC';
  return 'Standard';
}

export function matchAnswer(answer: AnswerToMatch, tours: CandidateTour[]): MatchResult {
  const staffed = tours.filter((t) => t.crew.length > 0);

  if (answer.tourCode) {
    const tour = staffed.find((t) => t.tourCode === answer.tourCode);
    return tour
      ? { matchedBy: 'tour', tourCode: tour.tourCode, crew: tour.crew }
      : { matchedBy: null };
  }

  const wanted = [answer.driver1, answer.driver2].filter((n): n is string => !!nameKey(n));
  if (!wanted.length) return { matchedBy: null };

  const scored = staffed
    .map((t) => {
      const hits = wanted.filter((w) => t.crew.some((c) => sameName(c.name, w))).length;
      const sameGroup = groupOfTourType(t.tourType) === answer.category ? 1 : 0;
      return { t, hits, score: hits * 10 + sameGroup };
    })
    .filter((s) => s.hits > 0)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return { matchedBy: null };
  // Two tours equally plausible → don't guess.
  if (scored.length > 1 && scored[1].score === scored[0].score) return { matchedBy: null };
  return { matchedBy: 'names', tourCode: scored[0].t.tourCode, crew: scored[0].t.crew };
}

/**
 * True when the crew we linked is not the crew Boulanger named: someone Boulanger names isn't
 * on our tour (often a missing aide assignment), or our tour has someone Boulanger didn't name.
 */
export function crewDiffers(crew: CrewMember[], sheetDrivers: (string | null)[]): boolean {
  const sheet = sheetDrivers.filter((n): n is string => !!nameKey(n));
  if (!sheet.length) return false;
  return (
    sheet.some((n) => !crew.some((c) => sameName(c.name, n))) ||
    crew.some((c) => !sheet.some((n) => sameName(c.name, n)))
  );
}

/**
 * Tour number first, but only if that tour's crew includes at least one person Boulanger named;
 * otherwise (tour number typed differently on each side, e.g. Bringg 504 vs our 503) look the
 * crew up by names on that day. Falls back to the tour-number match when names find nothing.
 */
export function matchTourCheckingNames(answer: AnswerToMatch, tours: CandidateTour[]): MatchResult {
  const byCode = answer.tourCode ? matchAnswer(answer, tours) : ({ matchedBy: null } as const);
  const named = [answer.driver1, answer.driver2].filter((n): n is string => !!nameKey(n));
  if (byCode.matchedBy !== null) {
    if (!named.length || named.some((n) => byCode.crew.some((c) => sameName(c.name, n)))) {
      return byCode;
    }
  }
  const byNames = matchAnswer({ ...answer, tourCode: null }, tours);
  return byNames.matchedBy !== null ? byNames : byCode;
}

/**
 * People Boulanger names who are not in the crew we found (typically an aide missing from the
 * assignment, or an answer whose tour we couldn't find): look each name up in the employee list.
 * A name is credited only when exactly one employee matches it and that employee was not working
 * on another tour that day — otherwise it stays unresolved rather than guessed.
 */
export function resolveNamedPeople(
  sheetDrivers: (string | null)[],
  crew: CrewMember[],
  employees: CrewMember[],
  busyElsewhere: Set<string>,
): { added: CrewMember[]; unresolved: string[] } {
  const added: CrewMember[] = [];
  const unresolved: string[] = [];
  for (const raw of sheetDrivers) {
    if (!raw || !nameKey(raw)) continue;
    if (crew.some((c) => sameName(c.name, raw)) || added.some((c) => sameName(c.name, raw)))
      continue;
    const candidates = employees.filter(
      (e) =>
        sameName(e.name, raw) &&
        !busyElsewhere.has(e.employeeId) &&
        !crew.some((c) => c.employeeId === e.employeeId),
    );
    // "khaled ch" vs two Khaleds: the full written name can settle it.
    const full = (n: string) =>
      n
        .toLowerCase()
        .replace(/\bstp\b|\d+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const exact = candidates.filter((e) => full(e.name) === full(raw));
    const pick = candidates.length === 1 ? candidates[0] : exact.length === 1 ? exact[0] : null;
    if (pick) added.push(pick);
    else unresolved.push(raw);
  }
  return { added, unresolved };
}
