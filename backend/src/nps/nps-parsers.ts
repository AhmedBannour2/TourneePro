import { createHash } from 'crypto';
import * as XLSX from 'xlsx';

// ── Shared helpers ────────────────────────────────────────────────────────────

export type NpsGroup = 'Standard' | 'GV' | 'Instal' | 'Mono' | 'SPC';

/** True for any STP label Boulanger uses: "STP", "STP_GV", "STP-SPC", "STP_Mono 1"… */
export function isStpLabel(label: string | null | undefined): boolean {
  return /^STP(?:$|[\s_-])/i.test((label ?? '').trim());
}

/** Map a company label ("STP-MONO", "STP_SPC", "STP") to its ranking group. */
export function categoryFor(label: string): NpsGroup {
  const l = label.toUpperCase();
  if (l.includes('SPC')) return 'SPC';
  if (l.includes('MONO')) return 'Mono';
  if (l.includes('INSTAL')) return 'Instal';
  if (/(^|[\s_-])GV($|[\s_-])/.test(l)) return 'GV';
  return 'Standard';
}

function normalizeGroup(raw: string): NpsGroup | null {
  const l = raw.trim().toLowerCase();
  if (l.startsWith('standard')) return 'Standard';
  if (l.startsWith('gv') || l.includes('gros')) return 'GV';
  if (l.startsWith('instal')) return 'Instal';
  if (l.startsWith('mono')) return 'Mono';
  if (l.startsWith('spc')) return 'SPC';
  return null;
}

