import { useEffect, useState } from 'react';
import { ChevronRight, Clock, ShieldCheck, Sparkles, TrendingUp } from 'lucide-react';
import { GroupSettings, RobuxPackage, formatCountdown } from '../data/packages';
import { RobuxMark } from './RobuxIcon';

interface RobuxBoardProps {
  groupSettings: GroupSettings;
  packages: RobuxPackage[];
  onQuickAction: () => void;
}

export function RobuxBoard({
  groupSettings,
  packages,
  onQuickAction,
}: RobuxBoardProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  const liveAvailable = Math.max(0, Number(groupSettings?.availableRobux ?? 25400));
  const isOutOfStock = liveAvailable <= 0;
  const restockTimestamp = groupSettings?.restockTimestamp;
  const hasActiveRestockCountdown =
    isOutOfStock && typeof restockTimestamp === 'number' && restockTimestamp > nowMs;

  useEffect(() => {
    if (!isOutOfStock || !restockTimestamp) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isOutOfStock, restockTimestamp]);

  const remainingSeconds =
    typeof restockTimestamp === 'number' && restockTimestamp > 0
      ? Math.max(0, Math.ceil((restockTimestamp - nowMs) / 1000))
      : 0;
  const countdown = formatCountdown(remainingSeconds);

  const robuxOnlyPackages = packages.filter(
    (p) => !p.category || p.category.toLowerCase() === 'robux'
  );
  const pricingPool = robuxOnlyPackages.length > 0 ? robuxOnlyPackages : packages;
  const cheapestPkg =
    pricingPool.length > 0
      ? pricingPool.reduce((min, cur) => (cur.priceBdt < min.priceBdt ? cur : min), pricingPool[0])
      : null;

  const readyPackagesCount = isOutOfStock
    ? 0
    : packages.filter((p) => (Number(p.robux) || 0) <= liveAvailable).length;

  return (
    <section
      aria-labelledby="robux-board-heading"
      className="pt-5 sm:pt-7 pb-2 relative z-10"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div
          className={`rounded-2xl bg-[#110F1B] border p-4 sm:p-5 shadow-2xl transition-colors ${
            isOutOfStock
              ? 'border-red-500/45 stock-alert-red'
              : 'border-white/[0.09]'
          }`}
        >
          {/* Board Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/[0.07]">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-[#764AF1]/20 border border-[#764AF1]/40 flex items-center justify-center text-[#8B5CF6] shrink-0">
                <RobuxMark className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2
                    id="robux-board-heading"
                    className="font-display text-sm sm:text-base font-bold text-white tracking-tight"
                  >
                    Robux Board
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      isOutOfStock
                        ? 'bg-red-500/15 border-red-500/35 text-red-400'
                        : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isOutOfStock ? 'bg-red-500 animate-pulse' : 'bg-emerald-400 animate-pulse'
                      }`}
                    />
                    {isOutOfStock ? 'Out of Stock' : 'Live'}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  Real-time Roblox community reserve · Group #{groupSettings.groupId}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onQuickAction}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#764AF1] hover:bg-[#855DF7] px-4 py-1.5 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
            >
              <span>{isOutOfStock ? 'Check Packages' : 'Buy Robux'}</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            </button>
          </div>

          {/* 4-Card Live Metrics Strip */}
          <div className="pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* 1. Primary Live Robux Balance */}
            <div
              className={`rounded-xl bg-[#161422] border p-3.5 flex flex-col justify-between gap-2 ${
                isOutOfStock ? 'border-red-500/35' : 'border-emerald-500/25'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-zinc-400">
                <span>Live Robux Available</span>
                <RobuxMark
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isOutOfStock ? 'text-red-400' : 'text-emerald-400'
                  }`}
                />
              </div>
              <div
                className={`font-mono text-2xl font-bold tabular-nums tracking-tight ${
                  isOutOfStock ? 'text-red-400' : 'text-emerald-300'
                }`}
              >
                {liveAvailable.toLocaleString()} R$
              </div>
              <div className="text-[11px] text-zinc-400 truncate">
                {isOutOfStock
                  ? 'Waiting for Admin restock'
                  : 'Official community funds ready'}
              </div>
            </div>

            {/* 2. Best / Starting Rate */}
            <div className="rounded-xl bg-[#161422] border border-white/[0.07] p-3.5 flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-zinc-400">
                <span>Starting Package</span>
                <TrendingUp className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
              </div>
              <div className="font-mono text-2xl font-bold text-white tabular-nums tracking-tight">
                {cheapestPkg ? `৳${cheapestPkg.priceBdt.toLocaleString()}` : '—'}
              </div>
              <div className="text-[11px] text-zinc-400 truncate">
                {cheapestPkg
                  ? `${cheapestPkg.title} · ${cheapestPkg.robux.toLocaleString()} R$`
                  : 'No packages listed'}
              </div>
            </div>

            {/* 3. Available Packages */}
            <div className="rounded-xl bg-[#161422] border border-white/[0.07] p-3.5 flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-zinc-400">
                <span>Packages In Stock</span>
                <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0" aria-hidden="true" />
              </div>
              <div className="font-mono text-2xl font-bold text-zinc-100 tabular-nums tracking-tight">
                {readyPackagesCount} / {packages.length}
              </div>
              <div className="text-[11px] text-zinc-400 truncate">
                {readyPackagesCount > 0
                  ? 'Available for instant checkout'
                  : 'Restock needed for delivery'}
              </div>
            </div>

            {/* 4. Security Hold / Restock Countdown */}
            <div className="rounded-xl bg-[#161422] border border-white/[0.07] p-3.5 flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-zinc-400">
                <span>
                  {hasActiveRestockCountdown ? 'Restock Countdown' : 'Group Verification'}
                </span>
                {hasActiveRestockCountdown ? (
                  <Clock className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-sky-300 shrink-0" aria-hidden="true" />
                )}
              </div>
              <div className="font-mono text-xl sm:text-2xl font-bold text-zinc-100 tabular-nums tracking-tight">
                {hasActiveRestockCountdown
                  ? `${countdown.days}d ${countdown.hours}h ${countdown.minutes}m ${countdown.seconds}s`
                  : '15-Day Hold'}
              </div>
              <div className="text-[11px] text-zinc-400 truncate">
                {hasActiveRestockCountdown
                  ? 'Live timer until next Robux drop'
                  : 'Automated Roblox API member check'}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
