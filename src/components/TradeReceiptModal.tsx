import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Copy,
  Download,
  Phone,
  Receipt,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import type { BloodBankRecord, BloodBankTransaction, UserProfile } from '../types.ts';
import {
  downloadReceiptHtmlFile,
  formatCurrencyPkr,
  formatReceiptDateTime,
  getFallbackReceiptId,
} from '../utils/bloodCompatibility.ts';

interface TradeReceiptContentProps {
  tx: BloodBankTransaction;
  bankDoc: BloodBankRecord | null;
  profile: UserProfile;
  isVerifiedBank?: boolean;
  onClose: () => void;
  onOpenLedger?: () => void;
}

export function TradeReceiptContent({
  tx,
  bankDoc,
  profile,
  isVerifiedBank = true,
  onClose,
  onOpenLedger,
}: TradeReceiptContentProps) {
  const [copiedReceiptId, setCopiedReceiptId] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const isDonorIntake = tx.counterpartyType === 'walk_in_donor';
  const donorCategoryLabel =
    tx.donorCategory === 'replacement' ? 'Replacement Donor' : 'Voluntary Donor';
  const vitalsSummary =
    typeof tx.donorAge === 'number' &&
    typeof tx.donorWeightKg === 'number' &&
    typeof tx.donorHemoglobin === 'number'
      ? `Age: ${tx.donorAge} yrs · Weight: ${tx.donorWeightKg} kg · Hb: ${tx.donorHemoglobin} g/dL`
      : null;

  const receiptId =
    tx.receiptId ||
    getFallbackReceiptId(
      tx.id,
      isDonorIntake ? 'donor' : tx.settlementType === 'exchange' ? 'swap' : tx.direction,
      tx.createdAt
    );

  const bankName =
    bankDoc?.bankName || profile.hospitalName?.trim() || profile.fullName || 'Verified Blood Bank';
  const bankPhone = bankDoc?.phoneNumber || profile.phoneNumber || '';
  const bankAddress = bankDoc?.locationAddress || profile.hospitalLocationAddress || '';
  const issuedAtLabel = formatReceiptDateTime(tx.createdAt);

  useEffect(() => {
    setCopiedReceiptId(false);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [tx.id, receiptId]);

  const handleCopyReceiptId = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(receiptId);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = receiptId;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedReceiptId(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedReceiptId(false);
      }, 2000);
    } catch {
      // Ignore clipboard failures silently
    }
  };

  const handleDownloadReceipt = () => {
    if (isDonorIntake) {
      downloadReceiptHtmlFile({
        receiptId,
        referenceCode: tx.bagBatchId || tx.txCode,
        title: 'Voluntary Blood Donor Receipt',
        subtitle: 'Sindh Safe Blood Transfusion Act · Verified Donor Intake',
        statusLabel: 'Sample Collected - Verified (+1u Added to Stock)',
        issuedAt: issuedAtLabel,
        bankName,
        bankPhone,
        bankAddress,
        counterpartyLabel: 'Donor Name',
        counterpartyName: tx.counterpartyName,
        counterpartyPhone: tx.counterpartyPhone,
        bloodType: tx.bloodType,
        units: tx.units,
        settlementLabel: 'Donor Compensation',
        settlementValue: 'PKR 0 (Voluntary Unpaid Donation)',
        extraRows: [
          ['Donation Type', donorCategoryLabel],
          ...(tx.replacementPatientName
            ? [['Replacement For', tx.replacementPatientName] as [string, string]]
            : []),
          ...(tx.donorCnic ? [['CNIC Number', tx.donorCnic] as [string, string]] : []),
          ...(tx.bagBatchId ? [['Bag / Batch ID', tx.bagBatchId] as [string, string]] : []),
          ...(vitalsSummary ? [['Recorded Vitals', vitalsSummary] as [string, string]] : []),
          ['Screening Status', 'Sample Collected - Verified'],
        ],
        note: tx.note,
        complianceNote:
          'Thank you for your voluntary, unpaid blood donation under the Sindh Safe Blood Transfusion Act.',
      });
      return;
    }

    downloadReceiptHtmlFile({
      receiptId,
      referenceCode: tx.txCode,
      title: tx.direction === 'sell' ? 'SBTA Blood Issuance & Screening Receipt' : 'Counter Stock Intake Receipt',
      subtitle:
        tx.counterpartyType === 'blood_bank'
          ? 'Verified Inter-Bank Blood Dispatch'
          : 'SBTA-Compliant Clinical Issuance & Dispatch',
      statusLabel: 'Issued & Synced to Live Inventory',
      issuedAt: issuedAtLabel,
      bankName,
      bankPhone,
      bankAddress,
      counterpartyLabel:
        tx.counterpartyType === 'blood_bank'
          ? 'Partner Blood Bank'
          : tx.direction === 'sell'
            ? 'Patient / Recipient'
            : 'Walk-In Donor / Supplier',
      counterpartyName: tx.counterpartyName,
      counterpartyPhone: tx.counterpartyPhone,
      bloodType: tx.bloodType,
      units: tx.units,
      settlementLabel:
        tx.settlementType === 'cash' ? 'Total Screening Fee' : '1:1 Unit Exchange',
      settlementValue:
        tx.settlementType === 'cash'
          ? formatCurrencyPkr(tx.totalPrice)
          : `${tx.exchangeUnits ?? tx.units} unit${(tx.exchangeUnits ?? tx.units) === 1 ? '' : 's'} of ${tx.exchangeBloodType || tx.bloodType}`,
      unitPriceLabel:
        tx.settlementType === 'cash' && typeof tx.unitPrice === 'number'
          ? `${formatCurrencyPkr(tx.unitPrice)} / unit (screening & processing)`
          : undefined,
      note: tx.note,
      crossMatchConfirmed: tx.crossMatchConfirmed,
    });
  };

  const qrPayload = `${receiptId}|${tx.bagBatchId || tx.txCode}|${tx.direction.toUpperCase()}|${tx.bloodType}:${tx.units}`;

  return (
    <div className="w-full max-w-lg rounded-2xl shadow-2xl max-h-[90vh] overflow-y-auto">
      {/* Top Receipt Header */}
      <div className="rounded-t-2xl bg-white dark:bg-[#11151B] border-x border-t border-[#CBD5E1] dark:border-[#2B3340] p-5 sm:p-6 pb-4 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#F8FAFC] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
              {isDonorIntake ? (
                <ArrowDownLeft className="w-3.5 h-3.5 text-[#15803D] dark:text-[#4ADE80]" />
              ) : tx.settlementType === 'exchange' ? (
                <ArrowLeftRight className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
              ) : tx.direction === 'sell' ? (
                <ArrowUpRight className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
              ) : (
                <ArrowDownLeft className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
              )}
              <span>
                {isDonorIntake
                  ? `Voluntary Blood Donor Receipt · ${donorCategoryLabel}`
                  : `${tx.direction === 'sell' ? 'Clinical Issuance' : 'Counter Intake'} · ${
                      tx.counterpartyType === 'blood_bank' ? 'Partner Blood Bank' : 'Patient / Walk-In'
                    }`}
              </span>
            </div>

            <h2
              id="direct-tx-receipt-title"
              className="text-lg sm:text-xl font-bold text-[#0F172A] dark:text-[#F8FAFC] flex items-center gap-1.5 leading-snug"
            >
              <span className="truncate">{bankName}</span>
              {isVerifiedBank && (
                <ShieldCheck
                  className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0"
                  aria-label="Verified Blood Bank"
                />
              )}
            </h2>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
              {bankAddress && <span className="truncate max-w-full">{bankAddress}</span>}
              {bankPhone && (
                <span className="font-mono-tabular inline-flex items-center gap-1 shrink-0">
                  <Phone className="w-3 h-3" />
                  {bankPhone}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-3.5 py-2.5 rounded-xl bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] flex items-start gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="text-xs font-bold text-[#047857] dark:text-[#34D399]">
              {isDonorIntake
                ? 'Voluntary Blood Donor Receipt Issued'
                : 'Official Transaction Receipt Issued'}
            </div>
            <p className="text-[11px] leading-snug mt-0.5 text-[#065F46] dark:text-[#A7F3D0] font-mono-tabular">
              {isDonorIntake
                ? `Recorded ${issuedAtLabel} · Screening Status: Sample Collected - Verified`
                : `Recorded ${issuedAtLabel} · Live inventory synced atomically`}
            </p>
          </div>
        </div>
      </div>

      {/* Perforated Receipt Seam */}
      <div className="relative h-6 flex items-stretch select-none" aria-hidden="true">
        <span className="absolute top-0 left-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <span className="absolute bottom-0 left-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <span className="absolute top-0 right-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <span className="absolute bottom-0 right-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <div className="flex-1 bh-ticket-seam-left" />
        <div className="flex-1 bh-ticket-seam-right" />
        <div className="absolute inset-x-4 top-1/2 -translate-y-1/2 border-t border-dashed border-[#CBD5E1] dark:border-[#343E4E]" />
      </div>

      {/* Bottom Voucher Body */}
      <div className="rounded-b-2xl bg-white dark:bg-[#11151B] border-x border-b border-[#CBD5E1] dark:border-[#2B3340] p-5 sm:p-6 pt-3 sm:pt-4 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340]">
          <div className="space-y-1.5 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-[#0F766E] dark:text-[#2DD4BF]">
              <Receipt className="w-3.5 h-3.5" />
              <span>Unique Receipt ID</span>
            </div>
            <div className="text-lg sm:text-xl font-extrabold font-mono-tabular tracking-wider text-[#0F172A] dark:text-[#F8FAFC] select-all break-all">
              {receiptId}
            </div>
            <div className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
              {tx.bagBatchId ? (
                <>
                  Bag / Batch ID:{' '}
                  <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">{tx.bagBatchId}</span>
                </>
              ) : (
                <>
                  Desk Code: <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">{tx.txCode}</span>
                </>
              )}
            </div>
          </div>

          <div className="inline-flex items-center justify-center p-2 bg-white rounded-xl border border-[#CBD5E1] dark:border-[#343E4E] shrink-0 self-start sm:self-center">
            <QRCodeSVG
              value={qrPayload}
              size={88}
              level="M"
              bgColor="#FFFFFF"
              fgColor="#0F172A"
              title={`Receipt QR for ${receiptId}`}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] space-y-1">
            <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
              {isDonorIntake
                ? 'Blood Group Donated'
                : tx.direction === 'sell'
                  ? 'Blood Dispensed'
                  : 'Blood Received'}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#DC2626] text-white font-display font-extrabold text-xs tracking-wide">
                {tx.bloodType}
              </span>
              <span className="font-bold font-mono-tabular text-sm text-[#0F172A] dark:text-[#F8FAFC]">
                {isDonorIntake ? '+1 Unit' : `${tx.units} unit${tx.units === 1 ? '' : 's'}`}
              </span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] space-y-1">
            <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
              {isDonorIntake
                ? 'Donation Type'
                : tx.settlementType === 'cash'
                  ? 'Screening & Processing Fee'
                  : '1:1 Unit Exchange'}
            </div>
            <div className="font-bold font-mono-tabular text-sm text-[#0F172A] dark:text-[#F8FAFC]">
              {isDonorIntake
                ? donorCategoryLabel
                : tx.settlementType === 'cash'
                  ? formatCurrencyPkr(tx.totalPrice)
                  : `${tx.exchangeUnits ?? tx.units}u ${tx.exchangeBloodType || tx.bloodType}`}
            </div>
            {isDonorIntake ? (
              <div className="text-[11px] font-mono-tabular text-[#047857] dark:text-[#34D399]">
                PKR 0 (Voluntary Unpaid)
              </div>
            ) : (
              tx.settlementType === 'cash' &&
              typeof tx.unitPrice === 'number' && (
                <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                  @ {formatCurrencyPkr(tx.unitPrice)} / unit
                </div>
              )
            )}
          </div>

          <div className="col-span-2 p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] space-y-1.5">
            <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8] inline-flex items-center gap-1.5">
              {tx.counterpartyType === 'blood_bank' ? (
                <Building2 className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
              ) : (
                <UserCheck className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
              )}
              <span>
                {isDonorIntake
                  ? 'Donor Details'
                  : tx.counterpartyType === 'blood_bank'
                    ? 'Partner Blood Bank'
                    : tx.direction === 'sell'
                      ? 'Patient / Recipient'
                      : 'Walk-In Donor / Supplier'}
              </span>
            </div>
            <div className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
              {tx.counterpartyName}{' '}
              <span className="font-mono-tabular font-medium text-[#475569] dark:text-[#94A3B8]">
                · {tx.counterpartyPhone}
              </span>
            </div>
            {isDonorIntake && tx.donorCnic && (
              <div className="text-[11px] font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                CNIC: <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">{tx.donorCnic}</span>
                {tx.replacementPatientName ? ` · Replacement For: ${tx.replacementPatientName}` : ''}
              </div>
            )}
            {isDonorIntake && vitalsSummary && (
              <div className="text-[11px] font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                Vitals: <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">{vitalsSummary}</span>
              </div>
            )}
            {isDonorIntake ? (
              <div className="text-[11px] font-semibold text-[#047857] dark:text-[#34D399]">
                Screening Status: Sample Collected - Verified
              </div>
            ) : (
              tx.crossMatchConfirmed !== undefined && (
                <div className="text-[11px] font-semibold text-[#047857] dark:text-[#34D399]">
                  {tx.crossMatchConfirmed
                    ? 'Screening & cross-match compatibility confirmed'
                    : 'Desk verification noted'}
                </div>
              )
            )}
            {tx.note && (
              <div className="text-[11px] text-[#475569] dark:text-[#94A3B8] break-words">
                <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">Note:</span>{' '}
                {tx.note}
              </div>
            )}
          </div>

          {isDonorIntake && (
            <div className="col-span-2 p-3 rounded-xl bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-[11px] leading-relaxed text-[#065F46] dark:text-[#A7F3D0]">
              <span className="font-bold text-[#047857] dark:text-[#34D399]">SBTA Compliance Note: </span>
              Thank you for your voluntary, unpaid blood donation under the Sindh Safe Blood Transfusion Act.
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => void handleCopyReceiptId()}
            className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
          >
            {copiedReceiptId ? (
              <span className="text-[#047857] dark:text-[#34D399]">✓ Receipt ID Copied</span>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Receipt ID</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadReceipt}
            className="bh-btn-primary bh-btn-tactical min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Receipt</span>
          </button>

          {onOpenLedger ? (
            <button
              type="button"
              onClick={onOpenLedger}
              className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
            >
              View Ledger
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