/** "99,60" → 99.6, "0,00%" → 0, "1 577" → 1577, "-%" / "" → null. */
export function parseNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v)
    .replace(/[\s %]/g, '')
    .replace(',', '.');
  if (s === '' || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** "11/12/2026" → Date at UTC midnight (stored in DATE columns). */
export function parseFrDate(s: string): Date | null {
  const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
  return Number.isNaN(d.getTime()) ? null : d;
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const cleanName = (v: unknown): string =>
  str(v)
    .replace(/[☀-➿️]/g, '') // "⚠️ LIVCITY_GV" → "LIVCITY_GV"
    .trim();

// ── "NPS Prévisionnel" tab (Google Sheets) ────────────────────────────────────

export interface ParsedRankingRow {
  group: NpsGroup;
  rank: number;
  prestataire: string;
  isStp: boolean;
  scoreFinal: number | null;
  nonDeliveredRate: number | null;
  bringgRating: number | null;
  npsScore: number | null;
  responseRate: number | null;
  orderCount: number | null;
  detractorPct: number | null;
  neutralPct: number | null;
  promoterPct: number | null;
}

export interface ParsedRankingSheet {
  snapshotDate: Date | null;
  rows: ParsedRankingRow[];
}

type RankingField = Exclude<keyof ParsedRankingRow, 'group' | 'isStp'>;

function headerField(h: string): RankingField | null {
  const l = h.toLowerCase();
  if (l === 'rang') return 'rank';
  if (l.startsWith('prestataire')) return 'prestataire';
  if (l.startsWith('score final')) return 'scoreFinal';
  if (l.includes('non livr')) return 'nonDeliveredRate';
  if (l.includes('bringg')) return 'bringgRating';
  if (l.startsWith('score nps') || l.startsWith('note nps')) return 'npsScore';
  if (l.includes('taux de r')) return 'responseRate';
  if (l.includes('commandes')) return 'orderCount';
  if (l.includes('détracteur') || l.includes('detracteur')) return 'detractorPct';
  if (l.includes('neutre')) return 'neutralPct';
  if (l.includes('promoteur')) return 'promoterPct';
  return null;
}

/**
 * Parse the "NPS Prévisionnel" tab. Both workbooks lay it out as several blocks, each
 * starting with a "Groupe : X" cell, then a header row, then one row per company.
 * Garonor blocks carry Score final / Bringg / NPS / response rate; Alfortville blocks carry
 * NPS with detractor / neutral / promoter shares. Columns are matched by header text.
 */
export function parseNpsPrevisionnelGrid(grid: unknown[][]): ParsedRankingSheet {
  let snapshotDate: Date | null = null;
  for (const row of grid.slice(0, 4)) {
    for (const cell of row ?? []) {
      const s = str(cell);
      if (/mise\s+à\s+jour/i.test(s)) snapshotDate = parseFrDate(s);
      if (snapshotDate) break;
    }
    if (snapshotDate) break;
  }

  const rows: ParsedRankingRow[] = [];

  for (let r = 0; r < grid.length; r++) {
    const line = grid[r] ?? [];
    for (let c = 0; c < line.length; c++) {
      const m = str(line[c]).match(/^groupe\s*:\s*(.+)$/i);
      if (!m) continue;
      const group = normalizeGroup(m[1]);
      if (!group) continue;

      // Header row: the next row (or the one after) that has "Prestataire" near column c.
      let headerRow = -1;
      for (let h = r + 1; h <= r + 2 && h < grid.length; h++) {
        const hr = grid[h] ?? [];
        if ([c, c + 1].some((x) => /^prestataire/i.test(str(hr[x])))) {
          headerRow = h;
          break;
        }
      }
      if (headerRow < 0) continue;

      // Map columns: start at c, allow a blank first cell (Alfortville has no "Rang" header
      // but still numbers the rows there), stop at the first blank after that.
      const cols: Partial<Record<RankingField, number>> = { rank: c };
      const hr = grid[headerRow] ?? [];
      for (let x = c; x < c + 10; x++) {
        const h = str(hr[x]);
        if (!h) {
          if (x === c) continue;
          break;
        }
        const f = headerField(h);
        if (f) cols[f] = x;
      }
      if (cols.prestataire === undefined) continue;

      const block: ParsedRankingRow[] = [];
      for (let d = headerRow + 1; d < grid.length; d++) {
        const dr = grid[d] ?? [];
        const name = cleanName(dr[cols.prestataire]);
        if (!name || /^groupe\s*:/i.test(name) || /^prestataire/i.test(name)) break;
        const get = (f: RankingField) => (cols[f] === undefined ? null : parseNum(dr[cols[f]!]));
        block.push({
          group,
          rank: get('rank') ?? block.length + 1,
          prestataire: name,
          isStp: isStpLabel(name),
          scoreFinal: get('scoreFinal'),
          nonDeliveredRate: get('nonDeliveredRate'),
          bringgRating: get('bringgRating'),
          npsScore: get('npsScore'),
          responseRate: get('responseRate'),
          orderCount: get('orderCount'),
          detractorPct: get('detractorPct'),
          neutralPct: get('neutralPct'),
          promoterPct: get('promoterPct'),
        });
      }

      // Blocks without a final score (Alfortville) only number their rows 1..n, so ties
      // in NPS would get different ranks. Recompute competition ranking from the NPS.
      if (block.length && block.every((b) => b.scoreFinal === null)) {
        for (const b of block) {
          b.rank =
            1 + block.filter((o) => (o.npsScore ?? -Infinity) > (b.npsScore ?? -Infinity)).length;
        }
      }
      rows.push(...block);
    }
  }

  return { snapshotDate, rows };
}

// ── Per-answer files ──────────────────────────────────────────────────────────

export interface ParsedResponse {
  date: Date;
  tourCode: string | null;
  prestataire: string;
  category: NpsGroup;
  driver1: string | null;
  driver2: string | null;
  npsScore: number;
  satisfaction: number | null;
  comment: string | null;
  tags: string | null;
  source: 'xlsx' | 'pdf';
}

/**
 * Stable id for an answer, so re-uploading a file (or a newer copy of the monthly file)
 * never duplicates rows. Identical answers inside one file are told apart by occurrence.
 */
export function withFingerprints<T extends ParsedResponse>(
  platformCode: string,
  rows: T[],
): (T & { fingerprint: string })[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = [
      platformCode,
      r.date.toISOString().slice(0, 10),
      r.tourCode ?? '',
      r.prestataire.toUpperCase(),
      (r.driver1 ?? '').toLowerCase(),
      (r.driver2 ?? '').toLowerCase(),
      r.npsScore,
      r.satisfaction ?? '',
      (r.comment ?? '').replace(/\s+/g, ' ').trim(),
    ].join('|');
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...r, fingerprint: createHash('sha1').update(`${base}#${n}`).digest('hex') };
  });
}

