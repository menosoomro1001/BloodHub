import { useEffect } from 'react';
import {
  Activity,
  Building2,
  CheckCircle2,
  ChevronRight,
  Clock,
  HeartHandshake,
  LogOut,
  Navigation,
  Phone,
  ShieldCheck,
  ShoppingBag,
  User as UserIcon,
  X,
  XCircle,
} from 'lucide-react';
import {
  getDisplayRoleLabel,
  isBloodBankRole,
  type BloodOrder,
  type BloodRequest,
  type DonorCooldown,
  type DonorPledgeMirror,
  type UserProfile,
} from '../types.ts';
import {
  formatMatchCode,
  formatTimeAgo,
  getActualUnitsSupplied,
  getCooldownDaysRemaining,
} from '../utils/bloodCompatibility.ts';

interface AccountSidebarProps {
  profile: UserProfile;
  email: string;
  isVerifiedHospital: boolean;
  canAccessDonorFeatures: boolean;
  cooldown: DonorCooldown | null;
  pledges: DonorPledgeMirror[];
  closedPledgeRequestIds?: Set<string>;
  myRequests: BloodRequest[];
  myOrders?: BloodOrder[];
  activeTab: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectTab: (tab: 'activity' | 'profile') => void;
  onSignOut: () => void;
}

