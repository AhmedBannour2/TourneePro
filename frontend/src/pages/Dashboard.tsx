import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { usePageTitle } from '@/hooks/usePageTitle';
import { NpsSection } from '@/components/dashboard/NpsSection';
import { Truck, Users, Package, UserX, Recycle, TrendingUp } from 'lucide-react';

interface DashboardStats {
  toursToday: number;
  activeEmployees: number;
}

interface ReportTotals {
  totalClients: number; delivered: number; absent: number; nonConform: number; d3e: number;
  deliveryRate: number;
}

interface PlatformReport extends ReportTotals {
  platformId: string; platformName: string;
}

interface MonthlyReport {
  month: string;
  confirmedTours: number;
  global: ReportTotals;
  byPlatform: PlatformReport[];
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export default function Dashboard() {
  usePageTitle('Tableau de bord');
  const { data: stats, isLoading, isError } = useQuery<DashboardStats>({
    queryKey: ['dashboard-stats'],
    queryFn: async () => {
      const response = await api.get('/tours/dashboard/stats');
      return response.data;
    },
    // Default to 0 values while loading or on error
    placeholderData: {
      toursToday: 0,
      activeEmployees: 0,
    },
  });

  const [reportMonth, setReportMonth] = useState(currentMonth());
  const { data: report, isLoading: reportLoading } = useQuery<MonthlyReport>({
    queryKey: ['monthly-report', reportMonth],
    queryFn: () => api.get(`/tours/dashboard/monthly-report?month=${reportMonth}`).then(r => r.data),
  });

  const statCards = [
    {
      title: 'Tours Today',
      value: stats?.toursToday ?? 0,
      icon: Truck,
      color: 'text-blue-600',
      bgColor: 'bg-blue-50',
    },
    {
      title: 'Active Employees',
      value: stats?.activeEmployees ?? 0,
      icon: Users,
      color: 'text-green-600',
      bgColor: 'bg-green-50',
    },
  ];

  return (
    <div className="space-y-4 md:space-y-6">
      <h1 className="text-xl md:text-2xl font-bold">Dashboard</h1>

      {isError && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-md text-sm">
          Impossible de charger les statistiques. Vérifiez votre connexion.
        </div>
      )}

      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3">
        {statCards.map((stat) => {
          const Icon = stat.icon;
          return (
            <Card key={stat.title} className="overflow-hidden">
              <CardContent className="p-4">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-medium text-gray-500 leading-snug">{stat.title}</p>
                  <div className={`p-1.5 rounded-md flex-shrink-0 ${stat.bgColor}`}>
                    <Icon className={`h-3.5 w-3.5 ${stat.color}`} />
                  </div>
                </div>
                <div className="text-2xl font-bold text-gray-900">
                  {isLoading ? <div className="h-7 w-12 bg-gray-200 animate-pulse rounded" /> : stat.value}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Monthly delivery report */}
      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between flex-wrap gap-2">
          <CardTitle className="text-base md:text-lg">Rapport mensuel de livraison</CardTitle>
          <input
            type="month"
            value={reportMonth}
            onChange={(e) => setReportMonth(e.target.value)}
            className="text-sm border border-gray-300 rounded-md px-2 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </CardHeader>
        <CardContent className="space-y-4">
          {reportLoading ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[0, 1, 2, 3].map((i) => <div key={i} className="h-16 bg-gray-100 animate-pulse rounded-lg" />)}
            </div>
          ) : !report || report.confirmedTours === 0 ? (
            <p className="text-sm text-gray-500">Aucune tournée confirmée pour ce mois.</p>
          ) : (
            <>
              <p className="text-xs text-gray-500">{report.confirmedTours} tournée(s) confirmée(s)</p>
              <ReportTotalsRow totals={report.global} />
              {report.byPlatform.length > 1 && (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-gray-500">
                      <th className="text-left font-medium pb-1.5">Plateforme</th>
                      <th className="text-right font-medium pb-1.5 pl-3">Livrés</th>
                      <th className="text-right font-medium pb-1.5 pl-3">Absents</th>
                      <th className="text-right font-medium pb-1.5 pl-3">D3E</th>
                      <th className="text-right font-medium pb-1.5">Taux</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {report.byPlatform.map((p) => (
                      <tr key={p.platformId}>
                        <td className="py-2 pr-2 font-medium text-gray-800">{p.platformName}</td>
                        <td className="py-2 pl-3 text-right">{p.delivered}</td>
                        <td className={`py-2 pl-3 text-right ${p.absent ? 'text-orange-700' : 'text-gray-300'}`}>{p.absent}</td>
                        <td className="py-2 pl-3 text-right">{p.d3e}</td>
                        <td className="py-2 pl-2 text-right">
                          <span className={`inline-block rounded-md px-1.5 py-0.5 text-xs font-semibold ${rateTone(p.deliveryRate)}`}>
                            {p.deliveryRate}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Customer satisfaction (Boulanger NPS) */}
      <NpsSection />

    </div>
  );
}

/** Delivery rate colour: 98 %+ green, 95 %+ neutral, below amber. */
function rateTone(rate: number) {
  if (rate >= 98) return 'bg-green-50 text-green-800';
  if (rate >= 95) return 'bg-gray-100 text-gray-800';
  return 'bg-amber-50 text-amber-800';
}

function ReportTotalsRow({ totals }: { totals: ReportTotals }) {
  const items = [
    { label: 'Livrés', value: totals.delivered, icon: Package, color: 'text-green-700', bg: 'bg-green-50' },
    { label: 'Absents', value: totals.absent, icon: UserX, color: 'text-orange-700', bg: 'bg-orange-50' },
    { label: 'D3E', value: totals.d3e, icon: Recycle, color: 'text-teal-700', bg: 'bg-teal-50' },
    { label: 'Taux de livraison', value: `${totals.deliveryRate}%`, icon: TrendingUp, color: 'text-blue-700', bg: 'bg-blue-50' },
  ];
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <div key={item.label} className={`rounded-lg p-3 ${item.bg}`}>
            <div className="flex items-center justify-between mb-1">
              <p className="text-xs font-medium text-gray-500">{item.label}</p>
              <Icon className={`h-3.5 w-3.5 ${item.color}`} />
            </div>
            <p className="text-lg font-bold text-gray-900">{item.value}</p>
          </div>
        );
      })}
    </div>
  );
}
