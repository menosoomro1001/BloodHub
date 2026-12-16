import { Building2, Clock, LogOut, XCircle } from 'lucide-react';
import type { HospitalVerificationRequest } from '../types.ts';
import { BrandLogo } from './BrandLogo.tsx';
import { ThemeToggle } from '../utils/theme.tsx';

interface HospitalPendingApprovalViewProps {
  uid: string;
  email: string;
  request: HospitalVerificationRequest;
  onSignOut: () => void;
}

export function HospitalPendingApprovalView({
  email,
  request,
  onSignOut,
}: HospitalPendingApprovalViewProps) {
  const isRejected = request.status === 'rejected';

  return (
    <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex flex-col transition-colors duration-150">
      <header className="bg-white dark:bg-[#11151B] border-b border-[#DCE2EC] dark:border-[#232A35] px-6 py-4 flex items-center justify-between gap-8 transition-colors duration-150">
        <BrandLogo />
        <div className="flex items-center gap-2.5 shrink-0">
          <ThemeToggle />
          <button
            type="button"
            onClick={onSignOut}
            className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-xl w-full mx-auto px-6 py-12">
        <div className="bh-bezel">
          <div className="bh-card-shell rounded-[13px] overflow-hidden">
            <div className="px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-between gap-3">
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                  isRejected
                    ? 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]'
                    : 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]'
                }`}
              >
                {isRejected ? <XCircle className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                <span>{isRejected ? 'Application Declined' : 'Pending Admin Review'}</span>
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                Blood Bank Onboarding
              </span>
            </div>

            <div className="p-6 sm:p-8 space-y-6">
              <div className="flex items-start gap-3.5">
                <div
                  className={`w-11 h-11 rounded-lg border flex items-center justify-center shrink-0 transition-colors duration-200 ${
                    isRejected
                      ? 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]'
                      : 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]'
                  }`}
                >
                  {isRejected ? <XCircle className="w-5 h-5" /> : <Clock className="w-5 h-5" />}
                </div>
                <div>
                  <h1 className="text-xl sm:text-2xl font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    {isRejected
                      ? 'Blood Bank Application Declined'
                      : 'Blood Bank Account Pending Approval'}
                  </h1>
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1 leading-relaxed">
                    {isRejected
                      ? `An administrator declined the blood bank account request for ${request.hospitalName}. Rejected blood bank accounts cannot be verified or activated.`
                      : 'Your application has been submitted to the administrator. Your blood bank inventory and ordering dashboard will activate once approved.'}
                  </p>
                </div>
              </div>

              <div className="bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] rounded-xl divide-y divide-[#E2E8F0] dark:divide-[#232A35] text-xs transition-colors duration-200">
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8] inline-flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5" /> Blood Bank Name
                  </span>
                  <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC] text-right">{request.hospitalName}</span>
                </div>
                {request.licenseNumber !== 'N/A' && (
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">License / Reg #</span>
                    <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      {request.licenseNumber}
                    </span>
                  </div>
                )}
                {request.city !== 'Not specified' && (
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">City</span>
                    <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC]">{request.city}</span>
                  </div>
                )}
                {request.hospitalLocationAddress && (
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Location</span>
                    <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC] text-right">
                      {request.hospitalLocationAddress}
                    </span>
                  </div>
                )}
                {request.applicantName && (
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Coordinator</span>
                    <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC]">{request.applicantName}</span>
                  </div>
                )}
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">Account Email</span>
                  <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC] break-all text-right">
                    {email || request.applicantEmail || '—'}
                  </span>
                </div>
                {request.phoneNumber && (
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Blood Bank Phone</span>
                    <span className="font-mono-tabular text-[#0F172A] dark:text-[#F8FAFC]">{request.phoneNumber}</span>
                  </div>
                )}
              </div>

              {!isRejected && (
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                  You can leave this page open or sign back in later. Once approved by the administrator, your verified blood bank console will activate automatically.
                </p>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
