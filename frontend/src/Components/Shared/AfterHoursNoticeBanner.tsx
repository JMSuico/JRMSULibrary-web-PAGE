import React, { useEffect, useState } from 'react';
import { Moon, X } from 'lucide-react';
import { useServerStandby } from '@/src/Hooks/useServerStandby';

const DISMISS_STORAGE_KEY = 'jrmsu_after_hours_notice_dismissed';

export function isLibraryAfterHours(now: Date = new Date()): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      weekday: 'short',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(now);

    const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
    const rawHour = Number(parts.find((part) => part.type === 'hour')?.value ?? '12');
    const hour = Number.isNaN(rawHour) ? 12 : rawHour % 24;

    const isWeekend = weekday === 'Sat' || weekday === 'Sun';
    const isNighttime = hour < 7 || hour >= 19;
    return isWeekend || isNighttime;
  } catch {
    const phMs = now.getTime() + 8 * 60 * 60 * 1000;
    const phDate = new Date(phMs);
    const fallbackHour = phDate.getUTCHours();
    const fallbackDay = phDate.getUTCDay();
    return fallbackDay === 0 || fallbackDay === 6 || fallbackHour < 7 || fallbackHour >= 19;
  }
}

interface AfterHoursNoticeBannerProps {
  isHidden?: boolean;
}

export const AfterHoursNoticeBanner: React.FC<AfterHoursNoticeBannerProps> = ({ isHidden = false }) => {
  const { isStandby, message: standbyMessage } = useServerStandby();
  const [isAfterHours, setIsAfterHours] = useState<boolean>(() => isLibraryAfterHours());
  const [isDismissed, setIsDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.sessionStorage?.getItem(DISMISS_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const refreshStatus = () => {
      setIsAfterHours(isLibraryAfterHours());
    };
    refreshStatus();
    const intervalId = window.setInterval(refreshStatus, 60000);
    return () => window.clearInterval(intervalId);
  }, []);

  if (isHidden || isDismissed || (!isAfterHours && !isStandby)) {
    return null;
  }

  const isDaytimeStandby = isStandby && !isAfterHours;
  const noticeHeading = isDaytimeStandby
    ? 'Server Standby Notice: '
    : 'After-Hours Notice (7:00 PM – 7:00 AM & Weekends): ';
  const noticeBody = isDaytimeStandby
    ? standbyMessage?.trim() ||
      "Live library services, database lookups, and Dr. Rizal AI are temporarily unavailable while the campus server is offline. You may continue browsing the website's rendered pages."
    : "Live library services, database lookups, and Dr. Rizal AI are temporarily unavailable while the campus server is offline, but you may continue browsing the website's rendered pages. Full services resume at 7:00 AM, Monday–Friday (PHT).";

  const handleDismiss = () => {
    try {
      window.sessionStorage?.setItem(DISMISS_STORAGE_KEY, '1');
    } catch {
      // Ignore restricted storage mode errors
    }
    setIsDismissed(true);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-[88px] inset-x-0 z-40 px-3 sm:px-6 pointer-events-none flex justify-center"
    >
      <div className="pointer-events-auto max-w-4xl w-full rounded-xl bg-[#001655]/95 backdrop-blur-md border border-[#C9A84C]/50 shadow-xl px-4 py-3 flex items-start sm:items-center gap-3 text-white">
        <div className="mt-0.5 sm:mt-0 flex-shrink-0 w-8 h-8 rounded-full bg-[#C9A84C]/15 border border-[#C9A84C]/40 flex items-center justify-center text-[#C9A84C]">
          <Moon className="w-4 h-4" aria-hidden="true" />
        </div>

        <p className="flex-1 text-xs sm:text-sm leading-relaxed text-white/95">
          <span className="font-semibold text-[#C9A84C]">{noticeHeading}</span>
          {noticeBody}
        </p>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label={isDaytimeStandby ? 'Dismiss server standby notice' : 'Dismiss after-hours notice'}
          className="flex-shrink-0 p-1.5 rounded-lg text-white/75 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-2 focus-visible:outline-[#C9A84C]"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
