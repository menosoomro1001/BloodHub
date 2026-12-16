import { useState } from 'react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import {
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Droplet,
  Eye,
  FileText,
  HeartHandshake,
  MapPin,
  Navigation,
  Phone,
  ShoppingBag,
  Tag,
  XCircle,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { BloodOrder, BloodRequest, DonorCooldown, DonorPledgeMirror } from '../types.ts';
import {
  formatCurrencyPkr,
  formatMatchCode,
  formatRequestCode,
  formatScheduledDateTime,
  formatTimeAgo,
  getActualUnitsSupplied,
  getCooldownDaysRemaining,
} from '../utils/bloodCompatibility.ts';
import { AnimatedModal } from './AnimatedModal.tsx';
import { BloodOrderReceiptContent } from './BloodOrderReceiptModal.tsx';
import {
  ReservationCountdownBadge,
  ReservationStatusPill,
  useReservationExpired,
} from './ReservationCountdownBadge.tsx';

function OrderCancelButton({
  order,
  busy,
  onCancel,
}: {
  order: BloodOrder;
  busy: boolean;
  onCancel: (order: BloodOrder) => void;
}) {
  const isExpired = useReservationExpired(
    order.expiresAt,
    order.orderType === 'buy' && order.status === 'reserved'
  );
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => onCancel(order)}
      className="bh-btn-primary bh-btn-crimson min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
    >
      {busy ? 'Updating...' : isExpired ? 'Clear Expired Hold' : 'Cancel Order'}
    </button>
  );
}

interface MyActivityViewProps {
  canAccessDonorFeatures: boolean;
  pledges: DonorPledgeMirror[];
  closedPledgeRequestIds?: Set<string>;
  cooldown: DonorCooldown | null;
  myRequests: BloodRequest[];
  myOrders?: BloodOrder[];
  onGoToRadar: () => void;
  onGoToRequest: () => void;
  onGoToBloodBanks?: () => void;
}

