import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MessageSquareHeart, Trophy } from 'lucide-react';
import { api } from '@/lib/api';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

interface Avis {
  total: number;
  happy: number;
  neutral: number;
  unhappy: number;
}

interface TeamRankingData {
  month: string;
  nps: number | null;
  answers: number;
  bringg: { avg: number; ratings: number } | null;
  drivers: { rank: number; name: string; avis: Avis; score: number; me: boolean }[];
  bestComments: {
    id: string;
    date: string;
    platformName: string;
    tourCode: string | null;
    crew: string[];
    npsScore: number;
    comment: string | null;
    tags: string | null;
  }[];
}

/** Comments shown before "Voir plus". */
const TOP_COMMENTS = 5;

const frDate = (iso: string) => iso.split('-').reverse().join('/');

/** The nicest things customers wrote this month (9-10 with a comment). */
function BestComments({ comments }: { comments: TeamRankingData['bestComments'] }) {
  const [showAll, setShowAll] = useState(false);
  if (comments.length === 0) return null;
  const visible = showAll ? comments : comments.slice(0, TOP_COMMENTS);
  return (
    <Card className="p-0 overflow-hidden border-green-200">
      <p className="px-4 pt-3 pb-1 text-sm font-semibold text-gray-700 flex items-center gap-2">
        <MessageSquareHeart className="w-4 h-4 text-green-600" /> Ce que disent les clients
      </p>
      <ul>
        {visible.map((c) => (
          <li key={c.id} className="px-4 py-3 border-t border-green-100">
            <p className="text-sm text-gray-800 whitespace-pre-line">« {c.comment?.trim()} »</p>
            <p className="mt-1 text-xs text-gray-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-semibold rounded px-1.5 py-0.5 bg-green-50 text-green-800">{c.npsScore}/10</span>
              {c.crew.length > 0 && <span className="font-medium text-gray-700">{c.crew.join(' & ')}</span>}
              <span>{frDate(c.date)}</span>
              <span>{c.platformName}{c.tourCode ? ` · tournée ${c.tourCode}` : ''}</span>
            </p>
          </li>
        ))}
      </ul>
      {comments.length > TOP_COMMENTS && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="w-full border-t border-green-100 py-2.5 text-sm font-medium text-blue-600 hover:bg-gray-50"
        >
          {showAll ? 'Voir moins' : `Voir plus (${comments.length - TOP_COMMENTS} autres)`}
        </button>
      )}
    </Card>
  );
}

/** Drivers shown before "Voir plus". */
const TOP = 10;

const fmt = (n: number | null | undefined, digits = 1) =>
  n === null || n === undefined ? '—' : n.toLocaleString('fr-FR', { maximumFractionDigits: digits });

const monthLabel = (month: string) =>
  new Date(`${month}-01T12:00:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

const ordinal = (n: number) => (n === 1 ? '1er' : `${n}e`);

function npsTone(nps: number | null) {
  if (nps === null) return 'text-gray-500';
  if (nps >= 70) return 'text-green-700';
  if (nps >= 30) return 'text-amber-700';
  return 'text-red-700';
}

function scorePill(score: number) {
  if (score >= 85) return 'bg-green-50 text-green-800';
  if (score >= 70) return 'bg-gray-100 text-gray-900';
  return 'bg-amber-50 text-amber-800';
}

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
    <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${tone}`}>
      {rank}
    </span>
  );
}

function AvisBar({ avis }: { avis: Avis }) {
  const w = (n: number) => (avis.total ? (n / avis.total) * 100 : 0);
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-gray-100" aria-hidden>
      <div className="bg-green-500" style={{ width: `${w(avis.happy)}%` }} />
      <div className="bg-amber-400" style={{ width: `${w(avis.neutral)}%` }} />
      <div className="bg-red-500" style={{ width: `${w(avis.unhappy)}%` }} />
    </div>
  );
}

