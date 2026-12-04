import { useState } from 'react';
import { GitBranch, Wrench, X } from 'lucide-react';
import {
  APP_ENV,
  GIT_BRANCH,
  GIT_COMMIT_SHA,
  IS_DEV_STUDIO_ENABLED,
  SHOW_DEV_BUILD_BADGE,
} from '../utils/env';

interface DevBuildBadgeProps {
  stagedCount: number;
  onOpenStudio: () => void;
}

export function DevBuildBadge({ stagedCount, onOpenStudio }: DevBuildBadgeProps) {
  const [dismissed, setDismissed] = useState(false);

  if (!SHOW_DEV_BUILD_BADGE || dismissed) return null;

  return (
    <div
      data-testid="dev-build-badge"
      className="fixed bottom-20 right-3 md:bottom-4 md:right-4 z-40 flex items-center gap-1.5 rounded-xl bg-[#16161e]/95 border border-amber-400/35 px-2.5 py-1.5 text-xs shadow-2xl backdrop-blur-md"
    >
      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-amber-300">
        <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
        <span>DEV BUILD</span>
      </span>

      <span className="text-zinc-500" aria-hidden="true">
        ·
      </span>

      <span className="font-mono text-[11px] text-zinc-300">
        {GIT_BRANCH || APP_ENV}
        {GIT_COMMIT_SHA ? `@${GIT_COMMIT_SHA}` : ''}
      </span>

      {IS_DEV_STUDIO_ENABLED && (
        <button
          type="button"
          data-testid="open-archive-studio-btn"
          onClick={onOpenStudio}
          className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold text-[11px] transition-colors cursor-pointer"
        >
          <Wrench className="w-3 h-3" aria-hidden="true" />
          <span>Studio{stagedCount > 0 ? ` (${stagedCount})` : ''}</span>
        </button>
      )}

      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Dismiss dev build badge"
        className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