export function AccountSidebar({
  profile,
  email,
  isVerifiedHospital,
  canAccessDonorFeatures,
  cooldown,
  pledges,
  closedPledgeRequestIds,
  myRequests,
  myOrders = [],
  activeTab,
  mobileOpen,
  onCloseMobile,
  onSelectTab,
  onSignOut,
}: AccountSidebarProps) {
  const isBloodBank = isBloodBankRole(profile.role);
  const sortedPledges = [...pledges].sort(
    (a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0)
  );
  const recentPledges = sortedPledges.slice(0, 3);
  const closedRequests = [...myRequests]
    .filter((req) => req.status === 'fulfilled' || req.status === 'cancelled')
    .sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0));
  const recentClosedRequests = closedRequests.slice(0, 3);
  const activeAlertCount = myRequests.filter(
    (req) => req.status === 'active' && req.unitsRemaining > 0
  ).length;
  const completedAlertCount = closedRequests.filter((req) => req.status === 'fulfilled').length;

  const activeOrdersCount = myOrders.filter(
    (o) => o.status === 'reserved' || o.status === 'pending_swap'
  ).length;
  const completedOrdersCount = myOrders.filter((o) => o.status === 'completed').length;

  const cooldownDays = getCooldownDaysRemaining(cooldown?.cooldownUntil);
  const recoveryPct =
    cooldownDays > 0
      ? Math.max(4, Math.min(100, Math.round(((90 - cooldownDays) / 90) * 100)))
      : 100;
  const activePledgeCount = sortedPledges.filter(
    (p) =>
      (p.status === 'pledged' || p.status === 'on_the_way') &&
      !(closedPledgeRequestIds?.has(p.requestId))
  ).length;
  const completedDonationsCount = sortedPledges.filter((p) => p.status === 'completed').length;
  const unitsSuppliedCount = myRequests.reduce(
    (sum, req) => sum + getActualUnitsSupplied(req),
    0
  );

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-[#11151B] text-[#0F172A] dark:text-[#F8FAFC] transition-colors duration-250">
      {/* Drawer Header */}
      <div className="flex items-center justify-between px-5 h-16 bg-[#F8FAFC] dark:bg-[#0F131A] border-b border-[#E2E8F0] dark:border-[#232A35] shrink-0">
        <span className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] font-display">Profile &amp; Activity</span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close sidebar"
          className="bh-btn-primary min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-transparent hover:border-[#CBD5E1] dark:hover:border-[#343E4E] text-[#64748B] dark:text-[#94A3B8] hover:bg-white dark:hover:bg-[#1B212A] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Profile Summary Section */}
      <section className="p-5 border-b border-[#E2E8F0] dark:border-[#232A35] space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate">
              {isBloodBank
                ? profile.hospitalName?.trim() || profile.fullName
                : profile.fullName}
            </h2>
            <p className="text-xs text-[#475569] dark:text-[#94A3B8] mt-0.5 truncate">
              {getDisplayRoleLabel(profile.role)}
              {!isBloodBank ? ' · Donor, Requester & Orders' : ''}
            </p>
            {isVerifiedHospital && (
              <div className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF] mt-1.5">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Verified Blood Bank</span>
              </div>
            )}
          </div>

          {isBloodBank ? (
            <div
              title="Verified Blood Bank Account"
              className="w-11 h-11 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] shadow-xs flex items-center justify-center shrink-0 transition-colors duration-250"
            >
              <Building2 className="w-5 h-5" />
            </div>
          ) : (
            <div
              title={`Blood Type ${profile.bloodType}`}
              className="w-11 h-11 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] shadow-[0_2px_6px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.2)] text-white flex items-center justify-center font-display font-extrabold text-sm shrink-0 transition-colors duration-250"
            >
              {profile.bloodType}
            </div>
          )}
        </div>

        <div className="space-y-1 text-xs text-[#475569] dark:text-[#94A3B8]">
          <div className="truncate">{email}</div>
          <div className="inline-flex items-center gap-1.5 font-mono-tabular">
            <Phone className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
            <span>{profile.phoneNumber}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            onSelectTab('profile');
            onCloseMobile();
          }}
          className={`bh-btn-primary w-full min-h-[38px] px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center justify-between whitespace-nowrap ${
            activeTab === 'profile'
              ? 'bh-btn-tactical'
              : 'bh-btn-neutral'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <UserIcon className="w-3.5 h-3.5 shrink-0" />
            <span>Edit Profile Settings</span>
          </span>
          <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
        </button>
      </section>

      {/* Activity Section */}
      <section className="flex-1 overflow-y-auto p-5 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
            {canAccessDonorFeatures ? 'Activity & Orders' : 'Blood Bank Activity'}
          </h2>
          <button
            type="button"
            onClick={() => {
              onSelectTab('activity');
              onCloseMobile();
            }}
            className="text-xs font-semibold text-[#B91C1C] dark:text-[#F87171] hover:underline whitespace-nowrap shrink-0 transition-colors"
          >
            {activeTab === 'activity' ? 'Viewing All' : 'Full History'}
          </button>
        </div>

        {/* Compact Stats Grid */}
        <div className="grid grid-cols-2 gap-2">
          {canAccessDonorFeatures ? (
            <>
              <div className="p-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2B3340] bg-[#F8FAFC] dark:bg-[#1B212A] transition-colors duration-250">
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Donations</div>
                <div className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular">
                  {completedDonationsCount}
                </div>
              </div>
              <div className="p-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2B3340] bg-[#F8FAFC] dark:bg-[#1B212A] transition-colors duration-250">
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Bank Orders</div>
                <div className="text-base font-bold text-[#DC2626] dark:text-[#F87171] font-mono-tabular">
                  {myOrders.length}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="p-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2B3340] bg-[#F8FAFC] dark:bg-[#1B212A] transition-colors duration-250">
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Orders Done</div>
                <div className="text-base font-bold text-[#0F766E] dark:text-[#2DD4BF] font-mono-tabular">
                  {completedOrdersCount}
                </div>
              </div>
              <div className="p-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2B3340] bg-[#F8FAFC] dark:bg-[#1B212A] transition-colors duration-250">
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Units Sup.</div>
                <div className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular">
                  {unitsSuppliedCount}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Active Blood Bank Orders quick chip */}
        {myOrders.length > 0 && (
          <div className="p-3 rounded-lg border border-[#E2E8F0] dark:border-[#2B3340] bg-[#F8FAFC] dark:bg-[#0D1117] flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#475569] dark:text-[#94A3B8]">
              <ShoppingBag className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
              <span>{isBloodBank ? 'Bank Queue' : 'Buy / Swap'}</span>
            </span>
            <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
              {activeOrdersCount} active · {completedOrdersCount} done
            </span>
          </div>
        )}

        {/* Donor Eligibility & Pledges */}
        {canAccessDonorFeatures && (
          <div className="space-y-3">
            <div className="py-3 border-y border-slate-100 dark:border-[#232A35] space-y-2">
              <div className="flex items-start gap-2.5">
                <HeartHandshake
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    cooldownDays > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-[#F8FAFC] font-mono-tabular">
                    {cooldownDays > 0
                      ? `Recovery · ${cooldownDays} day${cooldownDays === 1 ? '' : 's'} left`
                      : 'Eligible to save a life today'}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">
                    {cooldownDays > 0 && cooldown
                      ? `Eligible again ${cooldown.cooldownUntil.toDate().toLocaleDateString()}`
                      : `${activePledgeCount} active · ${sortedPledges.length} total`}
                  </p>
                </div>
              </div>
              {cooldownDays > 0 && (
                <div className="w-full h-1.5 bg-slate-100 dark:bg-[#0D1117] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-amber-500 rounded-full"
                    style={{ width: `${recoveryPct}%` }}
                  />
                </div>
              )}
            </div>

            {recentPledges.length > 0 && (
              <div className="divide-y divide-slate-100 dark:divide-[#232A35]">
                {recentPledges.map((item) => {
                  const matchCode = formatMatchCode(item.matchCode, item.donorId);
                  return (
                    <div key={item.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-[#F8FAFC] truncate">
                          {item.hospitalName}
                        </span>
                        <span className="text-xs font-bold text-[#DC2626] dark:text-[#F87171] shrink-0">
                          {item.bloodTypeNeeded}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-[#94A3B8]">
                        <span className="inline-flex items-center gap-1 font-medium truncate">
                          {item.status === 'completed' && (
                            <>
                              <CheckCircle2 className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
                              <span className="text-emerald-700 dark:text-emerald-400">Donated · {matchCode}</span>
                            </>
                          )}
                          {(item.status === 'on_the_way' || item.status === 'pledged') &&
                            closedPledgeRequestIds?.has(item.requestId) && (
                            <>
                              <XCircle className="w-3 h-3 text-slate-400 dark:text-[#94A3B8] shrink-0" />
                              <span>Alert closed</span>
                            </>
                          )}
                          {item.status === 'on_the_way' && !closedPledgeRequestIds?.has(item.requestId) && (
                            <>
                              <Navigation className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
                              <span className="text-emerald-700 dark:text-emerald-400 font-mono-tabular">
                                En route{item.etaMinutes ? ` ${item.etaMinutes}m` : ''} · {matchCode}
                              </span>
                            </>
                          )}
                          {item.status === 'pledged' && !closedPledgeRequestIds?.has(item.requestId) && (
                            <>
                              <Clock className="w-3 h-3 text-[#DC2626] dark:text-[#F87171] shrink-0" />
                              <span className="text-[#DC2626] dark:text-[#F87171] font-mono-tabular">
                                Pledged · {matchCode}
                              </span>
                            </>
                          )}
                          {item.status === 'cancelled' && (
                            <>
                              <XCircle className="w-3 h-3 text-slate-400 dark:text-[#94A3B8] shrink-0" />
                              <span>Withdrawn</span>
                            </>
                          )}
                          {item.status === 'declined' && (
                            <>
                              <XCircle className="w-3 h-3 text-[#DC2626] dark:text-[#F87171] shrink-0" />
                              <span className="text-[#DC2626] dark:text-[#F87171]">Declined</span>
                            </>
                          )}
                        </span>
                        <span className="font-mono-tabular shrink-0">
                          {formatTimeAgo(item.updatedAt)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Completed / Closed Request Archive */}
        <div className="space-y-2.5 pt-1 border-t border-slate-100 dark:border-[#232A35]">
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-[#94A3B8] font-mono-tabular pt-2">
            <span>Community alerts</span>
            <span className="font-semibold text-slate-900 dark:text-[#F8FAFC]">
              {completedAlertCount} completed · {activeAlertCount} active
            </span>
          </div>

          {recentClosedRequests.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-[#94A3B8] leading-relaxed">
              No completed blood alerts yet. Completed alerts automatically close on the radar and appear here.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#232A35]">
              {recentClosedRequests.map((req) => (
                <div key={req.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-[#F8FAFC] truncate">
                      {req.hospitalName}
                    </span>
                    <span className="text-xs font-bold text-[#DC2626] dark:text-[#F87171] shrink-0">
                      {req.bloodTypeNeeded}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-[#94A3B8]">
                    <span className="inline-flex items-center gap-1 font-medium">
                      {req.status === 'fulfilled' ? (
                        <>
                          <CheckCircle2 className="w-3 h-3 text-emerald-700 dark:text-emerald-400" />
                          <span className="text-emerald-700 dark:text-emerald-400">Completed</span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-3 h-3 text-slate-400 dark:text-[#94A3B8]" />
                          <span>Cancelled</span>
                        </>
                      )}
                    </span>
                    <span className="font-mono-tabular shrink-0">
                      {formatTimeAgo(req.updatedAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            onSelectTab('activity');
            onCloseMobile();
          }}
          className={`bh-btn-primary w-full min-h-[38px] px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center justify-between whitespace-nowrap ${
            activeTab === 'activity'
              ? 'bh-btn-tactical'
              : 'bh-btn-neutral'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <Activity className="w-3.5 h-3.5 shrink-0" />
            <span>{canAccessDonorFeatures ? 'Open My Activity' : 'Open Activity & Analytics'}</span>
          </span>
          <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
        </button>
      </section>

      {/* Sidebar Footer */}
      <div className="p-4 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] shrink-0">
        <button
          type="button"
          onClick={() => {
            onCloseMobile();
            onSignOut();
          }}
          className="bh-btn-primary bh-btn-neutral w-full min-h-[38px] px-3.5 py-2 rounded-lg text-xs font-semibold text-[#DC2626] dark:text-[#F87171] hover:border-[#94A3B8] dark:hover:border-[#404C5E] flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5 shrink-0" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div
      aria-hidden={!mobileOpen}
      className={`fixed inset-0 z-50 flex transition-[visibility] duration-250 ${
        mobileOpen ? 'visible pointer-events-auto' : 'invisible pointer-events-none'
      }`}
    >
      <div
        onClick={onCloseMobile}
        className={`fixed inset-0 cursor-pointer bg-[#0F172A]/50 dark:bg-black/75 transition-opacity duration-150 ease-out ${
          mobileOpen ? 'opacity-100' : 'opacity-0'
        }`}
        aria-hidden="true"
      />
      <aside
        aria-label="Profile and Activity Sidebar"
        className={`relative z-10 w-80 max-w-[85vw] h-full bg-white dark:bg-[#11151B] border-r border-[#E2E8F0] dark:border-[#232A35] shadow-xl transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {sidebarContent}
      </aside>
    </div>
  );
}
