import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronDown, Loader2, MessageSquareWarning, RefreshCw, Smile, Trophy } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

// ── API types (GET /nps/summary) ─────────────────────────────────────────────

interface StpRanking {
  prestataire: string;
  rank: number;
  previousRank: number | null;
  score: number | null;
  gapToLeader: number | null;
  scoreFinal: number | null;
  npsScore: number | null;
  bringgRating: number | null;
  nonDeliveredRate: number | null;
  responseRate: number | null;
  orderCount: number | null;
  detractorPct: number | null;
  promoterPct: number | null;
  metrics: StpMetric[];
  weakest: StpMetric | null;
}

/** STP's place among the companies of the group on one number of the ranking. */
interface StpMetric {
  key: string;
  label: string;
  unit: string;
  value: number;
  best: number;
  rank: number;
  total: number;
}

interface GroupRanking {
  group: string;
  total: number;
  leader: { prestataire: string; score: number | null };
  stp: StpRanking | null;
}

interface PlatformRanking {
  platformCode: string;
  platformName: string;
  snapshotDate: string;
  groups: GroupRanking[];
  history: { date: string; group: string; rank: number; total: number }[];
}

interface NpsStats {
  total: number;
  promoters: number;
  passives: number;
  detractors: number;
  nps: number | null;
}

interface NpsAnswer {
  id: string;
  date: string;
  platformName: string;
  tourCode: string | null;
  prestataire: string;
  crew: string[];
  sheetDrivers: string[];
  matchedBy: 'tour' | 'names' | null;
  addedFromBoulanger: string[];
  npsScore: number;
  satisfaction: number | null;
  comment: string | null;
  tags: string | null;
}

interface BringgTour {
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
  reasons: string[];
}

interface Avis {
  total: number;
  happy: number;
  neutral: number;
  unhappy: number;
  satisfaction: number | null;
}

interface DriverStats extends NpsStats {
  name: string;
  employeeId: string | null;
  linked: boolean;
  avgSatisfaction: number | null;
  avis: Avis;
  adjustedSatisfaction: number;
  volumeScore: number;
  score: number;
  bringg: {
    tours: number;
    ratings: number;
    clients: number;
    avg: number | null;
    responseRate: number | null;
  };
  answers: NpsAnswer[];
  bringgTours: BringgTour[];
}

interface ScoreFormula {
  priorReviews: number;
  satisfactionWeight: number;
  monthSatisfaction: number;
  maxReviews: number;
}

interface BringgMonth {
  days: string[];
  tours: number;
  clients: number;
  ratings: number;
  avg: number;
  responseRate: number;
  unlinkedTours: number;
}

interface NpsSummary {
  month: string;
  rankings: PlatformRanking[];
  responses: NpsStats & {
    avgSatisfaction: number | null;
    byPlatform: (NpsStats & { platformCode: string; platformName: string })[];
    byCategory: (NpsStats & { category: string })[];
    linkedToTours: number;
    byDriver: DriverStats[];
    scoreFormula: ScoreFormula;
    bringg: BringgMonth | null;
    lowAnswers: NpsAnswer[];
    autoIdentified: number;
  };
}

