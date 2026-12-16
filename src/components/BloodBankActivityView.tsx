import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Droplet,
  Search,
  ShoppingBag,
  XCircle,
} from 'lucide-react';
import {
  BLOOD_TYPES,
  type BloodBankRecord,
  type BloodBankTransaction,
  type BloodOrder,
  type BloodRequest,
  type BloodType,
  type UserProfile,
} from '../types.ts';
import {
  formatCurrencyPkr,
  formatRequestCode,
  formatTimeAgo,
  getActualUnitsSupplied,
  getFallbackReceiptId,
  getStockStatus,
} from '../utils/bloodCompatibility.ts';
import {
  ActivityTrendLineChart,
  AdminDonutChart,
  BloodSupplyDemandBarChart,
  type ActivityTrendDay,
  type DonutSlice,
} from './AdminCharts.tsx';

interface BloodBankActivityViewProps {
  profile: UserProfile;
  bankDoc: BloodBankRecord | null;
  bankLoading: boolean;
  bankError: string | null;
  incomingOrders: BloodOrder[];
  directTransactions?: BloodBankTransaction[];
  myRequests: BloodRequest[];
  onGoToOrders: () => void;
  onGoToInventory: () => void;
  onGoToDirectTrade?: () => void;
  onGoToAlerts: () => void;
}

type LedgerFilter = 'all' | 'completed' | 'active' | 'buy' | 'exchange' | 'closed';
type LedgerSource = 'orders' | 'direct';

function toLocalDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function BloodBankActivityView({
  profile,
  bankDoc,
  bankLoading,
  bankError,
  incomingOrders,
  directTransactions = [],
  myRequests,
  onGoToOrders,
  onGoToInventory,
  onGoToDirectTrade,
}: BloodBankActivityViewProps) {
  const [ledgerSource, setLedgerSource] = useState<LedgerSource>('orders');
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('all');
  const [ledgerSearch, setLedgerSearch] = useState('');

  const metrics = useMemo(() => {
    const totalStockUnits = BLOOD_TYPES.reduce(
      (sum, bt) => sum + Math.max(0, bankDoc?.inventory?.[bt]?.units ?? 0),
      0
    );
    const inStockTypes = BLOOD_TYPES.filter(
      (bt) => getStockStatus(bankDoc?.inventory?.[bt]?.units ?? 0) === 'In Stock'
    ).length;
    const lowStockTypes = BLOOD_TYPES.filter(
      (bt) => getStockStatus(bankDoc?.inventory?.[bt]?.units ?? 0) === 'Low Stock'
    ).length;
    const outOfStockTypes = BLOOD_TYPES.filter(
      (bt) => getStockStatus(bankDoc?.inventory?.[bt]?.units ?? 0) === 'Out of Stock'
    ).length;

    const totalInventoryValuationPkr = BLOOD_TYPES.reduce((sum, bt) => {
      const entry = bankDoc?.inventory?.[bt];
      return sum + Math.max(0, entry?.units ?? 0) * Math.max(0, entry?.pricePerUnit ?? 0);
    }, 0);

    const completedBuys = incomingOrders.filter(
      (o) => o.orderType === 'buy' && o.status === 'completed'
    );
    const completedSwaps = incomingOrders.filter(
      (o) => o.orderType === 'exchange' && o.status === 'completed'
    );
    const activeOrders = incomingOrders.filter(
      (o) => o.status === 'reserved' || o.status === 'pending_swap'
    );
    const closedOrders = incomingOrders.filter(
      (o) => o.status === 'cancelled' || o.status === 'expired' || o.status === 'declined'
    );

    const directSellCash = directTransactions.filter(
      (t) => t.direction === 'sell' && t.settlementType === 'cash'
    );
    const directBuyCash = directTransactions.filter(
      (t) => t.direction === 'buy' && t.settlementType === 'cash'
    );
    const directExchanges = directTransactions.filter(
      (t) => t.settlementType === 'exchange'
    );
    const directRevenuePkr = directSellCash.reduce((sum, t) => sum + Math.max(0, t.totalPrice ?? 0), 0);
    const directUnitsMoved = directTransactions.reduce((sum, t) => sum + Math.max(0, t.units), 0);

    const collectedRevenuePkr =
      completedBuys.reduce((sum, o) => sum + Math.max(0, o.totalPrice ?? 0), 0) +
      directRevenuePkr;
    const pendingHoldValuePkr = activeOrders
      .filter((o) => o.orderType === 'buy')
      .reduce((sum, o) => sum + Math.max(0, o.totalPrice ?? 0), 0);

    const completedOrdersCount =
      completedBuys.length + completedSwaps.length + directTransactions.length;
    const unitsMovedViaOrders =
      incomingOrders
        .filter((o) => o.status === 'completed')
        .reduce((sum, o) => sum + Math.max(0, o.units), 0) + directUnitsMoved;

    const fulfilledAlerts = myRequests.filter((r) => r.status === 'fulfilled');
    const activeAlerts = myRequests.filter((r) => r.status === 'active' && r.unitsRemaining > 0);
    const unitsSuppliedAlerts = myRequests.reduce((sum, r) => sum + getActualUnitsSupplied(r), 0);

    return {
      totalStockUnits,
      inStockTypes,
      lowStockTypes,
      outOfStockTypes,
      totalInventoryValuationPkr,
      completedBuysCount: completedBuys.length + directSellCash.length,
      completedSwapsCount: completedSwaps.length + directExchanges.length,
      directBuysCashCount: directBuyCash.length,
      directCount: directTransactions.length,
      activeOrdersCount: activeOrders.length,
      closedOrdersCount: closedOrders.length,
      completedOrdersCount,
      unitsMovedViaOrders,
      collectedRevenuePkr,
      pendingHoldValuePkr,
      fulfilledAlertsCount: fulfilledAlerts.length,
      activeAlertsCount: activeAlerts.length,
      unitsSuppliedAlerts,
    };
  }, [bankDoc, incomingOrders, directTransactions, myRequests]);

  const transactionMixSlices: DonutSlice[] = useMemo(
    () => [
      {
        id: 'buy_done',
        label: 'Sales & Pickups Done',
        value: metrics.completedBuysCount,
        color: '#DC2626',
      },
      {
        id: 'swap_done',
        label: 'Swaps Completed',
        value: metrics.completedSwapsCount,
        color: '#0F766E',
      },
      {
        id: 'direct_buys',
        label: 'Direct Purchases',
        value: metrics.directBuysCashCount,
        color: '#2563EB',
      },
      {
        id: 'active',
        label: 'Active Holds & Swaps',
        value: metrics.activeOrdersCount,
        color: '#D97706',
      },
      {
        id: 'closed',
        label: 'Cancelled / Expired',
        value: metrics.closedOrdersCount,
        color: '#64748B',
      },
    ],
    [metrics]
  );

  const stockHealthSlices: DonutSlice[] = useMemo(
    () => [
      {
        id: 'in_stock',
        label: 'In Stock (3+ units)',
        value: metrics.inStockTypes,
        color: '#0F766E',
      },
      {
        id: 'low_stock',
        label: 'Low Stock (1–2 units)',
        value: metrics.lowStockTypes,
        color: '#D97706',
      },
      {
        id: 'out_of_stock',
        label: 'Out of Stock (0 units)',
        value: metrics.outOfStockTypes,
        color: '#DC2626',
      },
    ],
    [metrics]
  );

  const supplyDemandData = useMemo(() => {
    return BLOOD_TYPES.map((bt: BloodType) => {
      const stockUnits = Math.max(0, bankDoc?.inventory?.[bt]?.units ?? 0);
      const pendingOrderDemand = incomingOrders
        .filter(
          (o) =>
            o.bloodTypeRequested === bt &&
            (o.status === 'reserved' || o.status === 'pending_swap')
        )
        .reduce((sum, o) => sum + Math.max(0, o.units), 0);
      const openAlertDemand = myRequests
        .filter((r) => r.bloodTypeNeeded === bt && r.status === 'active' && r.unitsRemaining > 0)
        .reduce((sum, r) => sum + Math.max(0, r.unitsRemaining), 0);
      return {
        bloodType: bt,
        stockUnits,
        demandUnits: pendingOrderDemand + openAlertDemand,
      };
    });
  }, [bankDoc, incomingOrders, myRequests]);

  const trendDays30: ActivityTrendDay[] = useMemo(() => {
    const dayMap = new Map<string, ActivityTrendDay>();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let offset = 29; offset >= 0; offset--) {
      const d = new Date(today.getTime() - offset * 86_400_000);
      const key = toLocalDateKey(d.getTime());
      const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      dayMap.set(key, {
        dateKey: key,
        label,
        donations: 0, // Completed Orders (Buy + Swap)
        requests: 0, // Urgent Alerts Broadcast
        orders: 0, // New Orders Placed
      });
    }

    incomingOrders.forEach((order) => {
      const createdMs = order.createdAt?.toMillis();
      if (createdMs) {
        const bucket = dayMap.get(toLocalDateKey(createdMs));
        if (bucket) bucket.orders += 1;
      }
      if (order.status === 'completed') {
        const doneMs = order.completedAt?.toMillis() || order.updatedAt?.toMillis() || createdMs;
        if (doneMs) {
          const bucket = dayMap.get(toLocalDateKey(doneMs));
          if (bucket) bucket.donations += 1;
        }
      }
    });

    myRequests.forEach((req) => {
      const createdMs = req.createdAt?.toMillis();
      if (createdMs) {
        const bucket = dayMap.get(toLocalDateKey(createdMs));
        if (bucket) bucket.requests += 1;
      }
    });

    directTransactions.forEach((tx) => {
      const createdMs = tx.createdAt?.toMillis();
      if (createdMs) {
        const bucket = dayMap.get(toLocalDateKey(createdMs));
        if (bucket) {
          bucket.orders += 1;
          bucket.donations += 1;
        }
      }
    });

    return Array.from(dayMap.values());
  }, [incomingOrders, directTransactions, myRequests]);

  const filteredLedgerOrders = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return [...incomingOrders]
      .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0))
      .filter((order) => {
        if (ledgerFilter === 'completed' && order.status !== 'completed') return false;
        if (
          ledgerFilter === 'active' &&
          order.status !== 'reserved' &&
          order.status !== 'pending_swap'
        ) {
          return false;
        }
        if (ledgerFilter === 'buy' && order.orderType !== 'buy') return false;
        if (ledgerFilter === 'exchange' && order.orderType !== 'exchange') return false;
        if (
          ledgerFilter === 'closed' &&
          order.status !== 'cancelled' &&
          order.status !== 'expired' &&
          order.status !== 'declined'
        ) {
          return false;
        }
        if (!q) return true;
        const resolvedReceiptId =
          order.receiptId ||
          getFallbackReceiptId(
            order.id,
            order.orderType === 'buy' ? 'order' : 'swap',
            order.completedAt || order.createdAt
          );
        return (
          order.orderCode.toLowerCase().includes(q) ||
          resolvedReceiptId.toLowerCase().includes(q) ||
          order.buyerName.toLowerCase().includes(q) ||
          order.bloodTypeRequested.toLowerCase().includes(q) ||
          (order.replacementDonorName || '').toLowerCase().includes(q)
        );
      });
  }, [incomingOrders, ledgerFilter, ledgerSearch]);

  const filteredDirectTrades = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return [...directTransactions]
      .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0))
      .filter((tx) => {
        if (!q) return true;
        const resolvedReceiptId =
          tx.receiptId ||
          getFallbackReceiptId(
            tx.id,
            tx.settlementType === 'exchange' ? 'swap' : tx.direction,
            tx.createdAt
          );
        return (
          tx.txCode.toLowerCase().includes(q) ||
          resolvedReceiptId.toLowerCase().includes(q) ||
          tx.counterpartyName.toLowerCase().includes(q) ||
          tx.bloodType.toLowerCase().includes(q) ||
          (tx.exchangeBloodType || '').toLowerCase().includes(q)
        );
      });
  }, [directTransactions, ledgerSearch]);

  const closedRequests = useMemo(
    () =>
      [...myRequests]
        .filter((req) => req.status === 'fulfilled' || req.status === 'cancelled')
        .sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0)),
    [myRequests]
  );

  return (
    <div className="space-y-7">
      {/* Header */}
      <div className="pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] flex flex-wrap items-end justify-between gap-4 transition-colors duration-200">
        <div>
          <p className="text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF] mb-1">
            {bankDoc?.bankName || profile.hospitalName || 'Verified Blood Bank'}
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
            Stock &amp; Transactions Analytics
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            Live breakdown of inventory balance across 8 blood types, completed Buy &amp; Exchange orders, collected PKR totals, and community alerts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onGoToDirectTrade && (
            <button
              type="button"
              onClick={onGoToDirectTrade}
              className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
              <span>Counter Dispatch</span>
            </button>
          )}
          <button
            type="button"
            onClick={onGoToOrders}
            className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <ShoppingBag className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
            <span>Incoming Orders</span>
          </button>
          <button
            type="button"
            onClick={onGoToInventory}
            className="bh-btn-primary bh-btn-tactical min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Droplet className="w-3.5 h-3.5" />
            <span>Manage Inventory</span>
          </button>
        </div>
      </div>

      {bankError && (
        <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-xs text-[#DC2626] dark:text-[#FCA5A5]">
          {bankError}
        </div>
      )}

      {/* 4-Card KPI Strip */}
      <section aria-label="Blood Bank Performance Metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bh-card-shell bh-card-hover rounded-xl p-4">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            Units In Stock
          </div>
          <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
            {bankLoading ? '—' : metrics.totalStockUnits}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
            {metrics.inStockTypes} healthy · {metrics.lowStockTypes + metrics.outOfStockTypes} low/out
          </div>
        </div>

        <div className="bh-card-shell bh-card-hover rounded-xl p-4">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            Completed Orders
          </div>
          <div className="text-2xl font-extrabold text-[#0F766E] dark:text-[#2DD4BF] font-mono-tabular mt-1.5">
            {metrics.completedOrdersCount}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
            {metrics.completedBuysCount} buy · {metrics.completedSwapsCount} swaps ({metrics.unitsMovedViaOrders}u)
          </div>
        </div>

        <div className="bh-card-shell bh-card-hover rounded-xl p-4">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            Collected Revenue
          </div>
          <div className="text-2xl font-extrabold text-[#DC2626] dark:text-[#F87171] font-mono-tabular mt-1.5">
            {formatCurrencyPkr(metrics.collectedRevenuePkr)}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
            {formatCurrencyPkr(metrics.pendingHoldValuePkr)} in active holds
          </div>
        </div>

        <div className="bh-card-shell bh-card-hover rounded-xl p-4">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            Outreach Supplied
          </div>
          <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
            {metrics.unitsSuppliedAlerts}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
            {metrics.fulfilledAlertsCount} closed · {metrics.activeAlertsCount} active alerts
          </div>
        </div>
      </section>

      {/* Charts Row 1: Two Interactive Donut Charts */}
      <section aria-label="Stock and Transaction Distribution Charts" className="grid lg:grid-cols-2 gap-5">
        <AdminDonutChart
          title="Transactions & Order Outcomes"
          subtitle="Live split across completed Buys, completed Swaps, active reservations, and closed orders"
          centerLabel="Total Orders"
          slices={transactionMixSlices}
        />

        <AdminDonutChart
          title="Inventory Health Across 8 Blood Types"
          subtitle={`Total estimated stock value: ${formatCurrencyPkr(metrics.totalInventoryValuationPkr)}`}
          centerLabel="Blood Types"
          slices={stockHealthSlices}
        />
      </section>

      {/* Chart Row 2: Grouped Bar Chart (Stock vs Active Demand by Blood Type) */}
      <BloodSupplyDemandBarChart
        data={supplyDemandData}
        title="Bank Inventory vs. Open Order & Alert Demand by Blood Type"
        subtitle="Compares your live available stock units against open Buy holds, Exchange swaps, and Urgent Alerts"
        stockLabel="Your Stock"
        demandLabel="Open Demand"
      />

      {/* Chart Row 3: 14-Day / 30-Day Activity & Transactions Line Chart */}
      <ActivityTrendLineChart
        days30={trendDays30}
        titlePrefix="Bank Transactions & Outreach Trends"
        subtitle="Daily completed transactions, newly placed Buy/Swap orders, and Urgent Community Alerts"
        seriesLabels={{
          donations: 'Completed Orders',
          requests: 'Urgent Alerts',
          orders: 'New Orders',
        }}
      />

      {/* Filterable Bank Transactions Ledger */}
      <section aria-label="Blood Bank Transactions Ledger" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
              Transactions Ledger (
              {ledgerSource === 'orders' ? filteredLedgerOrders.length : filteredDirectTrades.length})
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              Complete record of reservation orders, replacement swaps, and direct Buy &amp; Sell trades
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
              <button
                type="button"
                onClick={() => setLedgerSource('orders')}
                className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                  ledgerSource === 'orders'
                    ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                    : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                }`}
              >
                Orders ({incomingOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setLedgerSource('direct')}
                className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                  ledgerSource === 'direct'
                    ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                    : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                }`}
              >
                Counter Dispatch ({directTransactions.length})
              </button>
            </div>

            {ledgerSource === 'orders' && (
              <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'completed', label: 'Completed' },
                    { id: 'active', label: 'Active' },
                    { id: 'buy', label: 'Buy' },
                    { id: 'exchange', label: 'Swap' },
                    { id: 'closed', label: 'Closed' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLedgerFilter(opt.id)}
                    className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                      ledgerFilter === opt.id
                        ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                        : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            <div className="relative w-full sm:w-56">
              <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
                placeholder="Search code or name..."
                className="bh-input w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
              />
            </div>
          </div>
        </div>

        {ledgerSource === 'direct' ? (
          filteredDirectTrades.length === 0 ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-8 text-center space-y-3">
                <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
                  {directTransactions.length === 0
                    ? 'No counter dispatches recorded yet.'
                    : 'No counter dispatches match your search.'}
                </p>
                {onGoToDirectTrade && (
                  <button
                    type="button"
                    onClick={onGoToDirectTrade}
                    className="bh-btn-primary bh-btn-tactical min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg"
                  >
                    Open Counter Dispatch
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8]">
                        <th className="py-3 px-4 whitespace-nowrap">Receipt ID &amp; Code</th>
                        <th className="py-3 px-4 whitespace-nowrap">Direction</th>
                        <th className="py-3 px-4 whitespace-nowrap">Counterparty</th>
                        <th className="py-3 px-4 whitespace-nowrap">Blood &amp; Units</th>
                        <th className="py-3 px-4 whitespace-nowrap text-right">Settlement</th>
                        <th className="py-3 px-4 whitespace-nowrap text-right">Recorded</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] text-xs">
                      {filteredDirectTrades.map((tx) => {
                        const rowReceiptId =
                          tx.receiptId ||
                          getFallbackReceiptId(
                            tx.id,
                            tx.settlementType === 'exchange' ? 'swap' : tx.direction,
                            tx.createdAt
                          );
                        return (
                          <tr
                            key={tx.id}
                            className="hover:bg-[#F8FAFC]/80 dark:hover:bg-[#171C24]/70 transition-colors"
                          >
                            <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                              <div className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                {rowReceiptId}
                              </div>
                              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                                Code: {tx.txCode}
                              </div>
                            </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 font-semibold ${
                                tx.direction === 'sell'
                                  ? 'text-[#DC2626] dark:text-[#F87171]'
                                  : 'text-[#0F766E] dark:text-[#2DD4BF]'
                              }`}
                            >
                              {tx.direction === 'sell' ? (
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              ) : (
                                <ArrowDownLeft className="w-3.5 h-3.5" />
                              )}
                              <span>{tx.direction === 'sell' ? 'Sell' : 'Buy'}</span>
                            </span>
                          </td>
                          <td className="py-3 px-4 min-w-[170px]">
                            <div className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                              {tx.counterpartyName}
                            </div>
                            <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                              {tx.counterpartyType === 'blood_bank' ? 'Blood Bank' : 'Walk-In'}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] whitespace-nowrap">
                            {tx.bloodType} · {tx.units}u
                          </td>
                          <td className="py-3 px-4 font-mono-tabular text-right whitespace-nowrap text-[#0F172A] dark:text-[#F8FAFC]">
                            {tx.settlementType === 'cash'
                              ? formatCurrencyPkr(tx.totalPrice)
                              : `↔ ${tx.exchangeUnits}u ${tx.exchangeBloodType}`}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular text-right whitespace-nowrap text-[#64748B] dark:text-[#94A3B8]">
                            {formatTimeAgo(tx.createdAt)}
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )
        ) : filteredLedgerOrders.length === 0 ? (
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] p-8 text-center space-y-3">
              <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
                {incomingOrders.length === 0
                  ? 'No Buy or Exchange transactions recorded yet. Incoming reservations and swaps will chart and appear here automatically.'
                  : 'No transactions match your active filter.'}
              </p>
              <button
                type="button"
                onClick={onGoToOrders}
                className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg"
              >
                Open Incoming Orders
              </button>
            </div>
          </div>
        ) : (
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8]">
                      <th className="py-3 px-4 whitespace-nowrap">Code</th>
                      <th className="py-3 px-4 whitespace-nowrap">Type</th>
                      <th className="py-3 px-4 whitespace-nowrap">Requester / Donor</th>
                      <th className="py-3 px-4 whitespace-nowrap">Blood &amp; Units</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Amount / Swap</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Recorded</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] text-xs">
                    {filteredLedgerOrders.map((order) => {
                      const isCompleted = order.status === 'completed';
                      const isActive =
                        order.status === 'reserved' || order.status === 'pending_swap';

                      return (
                        <tr
                          key={order.id}
                          className="hover:bg-[#F8FAFC]/80 dark:hover:bg-[#171C24]/70 transition-colors"
                        >
                          <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                            <div className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                              {order.orderCode}
                            </div>
                            <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                              {order.receiptId ||
                                getFallbackReceiptId(
                                  order.id,
                                  order.orderType === 'buy' ? 'order' : 'swap',
                                  order.completedAt || order.createdAt
                                )}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#334155] dark:text-[#CBD5E1]">
                              {order.orderType === 'buy' ? (
                                <>
                                  <ShoppingBag className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                                  <span>Buy</span>
                                </>
                              ) : (
                                <>
                                  <ArrowLeftRight className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
                                  <span>Exchange</span>
                                </>
                              )}
                            </span>
                          </td>
                          <td className="py-3 px-4 min-w-[170px]">
                            <div className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                              {order.buyerName}
                            </div>
                            {order.orderType === 'exchange' && order.replacementDonorName && (
                              <div className="text-[11px] text-[#0F766E] dark:text-[#2DD4BF]">
                                Swap donor: {order.replacementDonorName} (
                                {order.replacementDonorBloodType})
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] whitespace-nowrap">
                            {order.bloodTypeRequested} · {order.units}u
                          </td>
                          <td className="py-3 px-4 font-mono-tabular text-right whitespace-nowrap text-[#0F172A] dark:text-[#F8FAFC]">
                            {order.orderType === 'buy'
                              ? formatCurrencyPkr(order.totalPrice)
                              : `+${order.units}u ${order.replacementDonorBloodType || ''}`}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular text-right whitespace-nowrap text-[#64748B] dark:text-[#94A3B8]">
                            {formatTimeAgo(order.updatedAt || order.createdAt)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {isCompleted ? (
                              <span className="inline-flex items-center gap-1 text-[#047857] dark:text-[#34D399] font-semibold">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Completed</span>
                              </span>
                            ) : isActive ? (
                              <span className="inline-flex items-center gap-1 text-[#B45309] dark:text-[#FBBF24] font-semibold">
                                <Clock className="w-3.5 h-3.5" />
                                <span>{order.orderType === 'buy' ? 'Reserved' : 'Pending Swap'}</span>
                              </span>
                            ) : (
                              <span
                                title={order.declineReason}
                                className="inline-flex items-center gap-1 text-[#64748B] dark:text-[#94A3B8] font-medium capitalize"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>{order.status}</span>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Closed Urgent Community Alerts History */}
      <section aria-label="Urgent Alerts Archive" className="space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
            Closed Urgent Alerts ({closedRequests.length})
          </h2>
        </div>

        {closedRequests.length === 0 ? (
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] p-6 text-center text-sm text-[#475569] dark:text-[#94A3B8]">
              No completed or cancelled urgent community alerts yet.
            </div>
          </div>
        ) : (
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
              {closedRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#F8FAFC]/70 dark:hover:bg-[#171C24]/60 transition-colors"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] text-white flex items-center justify-center font-display font-extrabold text-sm shrink-0">
                      {req.bloodTypeNeeded}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                        {req.hospitalName}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
                        <span>Alert {formatRequestCode(req)}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {getActualUnitsSupplied(req)}/{req.unitsRequired} units supplied
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Updated {formatTimeAgo(req.updatedAt)}</span>
                      </div>
                      <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                        {req.medicalReason}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {req.status === 'fulfilled' ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#047857] dark:text-[#34D399]">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Fulfilled</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                        <XCircle className="w-4 h-4" />
                        <span>Cancelled</span>
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
