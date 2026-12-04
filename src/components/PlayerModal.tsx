import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  CloudSun,
  ExternalLink,
  HardDrive,
  Info,
  Layers,
  ListMusic,
  MessageSquareQuote,
  Moon,
  Pencil,
  Play,
  Radio,
  Search,
  Share2,
  Shield,
  Sparkles,
  Star,
  Users,
  X,
  Youtube,
} from 'lucide-react';
import {
  AudioSource,
  Chapter,
  CustomShowTiming,
  GroupedShow,
  LayoutMode,
  SetOffsetsSeconds,
  Show,
  ShowOverride,
  YearDetailShow,
} from '../types';
import {
  computeShowSongStats,
  EVENT_TYPE_LABELS,
  findSimilarShows,
  formatLocation,
  formatReadableDate,
  formatShowFullTitle,
  getBaseVenueName,
  getOrderedSongTitles,
  getPartLabel,
  getPerformanceGroupKey,
  getShowReviews,
  getStructuredSets,
  getUpNextGroups,
  inferEventType,
} from '../utils/shows';
import {
  computeCalibratedSetOffsets,
  formatDurationCompact,
  formatTimestamp,
  getActiveChapterIndex,
  getChaptersForShow,
  parseCustomTimingsInput,
} from '../utils/chapters';
import { getNugsMetadataForDate, getNugsReleaseUrl } from '../data/nugsCatalog';
import { fetchShowDetailFromShard } from '../utils/dataLoader';
import { getVideoInfo, isDirectStreamUrl } from '../utils/video';
import { ShowThumbnail } from './ShowThumbnail';
import { DrivePlaybackMode, PlayerViewport, PlayerViewportHandle } from './PlayerViewport';
import { ChapterTimeline } from './ChapterTimeline';

type RailTab = 'setlist' | 'similar' | 'upnext';
type ContextTab = 'overview' | 'stats' | 'reviews';

interface PlayerModalProps {
  show: Show;
  layoutMode: LayoutMode;
  filteredGroups: GroupedShow[];
  allGroups: GroupedShow[];
  isSaved: boolean;
  syncOffset: number;
  customStreamUrl?: string;
  customTiming?: CustomShowTiming;
  autoAdvanceParts: boolean;
  devStudioEnabled: boolean;
  onClose: () => void;
  onSelectShow: (show: Show) => void;
  onToggleSave: (showId: string) => void;
  onFindSongPerformances: (song: string) => void;
  onChangeSyncOffset: (
    showId: string,
    offsetOrUpdater: number | ((prev: number) => number)
  ) => void;
  onSaveCustomStream: (showId: string, url: string | null) => void;
  onSaveCustomTiming: (showId: string, timing: CustomShowTiming | null) => void;
  onToggleAutoAdvance: (enabled: boolean) => void;
  onOpenDevStudio?: (show: Show) => void;
  onStageOverride?: (override: ShowOverride) => void;
}

interface NugsLookupResult {
  loading: boolean;
  found: boolean;
  nugsShowId: string | null;
  nugsUrl: string | null;
  artworkUrl: string | null;
  hasVideoOnDemand?: boolean;
}