export function MyActivityView({
  canAccessDonorFeatures,
  pledges,
  closedPledgeRequestIds,
  cooldown,
  myRequests,
  myOrders = [],
  onGoToRadar,
  onGoToRequest,
  onGoToBloodBanks,
}: MyActivityViewProps) {
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [orderActionError, setOrderActionError] = useState('');
  const [receiptOrder, setReceiptOrder] = useState<BloodOrder | null>(null);

  const sortedPledges = [...pledges].sort(
    (a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0)
  );
  const sortedOrders = [...myOrders].sort(
    (a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0)
  );
  const closedRequests = [...myRequests]
    .filter((req) => req.status === 'fulfilled' || req.status === 'cancelled')
    .sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0));

  const cooldownDays = getCooldownDaysRemaining(cooldown?.cooldownUntil);
  const recoveryPct =
    cooldownDays > 0 ? Math.max(4, Math.min(100, Math.round(((90 - cooldownDays) / 90) * 100))) : 100;

  const completedDonations = sortedPledges.filter((p) => p.status === 'completed').length;
  const activeResponses = sortedPledges.filter(
    (p) =>
      (p.status === 'pledged' || p.status === 'on_the_way') &&
      !(closedPledgeRequestIds?.has(p.requestId))
  ).length;
  const fulfilledRequests = myRequests.filter((r) => r.status === 'fulfilled').length;
  const unitsSupplied = myRequests.reduce(
    (sum, r) => sum + getActualUnitsSupplied(r),
    0
  );
  const activeAlertsNow = myRequests.filter(
    (r) => r.status === 'active' && r.unitsRemaining > 0
  ).length;
  const activeOrdersCount = sortedOrders.filter(
    (o) => o.status === 'reserved' || o.status === 'pending_swap'
  ).length;
  const completedOrdersCount = sortedOrders.filter((o) => o.status === 'completed').length;

  const handleCancelOrder = async (order: BloodOrder) => {
    setBusyOrderId(order.id);
    setOrderActionError('');
    try {
      const expiresAtMs = order.expiresAt?.toMillis();
      const shouldExpire =
        order.orderType === 'buy' &&
        order.status === 'reserved' &&
        typeof expiresAtMs === 'number' &&
        expiresAtMs <= Date.now();
      await updateDoc(doc(db, 'blood_orders', order.id), {
        status: shouldExpire ? 'expired' : 'cancelled',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      setOrderActionError(
        err instanceof Error ? `Could not update order: ${err.message}` : 'Could not update order.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_orders/${order.id}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyOrderId(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-7">
      <div className="pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] flex flex-wrap items-end justify-between gap-4 transition-colors duration-200">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
            {canAccessDonorFeatures ? 'My Activity, Orders & Impact' : 'Blood Bank Archive & Stats'}
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            {canAccessDonorFeatures
              ? 'Track your Blood Bank reservations and swaps, donation Match IDs, and closed community requests.'
              : 'Track your completed urgent alerts, fulfilled units, and historical outreach.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canAccessDonorFeatures && onGoToBloodBanks && (
            <button
              type="button"
              onClick={onGoToBloodBanks}
              className="bh-btn-primary bh-btn-neutral min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap"
            >
              Browse Blood Banks
            </button>
          )}
          <button
            type="button"
            onClick={onGoToRequest}
            className="bh-btn-primary bh-btn-tactical min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap"
          >
            {canAccessDonorFeatures ? 'Request Blood' : 'Open Urgent Alerts'}
          </button>
        </div>
      </div>

      {/* Real-Data Impact & Coordination Stats Strip */}
      <section aria-label="Activity Statistics" className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {canAccessDonorFeatures ? (
          <>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Completed Donations
              </div>
              <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
                {completedDonations}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Verified hand-offs
              </div>
            </div>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Blood Bank Orders
              </div>
              <div className="text-2xl font-extrabold text-[#DC2626] dark:text-[#F87171] font-mono-tabular mt-1.5">
                {sortedOrders.length}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
                {activeOrdersCount} active · {completedOrdersCount} done
              </div>
            </div>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Active Pledges
              </div>
              <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
                {activeResponses}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Pledged or en route now
              </div>
            </div>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Requests Fulfilled
              </div>
              <div className="text-2xl font-extrabold text-[#047857] dark:text-[#34D399] font-mono-tabular mt-1.5">
                {fulfilledRequests}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
                {unitsSupplied} unit{unitsSupplied === 1 ? '' : 's'} supplied
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Alerts Broadcast
              </div>
              <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
                {myRequests.length}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Urgent community pings
              </div>
            </div>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Alerts Fulfilled
              </div>
              <div className="text-2xl font-extrabold text-[#047857] dark:text-[#34D399] font-mono-tabular mt-1.5">
                {fulfilledRequests}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Closed with donations
              </div>
            </div>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Units Supplied
              </div>
              <div className="text-2xl font-extrabold text-[#DC2626] dark:text-[#F87171] font-mono-tabular mt-1.5">
                {unitsSupplied}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Collected across alerts
              </div>
            </div>
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Active Alerts Now
              </div>
              <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
                {activeAlertsNow}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Live on donor radar
              </div>
            </div>
          </>
        )}
      </section>

      {/* Personal Blood Bank Orders Section */}
      {canAccessDonorFeatures && (
        <section className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
              My Blood Bank Orders ({sortedOrders.length})
            </h2>
            {onGoToBloodBanks && (
              <button
                type="button"
                onClick={onGoToBloodBanks}
                className="text-xs font-semibold text-[#DC2626] dark:text-[#F87171] hover:underline whitespace-nowrap"
              >
                + Place Buy or Exchange Order
              </button>
            )}
          </div>

          {orderActionError && (
            <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
              {orderActionError}
            </div>
          )}

          {sortedOrders.length === 0 ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-8 text-center">
                <p className="text-sm text-[#475569] dark:text-[#94A3B8] mb-4">
                  No direct Blood Bank reservations or swap orders yet. Browse verified Blood Banks to buy reserved units (2-hour pickup hold) or initiate a donor replacement exchange.
                </p>
                {onGoToBloodBanks && (
                  <button
                    type="button"
                    onClick={onGoToBloodBanks}
                    className="bh-btn-primary bh-btn-crimson min-h-[42px] px-5 py-2 text-sm font-semibold rounded-lg"
                  >
                    Explore Blood Banks
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
                {sortedOrders.map((order) => {
                  const isBuyReservation =
                    order.orderType === 'buy' && order.status === 'reserved';
                  const canCancel =
                    order.status === 'reserved' || order.status === 'pending_swap';

                  return (
                    <div
                      key={order.id}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-[#F8FAFC]/70 dark:hover:bg-[#171C24]/60 transition-colors duration-150"
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        <div className="w-10 h-10 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] shadow-[0_2px_6px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.2)] text-white flex items-center justify-center font-display font-extrabold text-sm shrink-0">
                          {order.bloodTypeRequested}
                        </div>
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                              {order.bloodBankName}
                            </span>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-[11px] font-semibold text-[#334155] dark:text-[#CBD5E1]">
                              {order.orderType === 'buy' ? (
                                <>
                                  <ShoppingBag className="w-3 h-3 text-[#DC2626] dark:text-[#F87171]" />
                                  <span>Buy · Pickup {order.orderCode}</span>
                                </>
                              ) : (
                                <>
                                  <ArrowLeftRight className="w-3 h-3 text-[#0F766E] dark:text-[#2DD4BF]" />
                                  <span>Exchange · Swap {order.orderCode}</span>
                                </>
                              )}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono-tabular">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] font-semibold">
                              <Droplet className="w-3 h-3 text-[#DC2626] dark:text-[#F87171]" />
                              {order.units} unit{order.units === 1 ? '' : 's'}
                            </span>
                            {order.orderType === 'buy' && typeof order.totalPrice === 'number' && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] font-semibold">
                                Pay in person: {formatCurrencyPkr(order.totalPrice)}
                              </span>
                            )}
                            {order.orderType === 'exchange' && order.replacementDonorName && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                                Replacement: {order.replacementDonorName} ({order.replacementDonorBloodType})
                              </span>
                            )}
                            {isBuyReservation && (
                              <ReservationCountdownBadge
                                expiresAt={order.expiresAt}
                                variant="activity"
                              />
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#475569] dark:text-[#94A3B8]">
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5 shrink-0" />
                              {order.bloodBankAddress}
                            </span>
                            <a
                              href={`tel:${order.bloodBankPhone}`}
                              className="inline-flex items-center gap-1 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171]"
                            >
                              <Phone className="w-3.5 h-3.5 shrink-0" />
                              {order.bloodBankPhone}
                            </a>
                          </div>

                          {(order.crossMatchConfirmed || order.doctorSlipNote) && (
                            <div className="inline-flex items-center gap-1.5 text-[11px] text-[#475569] dark:text-[#94A3B8]">
                              <FileText className="w-3.5 h-3.5 shrink-0 text-[#0F766E] dark:text-[#2DD4BF]" />
                              <span>
                                {order.crossMatchConfirmed ? 'Cross-match/slip confirmed' : 'Note'}
                                {order.doctorSlipNote ? ` · ${order.doctorSlipNote}` : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-col sm:items-end gap-2 shrink-0">
                        {order.status === 'reserved' && (
                          <ReservationStatusPill expiresAt={order.expiresAt} />
                        )}
                        {order.status === 'pending_swap' && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#D97706] border border-[#B45309] text-xs font-semibold text-white">
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                            Pending Swap Verification
                          </span>
                        )}
                        {order.status === 'completed' && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Completed
                          </span>
                        )}
                        {order.status === 'declined' && (
                          <span
                            title={order.declineReason}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-xs font-semibold text-[#DC2626] dark:text-[#F87171]"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Declined{order.declineReason ? ` · ${order.declineReason}` : ''}
                          </span>
                        )}
                        {(order.status === 'expired' || order.status === 'cancelled') && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#DCE2EC] dark:border-[#2B3340] text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            <XCircle className="w-3.5 h-3.5" />
                            {order.status === 'expired' ? 'Expired' : 'Cancelled'}
                          </span>
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setReceiptOrder(order)}
                            className="bh-btn-primary bh-btn-tactical min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View</span>
                          </button>
                          {canCancel && (
                            <OrderCancelButton
                              order={order}
                              busy={busyOrderId === order.id}
                              onCancel={(target) => void handleCancelOrder(target)}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Completed & Closed Blood Requests Archive */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
            Completed &amp; Closed Blood Requests ({closedRequests.length})
          </h2>
        </div>

        {closedRequests.length === 0 ? (
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] p-8 text-center">
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] mb-4">
                No completed or cancelled blood requests yet. Once you click &ldquo;Completed&rdquo; on an active alert, it closes on the radar and moves here.
              </p>
              <button
                type="button"
                onClick={onGoToRequest}
                className="bh-btn-primary bh-btn-crimson min-h-[42px] px-5 py-2 text-sm font-semibold rounded-lg"
              >
                Manage Blood Requests
              </button>
            </div>
          </div>
        ) : (
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
              {closedRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 hover:bg-[#F8FAFC]/70 dark:hover:bg-[#171C24]/60 transition-colors duration-150"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] shadow-[0_2px_6px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.2)] text-white flex items-center justify-center font-display font-extrabold text-sm shrink-0">
                      {req.bloodTypeNeeded}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] break-words">
                        {req.hospitalName}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                          <Tag className="w-3 h-3 text-[#64748B] dark:text-[#94A3B8]" />
                          Ref {formatRequestCode(req)}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular text-[#334155] dark:text-[#CBD5E1]">
                          <Droplet className="w-3 h-3 text-[#64748B] dark:text-[#94A3B8]" />
                          {req.unitsRequired} unit{req.unitsRequired === 1 ? '' : 's'}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                          <Clock className="w-3 h-3" />
                          Closed {formatTimeAgo(req.updatedAt)}
                        </span>
                      </div>
                      <p className="inline-flex items-center gap-1.5 text-xs text-[#475569] dark:text-[#94A3B8] mt-2">
                        <MapPin className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
                        <span>{req.locationAddress}</span>
                      </p>
                      {req.urgencyLevel === 'Scheduled' && req.scheduledFor && (
                        <p className="text-xs text-[#334155] dark:text-[#CBD5E1] mt-1 font-mono-tabular">
                          Scheduled for: {formatScheduledDateTime(req.scheduledFor)}
                        </p>
                      )}
                      {req.patientName && (
                        <p className="text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mt-1">
                          Patient: <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">{req.patientName}</span>
                        </p>
                      )}
                      <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">{req.medicalReason}</p>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {req.status === 'fulfilled' ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Completed &amp; Terminated
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#DCE2EC] dark:border-[#2B3340] text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                        <XCircle className="w-3.5 h-3.5" />
                        Cancelled
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Donor Recovery & Pledge History */}
      {canAccessDonorFeatures && (
        <section className="space-y-6">
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3.5">
                    <div
                      className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 transition-colors duration-200 ${
                        cooldownDays > 0
                          ? 'bg-[#FFFBEB] dark:bg-[#2A2110] border-[#FDE68A] dark:border-[#5C4418] text-[#B45309] dark:text-[#FBBF24]'
                          : 'bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]'
                      }`}
                    >
                      <HeartHandshake className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                        {cooldownDays > 0
                          ? `90-Day Recovery Active (${cooldownDays} day${cooldownDays === 1 ? '' : 's'} remaining)`
                          : "You're eligible to save a life today"}
                      </h2>
                      <p className="text-xs text-[#475569] dark:text-[#94A3B8] mt-0.5 leading-relaxed">
                        {cooldownDays > 0 && cooldown
                          ? `Your own pledges resume on ${cooldown.cooldownUntil.toDate().toLocaleDateString()}. You can still view the live radar and share alerts.`
                          : activeResponses > 0
                            ? 'You currently have 1 active pledge in progress. Complete or withdraw it before pledging to another request.'
                            : 'No active recovery cooldown. You can hold one active pledge at a time on any compatible request nearby.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onGoToRadar}
                    className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap"
                  >
                    {cooldownDays > 0 ? 'Browse & Share Pings' : 'Browse Nearby Pings'}
                  </button>
                </div>

                {cooldownDays > 0 && (
                  <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                      <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">Recovery Progress</span>
                      <span>{90 - cooldownDays} / 90 days</span>
                    </div>
                    <div className="w-full h-2 bg-[#E2E8F0] dark:bg-[#1B212A] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#D97706] dark:bg-[#F59E0B] rounded-full"
                        style={{ width: `${recoveryPct}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-3.5">
            <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
              My Donor Pledges ({sortedPledges.length})
            </h2>
            {sortedPledges.length === 0 ? (
              <div className="bh-bezel">
                <div className="bh-card-shell rounded-[13px] p-8 text-center">
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8] mb-4">
                    You haven&rsquo;t pledged to a blood request yet. When you tap &ldquo;I Can Donate&rdquo; on a nearby ping, it will appear here.
                  </p>
                  <button
                    type="button"
                    onClick={onGoToRadar}
                    className="bh-btn-primary bh-btn-tactical min-h-[42px] px-5 py-2 text-sm font-semibold rounded-lg"
                  >
                    Open Donor Radar
                  </button>
                </div>
              </div>
            ) : (
              <div className="bh-bezel">
                <div className="bh-card-shell rounded-[13px] overflow-hidden divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
                  {sortedPledges.map((item) => {
                    const matchCode = formatMatchCode(item.matchCode, item.donorId);
                    return (
                      <div
                        key={item.id}
                        className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 hover:bg-[#F8FAFC]/70 dark:hover:bg-[#171C24]/60 transition-colors duration-150"
                      >
                        <div className="flex items-start gap-3.5 min-w-0">
                          <div className="w-10 h-10 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] shadow-[0_2px_6px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.2)] text-white flex items-center justify-center font-display font-extrabold text-sm shrink-0">
                            {item.bloodTypeNeeded}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] break-words">
                              {item.hospitalName}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                Match ID: {matchCode}
                              </span>
                              {item.alertCode && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular text-[#334155] dark:text-[#CBD5E1]">
                                  <Tag className="w-3 h-3 text-[#64748B] dark:text-[#94A3B8]" />
                                  Alert {item.alertCode}
                                </span>
                              )}
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                                <Clock className="w-3 h-3" />
                                Updated {formatTimeAgo(item.updatedAt)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0">
                          {item.status === 'completed' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399]">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Donation Completed
                            </span>
                          )}
                          {(item.status === 'on_the_way' || item.status === 'pledged') &&
                            closedPledgeRequestIds?.has(item.requestId) && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#DCE2EC] dark:border-[#2B3340] text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                              <XCircle className="w-3.5 h-3.5" />
                              Alert Closed
                            </span>
                          )}
                          {item.status === 'on_the_way' && !closedPledgeRequestIds?.has(item.requestId) && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399] font-mono-tabular">
                              <Navigation className="w-3.5 h-3.5" />
                              On the way{item.etaMinutes ? ` (~${item.etaMinutes} min)` : ''}
                            </span>
                          )}
                          {item.status === 'pledged' && !closedPledgeRequestIds?.has(item.requestId) && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-xs font-semibold text-[#DC2626] dark:text-[#F87171]">
                              <Clock className="w-3.5 h-3.5" />
                              Pledged — Contact Shared
                            </span>
                          )}
                          {item.status === 'cancelled' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#DCE2EC] dark:border-[#2B3340] text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                              <XCircle className="w-3.5 h-3.5" />
                              Withdrawn
                            </span>
                          )}
                          {item.status === 'declined' && (
                            <span
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-xs font-semibold text-[#DC2626] dark:text-[#F87171]"
                              title={item.declineReason || 'Declined by requester'}
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Declined by requester
                              {item.declineReason ? ` · ${item.declineReason}` : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      <AnimatedModal
        item={receiptOrder}
        variant="dialog"
        onClose={() => setReceiptOrder(null)}
        ariaLabelledBy="blood-order-modal-title"
      >
        {(activeOrder) => (
          <BloodOrderReceiptContent
            order={activeOrder}
            isVerifiedBank
            onClose={() => setReceiptOrder(null)}
          />
        )}
      </AnimatedModal>
    </div>
  );
}