interface SyncResult {
  platforms: { platform: string; snapshotDate: string; rows: number; stpRows: number }[];
  errors: string[];
  bringg?: { platforms: { platform: string; date: string; ratings: number }[]; errors: string[] };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const GROUP_LABEL: Record<string, string> = {
  Standard: 'Standard',
  GV: 'Gros volumes',
  Mono: 'Mono équipage',
  SPC: 'SPC',
  Instal: 'Installation',
};

const fmt = (n: number | null | undefined, digits = 1) =>
  n === null || n === undefined ? '—' : n.toLocaleString('fr-FR', { maximumFractionDigits: digits });

const frDate = (iso: string) => iso.split('-').reverse().join('/');

/** Top third green, bottom third red, the rest amber. */
function rankTone(rank: number, total: number) {
  if (rank <= Math.max(1, Math.ceil(total / 3))) return 'text-green-700 bg-green-50 border-green-200';
  if (rank > total - Math.ceil(total / 3)) return 'text-red-700 bg-red-50 border-red-200';
  return 'text-amber-700 bg-amber-50 border-amber-200';
}

function npsTone(nps: number | null) {
  if (nps === null) return 'text-gray-500';
  if (nps >= 70) return 'text-green-700';
  if (nps >= 30) return 'text-amber-700';
  return 'text-red-700';
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

// ── Section ──────────────────────────────────────────────────────────────────

export function NpsSection() {
  const queryClient = useQueryClient();
  const [month, setMonth] = useState(currentMonth());
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; msg: string } | null>(null);

  const { data, isLoading, isError } = useQuery<NpsSummary>({
    queryKey: ['nps-summary', month],
    queryFn: () => api.get(`/nps/summary?month=${month}`).then((r) => r.data),
  });

  const sync = useMutation({
    mutationFn: () => api.post<SyncResult>('/nps/sync').then((r) => r.data),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['nps-summary'] });
      const parts = res.platforms.map((p) => `${p.platform} (MAJ ${frDate(p.snapshotDate)})`);
      setSyncMsg(
        res.errors.length
          ? { ok: false, msg: `Erreur : ${res.errors.join(' · ')}` }
          : {
              ok: true,
              msg: [
                `Classements mis à jour : ${parts.join(', ')}`,
                res.bringg?.platforms.length
                  ? `Bringg : ${res.bringg.platforms
                      .map((b) => `${b.platform} ${frDate(b.date)} (${b.ratings} notes)`)
                      .join(', ')}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · '),
            },
      );
    },
    onError: (err: unknown) => {
      const apiMsg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      setSyncMsg({ ok: false, msg: apiMsg || 'Erreur de synchronisation' });
    },
  });

  const hasRankings = !!data?.rankings.length;
  const hasAnswers = !!data?.responses.total;

  return (
    <Card>
      <CardHeader className="pb-2 flex flex-row items-center justify-between flex-wrap gap-2">
        <CardTitle className="text-base md:text-lg flex items-center gap-2">
          <Smile className="h-4 w-4 text-gray-500" /> Satisfaction client (NPS)
        </CardTitle>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => sync.mutate()} disabled={sync.isPending}>
            {sync.isPending ? (
              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            )}
            Actualiser NPS
          </Button>
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="text-sm border border-gray-300 rounded-md px-2 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {syncMsg && (
          <p
            className={`text-xs rounded-md px-3 py-2 border ${
              syncMsg.ok
                ? 'bg-green-50 text-green-700 border-green-200'
                : 'bg-red-50 text-red-700 border-red-200'
            }`}
          >
            {syncMsg.msg}
          </p>
        )}

        {isLoading ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-24 bg-gray-100 animate-pulse rounded-lg" />
            ))}
          </div>
        ) : isError || !data ? (
          <p className="text-sm text-red-600">Impossible de charger les données NPS.</p>
        ) : !hasRankings && !hasAnswers ? (
          <p className="text-sm text-gray-500">
            Aucune donnée NPS pour ce mois. Cliquez sur « Actualiser NPS » pour lire les classements
            Boulanger, ou importez les réponses clients dans Paramètres → Données.
          </p>
        ) : (
          <>
            {hasRankings && <Rankings rankings={data.rankings} />}
            {hasAnswers && <Answers summary={data} />}
            {!hasAnswers && (
              <p className="text-xs text-gray-500">
                Pas encore de réponses clients importées pour ce mois (Paramètres → Données → Réponses NPS).
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ── Boulanger rankings ───────────────────────────────────────────────────────

function Rankings({ rankings }: { rankings: PlatformRanking[] }) {
  const [code, setCode] = useState(rankings[0]?.platformCode);
  const current = rankings.find((p) => p.platformCode === code) ?? rankings[0];
  const bestRank = (p: PlatformRanking) =>
    Math.min(...p.groups.map((g) => g.stp?.rank ?? Infinity));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1.5">
          <Trophy className="h-3.5 w-3.5" /> Classement Boulanger
        </p>
        <p className="text-xs text-gray-400">MAJ {frDate(current.snapshotDate)}</p>
      </div>
      {rankings.length > 1 && (
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-gray-100 p-1 sm:inline-grid">
          {rankings.map((p) => {
            const best = bestRank(p);
            return (
              <button
                key={p.platformCode}
                type="button"
                onClick={() => setCode(p.platformCode)}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  p.platformCode === current.platformCode
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {p.platformName}
                {Number.isFinite(best) && (
                  <span className="ml-1.5 text-xs text-gray-400" title="Meilleur rang de STP sur cette plateforme">
                    {ordinal(best)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
        {current.groups.map((g) => (
          <GroupRow key={g.group} group={g} />
        ))}
      </ul>
    </div>
  );
}

const ordinal = (n: number) => `${n}${n === 1 ? 'er' : 'e'}`;
const metricValue = (m: StpMetric, v: number) => `${fmt(v, m.unit === '/5' ? 2 : 1)}${m.unit}`;

function GroupRow({ group }: { group: GroupRanking }) {
  const [open, setOpen] = useState(false);
  const stp = group.stp;
  const label = GROUP_LABEL[group.group] ?? group.group;
  if (!stp) {
    return (
      <li className="flex items-center justify-between px-3 py-2.5 text-sm">
        <span className="text-gray-500">{label}</span>
        <span className="text-xs text-gray-400">STP absent</span>
      </li>
    );
  }
  const moved = stp.previousRank !== null ? stp.previousRank - stp.rank : 0;
  const isGaronorStyle = stp.scoreFinal !== null;
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2.5 text-left hover:bg-gray-50"
      >
        <div className="flex items-center gap-2">
          <span className="flex-1 text-sm font-medium text-gray-800">{label}</span>
          {moved !== 0 && (
            <span
              className={`flex items-center text-xs font-medium ${moved > 0 ? 'text-green-700' : 'text-red-700'}`}
              title="Évolution du rang depuis la mise à jour précédente"
            >
              {moved > 0 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
              {Math.abs(moved)}
            </span>
          )}
          <span className={`text-xs font-semibold border rounded-full px-2 py-0.5 ${rankTone(stp.rank, group.total)}`}>
            {ordinal(stp.rank)} / {group.total}
          </span>
          <span className="w-12 text-right text-sm font-bold text-gray-900">{fmt(stp.score)}</span>
          <ChevronDown className={`h-4 w-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </div>
        {stp.weakest && (
          <p className="mt-0.5 text-xs text-red-700">
            Point faible : {stp.weakest.label} {metricValue(stp.weakest, stp.weakest.value)} (
            {ordinal(stp.weakest.rank)}/{stp.weakest.total})
          </p>
        )}
      </button>
      {open && (
        <div className="px-3 pb-3 text-xs space-y-1.5">
          <table className="w-full">
            <thead>
              <tr className="text-gray-400">
                <th className="text-left font-normal pb-1"></th>
                <th className="text-right font-normal pb-1">STP</th>
                <th className="text-right font-normal pb-1">Place</th>
                <th className="text-right font-normal pb-1">Meilleur</th>
              </tr>
            </thead>
            <tbody>
              {stp.metrics.map((m) => (
                <tr key={m.key} className={m.key === stp.weakest?.key ? 'text-red-700' : 'text-gray-700'}>
                  <td className="py-0.5">{m.label}</td>
                  <td className="py-0.5 text-right font-medium">{metricValue(m, m.value)}</td>
                  <td className="py-0.5 text-right">
                    {ordinal(m.rank)}/{m.total}
                  </td>
                  <td className="py-0.5 text-right text-gray-500">{metricValue(m, m.best)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-gray-500">
            {isGaronorStyle ? 'Score final' : 'NPS'} {fmt(stp.score)}
            {stp.rank > 1 && stp.gapToLeader !== null && stp.gapToLeader > 0 && (
              <> · −{fmt(stp.gapToLeader)} vs {group.leader.prestataire}</>
            )}
            {stp.orderCount !== null && <> · {fmt(stp.orderCount, 0)} commandes</>}
          </p>
        </div>
      )}
    </li>
  );
}


// ── Customer answers ─────────────────────────────────────────────────────────

/** 9-10 promoter, 7-8 neutral, 0-6 detractor. */
function scoreTone(score: number) {
  if (score >= 9) return 'bg-green-100 text-green-800';
  if (score >= 7) return 'bg-amber-100 text-amber-800';
  return 'bg-red-100 text-red-800';
}

function AnswerLine({ a, showCrew = true }: { a: NpsAnswer; showCrew?: boolean }) {
  return (
    <li className="text-xs py-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-gray-500">
        <span className={`font-semibold rounded px-1.5 py-0.5 ${scoreTone(a.npsScore)}`}>{a.npsScore}/10</span>
        {a.satisfaction !== null && <span>Satis {a.satisfaction}/5</span>}
        <span>{frDate(a.date)}</span>
        <span>{a.platformName}</span>
        {a.tourCode && <span>Tournée {a.tourCode}</span>}
        <span>{a.prestataire}</span>
        {showCrew && <span className="text-gray-700">{a.crew.join(' & ') || '—'}</span>}
        {a.addedFromBoulanger.length > 0 && (
          <span
            className="text-gray-400"
            title="Absent de l'affectation TourneePro, retrouvé automatiquement d'après le nom écrit par Boulanger"
          >
            · {a.addedFromBoulanger.join(', ')} ajouté d'après Boulanger
          </span>
        )}
        {a.matchedBy === null && (
          <span
            className="text-amber-700"
            title={`Tournée introuvable dans TourneePro ce jour-là : noms tels qu'écrits par Boulanger (${a.sheetDrivers.join(', ')})`}
          >
            · non vérifié
          </span>
        )}
      </div>
      {a.comment ? (
        <p className="text-gray-800 mt-0.5 whitespace-pre-line">{a.comment}</p>
      ) : (
        <p className="text-gray-400 mt-0.5 italic">Pas de commentaire</p>
      )}
      {a.tags && <p className="text-gray-400 mt-0.5">{a.tags}</p>}
    </li>
  );
}

function AvisBar({ avis }: { avis: Avis }) {
  const w = (n: number) => (avis.total ? (n / avis.total) * 100 : 0);
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-gray-100" aria-hidden>
      <div className="bg-green-500" style={{ width: `${w(avis.happy)}%` }} />
      <div className="bg-amber-400" style={{ width: `${w(avis.neutral)}%` }} />
      <div className="bg-red-500" style={{ width: `${w(avis.unhappy)}%` }} />
    </div>
  );
}

function BringgLine({ t }: { t: BringgTour }) {
  return (
    <li className="text-xs py-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-gray-500">
        <span className="font-semibold rounded px-1.5 py-0.5 bg-indigo-50 text-indigo-800">
          Bringg {t.ratings.length ? [...t.ratings].sort().join(' ') : '—'}
        </span>
        <span>{frDate(t.date)}</span>
        <span>{t.platformName}</span>
        <span>Tournée {t.tourCode}</span>
        <span className="text-gray-700">{t.crew.join(' & ') || '—'}</span>
        <span>
          {t.ratings.length} note{t.ratings.length > 1 ? 's' : ''}
        </span>
        {t.matchedBy === 'names' && (
          <span className="text-gray-400" title={`Bringg : ${t.sheetDrivers.join(' & ')}`}>
            · rattachée par les noms
          </span>
        )}
        {t.matchedBy === null && <span className="text-amber-700">· non vérifié</span>}
      </div>
      {t.reasons.length > 0 && <p className="text-gray-800 mt-0.5">{t.reasons.join(' · ')}</p>}
    </li>
  );
}

/** 1st / 2nd / 3rd stand out; the rest stay discreet. */
function RankBadge({ rank }: { rank: number }) {
  const tone =
    rank === 1
      ? 'bg-amber-400 text-white'
      : rank === 2
        ? 'bg-gray-400 text-white'
        : rank === 3
          ? 'bg-orange-300 text-white'
          : 'text-gray-400';
  return (
    <span className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${tone}`}>
      {rank}
    </span>
  );
}

function scorePill(score: number) {
  if (score >= 85) return 'bg-green-50 text-green-800';
  if (score >= 70) return 'bg-gray-100 text-gray-900';
  return 'bg-amber-50 text-amber-800';
}

function DriverDetails({ d }: { d: DriverStats }) {
  const sorted = [...d.answers].sort((a, b) => a.npsScore - b.npsScore);
  return (
    <div className="space-y-1 pb-2">
      <p className="text-xs text-gray-600 pt-1">
        {d.total > 0 && (
          <>
            NPS <b className={npsTone(d.nps)}>{fmt(d.nps)}</b> sur {d.total} réponse{d.total > 1 ? 's' : ''}
          </>
        )}
        {d.total > 0 && d.bringg.ratings > 0 && ' · '}
        {d.bringg.ratings > 0 && (
          <>
            Bringg <b>{fmt(d.bringg.avg, 2)}/5</b> sur {d.bringg.ratings} note{d.bringg.ratings > 1 ? 's' : ''}
          </>
        )}
        {d.bringg.ratings === 0 && d.bringg.clients > 0 && (
          <> · Bringg : aucune note</>
        )}
      </p>
      <ul className="divide-y divide-gray-200">
        {sorted.map((a) => <AnswerLine key={a.id} a={a} />)}
        {d.bringgTours.map((t) => (
          <BringgLine key={`${t.date}-${t.platformName}-${t.tourCode}`} t={t} />
        ))}
      </ul>
    </div>
  );
}

interface DriverWork {
  totals: {
    days: number;
    tours: number;
    confirmedTours: number;
    clients: number;
    delivered: number;
    absent: number;
    nonConform: number;
    d3e: number;
    deliveryRate: number | null;
  };
  days: {
    date: string;
    platform: string;
    tourCode: string;
    tourType: string | null;
    role: 'chauffeur' | 'aide';
    partner: string | null;
    confirmed: boolean;
    clients: number | null;
    delivered: number | null;
    absent: number | null;
    nonConform: number | null;
    d3e: number | null;
  }[];
}

const monthLabel = (month: string) =>
  new Date(`${month}-01T12:00:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

function Tile({ label, value, tone = 'text-gray-900', sub }: { label: string; value: string | number; tone?: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 px-3 py-2">
      <p className="text-[11px] text-gray-500">{label}</p>
      <p className={`text-lg font-bold leading-tight ${tone}`}>{value}</p>
      {sub && <p className="text-[11px] text-gray-400">{sub}</p>}
    </div>
  );
}

/** The month's work tiles (tours, delivered, absents, delivery rate). */
function DriverWorkSection({ work, loading }: { work: DriverWork | undefined; loading: boolean }) {
  const t = work?.totals;
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Travail du mois</h3>
      {loading || !t || !work ? (
        <div className="flex items-center gap-2 text-xs text-gray-500"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Chargement…</div>
      ) : t.tours === 0 ? (
        <p className="text-xs text-gray-500">Aucune tournée affectée ce mois-ci.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Tile label="Tournées" value={t.tours} sub={`${t.days} jour${t.days > 1 ? 's' : ''} travaillé${t.days > 1 ? 's' : ''}`} />
            <Tile label="Clients livrés" value={t.delivered} sub={`sur ${t.clients} clients`} tone="text-green-700" />
            <Tile label="Absents" value={t.absent} tone={t.absent ? 'text-amber-700' : 'text-gray-900'} />
            <Tile
              label="Taux de livraison"
              value={t.deliveryRate === null ? '—' : `${fmt(t.deliveryRate)} %`}
              sub={`D3E ${t.d3e}${t.confirmedTours < t.tours ? ` · ${t.tours - t.confirmedTours} non confirmée${t.tours - t.confirmedTours > 1 ? 's' : ''}` : ''}`}
            />
          </div>
        </>
      )}
    </section>
  );
}

/** Month's work + customer satisfaction of one driver: shared by the admin popup and "Mon profil". */
function DriverStatsBody({
  d,
  work,
  workLoading,
  showWork,
}: {
  d: DriverStats;
  work: DriverWork | undefined;
  workLoading: boolean;
  showWork: boolean;
}) {
  return (
    <>
      {showWork && <DriverWorkSection work={work} loading={workLoading} />}

      <section className="space-y-2">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Satisfaction client</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Tile label="Avis" value={d.avis.total} sub={`NPS ${d.total} · Bringg ${d.bringg.ratings}`} />
          <Tile label="Contents" value={d.avis.happy} tone="text-green-700" />
          <Tile label="Neutres" value={d.avis.neutral} tone="text-amber-700" />
          <Tile label="Détracteurs" value={d.avis.unhappy} tone="text-red-700" />
        </div>
        <AvisBar avis={d.avis} />
        <DriverDetails d={d} />
      </section>
    </>
  );
}

/** "Mes statistiques" on the driver's own profile: same content as the admin's popup. */
export function MyStats() {
  const { data, isLoading } = useQuery<{
    month: string;
    rank: number | null;
    total: number;
    driver: DriverStats | null;
    work: DriverWork;
  }>({
    queryKey: ['nps-me'],
    queryFn: () => api.get('/nps/me').then((res) => res.data),
  });
  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Chargement…
      </div>
    );
  }
  if (!data) return null;
  const { driver: d, rank } = data;
  return (
    <div className="space-y-3">
      <div>
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-gray-900">
          {d && rank !== null && <RankBadge rank={rank} />}
          Mes statistiques
          {d && <span className={`rounded-md px-2 py-0.5 text-sm font-bold ${scorePill(d.score)}`}>{fmt(d.score)}</span>}
        </h2>
        <p className="text-sm text-gray-500">
          {d && rank !== null ? (
            <>
              {rank}<sup>{rank === 1 ? 'er' : 'e'}</sup> sur {data.total} livreurs ·{' '}
            </>
          ) : (
            'Pas encore d\'avis client ce mois-ci · '
          )}
          {monthLabel(data.month)}
        </p>
      </div>
      {d ? (
        <DriverStatsBody d={d} work={data.work} workLoading={false} showWork />
      ) : (
        <DriverWorkSection work={data.work} loading={false} />
      )}
    </div>
  );
}

/** Everything we know about one driver for the month: ranking, customer avis, tours delivered. */
function DriverProfile({
  d,
  rank,
  total,
  month,
  onClose,
}: {
  d: DriverStats;
  rank: number;
  total: number;
  month: string;
  onClose: () => void;
}) {
  const { data: work, isLoading } = useQuery<DriverWork>({
    queryKey: ['nps-driver', d.employeeId, month],
    queryFn: () => api.get(`/nps/driver/${d.employeeId}`, { params: { month } }).then((res) => res.data),
    enabled: d.employeeId !== null,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="md:max-w-3xl gap-3 p-4 sm:p-6">
        <DialogHeader className="text-left">
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
            <RankBadge rank={rank} />
            <span>{d.name}</span>
            <span className={`rounded-md px-2 py-0.5 text-sm font-bold ${scorePill(d.score)}`}>{fmt(d.score)}</span>
          </DialogTitle>
          <DialogDescription>
            {rank}<sup>{rank === 1 ? 'er' : 'e'}</sup> sur {total} livreurs · {monthLabel(month)}
            {!d.linked && ' · nom écrit par Boulanger, pas de fiche employé'}
          </DialogDescription>
        </DialogHeader>

        <DriverStatsBody d={d} work={work} workLoading={isLoading} showWork={d.employeeId !== null} />
      </DialogContent>
    </Dialog>
  );
}

/** Drivers shown before "Voir plus". */
const TOP_DRIVERS = 10;

function DriverRanking({ drivers, month }: { drivers: DriverStats[]; month: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [profile, setProfile] = useState<DriverStats | null>(null);
  const rankOf = (d: DriverStats) => 1 + drivers.findIndex((o) => o.score === d.score);
  const [showHow, setShowHow] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? drivers : drivers.slice(0, TOP_DRIVERS);
  return (
    <div className="rounded-lg border border-gray-200 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
        <p className="text-xs font-medium text-gray-500">Classement des livreurs</p>
        <button
          type="button"
          onClick={() => setShowHow((v) => !v)}
          className="text-xs text-blue-600 hover:underline"
        >
          {showHow ? 'Masquer le calcul' : 'Comment est calculé le score ?'}
        </button>
      </div>
      <p className="text-xs text-gray-400 mb-2">
        Un avis = une réponse NPS ou une note Bringg. Cliquez sur un nom pour ouvrir son profil.
      </p>
      {showHow && (
        <div className="text-xs text-gray-600 bg-gray-50 rounded-md px-3 py-2 mb-2 space-y-1">
          <p>
            <span className="text-green-700 font-medium">Content</span> = NPS 9-10 ou Bringg 5 ·{' '}
            <span className="text-amber-700 font-medium">Neutre</span> = NPS 7-8 ou Bringg 4 ·{' '}
            <span className="text-red-700 font-medium">Détracteur</span> = NPS 0-6 ou Bringg 1-3
          </p>
          <p>Plus un livreur a de clients contents et peu de détracteurs, plus son score monte.</p>
          <p>Avoir beaucoup d'avis compte aussi : 2 ou 3 bons avis ne suffisent pas pour être premier.</p>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-gray-500 text-left">
              <th className="font-medium pb-1.5 w-8">#</th>
              <th className="font-medium pb-1.5">Livreur</th>
              <th className="font-medium pb-1.5 text-right hidden sm:table-cell">Avis</th>
              <th className="font-medium pb-1.5 w-40 hidden sm:table-cell"></th>
              <th className="font-medium pb-1.5 text-right text-green-700 hidden sm:table-cell">Contents</th>
              <th className="font-medium pb-1.5 text-right text-amber-700 hidden sm:table-cell">Neutres</th>
              <th className="font-medium pb-1.5 text-right text-red-700 hidden sm:table-cell">Détracteurs</th>
              <th className="font-medium pb-1.5 text-right">Score</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((d) => {
              const key = d.employeeId ?? `sheet-${d.name}`;
              const isOpen = open === key;
              const rank = rankOf(d);
              return (
                <Fragment key={key}>
                  <tr
                    onClick={() => setOpen(isOpen ? null : key)}
                    className={`border-t border-gray-100 cursor-pointer hover:bg-gray-50 ${isOpen ? 'bg-gray-50' : ''}`}
                  >
                    <td className="py-2 pr-2 align-top sm:align-middle"><RankBadge rank={rank} /></td>
                    <td className="py-2 font-medium">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setProfile(d);
                        }}
                        className="text-sm sm:text-xs text-gray-900 hover:text-blue-700 hover:underline text-left"
                      >
                        {d.name}
                      </button>
                      {!d.linked && (
                        <span
                          className="ml-1.5 text-[10px] font-normal text-amber-700 bg-amber-50 border border-amber-200 rounded px-1"
                          title="Pas retrouvé dans les affectations TourneePro : nom tel qu'écrit par Boulanger"
                        >
                          nom Boulanger
                        </span>
                      )}
                      {/* Mobile: the detail columns collapse into one line under the name. */}
                      <div className="sm:hidden mt-1 space-y-1 font-normal">
                        <AvisBar avis={d.avis} />
                        <p className="text-[11px] text-gray-500">
                          {d.avis.total} avis · <span className="text-green-700">{d.avis.happy} content{d.avis.happy > 1 ? 's' : ''}</span>
                          {d.avis.neutral > 0 && <span className="text-amber-700"> · {d.avis.neutral} neutre{d.avis.neutral > 1 ? 's' : ''}</span>}
                          {d.avis.unhappy > 0 && <span className="text-red-700"> · {d.avis.unhappy} détracteur{d.avis.unhappy > 1 ? 's' : ''}</span>}
                        </p>
                      </div>
                    </td>
                    <td className="py-2 text-right hidden sm:table-cell">{d.avis.total}</td>
                    <td className="py-2 pl-3 hidden sm:table-cell"><AvisBar avis={d.avis} /></td>
                    <td className="py-2 text-right hidden sm:table-cell">{d.avis.happy || <span className="text-gray-300">0</span>}</td>
                    <td className={`py-2 text-right hidden sm:table-cell ${d.avis.neutral ? 'text-amber-700 font-medium' : 'text-gray-300'}`}>
                      {d.avis.neutral}
                    </td>
                    <td className={`py-2 text-right hidden sm:table-cell ${d.avis.unhappy ? 'text-red-700 font-medium' : 'text-gray-300'}`}>
                      {d.avis.unhappy}
                    </td>
                    <td className="py-2 pl-2 text-right align-top sm:align-middle">
                      <span className={`inline-block rounded-md px-2 py-0.5 text-sm sm:text-xs font-bold ${scorePill(d.score)}`}>
                        {fmt(d.score)}
                      </span>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="bg-gray-50">
                      <td></td>
                      <td colSpan={7}>
                        <DriverDetails d={d} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {drivers.length > TOP_DRIVERS && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-2 w-full rounded-md border border-gray-200 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50"
        >
          {showAll ? 'Voir moins' : `Voir plus (${drivers.length - TOP_DRIVERS} autres livreurs)`}
        </button>
      )}
      {profile && (
        <DriverProfile
          d={profile}
          rank={rankOf(profile)}
          total={drivers.length}
          month={month}
          onClose={() => setProfile(null)}
        />
      )}
    </div>
  );
}

function Answers({ summary }: { summary: NpsSummary }) {
  const r = summary.responses;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Réponses clients STP</p>
        <p className="text-xs text-gray-400">
          {r.linkedToTours}/{r.total} réponses rattachées à une tournée TourneePro
        </p>
      </div>
      <p className="text-xs text-gray-500 bg-blue-50 border border-blue-100 rounded-md px-3 py-2">
        NPS = % de notes 9-10 − % de notes 0-6. Les notes 7-8 (neutres) ne sont pas des détracteurs,
        mais elles empêchent d'atteindre 100 : un livreur avec seulement des 8 a un NPS de 0.
      </p>

      <DriverRanking drivers={r.byDriver} month={summary.month} />

      <div className="rounded-lg border border-gray-200 p-3">
        <p className="text-xs font-medium text-gray-500 mb-1 flex items-center gap-1.5">
          <MessageSquareWarning className="h-3.5 w-3.5 text-red-600" /> Réponses qui font baisser le NPS (0 à 8)
        </p>
        {r.lowAnswers.length === 0 ? (
          <p className="text-xs text-gray-500">Que des 9 et 10 ce mois-ci.</p>
        ) : (
          <ul className="divide-y divide-gray-100 max-h-96 overflow-y-auto pr-1">
            {r.lowAnswers.map((a) => <AnswerLine key={a.id} a={a} />)}
          </ul>
        )}
      </div>
    </div>
  );
}
