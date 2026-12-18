import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GoogleSheetsService } from '../google-sheets/google-sheets.service';
import {
  NpsGroup,
  BRINGG_TAB_PATTERNS,
  BringgTabs,
  parseBringgMonitoring,
  parseBringgTabs,
  ParsedBringgFile,
  parseMesReponsesPdf,
  parseNpsPrevisionnelGrid,
  parseNpsResponsesWorkbook,
  ParsedResponse,
  withFingerprints,
} from './nps-parsers';
import {
  AnswerToMatch,
  CandidateTour,
  matchAnswer,
  MatchResult,
  matchTourCheckingNames,
  nameKey,
  resolveNamedPeople,
  CrewMember,
} from './nps-matching';

/** Who gets the credit for an answer / Bringg tour. */
interface CrewLink {
  matchedBy: 'tour' | 'names' | null;
  tourCode: string | null;
  /** Employees credited: our assignment + people Boulanger named, found in the employee list. */
  crew: CrewMember[];
  /** Of those, the ones added from Boulanger's names (not in our assignment). */
  added: CrewMember[];
  /** Names Boulanger wrote that match no employee (credited under that name). */
  unresolved: string[];
}

export const NPS_PLATFORM_CODES = ['GARONOR', 'F166'] as const;
export type NpsPlatformCode = (typeof NPS_PLATFORM_CODES)[number];

const GROUP_ORDER: NpsGroup[] = ['Standard', 'GV', 'Mono', 'SPC', 'Instal'];

/** Numbers of the "NPS Prévisionnel" tab compared company by company within a group. */
const METRICS = [
  { key: 'npsScore', label: 'NPS', unit: '', higherIsBetter: true },
  { key: 'bringgRating', label: 'Note Bringg', unit: '/5', higherIsBetter: true },
  { key: 'nonDeliveredRate', label: 'Non livré', unit: ' %', higherIsBetter: false },
  { key: 'promoterPct', label: 'Promoteurs', unit: ' %', higherIsBetter: true },
  { key: 'detractorPct', label: 'Détracteurs', unit: ' %', higherIsBetter: false },
] as const;

export interface BringgSyncResult {
  platforms: {
    platform: string;
    date: string;
    tours: number;
    clients: number;
    ratings: number;
    created: number;
    alreadyImported: number;
  }[];
  errors: string[];
}

export interface NpsSyncResult {
  platforms: { platform: string; snapshotDate: string; rows: number; stpRows: number }[];
  errors: string[];
}

const dayStr = (d: Date) => d.toISOString().slice(0, 10);
const DAY_MS = 24 * 3600 * 1000;

// Driver score tuning (see getSummary).
/** Virtual average reviews added to every driver, so a few lucky reviews can't top the list. */
const SCORE_PRIOR_REVIEWS = 5;
/** Score = 80 % satisfaction + 20 % number of reviews. */
const SCORE_SATISFACTION_WEIGHT = 0.8;

