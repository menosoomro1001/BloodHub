import { HeartHandshake } from 'lucide-react';

export const APP_NAME = 'Blood Hub';
export const BRAND_LOGO_SRC = '/favicon.svg';

interface BrandLogoProps {
  sizeClass?: string;
  textClass?: string;
  showText?: boolean;
}

export function BrandLogo({
  sizeClass = 'w-8 h-8',
  textClass = 'text-lg font-semibold tracking-tight text-[#0F172A] dark:text-[#F8FAFC] whitespace-nowrap font-editorial transition-colors duration-250',
  showText = true,
}: BrandLogoProps) {
  return (
    <span className="inline-flex items-center gap-2.5 shrink-0">
      <span className="inline-flex items-center justify-center rounded-xl transition-colors duration-250 shrink-0">
        <HeartHandshake
          className={`${sizeClass} text-[#C81E1E] dark:text-[#EF4444] shrink-0 select-none transition-colors duration-250`}
          strokeWidth={2.1}
          aria-hidden="true"
        />
      </span>
      {showText && <span className={textClass}>{APP_NAME}</span>}
    </span>
  );
}
