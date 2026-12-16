import { Building2, HeartHandshake, LogOut, ShieldCheck } from 'lucide-react';
import { isBloodBankRole, type UserProfile } from '../types.ts';
import { getCompatibleDonorsFor } from '../utils/bloodCompatibility.ts';
import { ProfileForm } from './ProfileForm.tsx';

interface ProfileViewProps {
  profile: UserProfile;
  email: string;
  isVerifiedHospital: boolean;
  hasActivePledge: boolean;
  cooldownDaysRemaining?: number;
  onSignOut: () => void;
}

export function ProfileView({
  profile,
  email,
  isVerifiedHospital,
  hasActivePledge,
  cooldownDaysRemaining = 0,
  onSignOut,
}: ProfileViewProps) {
  const isBloodBank = isBloodBankRole(profile.role);
  const compatibleList = getCompatibleDonorsFor(profile.bloodType).join(', ');

  const userInitials = (profile.fullName || email || 'B')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="max-w-6xl mx-auto space-y-6 overflow-x-hidden">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] transition-colors duration-250">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
            Account &amp; Profile
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            Manage your donor details and check your donation readiness.
          </p>
        </div>
        {isVerifiedHospital && (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md border text-xs font-semibold bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399] shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" />
            Verified Blood Bank
          </span>
        )}
      </div>

      {/* 12-Column Responsive Split Layout */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Live Donor Readiness Card + Active Session & Sign Out */}
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-2xl p-[3px] border bg-[#E6EAF0] dark:bg-[#191F27] border-[#CFD7E2] dark:border-[#2B3340] shadow-[0_2px_4px_rgba(15,23,42,0.05),0_10px_22px_-8px_rgba(15,23,42,0.09)]">
            <div className="rounded-[13px] bg-[#FFFFFF] dark:bg-[#11151B] border border-[#DCE2EC] dark:border-[#232A35] overflow-hidden flex items-stretch">
              {/* Emerald/Amber Accent Spine */}
              <div
                className={`w-7 shrink-0 flex items-center justify-center relative select-none text-white ${
                  cooldownDaysRemaining > 0
                    ? 'bg-gradient-to-b from-[#F59E0B] via-[#D97706] to-[#B45309]'
                    : 'bg-gradient-to-b from-[#10B981] via-[#059669] to-[#047857]'
                }`}
              >
                <span className="-rotate-90 whitespace-nowrap inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.16em]">
                  <HeartHandshake className="w-3 h-3 shrink-0" />
                  <span>READINESS CARD</span>
                </span>
              </div>

              <div className="min-w-0 flex-1 p-5 sm:p-6 space-y-5">
                <div className="flex items-center gap-4">
                  <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#DC2626] to-[#991B1B] text-white font-display font-bold text-lg flex items-center justify-center shadow-md shrink-0">
                    {isBloodBank ? <Building2 className="w-6 h-6" /> : userInitials}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                      {isBloodBank ? profile.hospitalName?.trim() || profile.fullName : profile.fullName}
                    </h2>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate mt-0.5">
                      {email}
                    </p>
                  </div>
                </div>

                {/* Status & Blood Badge */}
                <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                      Blood Group
                    </span>
                    <span className="px-2.5 py-0.5 rounded-lg text-sm font-display font-extrabold bg-gradient-to-br from-[#EF4444] to-[#DC2626] text-white shadow-xs">
                      {profile.bloodType}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                      Donation Status
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold ${
                        cooldownDaysRemaining > 0
                          ? 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                          : 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          cooldownDaysRemaining > 0 ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                      />
                      <span>
                        {cooldownDaysRemaining > 0
                          ? `Recovery Active (${cooldownDaysRemaining}d left)`
                          : 'Ready to Donate Today'}
                      </span>
                    </span>
                  </div>
                </div>

                {/* Who You Can Help */}
                <div className="space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8]">
                    Who You Can Help
                  </div>
                  <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] font-mono-tabular text-xs font-bold text-[#0F172A] dark:text-[#F8FAFC] tracking-wide">
                    {compatibleList}
                  </div>
                  <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                    As an {profile.bloodType} donor, you can safely donate whole blood or red blood cells to patients with these compatible blood types.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Account Session & Sign Out Card */}
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-bold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8]">
                  Active Session
                </div>
                <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                  {email}
                </div>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  Signed in securely via Firebase Authentication.
                </p>
              </div>

              <button
                type="button"
                onClick={onSignOut}
                className="bh-btn-primary bh-btn-neutral min-h-[44px] px-5 py-2.5 text-xs font-semibold rounded-lg text-[#DC2626] dark:text-[#F87171] inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
              >
                <LogOut className="w-4 h-4 shrink-0" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Personal / Blood Bank Details Form */}
        <div className="lg:col-span-7">
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="px-5 sm:px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
                <h2 className="text-base sm:text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  {isBloodBank ? 'Blood Bank Details' : 'Personal Details'}
                </h2>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                  Update your name, contact phone, or blood group.
                </p>
              </div>
              <div className="p-5 sm:p-6">
                <ProfileForm
                  uid={profile.uid}
                  existingProfile={profile}
                  hasActivePledge={hasActivePledge}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