/** Customer satisfaction of the month and the driver ranking, shown to every employee. */
export function TeamRanking() {
  const [showAll, setShowAll] = useState(false);
  const { data, isLoading } = useQuery<TeamRankingData>({
    queryKey: ['nps-team'],
    queryFn: () => api.get('/nps/team').then((r) => r.data),
  });

  if (isLoading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (!data || data.drivers.length === 0) return null;

  const me = data.drivers.find((d) => d.me);
  const visible = showAll
    ? data.drivers
    : data.drivers.filter((d, i) => i < TOP || d.me);

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold text-gray-700 flex items-center gap-2">
        <Trophy className="w-5 h-5 text-amber-500" />
        Satisfaction client · {monthLabel(data.month)}
      </h2>

      <div className="grid grid-cols-2 gap-3">
        <Card className="p-3">
          <p className="text-xs text-gray-500">NPS STP</p>
          <p className={`text-2xl font-bold ${npsTone(data.nps)}`}>{fmt(data.nps)}</p>
          <p className="text-xs text-gray-400">
            {data.answers} réponse{data.answers > 1 ? 's' : ''} client{data.answers > 1 ? 's' : ''}
          </p>
        </Card>
        <Card className="p-3">
          <p className="text-xs text-gray-500">Note Bringg</p>
          <p className="text-2xl font-bold text-gray-900">
            {data.bringg ? `${fmt(data.bringg.avg, 2)}/5` : '—'}
          </p>
          <p className="text-xs text-gray-400">
            {data.bringg ? `${data.bringg.ratings} note${data.bringg.ratings > 1 ? 's' : ''}` : 'pas encore de notes'}
          </p>
        </Card>
      </div>

      {me && (
        <div className="rounded-xl bg-blue-600 text-white px-4 py-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs text-blue-100">Votre place</p>
            <p className="text-xl font-bold">
              {ordinal(me.rank)} <span className="text-sm font-normal text-blue-100">sur {data.drivers.length} livreurs</span>
            </p>
            <p className="text-xs text-blue-100">
              {me.avis.happy} content{me.avis.happy > 1 ? 's' : ''} · {me.avis.neutral} neutre{me.avis.neutral > 1 ? 's' : ''} ·{' '}
              {me.avis.unhappy} détracteur{me.avis.unhappy > 1 ? 's' : ''}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-blue-100">Score</p>
            <p className="text-2xl font-bold">{fmt(me.score)}</p>
          </div>
        </div>
      )}

      <Card className="p-0 overflow-hidden">
        <p className="px-4 pt-3 pb-1 text-sm font-semibold text-gray-700">Classement des livreurs</p>
        <ul>
          {visible.map((d, i) => (
            <li
              key={`${d.name}-${i}`}
              className={`flex items-center gap-3 px-4 py-2.5 border-t border-gray-100 ${d.me ? 'bg-blue-50' : ''}`}
            >
              <RankBadge rank={d.rank} />
              <div className="min-w-0 flex-1 space-y-1">
                <p className={`text-sm truncate ${d.me ? 'font-bold text-blue-800' : 'font-medium text-gray-900'}`}>
                  {d.name}
                  {d.me && ' (vous)'}
                </p>
                <AvisBar avis={d.avis} />
                <p className="text-[11px] text-gray-500">
                  {d.avis.total} avis · <span className="text-green-700">{d.avis.happy} content{d.avis.happy > 1 ? 's' : ''}</span>
                  {d.avis.neutral > 0 && <span className="text-amber-700"> · {d.avis.neutral} neutre{d.avis.neutral > 1 ? 's' : ''}</span>}
                  {d.avis.unhappy > 0 && <span className="text-red-700"> · {d.avis.unhappy} détracteur{d.avis.unhappy > 1 ? 's' : ''}</span>}
                </p>
              </div>
              <span className={`shrink-0 rounded-md px-2 py-0.5 text-sm font-bold ${scorePill(d.score)}`}>
                {fmt(d.score)}
              </span>
            </li>
          ))}
        </ul>
        {data.drivers.length > TOP && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="w-full border-t border-gray-100 py-2.5 text-sm font-medium text-blue-600 hover:bg-gray-50"
          >
            {showAll ? 'Voir moins' : `Voir tout le classement (${data.drivers.length})`}
          </button>
        )}
      </Card>

      <BestComments comments={data.bestComments} />
    </section>
  );
}
