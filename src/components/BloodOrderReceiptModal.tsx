import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Receipt,
  ShieldCheck,
  ShoppingBag,
  X,
  XCircle,
} from 'lucide-react';
import type { BloodOrder } from '../types.ts';
import {
  downloadReceiptHtmlFile,
  formatCurrencyPkr,
  formatReceiptDateTime,
  getFallbackReceiptId,
} from '../utils/bloodCompatibility.ts';
import { ReservationCountdownBadge } from './ReservationCountdownBadge.tsx';

interface BloodOrderReceiptContentProps {
  order: BloodOrder;
  bankNameFallback?: string;
  bankAddressFallback?: string;
  isVerifiedBank?: boolean;
  closeDisabled?: boolean;
  onClose: () => void;
  onGoToActivity?: () => void;
}

export function BloodOrderReceiptContent({
  order,
  bankNameFallback,
  bankAddressFallback,
  isVerifiedBank = true,
  closeDisabled = false,
  onClose,
  onGoToActivity,
}: BloodOrderReceiptContentProps) {
  const [copiedOrderCode, setCopiedOrderCode] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const receiptId =
    order.receiptId ||
    getFallbackReceiptId(
      order.id,
      order.orderType === 'buy' ? 'order' : 'swap',
      order.completedAt || order.createdAt
    );

  useEffect(() => {
    setCopiedOrderCode(false);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [order.id, order.orderCode, receiptId]);

  const handleCopyOrderCode = async (code: string) => {
    if (!code) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = code;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedOrderCode(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedOrderCode(false);
      }, 2000);
    } catch {
      // Ignore clipboard failures silently
    }
  };

  const passBankName = order.bloodBankName || bankNameFallback || 'Blood Bank';
  const passBankAddress = order.bloodBankAddress || bankAddressFallback || '';
  const directionsQuery = encodeURIComponent(
    [passBankName, passBankAddress].filter(Boolean).join(', ')
  );
  const directionsHref = `https://www.google.com/maps/search/?api=1&query=${directionsQuery}`;
  const issuedAtLabel = formatReceiptDateTime(order.completedAt || order.createdAt);

  const handleDownloadOrderReceipt = () => {
    downloadReceiptHtmlFile({
      receiptId,
      referenceCode: order.orderCode,
      title:
        order.status === 'completed'
          ? order.orderType === 'buy'
            ? 'Blood Purchase Receipt'
            : 'Blood Exchange Receipt'
          : order.orderType === 'buy'
            ? 'Blood Buy Reservation Slip'
            : 'Blood Exchange Order Slip',
      subtitle:
        order.buyerRole === 'blood_bank'
          ? 'Inter-Bank Blood Supply Order'
          : 'Blood Bank Counter Order',
      statusLabel:
        order.status === 'completed'
          ? 'Completed & Stock Synced'
          : order.status.toUpperCase(),
      issuedAt: issuedAtLabel,
      bankName: passBankName,
      bankPhone: order.bloodBankPhone,
      bankAddress: passBankAddress,
      counterpartyLabel: order.buyerRole === 'blood_bank' ? 'Ordering Blood Bank' : 'Buyer / Patient',
      counterpartyName: order.buyerName,
      counterpartyPhone: order.buyerPhone,
      bloodType: order.bloodTypeRequested,
      units: order.units,
      settlementLabel: order.orderType === 'buy' ? 'Total Amount (PKR)' : 'Replacement Donor',
      settlementValue:
        order.orderType === 'buy'
          ? formatCurrencyPkr(order.totalPrice)
          : `${order.replacementDonorName || 'Donor'} (${order.replacementDonorBloodType || order.bloodTypeRequested})`,
      unitPriceLabel:
        order.orderType === 'buy' && typeof order.unitPrice === 'number'
          ? `${formatCurrencyPkr(order.unitPrice)} / unit`
          : undefined,
      note: order.doctorSlipNote,
      crossMatchConfirmed: order.crossMatchConfirmed,
    });
  };

  const isClosedNegative =
    order.status === 'cancelled' || order.status === 'expired' || order.status === 'declined';

  const statusTitle =
    order.status === 'completed'
      ? 'Blood Order Completed'
      : order.status === 'declined'
        ? 'Blood Order Declined'
        : order.status === 'expired'
          ? 'Reservation Window Expired'
          : order.status === 'cancelled'
            ? 'Blood Order Cancelled'
            : order.orderType === 'buy'
              ? 'Blood Units Reserved Successfully'
              : 'Exchange Swap Code Generated';

  const statusDescription =
    order.status === 'completed'
      ? 'This reservation or replacement exchange has been fulfilled at the blood bank desk.'
      : order.status === 'declined'
        ? order.declineReason
          ? `Declined by blood bank: ${order.declineReason}`
          : 'This order was declined by the blood bank coordinator.'
        : order.status === 'expired'
          ? 'The 2-hour pickup hold window passed before collection at the reception desk.'
          : order.status === 'cancelled'
            ? 'This order was cancelled and is no longer active at the reception desk.'
            : order.orderType === 'buy'
              ? 'Show this pickup code at the blood bank desk and settle payment in person within 2 hours.'
              : 'Bring your replacement donor and show this swap code at the blood bank reception desk.';

  return (
    <div className="w-full max-w-lg rounded-2xl shadow-2xl max-h-[90vh] overflow-y-auto">
      {/* Top Ticket Section: Bank Details & Compact Status */}
      <div className="rounded-t-2xl bg-white dark:bg-[#11151B] border-x border-t border-[#CBD5E1] dark:border-[#2B3340] p-5 sm:p-6 pb-4 sm:pb-4 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#F8FAFC] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
              {order.orderType === 'buy' ? (
                <>
                  <ShoppingBag className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                  <span>Direct Buy Reservation (2-Hour Pickup)</span>
                </>
              ) : (
                <>
                  <ArrowLeftRight className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
                  <span>Direct Blood Exchange Order</span>
                </>
              )}
            </div>

            <h2
              id="blood-order-modal-title"
              className="text-lg sm:text-xl font-bold text-[#0F172A] dark:text-[#F8FAFC] flex items-center gap-1.5 leading-snug"
            >
              <span className="truncate">{passBankName}</span>
              {isVerifiedBank && (
                <ShieldCheck
                  className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0"
                  aria-label="Verified Blood Bank"
                />
              )}
            </h2>

            <div className="flex items-start justify-between gap-3">
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] line-clamp-2 leading-relaxed">
                {passBankAddress}
              </p>
              <a
                href={directionsHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF] hover:underline whitespace-nowrap shrink-0 mt-0.5"
              >
                <span>Directions</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>

          <button
            type="button"
            disabled={closeDisabled}
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sleek Compact Confirmation Strip */}
        <div
          className={`px-3.5 py-2.5 rounded-xl border flex items-start gap-2.5 ${
            isClosedNegative
              ? 'bg-[#F8FAFC] dark:bg-[#171C24] border-[#CBD5E1] dark:border-[#2B3340]'
              : 'bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40]'
          }`}
        >
          {isClosedNegative ? (
            <XCircle
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                order.status === 'declined'
                  ? 'text-[#DC2626] dark:text-[#F87171]'
                  : 'text-[#64748B] dark:text-[#94A3B8]'
              }`}
            />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <div
              className={`text-xs font-bold ${
                isClosedNegative
                  ? order.status === 'declined'
                    ? 'text-[#DC2626] dark:text-[#F87171]'
                    : 'text-[#334155] dark:text-[#CBD5E1]'
                  : 'text-[#047857] dark:text-[#34D399]'
              }`}
            >
              {statusTitle}
            </div>
            <p
              className={`text-[11px] leading-snug mt-0.5 ${
                isClosedNegative
                  ? 'text-[#64748B] dark:text-[#94A3B8]'
                  : 'text-[#065F46] dark:text-[#A7F3D0]'
              }`}
            >
              {statusDescription}
            </p>
          </div>
        </div>
      </div>

      {/* Perforated Boarding-Pass Seam with Semicircular Notch Cutouts */}
      <div className="relative h-6 flex items-stretch select-none" aria-hidden="true">
        <span className="absolute top-0 left-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <span className="absolute bottom-0 left-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <span className="absolute top-0 right-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <span className="absolute bottom-0 right-0 w-px h-1 bg-[#CBD5E1] dark:bg-[#2B3340]" />
        <div className="flex-1 bh-ticket-seam-left" />
        <div className="flex-1 bh-ticket-seam-right" />
        <div className="absolute inset-x-4 top-1/2 -translate-y-1/2 border-t border-dashed border-[#CBD5E1] dark:border-[#343E4E]" />
      </div>

      {/* Bottom Ticket Section: Counter Pass QR Code, Code, Summary & Actions */}
      <div className="rounded-b-2xl bg-white dark:bg-[#11151B] border-x border-b border-[#CBD5E1] dark:border-[#2B3340] p-5 sm:p-6 pt-3 sm:pt-4 space-y-5">
        <div className="text-center space-y-3 py-1">
          <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#64748B] dark:text-[#94A3B8]">
            {order.orderType === 'buy'
              ? 'PICKUP RESERVATION CODE'
              : 'BLOOD EXCHANGE SWAP CODE'}
          </div>

          <div className="flex justify-center">
            <div className="inline-flex items-center justify-center p-2.5 bg-white rounded-xl border border-[#CBD5E1] dark:border-[#343E4E] shadow-xs">
              <QRCodeSVG
                value={`${receiptId}|${order.orderCode}`}
                size={108}
                level="M"
                bgColor="#FFFFFF"
                fgColor="#0F172A"
                title={`QR code for ${receiptId}`}
              />
            </div>
          </div>

          <div className="text-3xl sm:text-4xl font-extrabold font-mono-tabular tracking-[0.12em] text-[#0F172A] dark:text-[#F8FAFC] select-all">
            {order.orderCode}
          </div>

          <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-3 py-1 rounded-lg bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] text-[11px] font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
            <Receipt className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
            <span>Receipt ID:</span>
            <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC] select-all">
              {receiptId}
            </span>
          </div>

          <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
            {order.status === 'completed' ? 'Completed' : 'Issued'}: {issuedAtLabel}
          </div>

          {order.orderType === 'buy' && order.expiresAt && order.status === 'reserved' && (
            <div className="pt-0.5 flex justify-center">
              <ReservationCountdownBadge expiresAt={order.expiresAt} variant="modal" />
            </div>
          )}
        </div>

        {/* Adaptive Summary Grid */}
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] flex flex-col justify-between gap-1.5">
            <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
              Requested Blood
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#DC2626] text-white font-display font-extrabold text-xs tracking-wide shadow-xs">
                {order.bloodTypeRequested}
              </span>
              <span className="font-bold font-mono-tabular text-sm text-[#0F172A] dark:text-[#F8FAFC]">
                {order.units} unit{order.units === 1 ? '' : 's'}
              </span>
            </div>
          </div>

          {order.orderType === 'buy' ? (
            <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] flex flex-col justify-between gap-1.5">
              <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                Total Pay in Person
              </div>
              <div className="font-bold font-mono-tabular text-sm text-[#0F172A] dark:text-[#F8FAFC]">
                {formatCurrencyPkr(order.totalPrice)}
              </div>
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] flex flex-col justify-between gap-1.5">
              <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                Replacement Donor
              </div>
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#0F766E] text-white font-display font-bold text-[11px] shrink-0">
                  {order.replacementDonorBloodType}
                </span>
                <span className="font-bold text-xs text-[#0F172A] dark:text-[#F8FAFC] truncate">
                  {order.replacementDonorName}
                </span>
              </div>
            </div>
          )}

          {(order.crossMatchConfirmed || order.doctorSlipNote) && (
            <div className="col-span-2 p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] space-y-1">
              {order.crossMatchConfirmed && (
                <div className="text-[11px] font-semibold text-[#047857] dark:text-[#34D399]">
                  Cross-match &amp; requisition slip confirmed
                </div>
              )}
              {order.doctorSlipNote && (
                <div className="text-[11px] text-[#475569] dark:text-[#94A3B8] break-words">
                  <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    Hospital / Slip Note:
                  </span>{' '}
                  {order.doctorSlipNote}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => void handleCopyOrderCode(receiptId)}
            className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
          >
            {copiedOrderCode ? (
              <span className="text-[#047857] dark:text-[#34D399]">✓ Copied!</span>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Receipt ID</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleDownloadOrderReceipt}
            className="bh-btn-primary bh-btn-tactical min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Receipt</span>
          </button>
          {onGoToActivity ? (
            <button
              type="button"
              onClick={onGoToActivity}
              className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg"
            >
              View in My Activity
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