const nullable = (s: string): string | null => (s && s !== '?' ? s : null);

/**
 * Monthly NPS workbook (e.g. "12 DECEMBRE 2026 NPS F166.xlsx"), sheet "NPS Satisfaction":
 * NPS | Commentaire | tags | – | PRESTA | LIV 1 | LIV 2 | "dd/mm/yyyy tour". All companies
 * are listed; only STP rows are kept.
 */
export function parseNpsResponsesWorkbook(buffer: Buffer): ParsedResponse[] {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName =
    wb.SheetNames.find((n) => /nps\s*satisfaction/i.test(n)) ??
    wb.SheetNames.find((n) => /nps/i.test(n));
  if (!sheetName) throw new Error('Onglet "NPS Satisfaction" introuvable dans ce fichier.');
  const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], {
    header: 1,
    defval: null,
    raw: true,
  });

  const header = (grid[0] ?? []).map((h) => str(h).toLowerCase());
  const find = (re: RegExp) => header.findIndex((h) => re.test(h));
  const cNps = find(/^nps$/);
  const cComment = find(/^commentaire/);
  const cPresta = find(/presta/);
  const cLiv1 = find(/liv\s*1/);
  const cLiv2 = find(/liv\s*2/);
  const cTour = find(/tourn/);
  if ([cNps, cPresta, cTour].some((i) => i < 0)) {
    throw new Error('Colonnes NPS / PRESTA / N° tournée introuvables dans "NPS Satisfaction".');
  }
  const cTags = cComment >= 0 && !header[cComment + 1] ? cComment + 1 : -1;

  const out: ParsedResponse[] = [];
  for (const row of grid.slice(1)) {
    const presta = str(row[cPresta]);
    if (!isStpLabel(presta)) continue;
    const score = parseNum(row[cNps]);
    const tourCell = str(row[cTour]);
    const date = parseFrDate(tourCell);
    if (score === null || !date) continue;
    out.push({
      date,
      tourCode: nullable(tourCell.replace(/^\s*\d{1,2}\/\d{1,2}\/\d{4}\s*/, '')),
      prestataire: presta,
      category: categoryFor(presta),
      driver1: nullable(str(row[cLiv1])),
      driver2: nullable(str(row[cLiv2])),
      npsScore: Math.round(score),
      satisfaction: null,
      comment: cComment >= 0 ? nullable(str(row[cComment])) : null,
      tags: cTags >= 0 ? nullable(str(row[cTags])) : null,
      source: 'xlsx',
    });
  }
  return out;
}

// ── "Mes réponses NPS" PDF (Boulanger portal export, STP only) ────────────────

export interface PdfTextItem {
  str: string;
  x: number; // left edge
  y: number; // baseline, PDF coordinates (grows upward)
  width: number;
}

const COLUMNS = ['date', 'nps', 'satis', 'team', 'liv1', 'liv2', 'comment'] as const;
type Column = (typeof COLUMNS)[number];
const HEADER_RE: Record<Column, RegExp> = {
  date: /^date$/i,
  nps: /^nps$/i,
  satis: /^satis/i,
  team: /^[ée]quipe$/i,
  liv1: /^livreur\s*1$/i,
  liv2: /^livreur\s*2$/i,
  comment: /^commentaire$/i,
};
const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;

/**
 * Turn the PDF's positioned text into answers. Every cell in that table is vertically
 * centred, so a row's comment (which can run over many lines, even above its date) is the
 * run of comment lines whose middle sits on the row's baseline.
 */