/** "lassaad stp" → "Lassaad", "Romain Stp" → "Romain", "khaled ch" → "Khaled Ch". */
function displayName(raw: string): string {
  return raw
    .replace(/\s+stp\b/i, '')
    .replace(/\s+\d+$/, '')
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

export interface NpsAnswerView {
  id: string;
  date: string;
  platformName: string;
  tourCode: string | null;
  prestataire: string;
  crew: string[];
  sheetDrivers: string[];
  matchedBy: 'tour' | 'names' | null;
  /** People credited from Boulanger's names because they were missing from our assignment. */
  addedFromBoulanger: string[];
  npsScore: number;
  satisfaction: number | null;
  comment: string | null;
  tags: string | null;
}
/** One STP tour in Bringg (a day of the daily monitoring file) credited to a driver. */
export interface BringgTourView {
  date: string;
  platformName: string;
  tourCode: string;
  prestataire: string;
  crew: string[];
  sheetDrivers: string[];
  matchedBy: 'tour' | 'names' | null;
  addedFromBoulanger: string[];
  clientCount: number;
  ratings: number[];
  /** Reasons given with ratings below 5. */
  reasons: string[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** NPS = % promoters (9-10) − % detractors (0-6). */
function npsOf(scores: number[]) {
  const total = scores.length;
  const promoters = scores.filter((s) => s >= 9).length;
  const detractors = scores.filter((s) => s <= 6).length;
  return {
    total,
    promoters,
    passives: total - promoters - detractors,
    detractors,
    nps: total ? round1(((promoters - detractors) / total) * 100) : null,
  };
}

@Injectable()
export class NpsService {
  private readonly logger = new Logger(NpsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sheets: GoogleSheetsService,
  ) {}

  private async platformByCode(code: string) {
    const platform = await this.prisma.platform.findUnique({ where: { code } });
    if (!platform) throw new NotFoundException(`Plateforme ${code} introuvable.`);
    return platform;
  }

  // ── Rankings: "NPS Prévisionnel" tab of each Boulanger workbook ─────────────

  async syncRankings(): Promise<NpsSyncResult> {
    const { sheetsApi, spreadsheetIds } = await this.sheets.getWorkbooks();
    if (!spreadsheetIds.length) {
      throw new BadRequestException(
        'No sheet URLs configured. Go to Settings → Google Sheets to add them.',
      );
    }

    const result: NpsSyncResult = { platforms: [], errors: [] };
    for (const spreadsheetId of spreadsheetIds) {
      try {
        const meta = await sheetsApi.spreadsheets.get({ spreadsheetId });
        const title = meta.data.properties?.title ?? '';
        // Same rule as the tour sync: the platform comes from the spreadsheet title.
        const t = title.toLowerCase();
        const code: NpsPlatformCode | null =
          t.includes('alfortville') || t.includes('f166')
            ? 'F166'
            : t.includes('garonor')
              ? 'GARONOR'
              : null;
        if (!code) throw new Error(`Plateforme non reconnue pour "${title}"`);

        const tab = (meta.data.sheets ?? [])
          .map((s) => s.properties?.title ?? '')
          .find((n) => /nps\s*pr[ée]visionnel/i.test(n));
        if (!tab) throw new Error(`Onglet "NPS Prévisionnel" absent de "${title}"`);

        const res = await sheetsApi.spreadsheets.values.get({
          spreadsheetId,
          range: `'${tab}'!A1:AX150`,
        });
        const parsed = parseNpsPrevisionnelGrid(res.data.values ?? []);
        if (!parsed.rows.length) throw new Error(`Aucun classement lu dans "${title}"`);

        const now = new Date();
        const snapshotDate =
          parsed.snapshotDate ??
          new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
        const platform = await this.platformByCode(code);

        // Replace the whole snapshot for that day, so companies removed from the tab vanish too.
        await this.prisma.$transaction([
          this.prisma.npsRanking.deleteMany({ where: { platformId: platform.id, snapshotDate } }),
          this.prisma.npsRanking.createMany({
            data: parsed.rows.map((r) => ({ ...r, platformId: platform.id, snapshotDate })),
            skipDuplicates: true,
          }),
        ]);

        result.platforms.push({
          platform: platform.name,
          snapshotDate: dayStr(snapshotDate),
          rows: parsed.rows.length,
          stpRows: parsed.rows.filter((r) => r.isStp).length,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.logger.warn(`NPS ranking sync failed for ${spreadsheetId}: ${msg}`);
        result.errors.push(msg);
      }
    }
    return result;
  }

  // ── Per-answer import (monthly .xlsx or "Mes réponses" PDF) ─────────────────

  async importResponses(file: Express.Multer.File, platformCode: NpsPlatformCode) {
    const platform = await this.platformByCode(platformCode);
    const name = file.originalname.toLowerCase();

    let parsed: ParsedResponse[];
    try {
      parsed = name.endsWith('.pdf')
        ? await parseMesReponsesPdf(file.buffer)
        : parseNpsResponsesWorkbook(file.buffer);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Fichier illisible.');
    }
    if (!parsed.length) {
      throw new BadRequestException('Aucune réponse STP trouvée dans ce fichier.');
    }

    const rows = withFingerprints(platformCode, parsed);
    const { count } = await this.prisma.npsResponse.createMany({
      data: rows.map((r) => ({ ...r, platformId: platform.id })),
      skipDuplicates: true,
    });
    const dates = rows.map((r) => r.date.getTime());
    return {
      platform: platform.name,
      found: rows.length,
      created: count,
      alreadyImported: rows.length - count,
      from: dayStr(new Date(Math.min(...dates))),
      to: dayStr(new Date(Math.max(...dates))),
    };
  }

  // ── Bringg daily monitoring file (1-5 delivery ratings) ────────────────────

  /** Manual upload of a monitoring .xlsx (backup of the automatic sync). */
  async importBringg(file: Express.Multer.File) {
    let parsed: ParsedBringgFile;
    try {
      parsed = parseBringgMonitoring(file.buffer);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Fichier illisible.');
    }
    return this.storeBringg(parsed);
  }

  /**
   * Read both "Monitoring Satis Bringg" Google Sheets (they only ever show the current day) and
   * store that day. Runs on a schedule (NpsScheduler) so a day is never lost, and from the
   * "Actualiser NPS" button.
   */
  async syncBringg(): Promise<BringgSyncResult> {
    const { sheetsApi, spreadsheetIds } = await this.sheets.getBringgWorkbooks();
    const result: BringgSyncResult = { platforms: [], errors: [] };
    for (const spreadsheetId of spreadsheetIds) {
      try {
        const meta = await sheetsApi.spreadsheets.get({ spreadsheetId });
        const title = meta.data.properties?.title ?? spreadsheetId;
        const names = (meta.data.sheets ?? [])
          .map((sh) => sh.properties?.title ?? '')
          .filter((n) => BRINGG_TAB_PATTERNS.some((re) => re.test(n)));
        if (!names.length) throw new Error(`"${title}" n'est pas un monitoring Bringg`);
        const res = await sheetsApi.spreadsheets.values.batchGet({
          spreadsheetId,
          ranges: names.map((n) => `'${n.replace(/'/g, "''")}'`),
        });
        const tabs: BringgTabs = {};
        (res.data.valueRanges ?? []).forEach((vr, i) => {
          tabs[names[i]] = (vr.values ?? []) as unknown[][];
        });
        const parsed = parseBringgTabs(tabs);
        // The header names the platform; the spreadsheet title is the fallback.
        if (!parsed.platformCode) {
          parsed.platformCode = /f166|alfortville/i.test(title)
            ? 'F166'
            : /f164|garonor/i.test(title)
              ? 'GARONOR'
              : null;
        }
        result.platforms.push(await this.storeBringg(parsed));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.logger.warn(`Bringg sync failed for ${spreadsheetId}: ${msg}`);
        result.errors.push(msg);
      }
    }
    return result;
  }

  /** Save one day of one platform. Idempotent: later reads update counts and ratings. */
  private async storeBringg(parsed: ParsedBringgFile) {
    if (!parsed.platformCode)
      throw new BadRequestException('Plateforme (F164 / F166) introuvable.');
    if (!parsed.date) throw new BadRequestException('Date du monitoring introuvable.');
    const platform = await this.platformByCode(parsed.platformCode);
    const date = parsed.date;

    const existing = await this.prisma.bringgRating.count({
      where: {
        platformId: platform.id,
        externalId: { in: parsed.ratings.map((r) => r.externalId) },
      },
    });
    await this.prisma.$transaction([
      // The sheet always lists the whole day: a tour number that disappeared (corrected by
      // Boulanger) must not stay and count its clients twice. Skipped on an empty read.
      ...(parsed.tours.length
        ? [
            this.prisma.bringgTour.deleteMany({
              where: {
                platformId: platform.id,
                date,
                tourCode: { notIn: parsed.tours.map((t) => t.tourCode) },
              },
            }),
          ]
        : []),
      ...parsed.tours.map((t) =>
        this.prisma.bringgTour.upsert({
          where: {
            bringg_tour_unique: { platformId: platform.id, date, tourCode: t.tourCode },
          },
          create: { ...t, platformId: platform.id, date },
          update: { ...t },
        }),
      ),
      ...parsed.ratings.map((r) =>
        this.prisma.bringgRating.upsert({
          where: {
            bringg_rating_unique: { platformId: platform.id, externalId: r.externalId },
          },
          create: { ...r, platformId: platform.id },
          update: { rating: r.rating, reasons: r.reasons, tourCode: r.tourCode, date: r.date },
        }),
      ),
    ]);
    return {
      platform: platform.name,
      date: dayStr(date),
      tours: parsed.tours.length,
      clients: parsed.tours.reduce((n, t) => n + t.clientCount, 0),
      ratings: parsed.ratings.length,
      created: parsed.ratings.length - existing,
      alreadyImported: existing,
    };
  }

  // ── Dashboard summary ──────────────────────────────────────────────────────

  /**
   * What every employee sees on their home screen: the month's NPS and the driver ranking, with
   * their own line marked. Names, avis counts and scores, plus only the best (9-10) comments.
   * With no month given: the current month (Paris), or the previous one while it has no avis yet.
   */
  /** The current month (Paris), or the previous one while the current has no avis yet. */
  private async defaultMonth() {
    const now = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' }).slice(0, 7);
    const current = await this.getSummary(now);
    if (current.responses.byDriver.length > 0) return now;
    const [y, mo] = now.split('-').map(Number);
    return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
  }

  async getTeamRanking(userId: string, month?: string) {
    const summary = await this.getSummary(month ?? (await this.defaultMonth()));
    const me = await this.prisma.employee.findUnique({ where: { userId }, select: { id: true } });
    const drivers = summary.responses.byDriver;
    return {
      month: summary.month,
      nps: summary.responses.nps,
      answers: summary.responses.total,
      bringg: summary.responses.bringg
        ? { avg: summary.responses.bringg.avg, ratings: summary.responses.bringg.ratings }
        : null,
      // The nicest things customers wrote this month (9-10 with a comment), to share with the team.
      bestComments: summary.responses.bestAnswers.map((a) => ({
        id: a.id,
        date: a.date,
        platformName: a.platformName,
        tourCode: a.tourCode,
        crew: a.crew,
        npsScore: a.npsScore,
        comment: a.comment,
        tags: a.tags,
      })),
      drivers: drivers.map((d) => ({
        rank: 1 + drivers.findIndex((o) => o.score === d.score),
        name: d.name,
        avis: d.avis,
        score: d.score,
        me: me !== null && d.employeeId === me.id,
      })),
    };
  }

  /**
   * The logged-in driver's own statistics (same content as the admin's driver popup): their place
   * in the ranking, their avis with the customers' comments, and their month's work.
   */
  async getMyStats(userId: string, month?: string) {
    const me = await this.prisma.employee.findUnique({ where: { userId }, select: { id: true } });
    if (!me) throw new NotFoundException('Aucune fiche employé liée à ce compte');
    const summary = await this.getSummary(month ?? (await this.defaultMonth()));
    const drivers = summary.responses.byDriver;
    const driver = drivers.find((d) => d.employeeId === me.id) ?? null;
    return {
      month: summary.month,
      rank: driver ? 1 + drivers.findIndex((o) => o.score === driver.score) : null,
      total: drivers.length,
      driver,
      work: await this.getDriverWork(me.id, summary.month),
    };
  }

  /**
   * A driver's work for the month, tour by tour: who they worked with and what was delivered
   * (from the tour confirmation). Feeds the driver profile popup next to the NPS/Bringg avis.
   */
  async getDriverWork(employeeId: string, month: string) {
    const m = month.match(/^(\d{4})-(\d{2})$/);
    if (!m) throw new BadRequestException('month must be YYYY-MM');
    const start = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
    const end = new Date(Date.UTC(Number(m[1]), Number(m[2]), 1));
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee) throw new NotFoundException('Employé introuvable');

    const assignments = await this.prisma.assignment.findMany({
      where: {
        OR: [{ chauffeurId: employeeId }, { aideId: employeeId }],
        tour: { date: { gte: start, lt: end }, status: { not: 'cancelled' } },
      },
      include: {
        chauffeur: { select: { name: true } },
        aide: { select: { name: true } },
        tour: { include: { platform: { select: { name: true } }, confirmation: true } },
      },
    });
    const days = assignments
      .map((a) => {
        const c = a.tour.confirmation;
        const partner = a.chauffeurId === employeeId ? a.aide?.name : a.chauffeur?.name;
        return {
          date: a.tour.date.toISOString().slice(0, 10),
          platform: a.tour.platform.name,
          tourCode: a.tour.tourCode,
          tourType: a.tour.tourType,
          role: a.chauffeurId === employeeId ? ('chauffeur' as const) : ('aide' as const),
          partner: partner ? displayName(partner) : null,
          confirmed: c !== null,
          clients: c?.totalClients ?? null,
          delivered: c?.delivered ?? null,
          absent: c?.absent ?? null,
          nonConform: c?.nonConform ?? null,
          d3e: c?.d3e ?? null,
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date) || a.tourCode.localeCompare(b.tourCode));

    const confirmed = days.filter((d) => d.confirmed);
    const sum = (k: 'clients' | 'delivered' | 'absent' | 'nonConform' | 'd3e') =>
      confirmed.reduce((n, d) => n + (d[k] ?? 0), 0);
    const clients = sum('clients');
    return {
      employee: { id: employee.id, name: displayName(employee.name), role: employee.role },
      month,
      totals: {
        days: new Set(days.map((d) => d.date)).size,
        tours: days.length,
        confirmedTours: confirmed.length,
        clients,
        delivered: sum('delivered'),
        absent: sum('absent'),
        nonConform: sum('nonConform'),
        d3e: sum('d3e'),
        deliveryRate: clients ? Math.round((sum('delivered') / clients) * 1000) / 10 : null,
      },
      days,
    };
  }

  async getSummary(month: string) {
    const m = month.match(/^(\d{4})-(\d{2})$/);
    if (!m) throw new BadRequestException('month must be YYYY-MM');
    const start = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
    const end = new Date(Date.UTC(Number(m[1]), Number(m[2]), 1));

    const platforms = await this.prisma.platform.findMany({
      where: { code: { in: [...NPS_PLATFORM_CODES] } },
    });

    // Rankings: latest snapshot of the month per platform, plus STP's rank day by day.
    const rankingRows = await this.prisma.npsRanking.findMany({
      where: { snapshotDate: { gte: start, lt: end } },
      orderBy: [{ snapshotDate: 'asc' }, { rank: 'asc' }],
    });

    const rankings = platforms
      .map((p) => {
        const rows = rankingRows.filter((r) => r.platformId === p.id);
        if (!rows.length) return null;
        const dates = [...new Set(rows.map((r) => dayStr(r.snapshotDate)))];
        const latest = dates[dates.length - 1];
        const previous = dates.length > 1 ? dates[dates.length - 2] : null;
        const at = (d: string | null) => rows.filter((r) => d && dayStr(r.snapshotDate) === d);

        const groups = GROUP_ORDER.map((group) => {
          const list = at(latest).filter((r) => r.group === group);
          if (!list.length) return null;
          const stp = list.find((r) => r.isStp) ?? null;
          const leader = list[0];
          const prevStp = at(previous).find((r) => r.group === group && r.isStp);
          const score = (r: (typeof list)[number]) => r.scoreFinal ?? r.npsScore;
          // STP's place on each separate number of the ranking, so the dashboard can say which
          // one costs the most (ranks compare across scales; raw values don't).
          const metrics = stp
            ? METRICS.filter((m) => list.some((r) => r[m.key] !== null) && stp[m.key] !== null)
                .filter((m) => !(m.key === 'npsScore' && stp.scoreFinal === null)) // = the score
                .map((m) => {
                  const values = list.map((r) => r[m.key]).filter((v): v is number => v !== null);
                  const mine = stp[m.key]!;
                  const better = values.filter((v) => (m.higherIsBetter ? v > mine : v < mine));
                  const best = m.higherIsBetter ? Math.max(...values) : Math.min(...values);
                  return {
                    key: m.key,
                    label: m.label,
                    unit: m.unit,
                    value: mine,
                    best,
                    rank: better.length + 1,
                    total: values.length,
                  };
                })
            : [];
          // The number where STP is placed worst, if it's worse than its overall rank.
          const weakest =
            stp && stp.rank > 1
              ? ([...metrics].sort((a, b) => b.rank / b.total - a.rank / a.total)[0] ?? null)
              : null;
          return {
            group,
            total: list.length,
            leader: { prestataire: leader.prestataire, score: score(leader) },
            stp: stp && {
              prestataire: stp.prestataire,
              rank: stp.rank,
              previousRank: prevStp?.rank ?? null,
              score: score(stp),
              gapToLeader:
                score(stp) !== null && score(leader) !== null
                  ? round1(score(leader)! - score(stp)!)
                  : null,
              scoreFinal: stp.scoreFinal,
              npsScore: stp.npsScore,
              bringgRating: stp.bringgRating,
              nonDeliveredRate: stp.nonDeliveredRate,
              responseRate: stp.responseRate,
              orderCount: stp.orderCount,
              detractorPct: stp.detractorPct,
              promoterPct: stp.promoterPct,
              metrics,
              weakest: weakest && weakest.rank > 1 ? weakest : null,
            },
          };
        }).filter(Boolean);

        const history = rows
          .filter((r) => r.isStp)
          .map((r) => ({
            date: dayStr(r.snapshotDate),
            group: r.group,
            rank: r.rank,
            total: rows.filter(
              (o) => o.group === r.group && o.snapshotDate.getTime() === r.snapshotDate.getTime(),
            ).length,
          }));

        return {
          platformCode: p.code,
          platformName: p.name,
          snapshotDate: latest,
          groups,
          history,
        };
      })
      .filter(Boolean);

    // Customer answers for the month.
    const responses = await this.prisma.npsResponse.findMany({
      where: { date: { gte: start, lt: end } },
      include: { platform: { select: { code: true, name: true } } },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    });

    const byPlatform = platforms
      .map((p) => {
        const list = responses.filter((r) => r.platformId === p.id);
        return {
          platformCode: p.code,
          platformName: p.name,
          ...npsOf(list.map((r) => r.npsScore)),
        };
      })
      .filter((p) => p.total > 0);

    const byCategory = GROUP_ORDER.map((category) => ({
      category,
      ...npsOf(responses.filter((r) => r.category === category).map((r) => r.npsScore)),
    })).filter((c) => c.total > 0);

    // Link each answer to the crew that really did the tour (our assignments), then rank
    // every person from best to worst NPS with all of their answers attached.
    const linked = await this.linkToCrew(responses, matchAnswer, true);

    const people = new Map<
      string,
      {
        name: string;
        employeeId: string | null;
        answers: NpsAnswerView[];
        bringgTours: BringgTourView[];
      }
    >();
    const personFor = (key: string, name: string, employeeId: string | null) => {
      const entry = people.get(key) ?? {
        name: displayName(name),
        employeeId,
        answers: [],
        bringgTours: [],
      };
      people.set(key, entry);
      return entry;
    };
    const noLink = (names: (string | null)[]): CrewLink => ({
      matchedBy: null,
      tourCode: null,
      crew: [],
      added: [],
      unresolved: names.filter((n): n is string => !!n?.trim()),
    });
    const crewNamesOf = (l: CrewLink) => [
      ...l.crew.map((c) => displayName(c.name)),
      ...l.unresolved.map(displayName),
    ];
    const membersOf = (l: CrewLink) => [
      ...l.crew.map((c) => ({
        key: c.employeeId,
        name: c.name,
        employeeId: c.employeeId as string | null,
      })),
      ...l.unresolved.map((n) => ({ key: 'sheet:' + nameKey(n), name: n, employeeId: null })),
    ];
    const answerViews: NpsAnswerView[] = [];
    for (const r of responses) {
      const link = linked.get(r.id) ?? noLink([r.driver1, r.driver2]);
      const view: NpsAnswerView = {
        id: r.id,
        date: dayStr(r.date),
        platformName: r.platform.name,
        tourCode: link.tourCode ?? r.tourCode,
        prestataire: r.prestataire,
        crew: crewNamesOf(link),
        sheetDrivers: [r.driver1, r.driver2].filter((n): n is string => !!n?.trim()),
        matchedBy: link.matchedBy,
        addedFromBoulanger: link.added.map((c) => displayName(c.name)),
        npsScore: r.npsScore,
        satisfaction: r.satisfaction,
        comment: r.comment,
        tags: r.tags,
      };
      answerViews.push(view);

      for (const m of membersOf(link)) personFor(m.key, m.name, m.employeeId).answers.push(view);
    }

    // Bringg: every STP tour of the month with its 1-5 ratings, credited to the crew we assigned.
    const bringgTours = await this.prisma.bringgTour.findMany({
      where: { date: { gte: start, lt: end } },
      include: { platform: { select: { name: true } } },
      orderBy: [{ date: 'desc' }, { tourCode: 'asc' }],
    });
    const bringgRatings = await this.prisma.bringgRating.findMany({
      where: { date: { gte: start, lt: end } },
    });
    const ratingsOf = (t: (typeof bringgTours)[number]) =>
      bringgRatings.filter(
        (r) =>
          r.platformId === t.platformId &&
          r.tourCode === t.tourCode &&
          r.date.getTime() === t.date.getTime(),
      );
    const bringgLinks = await this.linkToCrew(bringgTours, matchTourCheckingNames, false);
    for (const t of bringgTours) {
      const link = bringgLinks.get(t.id) ?? noLink([t.driver1, t.driver2]);
      const rs = ratingsOf(t);
      const sheetDrivers = [t.driver1, t.driver2].filter((n): n is string => !!n?.trim());
      const view: BringgTourView = {
        date: dayStr(t.date),
        platformName: t.platform.name,
        tourCode: link.tourCode ?? t.tourCode,
        prestataire: t.prestataire,
        crew: crewNamesOf(link),
        sheetDrivers,
        matchedBy: link.matchedBy,
        addedFromBoulanger: link.added.map((c) => displayName(c.name)),
        clientCount: t.clientCount,
        ratings: rs.map((r) => r.rating),
        reasons: rs.filter((r) => r.rating < 5 && r.reasons).map((r) => r.reasons!),
      };
      for (const m of membersOf(link))
        personFor(m.key, m.name, m.employeeId).bringgTours.push(view);
    }

    // Driver score — one simple rule for every month:
    //  · each customer review ("avis") counts once, NPS answer or Bringg rating:
    //      happy   = NPS 9-10 or Bringg 5     neutral = NPS 7-8 or Bringg 4
    //      unhappy = NPS 0-6  or Bringg 1-3
    //  · satisfaction = % happy − % unhappy (like an NPS), pulled toward the month's value as if
    //    the driver had 5 more average reviews, so 2-3 lucky reviews can't top the ranking;
    //  · score = 80 % satisfaction + 20 % number of reviews (100 = most reviews this month).
    const classify = (kind: 'nps' | 'bringg', v: number) =>
      kind === 'nps'
        ? v >= 9
          ? 'happy'
          : v >= 7
            ? 'neutral'
            : 'unhappy'
        : v >= 5
          ? 'happy'
          : v >= 4
            ? 'neutral'
            : 'unhappy';
    const avisOf = (nps: number[], bringg: number[]) => {
      const all = [
        ...nps.map((v) => classify('nps', v)),
        ...bringg.map((v) => classify('bringg', v)),
      ];
      const happy = all.filter((c) => c === 'happy').length;
      const unhappy = all.filter((c) => c === 'unhappy').length;
      return {
        total: all.length,
        happy,
        neutral: all.length - happy - unhappy,
        unhappy,
        satisfaction: all.length ? ((happy - unhappy) / all.length) * 100 : null,
      };
    };

    const allRatings = bringgRatings.map((r) => r.rating);
    const monthClients = bringgTours.reduce((n, t) => n + t.clientCount, 0);
    const monthAvis = avisOf(
      responses.map((r) => r.npsScore),
      allRatings,
    );
    const monthSatisfaction = monthAvis.satisfaction ?? 0;

    const drivers = [...people.values()].map((p) => {
      const sats = p.answers.map((a) => a.satisfaction).filter((s): s is number => s !== null);
      const ratings = p.bringgTours.flatMap((t) => t.ratings);
      const clients = p.bringgTours.reduce((x, t) => x + t.clientCount, 0);
      const avg = mean(ratings);
      const avis = avisOf(
        p.answers.map((a) => a.npsScore),
        ratings,
      );
      const adjusted =
        ((avis.satisfaction ?? 0) * avis.total + monthSatisfaction * SCORE_PRIOR_REVIEWS) /
        (avis.total + SCORE_PRIOR_REVIEWS);
      return {
        p,
        sats,
        avis,
        adjusted,
        bringg: {
          tours: p.bringgTours.length,
          ratings: ratings.length,
          clients,
          avg: avg === null ? null : round2(avg),
          responseRate: clients ? round1((100 * ratings.length) / clients) : null,
        },
      };
    });
    const maxReviews = Math.max(1, ...drivers.map((d) => d.avis.total));

    const byDriver = drivers
      .map((d) => {
        const volume = (100 * d.avis.total) / maxReviews;
        const score =
          SCORE_SATISFACTION_WEIGHT * d.adjusted + (1 - SCORE_SATISFACTION_WEIGHT) * volume;
        return {
          name: d.p.name,
          employeeId: d.p.employeeId,
          linked: d.p.employeeId !== null,
          ...npsOf(d.p.answers.map((a) => a.npsScore)),
          avis: {
            ...d.avis,
            satisfaction: d.avis.satisfaction === null ? null : round1(d.avis.satisfaction),
          },
          adjustedSatisfaction: round1(d.adjusted),
          volumeScore: round1(volume),
          score: round1(score),
          avgSatisfaction: d.sats.length ? round1(mean(d.sats)!) : null,
          bringg: d.bringg,
          answers: d.p.answers,
          bringgTours: d.p.bringgTours,
        };
      })
      .sort((a, b) => b.score - a.score || b.avis.total - a.avis.total);

    const satisfactions = responses
      .map((r) => r.satisfaction)
      .filter((s): s is number => s !== null);

    return {
      month,
      rankings,
      responses: {
        ...npsOf(responses.map((r) => r.npsScore)),
        avgSatisfaction: satisfactions.length
          ? round1(satisfactions.reduce((a, b) => a + b, 0) / satisfactions.length)
          : null,
        linkedToTours: answerViews.filter((a) => a.matchedBy !== null).length,
        byPlatform,
        byCategory,
        byDriver,
        scoreFormula: {
          priorReviews: SCORE_PRIOR_REVIEWS,
          satisfactionWeight: SCORE_SATISFACTION_WEIGHT,
          monthSatisfaction: round1(monthSatisfaction),
          maxReviews,
        },
        bringg: bringgTours.length
          ? {
              days: [...new Set(bringgTours.map((t) => dayStr(t.date)))].sort(),
              tours: bringgTours.length,
              clients: monthClients,
              ratings: allRatings.length,
              avg: round2(mean(allRatings) ?? 0),
              responseRate: monthClients ? round1((100 * allRatings.length) / monthClients) : 0,
              unlinkedTours: bringgTours.filter(
                (t) => (bringgLinks.get(t.id)?.matchedBy ?? null) === null,
              ).length,
            }
          : null,
        // Everything that pulls the NPS down: detractors (0-6) and neutrals (7-8).
        lowAnswers: answerViews.filter((a) => a.npsScore <= 8).slice(0, 60),
        // The nicest things customers wrote: 9-10 with a real comment, fullest ones first.
        bestAnswers: answerViews
          .filter((a) => a.npsScore >= 9 && (a.comment ?? '').trim().length > 3)
          .sort(
            (a, b) =>
              b.npsScore - a.npsScore || (b.comment ?? '').length - (a.comment ?? '').length,
          )
          .slice(0, 30),
        // Names Boulanger wrote that are now credited automatically to an employee.
        autoIdentified: answerViews.filter((a) => a.addedFromBoulanger.length).length,
      },
    };
  }

  /**
   * Match each answer / Bringg tour to a staffed tour of the same platform and day
   * (see nps-matching). `tryDayBefore`: the Garonor PDF date may be the answer date, the day
   * after delivery — only for rows without a tour number.
   */
  private async linkToCrew(
    rows: {
      id: string;
      platformId: string;
      date: Date;
      tourCode: string | null;
      category: string;
      driver1: string | null;
      driver2: string | null;
    }[],
    match: (answer: AnswerToMatch, tours: CandidateTour[]) => MatchResult,
    tryDayBefore: boolean,
  ): Promise<Map<string, CrewLink>> {
    const out = new Map<string, CrewLink>();
    if (!rows.length) return out;
    const times = rows.map((r) => r.date.getTime());
    // Every platform: someone on another platform's tour that day can't be on this one.
    const tours = await this.prisma.tour.findMany({
      where: {
        // One extra day before: the PDF date may be the answer date, the day after delivery.
        date: { gte: new Date(Math.min(...times) - DAY_MS), lte: new Date(Math.max(...times)) },
        assignments: { some: {} },
      },
      include: {
        assignments: {
          include: {
            chauffeur: { select: { id: true, name: true } },
            aide: { select: { id: true, name: true } },
          },
        },
      },
    });
    const employees: CrewMember[] = (
      await this.prisma.employee.findMany({ select: { id: true, name: true } })
    ).map((e) => ({ employeeId: e.id, name: e.name }));

    const crewOf = (t: (typeof tours)[number]): CrewMember[] =>
      t.assignments.flatMap((a) =>
        [a.chauffeur, a.aide]
          .filter((e): e is { id: string; name: string } => !!e)
          .map((e) => ({ employeeId: e.id, name: e.name })),
      );
    const candidatesOn = (platformId: string, day: number): CandidateTour[] =>
      tours
        .filter((t) => t.platformId === platformId && t.date.getTime() === day)
        .map((t) => ({ tourCode: t.tourCode, tourType: t.tourType, crew: crewOf(t) }));
    /** Employees working that day on a tour other than `tourCode` of `platformId`. */
    const busyOn = (day: number, platformId: string, tourCode: string | null) =>
      new Set(
        tours
          .filter(
            (t) =>
              t.date.getTime() === day && !(t.platformId === platformId && t.tourCode === tourCode),
          )
          .flatMap((t) => crewOf(t).map((c) => c.employeeId)),
      );

    for (const r of rows) {
      const answer = {
        tourCode: r.tourCode,
        category: r.category as NpsGroup,
        driver1: r.driver1,
        driver2: r.driver2,
      };
      let day = r.date.getTime();
      let res = match(answer, candidatesOn(r.platformId, day));
      if (res.matchedBy === null && !r.tourCode && tryDayBefore) {
        const prev = match(answer, candidatesOn(r.platformId, day - DAY_MS));
        if (prev.matchedBy !== null) {
          res = prev;
          day -= DAY_MS;
        }
      }
      const crew = res.matchedBy !== null ? res.crew : [];
      const tourCode = res.matchedBy !== null ? res.tourCode : null;
      const { added, unresolved } = resolveNamedPeople(
        [r.driver1, r.driver2],
        crew,
        employees,
        busyOn(day, r.platformId, tourCode),
      );
      // On a tour we found: only complete a one-person crew (an aide missing from the assignment);
      // a full crew stays as assigned, and unknown names are ignored.
      const matched = res.matchedBy !== null;
      const keepAdded = !matched || crew.length < 2 ? added : [];
      out.set(r.id, {
        matchedBy: res.matchedBy,
        tourCode,
        crew: [...crew, ...keepAdded],
        added: matched ? keepAdded : [],
        unresolved: matched ? [] : unresolved,
      });
    }
    return out;
  }
}