export function PlayerModal({
  show,
  layoutMode,
  filteredGroups,
  allGroups,
  isSaved,
  syncOffset,
  customStreamUrl,
  customTiming,
  autoAdvanceParts,
  devStudioEnabled,
  onClose,
  onSelectShow,
  onToggleSave,
  onFindSongPerformances,
  onChangeSyncOffset,
  onSaveCustomStream,
  onSaveCustomTiming,
  onToggleAutoAdvance,
  onOpenDevStudio,
  onStageOverride,
}: PlayerModalProps) {
  const [useNoCookie, setUseNoCookie] = useState(false);
  const [driveMode, setDriveMode] = useState<DrivePlaybackMode>('stream');
  const [playbackRate, setPlaybackRate] = useState(1);
  const [theaterMode, setTheaterMode] = useState(false);
  const [shareState, setShareState] = useState<'idle' | 'copied'>('idle');
  const [activeTab, setActiveTab] = useState<RailTab>('setlist');
  const [contextTab, setContextTab] = useState<ContextTab>('overview');
  const [reviewQuery, setReviewQuery] = useState('');
  const [showStreamDrawer, setShowStreamDrawer] = useState(false);
  const [stageNotice, setStageNotice] = useState<string | null>(null);

  // Lazy-loaded shard detail & live Relisten taper audio
  const [shardDetail, setShardDetail] = useState<YearDetailShow | null>(null);
  const [liveAudioSources, setLiveAudioSources] = useState<AudioSource[]>([]);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [relistenUrl, setRelistenUrl] = useState<string | null>(null);

  // Playback state
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [manualChapterIndex, setManualChapterIndex] = useState<number>(0);

  // Nugs / Custom Stream form state
  const [streamInput, setStreamInput] = useState(customStreamUrl ?? '');
  const [timingInput, setTimingInput] = useState('');
  const [timingMessage, setTimingMessage] = useState<string | null>(null);
  const [streamMessage, setStreamMessage] = useState<string | null>(null);

  const staticNugs = getNugsMetadataForDate(show.date);
  const initialNugsId = staticNugs?.nugsShowId ?? show.nugsReleaseId ?? show.nugsShowId ?? null;
  const [nugsLookup, setNugsLookup] = useState<NugsLookupResult>(() => ({
    loading: false,
    found: Boolean(initialNugsId),
    nugsShowId: initialNugsId,
    nugsUrl: getNugsReleaseUrl(initialNugsId),
    artworkUrl: staticNugs?.artworkUrl ?? show.nugsArtworkUrl ?? null,
    hasVideoOnDemand: staticNugs?.hasVideoOnDemand,
  }));

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<PlayerViewportHandle | null>(null);

  const effectiveUrl = customStreamUrl || show.directStreamUrl || show.videoUrl;
  const videoInfo = getVideoInfo(effectiveUrl, useNoCookie);
  const displayVenue = getBaseVenueName(show.venue);
  const location = formatLocation(show);

  // Resolve current show's group & parts
  const currentGroupKey = getPerformanceGroupKey(show);
  const currentGroup = useMemo(
    () => allGroups.find((g) => g.groupKey === currentGroupKey) ?? null,
    [allGroups, currentGroupKey]
  );
  const sameShowParts = useMemo(
    () => currentGroup?.parts ?? [],
    [currentGroup]
  );
  const currentPartIndex = useMemo(
    () => sameShowParts.findIndex((p) => p.id === show.id),
    [sameShowParts, show.id]
  );

  // Merge primaryShow + lazy-loaded YearDetailShow + Nugs lookup cleanly
  const effectiveShow: Show = useMemo(
    () => ({
      ...(shardDetail ?? {}),
      ...show,
      setlist: show.setlist || shardDetail?.setlist || currentGroup?.primaryShow.setlist,
      sets: show.sets || shardDetail?.sets || currentGroup?.primaryShow.sets,
      notes: show.notes || shardDetail?.notes || currentGroup?.primaryShow.notes,
      bandMembers:
        show.bandMembers || shardDetail?.bandMembers || currentGroup?.primaryShow.bandMembers,
      reviews: show.reviews || shardDetail?.reviews || currentGroup?.primaryShow.reviews,
      reviewsList:
        show.reviewsList || shardDetail?.reviewsList || currentGroup?.primaryShow.reviewsList,
      tour: show.tour || shardDetail?.tour || currentGroup?.primaryShow.tour,
      weather: show.weather || shardDetail?.weather,
      moonPhase: show.moonPhase || shardDetail?.moonPhase,
      bmfsdbRating: show.bmfsdbRating ?? shardDetail?.bmfsdbRating,
      attendees: show.attendees ?? shardDetail?.attendees,
      bmfsdbUuid: show.bmfsdbUuid || shardDetail?.bmfsdbUuid,
      timing: show.timing || shardDetail?.timing || currentGroup?.primaryShow.timing,
      trackDurations:
        show.trackDurations || shardDetail?.trackDurations || currentGroup?.primaryShow.trackDurations,
      trackSets: show.trackSets || shardDetail?.trackSets || currentGroup?.primaryShow.trackSets,
      nugsArtworkUrl:
        nugsLookup.artworkUrl ||
        show.nugsArtworkUrl ||
        shardDetail?.nugsArtworkUrl ||
        currentGroup?.primaryShow.nugsArtworkUrl,
      nugsReleaseId:
        nugsLookup.nugsShowId ||
        show.nugsReleaseId ||
        show.nugsShowId ||
        shardDetail?.nugsReleaseId ||
        currentGroup?.primaryShow.nugsReleaseId,
      nugsShowId:
        nugsLookup.nugsShowId ||
        show.nugsReleaseId ||
        show.nugsShowId ||
        shardDetail?.nugsShowId ||
        currentGroup?.primaryShow.nugsShowId,
      audioSources:
        liveAudioSources.length > 0
          ? liveAudioSources
          : show.audioSources || shardDetail?.audioSources,
    }),
    [show, shardDetail, currentGroup, nugsLookup.artworkUrl, nugsLookup.nugsShowId, liveAudioSources]
  );

  const audioSources = effectiveShow.audioSources ?? [];
  const relistenDurations = useMemo(() => {
    const tracks = audioSources[0]?.tracks;
    if (!tracks || tracks.length < 2) return null;
    const durs = tracks.map((t) => t.durationSeconds).filter((d) => d > 0);
    return durs.length >= 2 ? durs : null;
  }, [audioSources]);

  const structuredSets = useMemo(() => getStructuredSets(effectiveShow), [effectiveShow]);
  const songs = useMemo(() => getOrderedSongTitles(effectiveShow), [effectiveShow]);
  const reviewsList = useMemo(() => getShowReviews(effectiveShow), [effectiveShow]);
  const eventType = useMemo(() => inferEventType(effectiveShow), [effectiveShow]);

  const filteredReviews = useMemo(() => {
    const q = reviewQuery.trim().toLowerCase();
    if (!q) return reviewsList;
    return reviewsList.filter(
      (r) =>
        r.text.toLowerCase().includes(q) ||
        (r.author && r.author.toLowerCase().includes(q))
    );
  }, [reviewsList, reviewQuery]);

  const songStats = useMemo(
    () => (contextTab === 'stats' ? computeShowSongStats(allGroups, effectiveShow) : []),
    [contextTab, allGroups, effectiveShow]
  );

  // Build chapters via the Priority Timing Engine
  const {
    chapters,
    sourceLabel: timingSourceLabel,
    timingSource,
    isExact: chaptersExact,
  } = useMemo(
    () =>
      getChaptersForShow(
        effectiveShow,
        syncOffset,
        customTiming,
        mediaDuration > 60 ? mediaDuration : undefined,
        relistenDurations
      ),
    [effectiveShow, syncOffset, customTiming, mediaDuration, relistenDurations]
  );

  const effectiveSetOffsets: SetOffsetsSeconds = useMemo(
    () => ({
      ...(effectiveShow.timing?.setOffsetsSeconds ?? {}),
      ...(customTiming?.setOffsetsSeconds ?? {}),
    }),
    [effectiveShow.timing?.setOffsetsSeconds, customTiming?.setOffsetsSeconds]
  );

  const supportsSeek = Boolean(
    videoInfo
      ? videoInfo.source === 'drive'
        ? driveMode === 'stream'
        : videoInfo.supportsSeek
      : audioSources.length > 0
  );

  const liveChapterIndex = useMemo(() => {
    if (chapters.length === 0) return -1;
    if (supportsSeek && currentTime > 0) {
      return getActiveChapterIndex(chapters, currentTime);
    }
    return Math.min(manualChapterIndex, chapters.length - 1);
  }, [chapters, supportsSeek, currentTime, manualChapterIndex]);

  const similarShows = useMemo(
    () => findSimilarShows(allGroups, effectiveShow, 18),
    [allGroups, effectiveShow]
  );

  const upNextGroups = useMemo(
    () => getUpNextGroups(filteredGroups, allGroups, effectiveShow, 20),
    [filteredGroups, allGroups, effectiveShow]
  );

  const activeGroupIndex = useMemo(
    () => filteredGroups.findIndex((g) => g.groupKey === currentGroupKey),
    [filteredGroups, currentGroupKey]
  );
  const prevShow =
    activeGroupIndex > 0 ? filteredGroups[activeGroupIndex - 1].primaryShow : null;
  const nextShow =
    activeGroupIndex >= 0 && activeGroupIndex < filteredGroups.length - 1
      ? filteredGroups[activeGroupIndex + 1].primaryShow
      : upNextGroups[0]?.primaryShow ?? null;

  // Reset per-show state on show change
  useEffect(() => {
    if (overlayRef.current) {
      overlayRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
    setShareState('idle');
    setCurrentTime(0);
    setMediaDuration(0);
    setIsPlaying(false);
    setManualChapterIndex(0);
    setDriveMode('stream');
    setPlaybackRate(1);
    setStreamInput(customStreamUrl ?? '');
    setStreamMessage(null);
    setTimingMessage(null);
    setStageNotice(null);
    setContextTab('overview');
    setReviewQuery('');
    setActiveTab(songs.length > 0 ? 'setlist' : 'upnext');
  }, [show.id]);

  // Lazy-load per-year shard detail for rich metadata (structured sets, weather, reviews, taper sources)
  useEffect(() => {
    let cancelled = false;
    setShardDetail(null);
    fetchShowDetailFromShard(show).then((detail) => {
      if (!cancelled && detail) setShardDetail(detail);
    });
    return () => {
      cancelled = true;
    };
  }, [show.id, show.date, show.year]);

  // Fetch public Nugs catalog metadata (never emits dead search URLs)
  useEffect(() => {
    const initial = getNugsMetadataForDate(show.date);
    const knownId = initial?.nugsShowId ?? show.nugsReleaseId ?? show.nugsShowId ?? null;
    setNugsLookup({
      loading: !knownId,
      found: Boolean(knownId),
      nugsShowId: knownId,
      nugsUrl: getNugsReleaseUrl(knownId),
      artworkUrl: initial?.artworkUrl ?? show.nugsArtworkUrl ?? null,
      hasVideoOnDemand: initial?.hasVideoOnDemand,
    });

    if (knownId) return;

    let cancelled = false;
    fetch(`/api/nugs/date/${encodeURIComponent(show.date)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const foundId = data.nugsShowId ?? null;
        setNugsLookup({
          loading: false,
          found: Boolean(data.found && foundId),
          nugsShowId: foundId,
          nugsUrl: getNugsReleaseUrl(foundId),
          artworkUrl: data.artworkUrl ?? null,
          hasVideoOnDemand: Boolean(data.hasVideoOnDemand),
        });
      })
      .catch(() => {
        if (!cancelled) {
          setNugsLookup((prev) => ({ ...prev, loading: false }));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [show.date, show.nugsReleaseId, show.nugsShowId, show.nugsArtworkUrl]);

  // Fetch live Relisten / Archive.org audio sources for audio-only shows (and as real duration fallback for video shows lacking exact timings)
  useEffect(() => {
    let cancelled = false;
    setLiveAudioSources([]);
    setRelistenUrl(null);
    setLoadingAudio(true);

    fetch(`/api/relisten/date/${encodeURIComponent(show.date)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (Array.isArray(data.audioSources) && data.audioSources.length > 0) {
          setLiveAudioSources(data.audioSources);
          setRelistenUrl(data.relistenUrl ?? null);
        }
      })
      .catch(() => {
        // Relisten optional
      })
      .finally(() => {
        if (!cancelled) setLoadingAudio(false);
      });

    return () => {
      cancelled = true;
    };
  }, [show.date]);

  // Lock body scroll while player is open
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const handleSelectChapter = useCallback(
    (chapter: Chapter) => {
      setManualChapterIndex(chapter.index);
      if (supportsSeek) {
        viewportRef.current?.seekTo(chapter.startTime);
      }
    },
    [supportsSeek]
  );

  const handlePrevChapter = useCallback(() => {
    if (chapters.length === 0) return;
    const targetIdx = Math.max(0, liveChapterIndex - 1);
    handleSelectChapter(chapters[targetIdx]);
  }, [chapters, liveChapterIndex, handleSelectChapter]);

  const handleNextChapter = useCallback(() => {
    if (chapters.length === 0) return;
    const targetIdx = Math.min(chapters.length - 1, liveChapterIndex + 1);
    handleSelectChapter(chapters[targetIdx]);
  }, [chapters, liveChapterIndex, handleSelectChapter]);

  const handleVideoEnded = useCallback(() => {
    setIsPlaying(false);
    if (!autoAdvanceParts) return;
    if (currentPartIndex >= 0 && currentPartIndex < sameShowParts.length - 1) {
      onSelectShow(sameShowParts[currentPartIndex + 1]);
    }
  }, [autoAdvanceParts, currentPartIndex, sameShowParts, onSelectShow]);

  const handleChangeSetOffset = useCallback(
    (key: keyof SetOffsetsSeconds, deltaOrValue: number, isAbsolute = false) => {
      const nextOffsets: SetOffsetsSeconds = {
        ...effectiveSetOffsets,
        [key]: isAbsolute ? deltaOrValue : (effectiveSetOffsets[key] ?? 0) + deltaOrValue,
      };
      const baseDurations =
        customTiming?.durations ??
        effectiveShow.trackDurations ??
        chapters.map((c) => c.duration);
      const baseSets =
        customTiming?.sets ??
        effectiveShow.trackSets ??
        chapters.map((c) => c.setNumber ?? 1);
      onSaveCustomTiming(show.id, {
        durations: baseDurations,
        sets: baseSets,
        setOffsetsSeconds: nextOffsets,
        explicitTimestamps: customTiming?.explicitTimestamps ?? effectiveShow.timing?.explicitTimestamps,
        timingSource: 'calibrated',
        sourceLabel: 'Calibrated',
      });
    },
    [effectiveSetOffsets, customTiming, effectiveShow, chapters, show.id, onSaveCustomTiming]
  );

  const handlePinActiveSongStart = useCallback(() => {
    if (chapters.length === 0 || liveChapterIndex < 0) return;
    const { nextSetOffsets } = computeCalibratedSetOffsets(
      chapters,
      liveChapterIndex,
      currentTime,
      effectiveSetOffsets
    );
    const baseDurations =
      customTiming?.durations ??
      effectiveShow.trackDurations ??
      chapters.map((c) => c.duration);
    const baseSets =
      customTiming?.sets ??
      effectiveShow.trackSets ??
      chapters.map((c) => c.setNumber ?? 1);
    onSaveCustomTiming(show.id, {
      durations: baseDurations,
      sets: baseSets,
      setOffsetsSeconds: nextSetOffsets,
      explicitTimestamps: customTiming?.explicitTimestamps ?? effectiveShow.timing?.explicitTimestamps,
      timingSource: 'calibrated',
      sourceLabel: 'Calibrated',
    });
  }, [
    chapters,
    liveChapterIndex,
    currentTime,
    effectiveSetOffsets,
    customTiming,
    effectiveShow,
    show.id,
    onSaveCustomTiming,
  ]);

  const handleStageCalibrationToOverrides = useCallback(() => {
    if (!onStageOverride) return;
    onStageOverride({
      id: show.id,
      date: show.date,
      venue: displayVenue,
      timing: {
        source: 'calibrated',
        sourceLabel: 'Calibrated',
        setOffsetsSeconds: effectiveSetOffsets,
        explicitTimestamps: customTiming?.explicitTimestamps ?? effectiveShow.timing?.explicitTimestamps,
      },
      ...(customTiming?.durations ? { trackDurations: customTiming.durations } : {}),
      ...(customTiming?.sets ? { trackSets: customTiming.sets } : {}),
      updatedAt: new Date().toISOString(),
    });
    setStageNotice('Staged calibrated chapter offsets to Dev Studio overrides.');
    window.setTimeout(() => setStageNotice(null), 3000);
  }, [onStageOverride, show.id, show.date, displayVenue, effectiveSetOffsets, customTiming, effectiveShow]);

  // Player keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'Escape' || (layoutMode === 'tv' && e.key === 'Backspace')) {
        e.preventDefault();
        onClose();
        return;
      }

      const lower = e.key.toLowerCase();
      if (e.key === ' ' && supportsSeek) {
        e.preventDefault();
        viewportRef.current?.togglePlay();
      } else if (lower === 'j' && supportsSeek) {
        e.preventDefault();
        viewportRef.current?.seekRelative(-10);
      } else if (lower === 'l' && supportsSeek) {
        e.preventDefault();
        viewportRef.current?.seekRelative(10);
      } else if (lower === 'n' && chapters.length > 0) {
        e.preventDefault();
        handleNextChapter();
      } else if (lower === 'p' && chapters.length > 0) {
        e.preventDefault();
        handlePrevChapter();
      } else if (lower === 'f') {
        e.preventDefault();
        viewportRef.current?.requestFullscreen();
      } else if (lower === 't' && layoutMode === 'desktop') {
        e.preventDefault();
        setTheaterMode((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [layoutMode, supportsSeek, chapters.length, onClose, handleNextChapter, handlePrevChapter]);

  const handleShare = async () => {
    const deepLink = window.location.href;
    const title = formatShowFullTitle(effectiveShow);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({ title, text: title, url: deepLink });
        return;
      }
    } catch {
      // Fall through
    }
    try {
      await navigator.clipboard.writeText(`${title}\n${deepLink}`);
      setShareState('copied');
      window.setTimeout(() => setShareState('idle'), 2000);
    } catch {
      // Ignore
    }
  };

  const handleApplyStream = () => {
    const cleaned = streamInput.trim();
    if (!cleaned) {
      onSaveCustomStream(show.id, null);
      setStreamMessage('Cleared custom stream. Using archive source.');
      return;
    }
    if (!isDirectStreamUrl(cleaned) && !getVideoInfo(cleaned)) {
      setStreamMessage('Enter a valid .m3u8 HLS, .mp4, .m4a, YouTube, or Google Drive URL.');
      return;
    }
    onSaveCustomStream(show.id, cleaned);
    setStreamMessage('Stream attached and saved locally for this show.');
  };

  const handleApplyTimings = () => {
    const parsed = parseCustomTimingsInput(timingInput);
    if (!parsed) {
      setTimingMessage(
        'Could not parse timings. Paste a Nugs shows/{id} JSON response or mm:ss durations (one per line).'
      );
      return;
    }
    onSaveCustomTiming(show.id, parsed);
    setTimingInput('');
    setTimingMessage(`Loaded ${parsed.durations.length} track durations (${parsed.sourceLabel}).`);
  };

  const isMobileLayout = layoutMode === 'mobile';
  const isTvLayout = layoutMode === 'tv';

  // Flat song index offset tracker for grouped structured sets
  let runningSongIdx = 0;

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Watching ${displayVenue} on ${show.date}`}
      className="fixed inset-0 z-50 bg-[#09090b] overflow-y-auto overflow-x-hidden"
    >
      {/* Compact Sticky Top Bar */}
      <div className="sticky top-0 z-20 bg-[#09090b]/95 backdrop-blur-md border-b border-white/[0.08] px-3.5 md:px-6 h-14 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onClose}
          className={`inline-flex items-center gap-2 font-medium text-zinc-200 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-lg px-2.5 py-1.5 -ml-2 ${
            isTvLayout ? 'text-base bg-white/[0.08] px-4' : 'text-sm'
          }`}
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back to Archive</span>
        </button>

        <div className="hidden md:flex items-center gap-2 text-xs text-zinc-400 truncate min-w-0">
          <span className="font-mono tabular-nums text-amber-400 shrink-0">{show.date}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate font-medium text-zinc-200">{displayVenue}</span>
          {location && (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{location}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={!prevShow}
            onClick={() => prevShow && onSelectShow(prevShow)}
            aria-label="Previous show"
            title="Previous show"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.08] disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!nextShow}
            onClick={() => nextShow && onSelectShow(nextShow)}
            aria-label="Next show"
            title="Next show"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.08] disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close player"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main Responsive Player Grid */}
      <div
        className={`mx-auto flex flex-col gap-6 ${
          isMobileLayout
            ? 'px-0 py-0 pb-20'
            : theaterMode
            ? 'max-w-[1440px] px-4 md:px-6 py-5'
            : 'max-w-[1680px] px-0 md:px-6 py-0 md:py-6 xl:flex-row'
        }`}
      >
        {/* Left / Primary Video + Chapters + Metadata Column */}
        <div className="flex-1 min-w-0">
          <div className="md:rounded-xl overflow-hidden md:border md:border-white/[0.08]">
            <PlayerViewport
              ref={viewportRef}
              show={effectiveShow}
              videoInfo={videoInfo}
              useNoCookie={useNoCookie}
              driveMode={driveMode}
              audioSources={audioSources}
              loadingAudio={loadingAudio}
              nugsReleaseUrl={nugsLookup.nugsUrl}
              nugsShowId={nugsLookup.nugsShowId}
              onDriveModeChange={setDriveMode}
              onTimeUpdate={(cur, dur) => {
                setCurrentTime(cur);
                if (dur > 0) setMediaDuration(dur);
              }}
              onPlayStateChange={setIsPlaying}
              onEnded={handleVideoEnded}
            />

            <ChapterTimeline
              chapters={chapters}
              activeChapterIndex={liveChapterIndex}
              currentTime={currentTime}
              mediaDuration={mediaDuration}
              isPlaying={isPlaying}
              supportsSeek={supportsSeek}
              isDrivePreviewFallback={videoInfo?.source === 'drive' && driveMode === 'preview'}
              syncOffset={syncOffset}
              setOffsets={effectiveSetOffsets}
              timingSource={timingSource}
              timingSourceLabel={timingSourceLabel}
              playbackRate={playbackRate}
              theaterMode={theaterMode}
              showTheaterButton={!isMobileLayout && !isTvLayout}
              canSaveToOverrides={devStudioEnabled && Boolean(onStageOverride)}
              onSelectChapter={handleSelectChapter}
              onPrevChapter={handlePrevChapter}
              onNextChapter={handleNextChapter}
              onTogglePlay={() => viewportRef.current?.togglePlay()}
              onSeekRelative={(delta) => viewportRef.current?.seekRelative(delta)}
              onChangeSyncOffset={(next) => onChangeSyncOffset(show.id, next)}
              onChangeSetOffset={handleChangeSetOffset}
              onPinActiveSongStart={handlePinActiveSongStart}
              onSaveCalibrationToOverrides={handleStageCalibrationToOverrides}
              onChangePlaybackRate={(rate) => {
                setPlaybackRate(rate);
                viewportRef.current?.setPlaybackRate(rate);
              }}
              onToggleTheater={() => setTheaterMode((prev) => !prev)}
              onRequestFullscreen={() => viewportRef.current?.requestFullscreen()}
            />
          </div>

          {stageNotice && (
            <div className="mx-4 md:mx-0 mt-3 px-3.5 py-2 rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-200">
              {stageNotice}
            </div>
          )}

          {/* Multi-Part Switcher + Auto-Advance */}
          {sameShowParts.length > 1 && (
            <div className="px-4 md:px-0 mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#111115] border border-white/[0.08]">
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 whitespace-nowrap shrink-0 mr-1">
                    <Layers className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                    <span>{sameShowParts.length} parts:</span>
                  </span>
                  {sameShowParts.map((part) => {
                    const isCurrent = part.id === show.id;
                    const label = getPartLabel(part, sameShowParts.length) ?? part.venue;
                    return (
                      <button
                        key={part.id}
                        type="button"
                        onClick={() => onSelectShow(part)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                          isCurrent
                            ? 'bg-amber-400 text-zinc-950 font-semibold'
                            : 'bg-white/[0.07] text-zinc-300 hover:bg-white/[0.15] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-zinc-400 cursor-pointer shrink-0 select-none">
                  <input
                    type="checkbox"
                    checked={autoAdvanceParts}
                    onChange={(e) => onToggleAutoAdvance(e.target.checked)}
                    className="accent-amber-400 w-3.5 h-3.5 rounded cursor-pointer"
                  />
                  <span>Auto-advance parts</span>
                </label>
              </div>
            </div>
          )}

          {/* Show Header & Actions */}
          <div className="px-4 md:px-0 mt-5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 mb-1.5">
              <span className="font-mono tabular-nums text-amber-400">
                {formatReadableDate(show.date)}
              </span>
              {location && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{location}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-[11px] text-zinc-300">
                {EVENT_TYPE_LABELS[eventType]}
              </span>
              {videoInfo && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-zinc-300">
                    {videoInfo.source === 'youtube' ? (
                      <Youtube className="w-3.5 h-3.5 text-red-500" aria-hidden="true" />
                    ) : videoInfo.source === 'drive' ? (
                      <HardDrive className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                    ) : (
                      <Radio className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                    )}
                    {videoInfo.source === 'youtube'
                      ? 'YouTube'
                      : videoInfo.source === 'drive'
                      ? driveMode === 'stream'
                        ? 'Google Drive (HTML5 Stream)'
                        : 'Google Drive (Preview)'
                      : 'Direct Stream'}
                  </span>
                </>
              )}
            </div>

            <h1
              className={`font-serif font-semibold text-[#f4f4f0] tracking-tight text-balance ${
                isTvLayout ? 'text-3xl md:text-4xl' : 'text-2xl md:text-3xl'
              }`}
            >
              {displayVenue}
            </h1>
            <p className="text-sm text-zinc-400 mt-1">
              {show.artist}
              {effectiveShow.tour ? ` · ${effectiveShow.tour}` : ''}
            </p>

            {/* Action Buttons Row */}
            <div className="flex flex-wrap items-center gap-2 mt-4 pb-5 border-b border-white/[0.08]">
              <button
                type="button"
                onClick={() => onToggleSave(show.id)}
                aria-pressed={isSaved}
                className={`inline-flex items-center gap-2 h-10 px-4 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isSaved
                    ? 'bg-amber-400 text-zinc-950 font-semibold hover:bg-amber-300'
                    : 'bg-white/[0.08] text-zinc-100 hover:bg-white/[0.15]'
                }`}
              >
                <Bookmark
                  className={`w-4 h-4 ${isSaved ? 'fill-zinc-950' : ''}`}
                  aria-hidden="true"
                />
                <span>{isSaved ? 'Saved' : 'Save Show'}</span>
              </button>

              {/* Verified Nugs deep link ONLY when nugsShowId exists (never dead /search?q= link) */}
              {nugsLookup.nugsShowId && nugsLookup.nugsUrl && (
                <a
                  href={nugsLookup.nugsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="nugs-verified-link"
                  className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-zinc-100 text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-4 h-4 text-amber-400" aria-hidden="true" />
                  <span>Open on Nugs #{nugsLookup.nugsShowId}</span>
                </a>
              )}

              {/* Clean cross-archive links when available */}
              {effectiveShow.bmfsdbUuid && (
                <a
                  href={`https://bmfsdb.com/setlist/${encodeURIComponent(effectiveShow.bmfsdbUuid)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-white/[0.1] hover:bg-white/[0.08] text-zinc-300 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>BMFSDB</span>
                </a>
              )}

              {(relistenUrl || audioSources.length > 0) && (
                <a
                  href={
                    relistenUrl ??
                    `https://relisten.net/billy-strings/${show.date.replace(/-/g, '/')}`
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-white/[0.1] hover:bg-white/[0.08] text-zinc-300 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                  <span>Relisten</span>
                </a>
              )}

              {/* Drive HTML5 Stream <-> Preview Toggle */}
              {videoInfo?.source === 'drive' && (
                <button
                  type="button"
                  data-testid="drive-mode-toggle"
                  onClick={() =>
                    setDriveMode((prev) => (prev === 'stream' ? 'preview' : 'stream'))
                  }
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-white/[0.1] hover:bg-white/[0.08] text-zinc-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>
                    {driveMode === 'stream' ? 'Switch to Drive Preview' : 'Use HTML5 Stream'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowStreamDrawer((prev) => !prev)}
                aria-expanded={showStreamDrawer}
                className={`inline-flex items-center gap-2 h-10 px-4 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showStreamDrawer || customStreamUrl || customTiming
                    ? 'bg-amber-400/15 text-amber-300 border border-amber-400/35'
                    : 'bg-white/[0.08] hover:bg-white/[0.15] text-zinc-100'
                }`}
              >
                <Radio className="w-4 h-4" aria-hidden="true" />
                <span>Stream &amp; Timings</span>
              </button>

              <button
                type="button"
                onClick={handleShare}
                className="inline-flex items-center gap-2 h-10 px-3.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-zinc-100 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {shareState === 'copied' ? (
                  <>
                    <Check className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-4 h-4" aria-hidden="true" />
                    <span>Share</span>
                  </>
                )}
              </button>

              {videoInfo && (videoInfo.source === 'youtube' || videoInfo.source === 'drive') && (
                <a
                  href={videoInfo.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 h-10 px-3.5 rounded-lg border border-white/[0.1] hover:bg-white/[0.08] text-zinc-300 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{videoInfo.source === 'youtube' ? 'YouTube' : 'Google Drive'}</span>
                </a>
              )}

              {videoInfo?.source === 'youtube' && (
                <button
                  type="button"
                  onClick={() => setUseNoCookie((prev) => !prev)}
                  aria-pressed={useNoCookie}
                  className={`inline-flex items-center gap-1.5 h-10 px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    useNoCookie
                      ? 'bg-white/[0.14] text-amber-300'
                      : 'border border-white/[0.1] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{useNoCookie ? 'No-Cookie On' : 'Privacy Embed'}</span>
                </button>
              )}

              {devStudioEnabled && onOpenDevStudio && (
                <button
                  type="button"
                  onClick={() => onOpenDevStudio(effectiveShow)}
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Edit in Studio</span>
                </button>
              )}
            </div>

            {/* Collapsible Direct Stream & Custom Timings Drawer */}
            {showStreamDrawer && (
              <section
                aria-label="Direct stream and timing settings"
                className="mt-4 p-4 rounded-xl bg-[#121217] border border-white/[0.1] space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-serif text-base font-semibold text-[#f4f4f0]">
                      Direct Stream &amp; Chapter Timing Sync
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Attach your own direct HLS (.m3u8) / M4A / MP4 stream for instant seeking, or
                      paste track durations.
                    </p>
                  </div>
                  {nugsLookup.nugsShowId && (
                    <span className="font-mono text-xs tabular-nums text-amber-300">
                      Nugs Release #{nugsLookup.nugsShowId}
                    </span>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="custom-stream-input"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Direct Stream URL (.m3u8 HLS, .mp4, or .m4a — saved locally for this show)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="custom-stream-input"
                      type="url"
                      value={streamInput}
                      onChange={(e) => setStreamInput(e.target.value)}
                      placeholder="https://.../show_hls_4200.m3u8 or .mp4/.m4a"
                      className="flex-1 h-10 bg-[#0b0b0e] border border-white/[0.1] rounded-lg px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-amber-400/70"
                    />
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleApplyStream}
                        className="h-10 px-4 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Load Stream
                      </button>
                      {customStreamUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setStreamInput('');
                            onSaveCustomStream(show.id, null);
                            setStreamMessage('Reverted to archive video source.');
                          }}
                          className="h-10 px-3 rounded-lg border border-white/[0.12] hover:bg-white/[0.08] text-xs text-zinc-300 transition-colors cursor-pointer"
                        >
                          Revert
                        </button>
                      )}
                    </div>
                  </div>
                  {streamMessage && <p className="text-xs text-amber-300">{streamMessage}</p>}
                </div>

                <div className="space-y-1.5 pt-3 border-t border-white/[0.07]">
                  <label
                    htmlFor="custom-timings-input"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Import Track Durations (paste Nugs shows/&#123;id&#125; JSON or mm:ss lines)
                  </label>
                  <textarea
                    id="custom-timings-input"
                    rows={3}
                    value={timingInput}
                    onChange={(e) => setTimingInput(e.target.value)}
                    placeholder="Paste Nugs Response JSON or track durations like:&#10;01:06&#10;03:14&#10;06:44"
                    className="w-full bg-[#0b0b0e] border border-white/[0.1] rounded-lg p-3 text-xs font-mono text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-amber-400/70"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleApplyTimings}
                      className="h-9 px-3.5 rounded-lg bg-white/[0.1] hover:bg-white/[0.18] text-xs font-medium text-white transition-colors cursor-pointer"
                    >
                      Apply Chapter Timings
                    </button>
                    {customTiming && (
                      <button
                        type="button"
                        onClick={() => {
                          onSaveCustomTiming(show.id, null);
                          setTimingMessage('Cleared custom timings.');
                        }}
                        className="h-9 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-zinc-400 cursor-pointer"
                      >
                        Reset Custom Timings
                      </button>
                    )}
                    {timingMessage && (
                      <span className="text-xs text-amber-300">{timingMessage}</span>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* Contextual Tabs Below Player: Overview | Setlist Stats / Gaps | Reviews */}
            <section aria-label="Show context tabs" className="mt-5 pb-8">
              <div
                role="tablist"
                aria-label="Show metadata sections"
                className="flex items-center gap-1 border-b border-white/[0.08] mb-4"
              >
                {(
                  [
                    { id: 'overview', label: 'Overview', icon: Info },
                    {
                      id: 'stats',
                      label: `Setlist Stats / Gaps${songs.length ? ` (${songs.length})` : ''}`,
                      icon: BarChart3,
                    },
                    {
                      id: 'reviews',
                      label: `Reviews${reviewsList.length ? ` (${reviewsList.length})` : ''}`,
                      icon: MessageSquareQuote,
                    },
                  ] as Array<{ id: ContextTab; label: string; icon: typeof Info }>
                ).map(({ id, label, icon: Icon }) => {
                  const active = contextTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setContextTab(id)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'border-amber-400 text-amber-300'
                          : 'border-transparent text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              {/* TAB A: Overview */}
              {contextTab === 'overview' && (
                <div className="space-y-4 text-sm text-zinc-400">
                  {/* Metadata Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-3 rounded-xl bg-[#111115] border border-white/[0.07]">
                      <p className="text-[11px] text-zinc-500">Tour / Year</p>
                      <p className="text-xs font-medium text-zinc-100 mt-0.5 truncate">
                        {effectiveShow.tour || `${show.year} Tour`}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#111115] border border-white/[0.07]">
                      <p className="text-[11px] text-zinc-500 flex items-center gap-1">
                        <CloudSun className="w-3 h-3 text-amber-400/80" aria-hidden="true" />
                        <span>Weather</span>
                      </p>
                      <p className="text-xs font-medium text-zinc-100 mt-0.5 truncate">
                        {effectiveShow.weather || 'Not recorded'}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#111115] border border-white/[0.07]">
                      <p className="text-[11px] text-zinc-500 flex items-center gap-1">
                        <Moon className="w-3 h-3 text-sky-300/80" aria-hidden="true" />
                        <span>Moon Phase</span>
                      </p>
                      <p className="text-xs font-medium text-zinc-100 mt-0.5 truncate">
                        {effectiveShow.moonPhase || 'Not recorded'}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#111115] border border-white/[0.07]">
                      <p className="text-[11px] text-zinc-500 flex items-center gap-1">
                        {effectiveShow.bmfsdbRating ? (
                          <Star className="w-3 h-3 text-amber-400" aria-hidden="true" />
                        ) : (
                          <Users className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                        )}
                        <span>Community</span>
                      </p>
                      <p className="text-xs font-mono tabular-nums text-zinc-100 mt-0.5 truncate">
                        {effectiveShow.bmfsdbRating
                          ? `${effectiveShow.bmfsdbRating}/5`
                          : effectiveShow.attendees
                          ? `${effectiveShow.attendees} attended`
                          : `${songs.length} songs`}
                      </p>
                    </div>
                  </div>

                  {effectiveShow.bandMembers && (
                    <p>
                      <span className="text-zinc-200 font-medium">Lineup: </span>
                      {effectiveShow.bandMembers}
                    </p>
                  )}
                  {effectiveShow.notes && (
                    <p className="text-zinc-300 leading-relaxed">{effectiveShow.notes}</p>
                  )}
                  <p className="leading-relaxed text-xs text-zinc-500">
                    Archived performance by {show.artist} at {displayVenue}
                    {location ? ` in ${location}` : ''} on {formatReadableDate(show.date)}.
                  </p>
                </div>
              )}

              {/* TAB B: Setlist Stats / Gaps */}
              {contextTab === 'stats' && (
                <div className="rounded-xl bg-[#111115] border border-white/[0.08] overflow-hidden">
                  {songStats.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-white/[0.03] text-zinc-400 border-b border-white/[0.07]">
                          <tr>
                            <th className="py-2.5 px-3 font-medium">Song</th>
                            <th className="py-2.5 px-3 font-medium text-right">Archive Plays</th>
                            <th className="py-2.5 px-3 font-medium text-right">Watchable</th>
                            <th className="py-2.5 px-3 font-medium text-right">Show Gap</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.05]">
                          {songStats.map((row, idx) => (
                            <tr key={`${idx}-${row.title}`} className="hover:bg-white/[0.03]">
                              <td className="py-2 px-3 text-zinc-100 font-medium">
                                <button
                                  type="button"
                                  onClick={() => onFindSongPerformances(row.title)}
                                  className="hover:text-amber-300 text-left cursor-pointer"
                                >
                                  {row.title}
                                </button>
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-zinc-300">
                                {row.totalPerformances}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-zinc-400">
                                {row.playablePerformances}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">
                                {row.isDebut ? (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px]">
                                    FTP
                                  </span>
                                ) : row.gapBeforeShow !== null && row.gapBeforeShow >= 25 ? (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-300 text-[10px]">
                                    Bust-Out · {row.gapBeforeShow}
                                  </span>
                                ) : row.gapBeforeShow !== null ? (
                                  <span className="text-zinc-400">{row.gapBeforeShow} shows</span>
                                ) : (
                                  <span className="text-zinc-600">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="p-6 text-center text-xs text-zinc-500">
                      No setlist songs archived for this date yet.
                    </p>
                  )}
                </div>
              )}

              {/* TAB C: Reviews */}
              {contextTab === 'reviews' && (
                <div className="space-y-3">
                  {reviewsList.length > 0 ? (
                    <>
                      <div className="relative">
                        <Search
                          className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          value={reviewQuery}
                          onChange={(e) => setReviewQuery(e.target.value)}
                          placeholder="Search fan reviews..."
                          className="w-full h-9 pl-8 pr-3 rounded-lg bg-[#111115] border border-white/[0.09] text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-amber-400/70"
                        />
                      </div>
                      <div className="space-y-2.5">
                        {filteredReviews.map((review, i) => (
                          <blockquote
                            key={review.id ?? i}
                            className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] text-zinc-300 text-xs md:text-sm space-y-1.5"
                          >
                            <p className="italic leading-relaxed">“{review.text}”</p>
                            <footer className="flex items-center justify-between text-[11px] text-zinc-500 not-italic">
                              <span>{review.author || 'Fan Review'}</span>
                              <span className="uppercase font-mono">{review.source ?? 'archive'}</span>
                            </footer>
                          </blockquote>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="p-6 rounded-xl bg-[#111115] border border-white/[0.07] text-center text-xs text-zinc-500">
                      No fan reviews imported for this show yet. Run the CSV / BMFSDB sync script to
                      enrich reviews.
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>

        {/* Right / Stacked Tabbed Panel: Setlist | Similar Setlists | Up Next */}
        <aside
          aria-label="Setlist, similar shows, and up next"
          className={`px-4 md:px-0 pb-12 ${
            isMobileLayout || theaterMode ? 'w-full' : 'w-full xl:w-[440px] shrink-0'
          }`}
        >
          <div
            role="tablist"
            aria-label="Player sidebar tabs"
            className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#121216] border border-white/[0.08] mb-4"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'setlist'}
              onClick={() => setActiveTab('setlist')}
              className={`h-10 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'setlist'
                  ? 'bg-[#f4f4f0] text-zinc-950 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <ListMusic className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Setlist {songs.length > 0 ? `(${songs.length})` : ''}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'similar'}
              onClick={() => setActiveTab('similar')}
              className={`h-10 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'similar'
                  ? 'bg-[#f4f4f0] text-zinc-950 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Similar ({similarShows.length})</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'upnext'}
              onClick={() => setActiveTab('upnext')}
              className={`h-10 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'upnext'
                  ? 'bg-[#f4f4f0] text-zinc-950 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Up Next ({upNextGroups.length})</span>
            </button>
          </div>

          {/* TAB 1: Structured Dual-Action Setlist (Set 1 / Set 2 / Set 3 / Encore) */}
          {activeTab === 'setlist' && (
            <div
              role="tabpanel"
              aria-label="Setlist"
              className="rounded-xl bg-[#111115] border border-white/[0.08] overflow-hidden"
            >
              {structuredSets.length > 0 ? (
                <>
                  <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2 text-xs text-zinc-400">
                    <span>
                      {chapters.length > 0
                        ? supportsSeek
                          ? 'Click song to jump · Search icon for other shows'
                          : 'Click song for timestamp · Search icon for other shows'
                        : 'Click search icon on any song to find other performances'}
                    </span>
                    {chaptersExact && (
                      <span className="font-mono text-[11px] text-amber-400 shrink-0">
                        {timingSourceLabel || 'Synced'}
                      </span>
                    )}
                  </div>

                  <div className="max-h-[62vh] xl:max-h-[70vh] overflow-y-auto divide-y divide-white/[0.06]">
                    {structuredSets.map((set) => (
                      <div key={set.name}>
                        <div className="px-4 py-1.5 bg-white/[0.03] text-[11px] font-semibold uppercase tracking-wider text-amber-400/90 border-b border-white/[0.05] flex items-center justify-between">
                          <span>{set.name}</span>
                          <span className="font-mono text-zinc-500 font-normal">
                            {set.songs.length} {set.songs.length === 1 ? 'song' : 'songs'}
                          </span>
                        </div>

                        <ol className="divide-y divide-white/[0.05]">
                          {set.songs.map((songObj) => {
                            const index = runningSongIdx;
                            runningSongIdx += 1;
                            const chapter = chapters[index];
                            const isCurrent = chapter && index === liveChapterIndex;

                            return (
                              <li key={`${index}-${songObj.title}`}>
                                <div
                                  className={`flex items-center justify-between gap-2 px-3 py-1.5 transition-colors ${
                                    isCurrent ? 'bg-amber-400/12' : 'hover:bg-white/[0.04]'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (chapter) {
                                        handleSelectChapter(chapter);
                                      } else {
                                        setShowStreamDrawer(true);
                                      }
                                    }}
                                    aria-label={
                                      chapter
                                        ? `Jump to ${songObj.title} at ${formatTimestamp(
                                            chapter.startTime
                                          )}`
                                        : `${songObj.title} (open timing sync)`
                                    }
                                    className="flex-1 min-w-0 flex items-center gap-3 py-1.5 text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-md"
                                  >
                                    <span
                                      className={`font-mono text-xs tabular-nums w-6 shrink-0 flex items-center justify-center ${
                                        isCurrent
                                          ? 'text-amber-400 font-semibold'
                                          : 'text-zinc-500'
                                      }`}
                                    >
                                      {isCurrent ? (
                                        <Play
                                          className="w-3 h-3 fill-amber-400 text-amber-400"
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        String(index + 1).padStart(2, '0')
                                      )}
                                    </span>

                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <p
                                          className={`text-sm truncate ${
                                            isCurrent
                                              ? 'text-amber-300 font-semibold'
                                              : 'text-zinc-100'
                                          }`}
                                        >
                                          {songObj.title}
                                          {songObj.segue && (
                                            <span className="ml-1 font-mono text-amber-400">
                                              &gt;
                                            </span>
                                          )}
                                        </p>
                                        {songObj.badge && (
                                          <span
                                            className={`px-1.5 py-0.2 rounded text-[10px] font-mono shrink-0 ${
                                              songObj.badge === 'FTP' || songObj.badge === 'OTP'
                                                ? 'bg-emerald-500/20 text-emerald-300'
                                                : songObj.badge === 'Bust-Out'
                                                ? 'bg-amber-400/20 text-amber-300'
                                                : 'bg-sky-500/20 text-sky-300'
                                            }`}
                                          >
                                            {songObj.badge === 'Bust-Out' && songObj.gapShows
                                              ? `Bust-Out! ${songObj.gapShows}`
                                              : songObj.badge}
                                          </span>
                                        )}
                                      </div>

                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500 mt-0.5">
                                        {chapter && (
                                          <span className="font-mono tabular-nums">
                                            {formatTimestamp(chapter.startTime)} ·{' '}
                                            {formatDurationCompact(chapter.duration)}
                                          </span>
                                        )}
                                        {songObj.originalArtist && (
                                          <span className="truncate text-zinc-400">
                                            ({songObj.originalArtist})
                                          </span>
                                        )}
                                        {songObj.notes && (
                                          <span className="truncate text-amber-200/75">
                                            {songObj.notes}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => onFindSongPerformances(songObj.title)}
                                    aria-label={`Find other performances of ${songObj.title}`}
                                    title={`Find other playable shows featuring "${songObj.title}"`}
                                    className="w-10 h-10 rounded-lg flex items-center justify-center text-zinc-400 hover:text-amber-300 hover:bg-white/[0.08] transition-colors shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                                  >
                                    <Search className="w-4 h-4" aria-hidden="true" />
                                  </button>
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="p-8 text-center">
                  <ListMusic className="w-8 h-8 text-zinc-600 mx-auto mb-2.5" aria-hidden="true" />
                  <p className="text-sm font-medium text-zinc-300">No setlist archived yet</p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Check Similar or Up Next to continue exploring full concerts.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Similar Setlists */}
          {activeTab === 'similar' && (
            <div
              role="tabpanel"
              aria-label="Similar setlists"
              className="space-y-3 max-h-[70vh] overflow-y-auto pr-0.5"
            >
              {similarShows.length > 0 ? (
                similarShows.map(({ group, overlapCount, matchingSongs }) => {
                  const candidate = group.primaryShow;
                  const loc = formatLocation(candidate);
                  return (
                    <button
                      key={group.groupKey}
                      type="button"
                      onClick={() => onSelectShow(candidate)}
                      className="w-full p-3 rounded-xl bg-[#111115] hover:bg-[#17171d] border border-white/[0.08] hover:border-white/[0.18] text-left transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                    >
                      <div className="flex gap-3">
                        <div className="w-28 aspect-video rounded-lg overflow-hidden shrink-0 bg-[#141418] border border-white/[0.07]">
                          <ShowThumbnail show={candidate} compact />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono tabular-nums text-zinc-400">
                              {candidate.date}
                            </span>
                            <span className="font-mono tabular-nums text-amber-400 font-medium shrink-0">
                              {overlapCount} shared
                            </span>
                          </div>
                          <h3 className="text-sm font-semibold text-zinc-100 line-clamp-1 mt-0.5">
                            {group.displayVenue}
                          </h3>
                          {loc && <p className="text-xs text-zinc-500 truncate">{loc}</p>}
                        </div>
                      </div>

                      <p className="mt-2.5 pt-2 border-t border-white/[0.06] text-[11px] text-zinc-400 line-clamp-2">
                        <span className="text-zinc-500">Shared: </span>
                        {matchingSongs.slice(0, 5).join(' · ')}
                        {matchingSongs.length > 5 ? ` +${matchingSongs.length - 5} more` : ''}
                      </p>
                    </button>
                  );
                })
              ) : (
                <div className="p-8 rounded-xl bg-[#111115] border border-white/[0.08] text-center">
                  <Sparkles className="w-7 h-7 text-zinc-600 mx-auto mb-2" aria-hidden="true" />
                  <p className="text-sm font-medium text-zinc-300">No setlist overlap found</p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Similar playable concerts appear here whenever a show has an archived setlist.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Clean Playable-Only Up Next Queue */}
          {activeTab === 'upnext' && (
            <div
              role="tabpanel"
              aria-label="Up next playable concerts"
              className="space-y-2.5 max-h-[70vh] overflow-y-auto pr-0.5"
            >
              {upNextGroups.map((group) => {
                const candidate = group.primaryShow;
                const loc = formatLocation(candidate);
                return (
                  <button
                    key={group.groupKey}
                    type="button"
                    onClick={() => onSelectShow(candidate)}
                    className="w-full flex gap-3 p-2.5 rounded-xl bg-[#111115] hover:bg-[#17171d] border border-white/[0.08] hover:border-white/[0.16] text-left transition-colors cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    <div className="w-32 aspect-video rounded-lg overflow-hidden shrink-0 bg-[#141418] border border-white/[0.07]">
                      <ShowThumbnail
                        show={candidate}
                        compact
                        partCount={group.playablePartCount}
                      />
                    </div>
                    <div className="min-w-0 flex-1 py-0.5">
                      <p className="text-[11px] font-mono tabular-nums text-amber-400/90">
                        {candidate.date}
                        {group.playablePartCount > 1 && (
                          <span className="text-zinc-400">
                            {' '}
                            · {group.playablePartCount} parts
                          </span>
                        )}
                      </p>
                      <h3 className="text-sm font-medium text-zinc-100 group-hover:text-white line-clamp-2 leading-snug mt-0.5">
                        {group.displayVenue}
                      </h3>
                      {loc && <p className="text-xs text-zinc-500 truncate mt-1">{loc}</p>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