export function parseMesReponsesItems(pages: PdfTextItem[][]): ParsedResponse[] {
  // Column centres from the header row on the first page that has one.
  let centers: Record<Column, number> | null = null;
  for (const items of pages) {
    // Only look at the line holding the "Date" header, so comment words such as
    // "satisfaction" can't be mistaken for column titles.
    const dateHeader = items.find((it) => HEADER_RE.date.test(it.str.trim()));
    if (!dateHeader) continue;
    const found: Partial<Record<Column, number>> = {};
    for (const it of items.filter((i) => Math.abs(i.y - dateHeader.y) < 1)) {
      for (const col of COLUMNS) {
        if (HEADER_RE[col].test(it.str.trim())) found[col] = it.x + it.width / 2;
      }
    }
    if (COLUMNS.every((c) => found[c] !== undefined)) {
      centers = found as Record<Column, number>;
      break;
    }
  }
  if (!centers) throw new Error('En-tête du tableau (Date, NPS, Satis…) introuvable dans le PDF.');
  const c = centers;
  // Cells are centred except comments (left-aligned): split on midpoints, and put the
  // comment boundary half a driver-column width after "Livreur 2".
  const bounds = [
    (c.date + c.nps) / 2,
    (c.nps + c.satis) / 2,
    (c.satis + c.team) / 2,
    (c.team + c.liv1) / 2,
    (c.liv1 + c.liv2) / 2,
    c.liv2 + (c.liv2 - c.liv1) / 2,
  ];
  const columnOf = (it: PdfTextItem): Column => {
    if (it.x >= bounds[5] - 1) return 'comment';
    const mid = it.x + it.width / 2;
    const i = bounds.findIndex((b) => mid < b);
    return COLUMNS[i < 0 ? 5 : i];
  };

  const out: ParsedResponse[] = [];
  for (const items of pages) {
    // Group visible text into lines per column, keyed by baseline.
    const byCol = new Map<Column, { y: number; text: string }[]>();
    for (const it of items) {
      if (!it.str.trim()) continue;
      const col = columnOf(it);
      const lines = byCol.get(col) ?? [];
      const line = lines.find((l) => Math.abs(l.y - it.y) < 1);
      if (line) line.text += ' ' + it.str.trim();
      else lines.push({ y: it.y, text: it.str.trim() });
      byCol.set(col, lines);
    }
    const cellAt = (col: Column, y: number) =>
      (byCol.get(col) ?? []).find((l) => Math.abs(l.y - y) < 1.5)?.text ?? '';

    const dates = (byCol.get('date') ?? [])
      .filter((l) => DATE_RE.test(l.text))
      .sort((a, b) => b.y - a.y); // top of page first
    const comments = (byCol.get('comment') ?? [])
      .filter((l) => !HEADER_RE.comment.test(l.text))
      .sort((a, b) => b.y - a.y);

    let p = 0;
    for (const d of dates) {
      let commentText: string | null = null;
      for (let end = p; end < comments.length; end++) {
        const mid = (comments[p].y + comments[end].y) / 2;
        if (Math.abs(mid - d.y) < 2) {
          commentText = comments
            .slice(p, end + 1)
            .map((l) => l.text)
            .join('\n');
          p = end + 1;
          break;
        }
        if (mid < d.y - 2) break; // block already centred below this row
      }

      const team = cellAt('team', d.y);
      const score = parseNum(cellAt('nps', d.y));
      const date = parseFrDate(d.text);
      if (score === null || !date || !team) continue;
      out.push({
        date,
        tourCode: null,
        prestataire: team,
        category: categoryFor(team),
        driver1: nullable(cellAt('liv1', d.y)),
        driver2: nullable(cellAt('liv2', d.y)),
        npsScore: Math.round(score),
        satisfaction: parseNum(cellAt('satis', d.y)),
        comment: commentText,
        tags: null,
        source: 'pdf',
      });
    }
  }
  return out;
}

// The slice of the pdf.js API used here. Declared locally on purpose: pulling in pdfjs-dist's
// own typings makes the ts-jest compile of the whole test run blow the default heap.
interface PdfJsLib {
  getDocument(src: { data: Uint8Array; isEvalSupported: boolean; verbosity: number }): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{
        getTextContent(): Promise<{
          items: { str?: string; transform?: number[]; width?: number }[];
        }>;
      }>;
      destroy(): Promise<void>;
    }>;
  };
}

/** Extract positioned text from the PDF with pdf.js, then parse it. */
export async function parseMesReponsesPdf(buffer: Buffer): Promise<ParsedResponse[]> {
  // Loaded lazily: pdf.js logs canvas-polyfill warnings when it is first required.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js') as PdfJsLib;
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  const pages: PdfTextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    pages.push(
      content.items
        .filter((it) => typeof it.str === 'string' && it.transform)
        .map((it) => ({
          str: it.str!,
          x: it.transform![4],
          y: it.transform![5],
          width: it.width ?? 0,
        })),
    );
  }
  await doc.destroy();
  return parseMesReponsesItems(pages);
}

// ── "Monitoring Satis Bringg F164 / F166" daily file ──────────────────────────

export interface ParsedBringgTour {
  tourCode: string;
  prestataire: string;
  category: NpsGroup;
  driver1: string | null;
  driver2: string | null;
  clientCount: number;
}

export interface ParsedBringgRating {
  externalId: string;
  date: Date;
  tourCode: string;
  rating: number;
  reasons: string | null;
}

export interface ParsedBringgFile {
  platformCode: 'GARONOR' | 'F166' | null;
  date: Date | null;
  tours: ParsedBringgTour[];
  ratings: ParsedBringgRating[];
}

/** '["Attitude du livreur","Retard"]' → "Attitude du livreur, Retard"; "no reason" → null. */
function bringgReasons(raw: string): string | null {
  let list: string[] = [];
  try {
    const v = JSON.parse(raw);
    list = Array.isArray(v) ? v.map(String) : [String(v)];
  } catch {
    list = raw ? [raw] : [];
  }
  const kept = list.map((s) => s.trim()).filter((s) => s && !/^no reason$/i.test(s));
  return kept.length ? kept.join(', ') : null;
}

/**
 * Daily Bringg monitoring workbook. Only STP data is kept:
 *  - "Plan du jour": tour → company, crew (STP tours of the day)
 *  - "Paramètre": several tables side by side, located by their content, not fixed letters:
 *      · rated deliveries: id, time, reasons, rating, date, tour, "date tour", company, crew
 *      · clients per tour (next to the "Tous" cell)
 */
/** Tabs of a Monitoring Bringg workbook as grids, by tab name (xlsx upload or Google Sheets). */
export type BringgTabs = Record<string, unknown[][]>;

/** The tab names to read from Google Sheets (matched like the xlsx parser does). */
export const BRINGG_TAB_PATTERNS = [/^param/i, /affichage/i, /plan du jour/i];

export function parseBringgMonitoring(buffer: Buffer): ParsedBringgFile {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const tabs: BringgTabs = {};
  for (const name of wb.SheetNames) {
    if (!BRINGG_TAB_PATTERNS.some((re) => re.test(name))) continue;
    tabs[name] = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], {
      header: 1,
      defval: null,
      raw: false,
    });
  }
  return parseBringgTabs(tabs);
}

export function parseBringgTabs(tabs: BringgTabs): ParsedBringgFile {
  const sheet = (re: RegExp) => {
    const name = Object.keys(tabs).find((n) => re.test(n));
    return name ? tabs[name] : null;
  };
  const params = sheet(/^param/i);
  if (!params)
    throw new Error('Onglet "Paramètre" introuvable : ce n\'est pas un fichier Monitoring Bringg.');
  const display = sheet(/affichage/i) ?? [];
  const plan = sheet(/plan du jour/i) ?? [];

  // Platform + date from the "Affichage Monitoring" header.
  let platformCode: ParsedBringgFile['platformCode'] = null;
  let date: Date | null = null;
  for (const row of display.slice(0, 5)) {
    for (const cell of row ?? []) {
      const s = str(cell);
      if (/F164|garonor/i.test(s)) platformCode = 'GARONOR';
      if (/F166|alfortville/i.test(s)) platformCode = 'F166';
      if (!date && /date\s*:/i.test(s)) date = parseFrDate(s);
    }
  }

  // Rated deliveries: the "dd/mm/yyyy tour" key column anchors the table.
  const keyRe = /^\d{2}\/\d{2}\/\d{4}\s+\d+$/; // "17/12/2026 252", not a timestamp
  const width = Math.max(...params.slice(0, 20).map((r) => (r ?? []).length));
  let keyCol = -1;
  let best = 0;
  for (let c = 7; c < width; c++) {
    const hits = params.slice(0, 20).filter((r) => keyRe.test(str(r?.[c]))).length;
    if (hits > best) {
      best = hits;
      keyCol = c;
    }
  }
  const ratings: ParsedBringgRating[] = [];
  const crewFromRatings = new Map<string, { prestataire: string; d1: string; d2: string }>();
  if (keyCol >= 7) {
    for (const r of params) {
      const company = str(r?.[keyCol + 1]);
      const rating = parseNum(r?.[keyCol - 4]);
      const id = str(r?.[keyCol - 7]);
      const tour = str(r?.[keyCol - 2]);
      const d = parseFrDate(str(r?.[keyCol - 3]));
      if (!isStpLabel(company) || rating === null || !id || !tour || !d) continue;
      ratings.push({
        externalId: id,
        date: d,
        tourCode: tour,
        rating: Math.round(rating),
        reasons: bringgReasons(str(r?.[keyCol - 5])),
      });
      crewFromRatings.set(tour, {
        prestataire: company,
        d1: str(r?.[keyCol + 2]),
        d2: str(r?.[keyCol + 3]),
      });
      date ??= d;
    }
  }

  // Clients per tour: pairs under/next to the "Tous" cell.
  const clients = new Map<string, number>();
  let tousCol = -1;
  for (const row of params.slice(0, 3)) {
    const i = (row ?? []).findIndex((v) => /^tous$/i.test(str(v)));
    if (i >= 0) {
      tousCol = i;
      break;
    }
  }
  if (tousCol >= 0) {
    for (const r of params.slice(1)) {
      const tour = str(r?.[tousCol]);
      const n = parseNum(r?.[tousCol + 1]);
      if (/^\d+$/.test(tour) && n !== null) clients.set(tour, n);
    }
  }

  // STP tours of the day from "Plan du jour" (tour, spécialisation, société, équipe 1, équipe 2).
  const tours = new Map<string, ParsedBringgTour>();
  for (const r of plan) {
    const tour = str(r?.[0]);
    const company = str(r?.[2]);
    if (!/^\d+$/.test(tour) || !isStpLabel(company)) continue;
    tours.set(tour, {
      tourCode: tour,
      prestataire: company,
      category: categoryFor(company),
      driver1: nullable(str(r?.[3])),
      driver2: nullable(str(r?.[4])),
      clientCount: clients.get(tour) ?? 0,
    });
  }
  // Rated STP tours missing from the plan still count.
  for (const [tour, c] of crewFromRatings) {
    if (tours.has(tour)) continue;
    tours.set(tour, {
      tourCode: tour,
      prestataire: c.prestataire,
      category: categoryFor(c.prestataire),
      driver1: nullable(c.d1),
      driver2: nullable(c.d2),
      clientCount: clients.get(tour) ?? 0,
    });
  }

  if (!platformCode) throw new Error('Plateforme (F164 / F166) introuvable dans le fichier.');
  return { platformCode, date, tours: [...tours.values()], ratings };
}
